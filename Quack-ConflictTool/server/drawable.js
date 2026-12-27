// Merging two copies of a .ydd, .ydr or .yft that share a name: one file holding both contents.
// The second file's data is appended to the first and every pointer reachable from what is kept is moved,
// so nothing is rebuilt: a missed pointer would point into the wrong file, hence the walker refuses
// structures it does not know rather than guessing. Layout checked against what CodeWalker reads.
(() => {
globalThis.QCT = globalThis.QCT || {}

const VERSIONS = { ydd: 165, ydr: 165, yft: 162 }
const LIGHT = 0xa8
const LODS = [0x50, 0x58, 0x60, 0x68]

const bad = () => new Error('damaged model file')
const refuse = text => Object.assign(new Error(text), { refused: true })
const pad16 = b => b.length % 16 ? Buffer.concat([b, Buffer.alloc(16 - b.length % 16)]) : b

function open(buf, kind) {
    const res = QCT.rsc7.parse(buf)
    if (res.version !== VERSIONS[kind]) throw refuse(`not a gen8 .${kind} (version ${res.version})`)
    const system = QCT.rsc7.sizeFromFlags(res.systemFlags)
    if (system > res.data.length) throw bad()
    return { res, data: res.data, system }
}

// Every pointer field reachable from the structures walked, as offsets into the file's data.
function walker({ data, system }) {
    const fields = new Set(), done = new Set()
    const u8 = o => data.readUInt8(o), u16 = o => data.readUInt16LE(o), u32 = o => data.readUInt32LE(o)
    const once = o => o >= 0 && !done.has(o) && done.add(o)
    // target of the pointer at field, -1 when null; a structure (bytes > 0) must sit in the system segment
    function at(field, bytes = 0) {
        if (field < 0 || field + 8 > system) throw bad()
        const lo = u32(field), hi = u32(field + 4)
        if (!lo && !hi) return -1
        const to = QCT.rsc7.resolve(lo, system)
        if (hi || to < 0 || to + bytes > (bytes ? system : data.length)) throw bad()
        fields.add(field)
        return to
    }
    const blob = field => { at(field) }
    const unknown = field => { if (u32(field) || u32(field + 4)) throw refuse('the model file holds data this tool does not know, not merged') }

    function texture(t, full) {
        if (!once(t)) return
        blob(t + 0x28)
        if (full) blob(t + 0x70)
    }
    function textures(d) {
        if (!once(d)) return
        blob(d + 0x08)
        blob(d + 0x20)
        const n = u16(d + 0x38), list = at(d + 0x30, n * 8)
        for (let i = 0; i < n; i++) texture(at(list + i * 8, 0x90), true)
    }
    function shader(s) {
        if (!once(s)) return
        const n = u8(s + 0x10), params = at(s, n * 16)
        for (let i = 0; i < n; i++) {
            const p = params + i * 16
            if (u8(p)) blob(p + 8)
            else {
                const t = at(p + 8, 0x50)
                if (t >= 0) texture(t, false)
            }
        }
    }
    function shaderGroup(g) {
        if (!once(g)) return
        textures(at(g + 0x08, 0x40)) // first, so a parameter pointing at a listed texture finds it walked
        const n = u16(g + 0x18), list = at(g + 0x10, n * 8)
        for (let i = 0; i < n; i++) shader(at(list + i * 8, 0x30))
        unknown(g + 0x20)
        unknown(g + 0x28)
    }
    function skeleton(s) {
        if (!once(s)) return
        const slots = u16(s + 0x18), tags = at(s + 0x10, slots * 8)
        for (let i = 0; i < slots; i++) {
            for (let e = at(tags + i * 8, 0x10); once(e); e = at(e + 8, 0x10));
        }
        const n = u16(s + 0x5e), bones = at(s + 0x20, n * 0x50)
        for (let i = 0; i < n; i++) blob(bones + i * 0x50 + 0x38)
        for (const f of [0x28, 0x30, 0x38, 0x40]) blob(s + f)
        unknown(s + 0x48)
    }
    function joints(j) {
        if (!once(j)) return
        blob(j + 0x10)
        blob(j + 0x18)
        unknown(j + 0x08)
        unknown(j + 0x20)
    }
    function geometry(g) {
        if (!once(g)) return
        const v = at(g + 0x18, 0x80)
        if (once(v)) for (const f of [0x10, 0x20, 0x30]) blob(v + f)
        const i = at(g + 0x38, 0x60)
        if (once(i)) blob(i + 0x10)
        for (const f of [0x20, 0x28, 0x30, 0x40, 0x48, 0x50]) unknown(g + f)
        blob(g + 0x68)
        blob(g + 0x78)
    }
    function model(m) {
        if (!once(m)) return
        const n = u16(m + 0x10), list = at(m + 0x08, n * 8)
        for (let i = 0; i < n; i++) geometry(at(list + i * 8, 0x98))
        blob(m + 0x18)
        blob(m + 0x20)
    }
    function models(l) {
        if (!once(l)) return
        const n = u16(l + 8), list = at(l, n * 8)
        for (let i = 0; i < n; i++) model(at(list + i * 8, 0x30))
    }
    // the first 0xa8 bytes, all a fragment's drawable shares with the others
    function base(d) {
        blob(d + 0x08)
        shaderGroup(at(d + 0x10, 0x40))
        skeleton(at(d + 0x18, 0x70))
        for (const f of LODS) models(at(f + d, 0x10))
        joints(at(d + 0x90, 0x30))
        if (u32(d + 0xa0) && u32(d + 0xa0) !== u32(d + 0x50)) throw refuse('the model file holds data this tool does not know, not merged')
        blob(d + 0xa0)
    }
    // ydd and ydr drawables (0xd0 bytes); collision is never moved, so only a drawable that stays put may have it
    function drawable(d, collision) {
        if (!once(d)) return
        base(d)
        blob(d + 0xa8)
        blob(d + 0xb0)
        unknown(d + 0xc0)
        if (!collision && (u32(d + 0xc8) || u32(d + 0xcc))) throw refuse('a model with its own collision cannot be added to a dictionary')
    }
    const fragment = d => { if (once(d)) base(d) }
    return { fields, at, shaderGroup, models, drawable, fragment }
}

// a copy of the file's system segment with every walked pointer moved by (system, graphics) bytes
function moved(file, fields, bySystem, byGraphics) {
    const out = Buffer.from(file.data.subarray(0, file.system))
    for (const f of fields) {
        const v = out.readUInt32LE(f)
        out.writeUInt32LE(v + (v >>> 28 === 5 ? bySystem : byGraphics), f)
    }
    return out
}

// The merged file: a's segments, then b's moved copy, then new blocks added with add().
function builder(a, b) {
    const sys = [a.data.subarray(0, a.system)], gfx = [a.data.subarray(a.system), b.data.subarray(b.system)]
    let size = a.system
    const self = {
        bySystem: a.system, byGraphics: a.data.length - a.system,
        root: Buffer.from(a.data.subarray(0, a.system)),
        add(bytes) {
            const at = size
            bytes = pad16(bytes)
            sys.push(bytes)
            size += bytes.length
            return 0x50000000 + at
        },
        // b's segment, moved; must be the first add
        addB(fields) {
            const copy = moved(b, fields, self.bySystem, self.byGraphics)
            self.add(copy)
            return copy
        },
        finish() {
            sys[0] = self.root
            const { version } = a.res
            const system = Buffer.concat(sys), graphics = Buffer.concat(gfx)
            const systemFlags = QCT.rsc7.onePageFlags(system.length, version >>> 4)
            const graphicsFlags = QCT.rsc7.onePageFlags(graphics.length, version & 15)
            const tail = Buffer.alloc(QCT.rsc7.sizeFromFlags(graphicsFlags))
            graphics.copy(tail)
            return QCT.rsc7.pack({ version, graphicsFlags }, systemFlags, system, tail)
        }
    }
    // b's segments are assumed 16 byte aligned: page sizes are multiples of 0x200
    if (self.byGraphics % 16) throw bad()
    return self
}

const ptr = (u, buf = Buffer.alloc(8)) => (buf.writeUInt32LE(u >>> 0, 0), buf)
function pointers(list) {
    const out = Buffer.alloc(list.length * 8)
    list.forEach((p, i) => out.writeUInt32LE(p >>> 0, i * 8))
    return out
}
// a pgDictionary's hash and pointer arrays, sorted by hash: the game looks entries up by binary search
function dictionary(entries) {
    entries.sort((x, y) => x.hash - y.hash)
    const hashes = Buffer.alloc(entries.length * 4)
    entries.forEach((e, i) => hashes.writeUInt32LE(e.hash, i * 4))
    return { hashes, list: pointers(entries.map(e => e.ptr)) }
}
function entries(file, d) {
    const w = walker(file), n = file.data.readUInt16LE(d + 0x38)
    if (file.data.readUInt16LE(d + 0x28) !== n) throw bad()
    const hashes = w.at(d + 0x20, n * 4), list = w.at(d + 0x30, n * 8)
    return Array.from({ length: n }, (_, i) => ({ hash: file.data.readUInt32LE(hashes + i * 4), ptr: file.data.readUInt32LE(list + i * 8), field: list + i * 8 }))
}
function setList(buf, at, list, n) {
    buf.writeUInt32LE(list, at)
    buf.writeUInt32LE(0, at + 4)
    buf.writeUInt16LE(n, at + 8)
    buf.writeUInt16LE(n, at + 10)
}
function cString(data, field, system) {
    const at = QCT.rsc7.resolve(data.readUInt32LE(field), system)
    if (at < 0 || at >= data.length) return ''
    const end = data.indexOf(0, at)
    return data.toString('latin1', at, Math.min(end < 0 ? data.length : end, at + 128))
}

function mergeYdd(a, b) {
    const ea = entries(a, 0), eb = entries(b, 0)
    const have = new Set(ea.map(e => e.hash))
    const w = walker(b), added = [], skipped = []
    for (const e of eb) {
        const d = w.at(e.field, 0xd0)
        if (have.has(e.hash)) skipped.push(cString(b.data, d + 0xa8, b.system) || e.hash.toString(16))
        else { w.drawable(d); added.push(e) }
    }
    if (!added.length) throw refuse('every drawable of the second file is already in the first, nothing to merge')
    if (ea.length + added.length > 0xffff) throw refuse('too many drawables for one dictionary')
    const out = builder(a, b)
    const copy = out.addB(w.fields)
    const all = ea.concat(added.map(e => ({ hash: e.hash, ptr: copy.readUInt32LE(e.field) })))
    const { hashes, list } = dictionary(all)
    setList(out.root, 0x20, out.add(hashes), all.length)
    setList(out.root, 0x30, out.add(list), all.length)
    const notes = skipped.length ? [`Kept the first file's copy of: ${skipped.join(', ')}`] : []
    return { file: out.finish(), notes, added: added.length }
}

// bones as [tag, parent, rotation, translation, scale], null without a skeleton
const POSE = [0x00, 0x04, 0x08, 0x0c, 0x10, 0x14, 0x18, 0x20, 0x24, 0x28]
function bones(file, d) {
    const w = walker(file), s = w.at(d + 0x18, 0x70), { data } = file
    if (s < 0) return null
    const n = data.readUInt16LE(s + 0x5e), list = w.at(s + 0x20, n * 0x50)
    return Array.from({ length: n }, (_, i) => {
        const b = list + i * 0x50
        return [data.readUInt16LE(b + 0x44), data.readInt16LE(b + 0x32), ...POSE.map(o => Math.round(data.readFloatLE(b + o) * 1e4) + 0)]
    })
}

// q turns v
function rotate([x, y, z, w], v) {
    const c = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]]
    return [v[0] + 2 * (y * c[2] - z * c[1]), v[1] + 2 * (z * c[0] - x * c[2]), v[2] + 2 * (x * c[1] - y * c[0])]
}
const times = ([x, y, z, w], [a, b, c, d]) =>
    [w * a + x * d + y * c - z * b, w * b - x * c + y * d + z * a, w * c + x * b - y * a + z * d, w * d - x * a - y * b - z * c]

