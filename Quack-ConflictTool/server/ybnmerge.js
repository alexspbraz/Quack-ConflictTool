// Two .ybn files of the same name made into one. The first file's system segment stays byte for byte, the second's
// follows it whole, and the root composite is pointed at new lists that hold the bounds of both. Only the pointers of
// the second file's bounds that are kept are moved; its other bytes stay in the file unused.
// mode 'all' keeps every bound of the second file that is not already in the first. mode 'base' adds only the faces
// of the second file that the first does not have: the others are shrunk to points, as ybnedit removes a face, and a
// bound left with none is not added. Given the original game file, 'base' also leaves out what the first file cut
// from it. What the second file cut is not taken from the first: the first stays byte for byte.
(() => {
const VERSION = 43
const COMPOSITE = 10, GEOMETRY = 4, BVH = 8
const PRIMITIVES = new Set([0, 1, 3, 12, 13, 15])
const SIZE = { [GEOMETRY]: 0x130, [BVH]: 0x150 }
// the pointer fields of a geometry bound: polygons, vertices, vertex colours, materials, material colours, polygon materials
const POINTERS = [0x88, 0xb0, 0xb8, 0xf0, 0xf8, 0x118]
// CodeWalker gives a composite of more than five bounds a search tree over them
const TREE_FROM = 6
// metres: faces this close count as the same face
const CELL = 0.05, TOL = 0.02
// composite flags for a bound with none: map collision, as the world's files have it
const MAP_FLAGS = Buffer.from('3e000000c0bef307', 'hex')

const refuse = msg => Object.assign(new Error(msg), { refused: true })
const bad = () => refuse('bad bounds file, not merged')

function open(buf, name) {
    const res = QCT.rsc7.parse(buf)
    if (res.version !== VERSION) throw refuse(`the ${name} file is not a bounds file`)
    const system = QCT.rsc7.sizeFromFlags(res.systemFlags), data = res.data
    if (data.length !== system) throw refuse(`the ${name} file holds graphics data, not merged`)
    if (data.readUInt8(0x10) !== COMPOSITE) throw refuse(`the ${name} file is a single bound, not a composite, not merged`)
    const at = (off, bytes) => {
        const to = QCT.rsc7.resolve(data.readUInt32LE(off), system)
        if (to < 0 || to + bytes > system) throw bad()
        return to
    }
    const count = data.readUInt16LE(0xa0)
    const list = count ? at(0x70, count * 8) : 0
    const array = (field, size) => data.readUInt32LE(field) ? at(field, count * size) : -1
    const t1 = array(0x78, 64), t2 = array(0x80, 64), boxes = array(0x88, 32), f1 = array(0x90, 8), f2 = array(0x98, 8)
    const parts = new Map(QCT.ybn.geometry(buf).map((p, n) => [p.bound, [p, n]]))
    const slice = (o, n) => o < 0 ? null : data.subarray(o, o + n)
    const children = []
    for (let i = 0; i < count; i++) {
        if (!data.readUInt32LE(list + i * 8)) continue
        const bound = at(list + i * 8, 0x70), type = data.readUInt8(bound + 0x10)
        if (!PRIMITIVES.has(type) && !SIZE[type]) throw refuse(`the ${name} file holds a bound of type ${type} inside its composite, not merged`)
        const size = SIZE[type] || 0x70
        if (bound + size > system) throw bad()
        // every pointer this tool moves is known; anything else that looks like one is refused
        const known = type === BVH ? [...POINTERS, 0x130] : type === GEOMETRY ? POINTERS : []
        for (let o = 0x70; o < size; o += 8) {
            const top = data.readUInt32LE(bound + o) >>> 28
            if ((top === 5 || top === 6) && !known.includes(o)) throw refuse(`the ${name} file holds collision data this tool does not know, not merged`)
        }
        const [part, p] = parts.get(bound) || []
        const flags = Buffer.concat([slice(f1 + i * 8, 8) || MAP_FLAGS, slice(f2 + i * 8, 8) || slice(f1 + i * 8, 8) || MAP_FLAGS])
        children.push({
            bound, type, flags,
            t1: slice(t1 + i * 64, 64), t2: slice(t2 + i * 64, 64) || slice(t1 + i * 64, 64),
            box: slice(boxes + i * 32, 32) || Buffer.concat([data.subarray(bound + 0x30, bound + 0x40), data.subarray(bound + 0x20, bound + 0x30)]),
            faces: faces(part, p, data.subarray(bound + 0x10, bound + 0x70), flags),
            rooms: !!part && part.materials.some(m => m.room)
        })
    }
    return { res, data, system, children }
}

// the faces of a bound as the game places them (it takes no notice of composite transforms); a removed face, shrunk
// to a point, is left out. A primitive bound is one face: its own bytes.
// face: [part, polygon] as ybnedit takes it
function faces(part, p, head, flags) {
    const tag = flags.toString('hex')
    if (!part) return [{ key: tag + head.toString('hex'), points: [[0, 0, 0]], centre: [0, 0, 0], radius: 0 }]
    return part.polygons.map((f, n) => {
        const points = f.v.map(v => part.vertices[v])
        return {
            key: `${tag} ${f.shape} ${JSON.stringify(part.materials[f.material])}`, points, radius: f.radius, face: [p, n],
            centre: [0, 1, 2].map(k => points.reduce((s, x) => s + x[k], 0) / points.length),
            gone: new Set(f.v).size === 1 && !f.radius
        }
    }).filter(f => !f.gone)
}

const cell = c => c.map(x => Math.round(x / CELL))
function index(list) {
    const map = new Map()
    for (const f of list) {
        const k = cell(f.centre).join()
        if (!map.has(k)) map.set(k, [])
        map.get(k).push(f)
    }
    return map
}
const near = (a, b) => a.every((x, k) => Math.abs(x - b[k]) <= TOL)
// the same face: same surface, flags and corners, in any turn of its corner order
function same(a, b) {
    if (a.key !== b.key || a.points.length !== b.points.length || Math.abs(a.radius - b.radius) > TOL) return false
    const n = a.points.length
    for (let r = 0; r < n; r++) if (a.points.every((p, i) => near(p, b.points[(i + r) % n]))) return true
    return false
}
function has(map, f) {
    const [x, y, z] = cell(f.centre)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        if ((map.get(`${x + dx},${y + dy},${z + dz}`) || []).some(g => same(g, f))) return true
    }
    return false
}

const vec = (b, o) => [0, 4, 8].map(k => b.readFloatLE(o + k))
const put = (b, o, v) => v.forEach((x, k) => b.writeFloatLE(x, o + k * 4))

// The search tree over the bounds: depth first, a leaf holds one bound (id: its place in the list), any other node
// says how many nodes hang from it, itself included. Positions are shorts around the tree's centre.
function tree(boxes) {
    const min = [0, 1, 2].map(k => Math.min(...boxes.map(b => b.min[k])))
    const max = [0, 1, 2].map(k => Math.max(...boxes.map(b => b.max[k])))
    const centre = min.map((x, k) => (x + max[k]) / 2)
    const quantum = min.map((x, k) => Math.max((max[k] - x) / 2, 0.01) / 32767)
    const nodes = []
    const build = items => {
        const at = nodes.push(null) - 1
        const lo = [0, 1, 2].map(k => Math.min(...items.map(i => boxes[i].min[k])))
        const hi = [0, 1, 2].map(k => Math.max(...items.map(i => boxes[i].max[k])))
        if (items.length === 1) return (nodes[at] = { lo, hi, id: items[0], items: 1 })
        // split at the middle of the longest spread of box centres
        const mid = i => boxes[i].min.map((x, k) => (x + boxes[i].max[k]) / 2)
        const spread = [0, 1, 2].map(k => Math.max(...items.map(i => mid(i)[k])) - Math.min(...items.map(i => mid(i)[k])))
        const axis = spread.indexOf(Math.max(...spread))
        const sorted = [...items].sort((a, b) => mid(a)[axis] - mid(b)[axis])
        build(sorted.slice(0, sorted.length >> 1))
        build(sorted.slice(sorted.length >> 1))
        nodes[at] = { lo, hi, id: nodes.length - at, items: 0 }
    }
    build(boxes.map((_, i) => i))
    const short = (x, k, round) => Math.max(-32767, Math.min(32767, round((x - centre[k]) / quantum[k])))
    const box16 = (b, o, lo, hi) => [0, 1, 2].forEach(k => {
        b.writeInt16LE(short(lo[k], k, Math.floor), o + k * 2)
        b.writeInt16LE(short(hi[k], k, Math.ceil), o + 6 + k * 2)
    })
    // as CodeWalker writes it: two spare nodes after the last
    const nodeBytes = Buffer.alloc((nodes.length + 2) * 16)
    nodes.forEach((n, i) => {
        box16(nodeBytes, i * 16, n.lo, n.hi)
        nodeBytes.writeInt16LE(n.id, i * 16 + 12)
        nodeBytes.writeUInt8(n.items, i * 16 + 14)
    })
    const treeBytes = Buffer.alloc(16)
    box16(treeBytes, 0, min, max)
    treeBytes.writeUInt16LE(0, 12)
    treeBytes.writeUInt16LE(nodes.length, 14)
    const head = Buffer.alloc(0x80)
    head.writeUInt32LE(nodes.length, 8)
    head.writeUInt32LE(nodes.length + 2, 12)
    for (const [o, v] of [[0x20, min], [0x30, max], [0x40, centre], [0x50, quantum.map(q => 1 / q)], [0x60, quantum]]) {
        put(head, o, v)
        head.writeFloatLE(NaN, o + 12)
    }
    head.writeUInt16LE(1, 0x78)
    head.writeUInt16LE(1, 0x7a)
    return { head, nodeBytes, treeBytes }
}

function merge(first, second, mode = 'all', original) {
    if (mode !== 'all' && mode !== 'base') throw new Error(`unknown merge mode ${mode}`)
    const a = open(first, 'first')
    let b = open(second, 'second'), trimmed = 0
    const kept = a.children.map(c => ({ ...c, from: a, map: index(c.faces) }))
    if (mode === 'base') {
        // faces of the second file the first has, or that the original had and the first cut away
        const known = [...kept.map(k => k.map), ...(original ? open(original, 'original').children.map(c => index(c.faces)) : [])]
        const faces = b.children.flatMap(c => c.faces.filter(f => f.face && known.some(m => has(m, f))).map(f => f.face))
        if (faces.length) {
            second = QCT.ybnedit.remove(second, { faces })
            b = open(second, 'second')
            trimmed = faces.length
        }
    }
    let already = 0, nothing = 0
    const edited = []
    b.children.forEach((c, i) => {
        const map = index(c.faces)
        const shared = kept.slice(0, a.children.length).map(k => c.faces.filter(f => has(k.map, f)).length)
        const best = shared.indexOf(Math.max(0, ...shared))
        const known = mode === 'base'
            ? c.faces.every(f => kept.some(k => has(k.map, f))) // only a bound without faces of its own is left
            : a.children[best] && a.children[best].faces.length === c.faces.length && shared[best] === c.faces.length
        if (!c.faces.length) nothing++
        else if (known) already++
        else {
            kept.push({ ...c, from: b, map })
            // most of its faces are in one bound of the first: the same piece, edited by each creator
            if (shared[best] * 2 >= c.faces.length) edited.push(`${i + 1} (first file's ${best + 1})`)
        }
    })
    const added = kept.filter(k => k.from === b)
    if (!added.length) throw refuse('the second file adds no collision to the first, nothing to merge')

    // the second file's segment goes right after the first's: its pointers move by the first's size
    const shift = a.system
    const data = Buffer.concat([a.data, b.data])
    const moved = new Set()
    const move = o => {
        if (moved.has(o)) return // a block two bounds share is moved once
        moved.add(o)
        const v = data.readUInt32LE(o)
        if (v >>> 28 === 5) data.writeUInt32LE(v + shift, o)
    }
    for (const c of added) {
        const bound = shift + c.bound
        if (c.type === GEOMETRY || c.type === BVH) for (const o of POINTERS) move(bound + o)
        if (c.type === BVH && data.readUInt32LE(bound + 0x130)) {
            const t = QCT.rsc7.resolve(data.readUInt32LE(bound + 0x130), b.system)
            if (t < 0 || t + 0x80 > b.system) throw bad()
            move(shift + t)
            move(shift + t + 0x70)
            move(bound + 0x130)
        }
    }

    const extra = []
    let size = data.length
    const add = bytes => {
        const pointer = 0x50000000 + size
        const padded = Buffer.alloc(Math.ceil(bytes.length / 16) * 16)
        bytes.copy(padded)
        extra.push(padded)
        size += padded.length
        return pointer
    }
    const identity = Buffer.alloc(64)
    for (const i of [0, 5, 10]) identity.writeFloatLE(1, i * 4)
    const n = kept.length
    const list = Buffer.alloc(n * 8)
    kept.forEach((c, i) => list.writeUInt32LE(0x50000000 + (c.from === b ? shift : 0) + c.bound, i * 8))
    const boxes = kept.map(c => ({ min: vec(c.box, 0), max: vec(c.box, 16) }))
    data.writeUInt32LE(add(list), 0x70)
    data.writeUInt32LE(add(Buffer.concat(kept.map(c => c.t1 || identity))), 0x78)
    data.writeUInt32LE(add(Buffer.concat(kept.map(c => c.t2 || identity))), 0x80)
    data.writeUInt32LE(add(Buffer.concat(kept.map(c => c.box))), 0x88)
    data.writeUInt32LE(add(Buffer.concat(kept.map(c => c.flags.subarray(0, 8)))), 0x90)
    data.writeUInt32LE(add(Buffer.concat(kept.map(c => c.flags.subarray(8, 16)))), 0x98)
    for (const o of [0x74, 0x7c, 0x84, 0x8c, 0x94, 0x9c, 0xac]) data.writeUInt32LE(0, o)
    data.writeUInt16LE(n, 0xa0)
    data.writeUInt16LE(n, 0xa2)
    data.writeUInt32LE(0, 0xa8)
    if (n >= TREE_FROM) {
        const t = tree(boxes)
        t.head.writeUInt32LE(add(t.nodeBytes), 0)
        t.head.writeUInt32LE(add(t.treeBytes), 0x70)
        data.writeUInt32LE(add(t.head), 0xa8)
    }
    // the root's box around every bound, the way ybnedit sets it
    const min = [0, 1, 2].map(k => Math.min(...boxes.map(x => x.min[k])))
    const max = [0, 1, 2].map(k => Math.max(...boxes.map(x => x.max[k])))
    const centre = min.map((x, k) => (x + max[k]) / 2)
    put(data, 0x20, max)
    put(data, 0x30, min)
    put(data, 0x40, centre)
    put(data, 0x50, centre)
    data.writeFloatLE(Math.hypot(...max.map((x, k) => (x - min[k]) / 2)), 0x14)

    const system = Buffer.concat([data, ...extra])
    const flags = QCT.rsc7.onePageFlags(system.length, a.res.version >>> 4)
    // the page table the game fills on load: one system page now
    const pages = QCT.rsc7.resolve(data.readUInt32LE(8), a.system)
    if (pages >= 0 && pages + 16 <= a.system) system.writeUInt8(1, pages + 8)
    const file = QCT.rsc7.pack(a.res, flags, system)

    const notes = [`kept ${a.children.length} bounds of the first file, added ${added.length} of the second`]
    if (trimmed) notes.push(`${trimmed} faces of the second file were already in the first${original ? ' or cut from the original' : ''} and were left out`)
    if (already) notes.push(`${already} bounds of the second file were already in the first and were left out`)
    if (nothing) notes.push(`${nothing} bounds of the second file have no faces left and were left out`)
    // a union cannot know which creator removed what
    if (edited.length) notes.push(`bounds ${edited.join(', ')} of the second file are mostly the same as one of the first, edited differently: both are kept, so walls one creator cut away may be back, check in game`)
    if (added.some(c => c.rooms)) notes.push("added bounds carry the second file's interior room numbers, check the rooms in game")
    return { file, notes, kept: n, added: added.length }
}

QCT.ybnmerge = {
    // merge(first, second, mode, original): { file, notes, kept, added }; original, the game's own file of that
    // name, is optional. Throws an Error with .refused for files it will not merge
    merge(first, second, mode, original) {
        try {
            return merge(first, second, mode, original)
        } catch (err) {
            if (err instanceof RangeError) throw bad() // a read past the end of a damaged file
            throw err
        }
    },
    tree
}
})()
