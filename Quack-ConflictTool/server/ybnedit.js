// Changes to a .ybn. Each takes the file and returns a new one; everything not named stays byte for byte.
// Surfaces are painted in place, or by giving a part a longer material table at the end of the file. A removed
// face is shrunk to a point, so the file's search tree stays right. A moved bound has its positions rewritten.
(() => {
const COMPOSITE = 10

function open(buf) {
    const res = QCT.rsc7.parse(buf)
    const system = QCT.rsc7.sizeFromFlags(res.systemFlags)
    return {
        res, system, data: Buffer.from(res.data), extra: [],
        parts: QCT.ybn.geometry(buf),
        at: off => QCT.rsc7.resolve(res.data.readUInt32LE(off), system),
        // new bytes go after the system segment, aligned to 16: returns the pointer to them
        append(bytes) {
            const offset = this.system + this.extra.reduce((n, b) => n + b.length, 0)
            const padded = Buffer.alloc(Math.ceil(bytes.length / 16) * 16)
            bytes.copy(padded)
            this.extra.push(padded)
            return 0x50000000 + offset
        }
    }
}

function close(file) {
    const { res, system, data, extra } = file
    if (!extra.length) return QCT.rsc7.write(res, data)
    const grown = Buffer.concat([data.subarray(0, system), ...extra])
    const flags = QCT.rsc7.onePageFlags(grown.length, res.version >>> 4)
    return QCT.rsc7.pack(res, flags, grown)
}

// selection: faces as [part, polygon] pairs, and surfaces whose every face counts
function chosen(file, { faces = [], surfaces = [] }) {
    const wanted = file.parts.map(() => new Set())
    for (const [p, n] of faces) if (file.parts[p]?.polygons[n]) wanted[p].add(n)
    file.parts.forEach((part, p) => part.polygons.forEach((face, n) => {
        if (surfaces.includes(part.materials[face.material]?.type)) wanted[p].add(n)
    }))
    if (wanted.every(s => !s.size)) throw new Error('no face is selected')
    return wanted
}

// the eight bytes of a material with another surface or other flags
function material(old, { type, flags, set = 0, clear = 0 }) {
    let a = old.readUInt32LE(0), b = old.readUInt32LE(4)
    if (set || clear) flags = ((a >>> 24 | (b & 0xff) << 8) & ~clear | set) & 0xffff
    if (type !== undefined) a = (a & 0xffffff00 | type & 0xff) >>> 0
    if (flags !== undefined) {
        a = (a & 0x00ffffff | (flags & 0xff) << 24) >>> 0
        b = (b & 0xffffff00 | flags >>> 8 & 0xff) >>> 0
    }
    const out = Buffer.alloc(8)
    out.writeUInt32LE(a, 0)
    out.writeUInt32LE(b, 4)
    return out
}

function paint(buf, selection, change) {
    const file = open(buf), { data, res } = file
    chosen(file, selection).forEach((faces, p) => {
        if (!faces.size) return
        const part = file.parts[p]
        const table = part.materials.map((_, m) => Buffer.from(res.data.subarray(part.materialAt + m * 8, part.materialAt + m * 8 + 8)))
        const before = table.length
        // a material whose every face is painted is changed where it is
        const inPlace = new Map()
        part.materials.forEach((_, m) => {
            if (part.polygons.every((face, n) => face.material !== m || faces.has(n))) inPlace.set(m, material(table[m], change))
        })
        const move = new Map()
        for (const n of faces) {
            const m = part.polygons[n].material
            if (inPlace.has(m)) continue
            if (!move.has(m)) {
                const painted = material(table[m], change)
                let to = table.findIndex(t => t.equals(painted))
                if (to < 0) to = table.push(painted) - 1
                if (to > 254) throw new Error('a part holds 256 surfaces at most')
                move.set(m, to)
            }
            data.writeUInt8(move.get(m), part.indexAt + n)
        }
        for (const [m, bytes] of inPlace) table[m] = bytes
        if (table.length > before) {
            data.writeUInt32LE(file.append(Buffer.concat(table)), part.bound + 0xf0)
            data.writeUInt8(Math.min(table.length, 255), part.bound + 0x120)
        } else table.forEach((bytes, m) => bytes.copy(data, part.materialAt + m * 8))
    })
    return close(file)
}

function remove(buf, selection) {
    const file = open(buf), { data } = file
    chosen(file, selection).forEach((faces, p) => {
        const part = file.parts[p]
        for (const n of faces) {
            const at = part.polygonAt + n * 16, shape = part.polygons[n].shape
            if (shape === 'triangle') {
                const first = data.readUInt16LE(at + 4) & 0x7fff
                for (const o of [6, 8]) data.writeUInt16LE(data.readUInt16LE(at + o) & 0x8000 | first, at + o)
            } else if (shape === 'box') {
                for (const o of [6, 8, 10]) data.writeInt16LE(data.readInt16LE(at + 4), at + o)
            } else {
                data.writeFloatLE(0, at + 4)
                if (shape !== 'sphere') data.writeUInt16LE(data.readUInt16LE(at + 2), at + 8)
            }
        }
    })
    return close(file)
}

const turn = ([x, y, z, w], v) => {
    const c = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]]
    return [v[0] + 2 * (y * c[2] - z * c[1]), v[1] + 2 * (z * c[0] - x * c[2]), v[2] + 2 * (x * c[1] - y * c[0])]
}