// where each bone of bones() stands in the drawable's own space: { tag, r, p, s }
function world(list) {
    const out = []
    const of = (i, depth) => {
        if (out[i]) return out[i]
        if (depth > list.length) throw bad()
        const [tag, parent, ...pose] = list[i], n = pose.map(v => v / 1e4)
        const me = { tag, r: n.slice(0, 4), p: n.slice(4, 7), s: n.slice(7, 10) }
        if (parent >= 0 && parent < list.length && parent !== i) {
            const up = of(parent, depth + 1)
            me.p = rotate(up.r, me.p.map((v, k) => v * up.s[k])).map((v, k) => v + up.p[k])
            me.r = times(up.r, me.r)
            me.s = me.s.map((v, k) => v * up.s[k])
        }
        return out[i] = me
    }
    return list.map((_, i) => of(i, 0))
}
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 2e-3)

// vertex components by type: bytes each
const SIZES = [0, 4, 4, 8, 0, 8, 12, 16, 4, 4, 4]

// b's parts hang from b's bones. Returns a copy of b whose parts hang from a's: the bone of the same tag standing
// in the same place, else the root, with the old bone's placement written into the vertices.
function reseat(b, e, sa, sb) {
    const data = Buffer.from(b.data), file = { data, system: b.system, res: b.res }, w = walker(file)
    const from = sb ? world(sb) : [], to = sa ? world(sa) : [], moved = new Set(), placed = []
    for (const lod of LODS) {
        const l = w.at(e + lod, 0x10)
        if (l < 0) continue
        const count = data.readUInt16LE(l + 8), list = w.at(l, count * 8)
        for (let m = 0; m < count; m++) {
            const model = w.at(list + m * 8, 0x30), binding = data.readUInt32LE(model + 0x28)
            if ((binding >>> 8) & 0xff) throw refuse('a model bent by its bones (skinned) cannot be added to one with another skeleton')
            const index = binding >>> 24, bone = from[index]
            if (index && !bone) throw bad()
            let target = bone ? to.findIndex(t => t.tag === bone.tag && near(t.p, bone.p) && near(t.r, bone.r) && near(t.s, bone.s)) : 0
            const bake = target < 0 && bone
            if (target < 0) target = 0
            data.writeUInt32LE(((binding & 0x00ffffff) | (target << 24)) >>> 0, model + 0x28)
            if (!bake || (near(bone.p, [0, 0, 0]) && near(bone.r, [0, 0, 0, 1]) && near(bone.s, [1, 1, 1]))) continue
            const turned = !near(bone.r, [0, 0, 0, 1])
            const place = v => rotate(bone.r, v.map((x, k) => x * bone.s[k])).map((x, k) => x + bone.p[k])
            const read = o => [0, 4, 8].map(k => data.readFloatLE(o + k))
            const write = (o, v) => v.forEach((x, k) => data.writeFloatLE(x, o + k * 4))
            const geoms = data.readUInt16LE(model + 0x10)
            // the boxes of the parts: all of them first when there are several
            const boxes = w.at(model + 0x18, (geoms > 1 ? geoms + 1 : geoms) * 32)
            for (let i = 0; i < (geoms > 1 ? geoms + 1 : geoms); i++) {
                const box = boxes + i * 32, ends = [read(box), read(box + 16)]
                const corners = [...Array(8)].map((_, c) => place([0, 1, 2].map(k => ends[(c >> k) & 1][k])))
                placed.push(...corners)
                write(box, [0, 1, 2].map(k => Math.min(...corners.map(v => v[k]))))
                write(box + 16, [0, 1, 2].map(k => Math.max(...corners.map(v => v[k]))))
            }
            const glist = w.at(model + 8, geoms * 8)
            for (let i = 0; i < geoms; i++) {
                const vb = w.at(w.at(glist + i * 8, 0x98) + 0x18, 0x80), stride = data.readUInt16LE(vb + 8)
                const n = data.readUInt32LE(vb + 0x18), decl = w.at(vb + 0x30, 0x10)
                const flags = data.readUInt32LE(decl), types = data.readBigUInt64LE(decl + 8)
                const type = c => Number((types >> BigInt(c * 4)) & 15n)
                const offset = c => [...Array(c)].reduce((o, _, k) => o + (flags & (1 << k) ? SIZES[type(k)] : 0), 0)
                // position, then the directions that turn with it: normal, tangent, binormal
                const directions = turned ? [3, 14, 15].filter(c => flags & (1 << c)) : []
                if (!(flags & 1) || type(0) !== 6 || directions.some(c => type(c) !== 6 && type(c) !== 7)) throw refuse('the model stores its vertices in a way this tool cannot move to another skeleton')
                for (const field of [0x10, 0x20]) {
                    const v = w.at(vb + field)
                    if (v < 0) continue
                    if (v + n * stride > data.length) throw bad()
                    if (moved.has(v)) continue
                    moved.add(v)
                    for (let k = 0; k < n; k++) {
                        write(v + k * stride, place(read(v + k * stride)))
                        for (const c of directions) {
                            const o = v + k * stride + offset(c)
                            write(o, rotate(bone.r, read(o)))
                        }
                    }
                }
            }
        }
    }
    // the drawable's own box and sphere take in where the parts were put
    if (placed.length) {
        const ends = [[0x30, Math.min], [0x40, Math.max]].map(([at, pick]) => [0, 1, 2].map(k => {
            const v = pick(data.readFloatLE(e + at + k * 4), ...placed.map(p => p[k]))
            data.writeFloatLE(v, e + at + k * 4)
            return v
        }))
        const centre = ends[0].map((v, k) => (v + ends[1][k]) / 2)
        centre.forEach((v, k) => data.writeFloatLE(v, e + 0x20 + k * 4))
        data.writeFloatLE(Math.hypot(...ends[1].map((v, k) => v - centre[k])), e + 0x2c)
    }
    return file
}

// Appends b's models to a's at every LOD, with b's shaders and embedded textures. d and e are the drawables.
function mergeDrawable(a, b, d, e, full, notes) {
    const sa = bones(a, d), sb = bones(b, e)
    const other = JSON.stringify(sa) !== JSON.stringify(sb)
    if (other) {
        b = reseat(b, e, sa, sb)
        notes.push("the two skeletons differ: the first file's is kept, and the second file's parts do not move with it")
    }
    const A = a.data, B = b.data, out = builder(a, b)

    const w = walker(b)
    const gb = w.at(e + 0x10, 0x40)
    w.shaderGroup(gb)
    const lists = LODS.map(f => w.at(e + f, 0x10))
    lists.forEach(l => w.models(l))
    const copy = out.addB(w.fields), by = out.bySystem
    const root = out.root, wa = walker(a)
    const ga = wa.at(d + 0x10, 0x40)
    const na = A.readUInt16LE(ga + 0x18), nb = B.readUInt16LE(gb + 0x18)
    if (na + nb > 0xff) throw refuse('the merged model would hold more than 255 shaders')

    // b's geometries name their shader by index: shift them past a's
    const maps = new Set()
    for (const l of lists) {
        if (l < 0) continue
        const n = B.readUInt16LE(l + 8), list = w.at(l, n * 8)
        for (let m = 0; m < n; m++) {
            const model = w.at(list + m * 8, 0x30), map = w.at(model + 0x20, B.readUInt16LE(model + 0x10) * 2)
            if (map < 0 || maps.has(map)) continue
            maps.add(map)
            for (let i = 0; i < B.readUInt16LE(model + 0x10); i++) copy.writeUInt16LE(copy.readUInt16LE(map + i * 2) + na, map + i * 2)
        }
    }

    const group = Buffer.from(A.subarray(ga, ga + 0x40))
    const sl = wa.at(ga + 0x10, na * 8), slb = w.at(gb + 0x10, nb * 8)
    const shaders = [...Array(na)].map((_, i) => A.readUInt32LE(sl + i * 8)).concat([...Array(nb)].map((_, i) => copy.readUInt32LE(slb + i * 8)))
    group.writeUInt32LE(out.add(pointers(shaders)), 0x10)
    group.writeUInt16LE(na + nb, 0x18)
    group.writeUInt16LE(na + nb, 0x1a)
    // a block size the game tolerates as 0 (many released files): a stale smaller one is the risk
    group.writeUInt32LE(0, 0x30)

    const ta = wa.at(ga + 0x08, 0x40), tb = w.at(gb + 0x08, 0x40)
    if (tb >= 0 && ta < 0) group.writeUInt32LE(copy.readUInt32LE(gb + 0x08), 0x08)
    else if (tb >= 0) {
        const ea = entries(a, ta), have = new Map(ea.map(t => [t.hash, t.ptr])), swap = new Map()
        const kept = []
        for (const t of entries(b, tb)) {
            const p = copy.readUInt32LE(t.field)
            if (have.has(t.hash)) swap.set(p, have.get(t.hash))
            else kept.push({ hash: t.hash, ptr: p })
        }
        // b's shaders using a texture both files hold now use a's, the one listed in the dictionary
        for (let i = 0; i < nb; i++) {
            const s = w.at(slb + i * 8, 0x30), params = w.at(s, B.readUInt8(s + 0x10) * 16)
            for (let p = 0; p < B.readUInt8(s + 0x10); p++) {
                const f = params + p * 16 + 8
                if (!B.readUInt8(f - 8) && swap.has(copy.readUInt32LE(f))) copy.writeUInt32LE(swap.get(copy.readUInt32LE(f)), f)
            }
        }
        const all = ea.map(t => ({ hash: t.hash, ptr: t.ptr })).concat(kept)
        if (all.length > 0xffff) throw refuse('too many textures for one model')
        const dict = Buffer.from(A.subarray(ta, ta + 0x40)), { hashes, list } = dictionary(all)
        setList(dict, 0x20, out.add(hashes), all.length)
        setList(dict, 0x30, out.add(list), all.length)
        group.writeUInt32LE(out.add(dict), 0x08)
        if (swap.size) notes.push(`${swap.size} embedded textures are in both files; the first file's are used`)
    }
    ptr(out.add(group)).copy(root, d + 0x10)

    LODS.forEach((f, i) => {
        const lb = lists[i]
        if (lb < 0) return
        const la = wa.at(d + f, 0x10)
        let to = copy.readUInt32LE(e + f) // b's own list, already moved
        if (la >= 0) {
            const n = A.readUInt16LE(la + 8), m = B.readUInt16LE(lb + 8)
            if (n + m > 0xffff) throw refuse('too many models in one LOD')
            const ma = wa.at(la, n * 8), mb = w.at(lb, m * 8)
            const list = [...Array(n)].map((_, k) => A.readUInt32LE(ma + k * 8)).concat([...Array(m)].map((_, k) => copy.readUInt32LE(mb + k * 8)))
            const head = Buffer.alloc(16)
            setList(head, 0, out.add(pointers(list)), list.length)
            to = out.add(head)
        }
        root.writeUInt32LE(to, d + f)
        root.writeUInt32LE(0, d + f + 4)
        const dist = Math.max(la >= 0 ? A.readFloatLE(d + 0x70 + i * 4) : 0, B.readFloatLE(e + 0x70 + i * 4))
        root.writeFloatLE(dist, d + 0x70 + i * 4)
        root.writeUInt32LE((A.readUInt32LE(d + 0x80 + i * 4) | B.readUInt32LE(e + 0x80 + i * 4)) >>> 0, d + 0x80 + i * 4)
    })
    if (A.readUInt32LE(d + 0xa0)) root.writeUInt32LE(root.readUInt32LE(d + 0x50), d + 0xa0)
    root.writeUInt32LE(0, d + 0xa4)
    root.writeUInt16LE(0, d + 0x9a) // the models block size, stale now; see the shader group's

    // box and sphere around both
    const v = (buf, o) => [0, 4, 8].map(k => buf.readFloatLE(o + k))
    const min = v(A, d + 0x30).map((x, k) => Math.min(x, v(B, e + 0x30)[k]))
    const max = v(A, d + 0x40).map((x, k) => Math.max(x, v(B, e + 0x40)[k]))
    const centre = min.map((x, k) => (x + max[k]) / 2)
    const reach = (buf, o) => Math.hypot(...v(buf, o + 0x20).map((x, k) => x - centre[k])) + buf.readFloatLE(o + 0x2c)
    min.forEach((x, k) => root.writeFloatLE(x, d + 0x30 + k * 4))
    max.forEach((x, k) => root.writeFloatLE(x, d + 0x40 + k * 4))
    centre.forEach((x, k) => root.writeFloatLE(x, d + 0x20 + k * 4))
    root.writeFloatLE(Math.max(reach(A, d), reach(B, e)), d + 0x2c)

    // lights: a list in a .ydr drawable, or in the fragment around a .yft drawable
    const [la, lb] = full ? [d + 0xb0, e + 0xb0] : [0x110, 0x110]
    const n = A.readUInt16LE(la + 8), m = B.readUInt16LE(lb + 8)
    if (m && other && sb && sb.length > 1) notes.push("the second file's lights are not kept") // they hang from its bones
    else if (m) {
        const first = n ? wa.at(la, n * LIGHT) : 0, second = w.at(lb, m * LIGHT)
        setList(root, la, out.add(Buffer.concat([A.subarray(first, first + n * LIGHT), B.subarray(second, second + m * LIGHT)])), n + m)
    }
    if (full) {
        if (B.readUInt32LE(e + 0xc8)) notes.push("the second file's embedded collision is not kept; the first file's is")
    }
    return out
}