const vec = (b, o) => [0, 4, 8].map(k => b.readFloatLE(o + k))
const put = (b, o, v) => v.forEach((x, k) => b.writeFloatLE(x, o + k * 4))
const span = () => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] })
function grow(box, point, by = 0) {
    for (let k = 0; k < 3; k++) {
        box.min[k] = Math.min(box.min[k], point[k] - by)
        box.max[k] = Math.max(box.max[k], point[k] + by)
    }
    return box
}

// the box fields every bound starts with
function setBox(data, bound, { min, max }) {
    const centre = min.map((x, k) => (x + max[k]) / 2)
    put(data, bound + 0x20, max)
    put(data, bound + 0x30, min)
    put(data, bound + 0x40, centre)
    put(data, bound + 0x50, centre)
    data.writeFloatLE(Math.hypot(...max.map((x, k) => (x - min[k]) / 2)), bound + 0x14)
}

// The search tree of a geometry keeps boxes around runs of faces, along the world's axes. A turn keeps the tree
// and takes each box again from the faces under it.
function refit(file, bvh, faces) {
    const { data, res } = file
    const nodes = file.at(bvh), count = res.data.readUInt32LE(bvh + 8)
    const all = faces.reduce((box, f) => grow(grow(box, f.min), f.max), span())
    const centre = all.min.map((x, k) => (x + all.max[k]) / 2)
    const quantum = all.min.map((x, k) => Math.max((all.max[k] - x) / 2, 0.01) / 32767)
    put(data, bvh + 0x20, all.min)
    put(data, bvh + 0x30, all.max)
    put(data, bvh + 0x40, centre)
    put(data, bvh + 0x50, quantum.map(q => 1 / q))
    put(data, bvh + 0x60, quantum)
    const short = (x, k, round) => Math.max(-32767, Math.min(32767, round((x - centre[k]) / quantum[k])))
    const write = (at, box) => box.min.forEach((x, k) => {
        data.writeInt16LE(short(x, k, Math.floor), at + k * 2)
        data.writeInt16LE(short(box.max[k], k, Math.ceil), at + 6 + k * 2)
    })
    // a node with faces is a leaf; any other says how many nodes, itself included, hang from it
    const under = []
    for (let n = count - 1; n >= 0; n--) {
        const at = nodes + n * 16, first = res.data.readInt16LE(at + 12) & 0xffff, items = res.data.readUInt8(at + 14)
        const box = span()
        if (items) for (let f = first; f < first + items; f++) grow(grow(box, faces[f].min), faces[f].max)
        else for (let c = n + 1; c < n + first && c < count; c++) if (under[c]) grow(grow(box, under[c].min), under[c].max)
        under[n] = box
        write(at, box)
    }
    // and the list of subtrees, each a box around a range of nodes
    const trees = res.data.readUInt32LE(bvh + 0x70) ? file.at(bvh + 0x70) : -1
    for (let t = 0; trees >= 0 && t < res.data.readUInt16LE(bvh + 0x78); t++) {
        const at = trees + t * 16
        const box = span()
        for (let n = res.data.readUInt16LE(at + 12); n < res.data.readUInt16LE(at + 14) && n < count; n++) grow(grow(box, under[n].min), under[n].max)
        if (box.min[0] <= box.max[0]) write(at, box)
    }
}