function mergeYdr(a, b) {
    const notes = []
    // the copy with collision is the base: its collision is kept as it is
    // unless the first one's moving parts would be lost with its skeleton
    const sa = bones(a, 0)
    const moving = sa && sa.length > 1 && JSON.stringify(sa) !== JSON.stringify(bones(b, 0))
    if (!moving && !a.data.readUInt32LE(0xc8) && b.data.readUInt32LE(0xc8)) [a, b] = [b, a]
    return { file: mergeDrawable(a, b, 0, 0, true, notes).finish(), notes }
}

function mergeYft(a, b) {
    const da = walker(a).at(0x30, 0xa8), db = walker(b).at(0x30, 0xa8)
    if (da < 0 || db < 0) throw bad()
    const notes = []
    const out = mergeDrawable(a, b, da, db, false, notes)
    // the fragment has a sphere of its own, which the game culls by: the drawable's now covers both
    out.root.copy(out.root, 0x20, da + 0x20, da + 0x30)
    // only the drawn models are added: what breaks, moves and collides stays the first file's
    if (b.data.readUInt32LE(0xf0)) notes.push("the second file's physics is not kept")
    // the first file's extra drawables and cloth stay as they are; the second's are not taken over
    if (b.data.readUInt32LE(0x38) || b.data.readUInt32LE(0x60)) notes.push("the second file's extra parts are not kept")
    if (b.data.readUInt32LE(0xf8)) notes.push("the second file's cloth is not kept")
    return { file: out.finish(), notes }
}

// The model's faces as [a, b, c] in its own space, for showing its shape: parts stand on their bones, skinned
// ones as the file holds them. `pick` chooses the drawable of a dictionary by hash; null when it has none of them.
function triangles(buf, type, pick, cap = 4000) {
    const file = open(buf, type), { data } = file, w = walker(file)
    let d = type === 'yft' ? w.at(0x30, 0xa8) : 0
    if (type === 'ydd') {
        const hit = entries(file, 0).find(t => pick.has(t.hash))
        if (!hit) return null
        d = QCT.rsc7.resolve(hit.ptr, file.system)
    }
    if (d < 0 || d + 0xa8 > file.system) throw bad()
    const sk = bones(file, d), stand = sk ? world(sk) : []
    // the most detailed level that fits under the cap, else the coarsest
    const sizes = LODS.map(lod => {
        const l = w.at(d + lod, 0x10)
        if (l < 0) return null
        const list = w.at(l, data.readUInt16LE(l + 8) * 8), parts = []
        let count = 0
        for (let m = 0; m < data.readUInt16LE(l + 8); m++) {
            const model = w.at(list + m * 8, 0x30), n = data.readUInt16LE(model + 0x10), glist = w.at(model + 8, n * 8)
            const binding = data.readUInt32LE(model + 0x28), bone = (binding >>> 8) & 0xff ? null : stand[binding >>> 24]
            for (let i = 0; i < n; i++) {
                const g = w.at(glist + i * 8, 0x98), ib = w.at(g + 0x38, 0x60)
                parts.push({ g, ib, bone })
                if (ib >= 0) count += data.readUInt32LE(ib + 8) / 3
            }
        }
        return { parts, count }
    }).filter(Boolean)
    const level = sizes.find(l => l.count <= cap) || sizes[sizes.length - 1]
    const out = []
    for (const { g, ib, bone } of level ? level.parts : []) {
        const vb = w.at(g + 0x18, 0x80)
        if (vb < 0 || ib < 0) continue
        const stride = data.readUInt16LE(vb + 8), n = data.readUInt32LE(vb + 0x18), v = w.at(vb + 0x10), decl = w.at(vb + 0x30, 0x10)
        const count = data.readUInt32LE(ib + 8), x = w.at(ib + 0x10)
        // positions as three floats at the start of each vertex: anything else is not drawn
        if (v < 0 || x < 0 || stride < 12 || !(data.readUInt32LE(decl) & 1) || (data.readUInt32LE(decl + 8) & 15) !== 6) continue
        if (v + n * stride > data.length || x + count * 2 > data.length) throw bad()
        const at = i => {
            if (i >= n) throw bad()
            let p = [0, 4, 8].map(k => data.readFloatLE(v + i * stride + k))
            if (bone) p = rotate(bone.r, p.map((c, k) => c * bone.s[k])).map((c, k) => c + bone.p[k])
            return p
        }
        for (let i = 0; i + 2 < count && out.length < cap; i += 3) out.push([0, 1, 2].map(k => at(data.readUInt16LE(x + (i + k) * 2))))
    }
    return out
}