// Turns by rot about pivot and then moves by `by`. part: the place in parts, or -1 for the whole file.
// With a selection only the corners of the chosen faces go; a corner shared with a face not chosen takes it along.
// The game takes no notice of a bound's placing in its composite, so the positions themselves are rewritten.
function move(buf, { part = -1, rot = [0, 0, 0, 1], by, pivot, selection }) {
    const file = open(buf), { data, res } = file
    if (res.data.readUInt8(0x10) !== COMPOSITE) throw new Error('this file is a single bound, it cannot be moved here')
    const count = res.data.readUInt16LE(0xa0), list = file.at(0x70), boxes = file.at(0x88)
    const only = part < 0 ? null : file.parts[part]?.child
    if (part >= 0 && only === undefined) throw new Error('that bound is gone, scan again')
    const turned = Math.abs(rot[3]) < 0.9999999
    const where = v => turn(rot, v.map((x, k) => x - pivot[k])).map((x, k) => x + pivot[k] + by[k])

    // the corners to move, per bound of the composite
    const corners = selection && new Map()
    if (selection) chosen(file, selection).forEach((faces, p) => {
        if (faces.size) corners.set(file.parts[p].child, new Set([...faces].flatMap(n => file.parts[p].polygons[n].v)))
    })

    const whole = span()
    const children = Array.from({ length: count }, span)
    for (let i = 0; i < count; i++) {
        if (!res.data.readUInt32LE(list + i * 8)) continue
        const bound = file.at(list + i * 8)
        let lo = vec(res.data, bound + 0x30), hi = vec(res.data, bound + 0x20)
        if (corners ? corners.has(i) : only === null || i === only) {
            const one = file.parts.find(p => p.child === i)
            if ((turned || corners) && !(one && one.bvh)) throw new Error('only a mesh with a search tree can be turned')
            if (!turned && !corners) {
                // every position in a mesh is taken from its centre, so the centre carries them all
                lo = lo.map((x, k) => x + by[k])
                hi = hi.map((x, k) => x + by[k])
                if (one) put(data, bound + 0xa0, one.center.map((x, k) => x + by[k]))
                if (one && one.bvh) {
                    const bvh = file.at(bound + 0x130)
                    for (const o of [0x20, 0x30, 0x40]) put(data, bvh + o, vec(res.data, bvh + o).map((x, k) => x + by[k]))
                }
            } else {
                const moved = corners && corners.get(i)
                const vertices = one.vertices.map((v, n) => !moved || moved.has(n) ? where(v) : v)
                const centre = moved ? one.center : where(one.center)
                const quantum = [0, 1, 2].map(k => Math.max(0.01, ...vertices.map(v => Math.abs(v[k] - centre[k]))) / 32767)
                put(data, bound + 0x90, quantum)
                put(data, bound + 0xa0, centre)
                vertices.forEach((v, n) => v.forEach((x, k) => data.writeInt16LE(Math.round((x - centre[k]) / quantum[k]), one.vertexAt + n * 6 + k * 2)))
                const box = one.polygons.reduce((b, f) => f.v.reduce((c, n) => grow(c, vertices[n], f.radius), b), span())
                lo = box.min
                hi = box.max
                refit(file, file.at(bound + 0x130), one.polygons.map(f => f.v.reduce((b, n) => grow(b, vertices[n], f.radius), span())))
            }
            setBox(data, bound, { min: lo, max: hi })
        }
        if (boxes >= 0) {
            put(data, boxes + i * 32, lo)
            put(data, boxes + i * 32 + 16, hi)
        }
        grow(grow(whole, lo), hi)
        children[i] = { min: lo, max: hi }
    }
    setBox(data, 0, whole)
    // a composite of many bounds has a tree over them too
    if (res.data.readUInt32LE(0xa8)) refit(file, file.at(0xa8), children.map(c => c.min[0] <= c.max[0] ? c : { min: whole.min, max: whole.min }))
    return close(file)
}

QCT.ybnedit = { paint, remove, move }
})()