const kind = name => (/\.(ydd|ydr|yft)$/i.exec(name) || [])[1]?.toLowerCase()

QCT.drawable = {
    kind,
    triangles,
    // the names, as hashes, of the models a dictionary holds
    hashes: buf => entries(open(buf, 'ydd'), 0).map(t => t.hash),
    // merge(kind, first, second): { file, notes }; throws an Error with .refused for files it will not merge
    merge(type, first, second) {
        const a = open(first, type), b = open(second, type)
        try {
            return type === 'ydd' ? mergeYdd(a, b) : type === 'ydr' ? mergeYdr(a, b) : mergeYft(a, b)
        } catch (err) {
            if (err instanceof RangeError) throw bad() // a read past the end of a damaged file
            throw err
        }
    },
    // The model pointer fields of a file, each followed and bounds-checked: the read-back before a merged file is
    // written. Collision and the rest of a fragment are not walked. A .ydr's list is complete without collision,
    // which the tests use to prove the walker finds every pointer.
    pointers(buf, type) {
        const f = open(buf, type), w = walker(f)
        try {
            if (type === 'ydr') w.drawable(0, true)
            else if (type === 'yft') w.fragment(w.at(0x30, 0xa8))
            else {
                for (const o of [0x08, 0x20, 0x30]) w.at(o)
                entries(f, 0).forEach(e => w.drawable(w.at(e.field, 0xd0)))
            }
        } catch (err) {
            if (err instanceof RangeError) throw bad()
            throw err
        }
        return [...w.fields]
    }
}
})()
