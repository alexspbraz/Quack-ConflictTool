// Fixes that rewrite map files. Off unless enabled in config.lua. Each returns the new file, or throws
// when it cannot be done safely; the caller backs the original up before writing.
(() => {
globalThis.QCT = globalThis.QCT || {}

const crypto = require('crypto')
const UNKNOWN_DRAW = 1000 // metres, for a model whose draw distance no scanned file says
const MARGIN = 100 // metres past the draw distance
const FLOOR = -200 // never higher: detect and maperrors only treat a prop under -150 as removed

function open(buf) {
    const src = QCT.rsc7.parse(buf)
    return { src, tree: QCT.metawrite.read(src.data) }
}

function pack(src, tree) {
    const out = QCT.metawrite.write(tree)
    return QCT.rsc7.pack(src, out.systemFlags, out.data)
}

// an array field of the root struct: { offset, items }
function list(tree, name) {
    const f = QCT.metawrite.field(tree, tree.root.hash, name)
    if (!f) throw new Error(`the file has no ${name}`)
    const ref = tree.root.refs.get(f.offset)
    return { offset: f.offset, ref, items: ref ? ref.items : [] }
}

const get = (tree, node, name) => QCT.metawrite.get(tree, node, name)

// Moves the given props far below the map instead of deleting them: deleting would shift the indices
// that LOD files point at. spots: [{ hash, pos }]. depth: metres down, 0 for just past each prop's own draw
// distance, taken from the prop or else from its definition in `files` (parsed scan files).
function bury(buf, spots, depth = 0, files = []) {
    // two files can define one model: the longest distance is safe whichever the game loads
    const lods = new Map()
    for (const a of files.filter(f => f.ext === 'ytyp' && f.parsed).flatMap(f => f.parsed.archetypes)) {
        lods.set(a.name >>> 0, Math.max(a.lodDist, lods.get(a.name >>> 0) || 0))
    }
    const drop = e => {
        if (depth > 0) return depth
        const draw = [e.get('lodDist'), lods.get(e.get('archetypeName') >>> 0)].find(d => d > 0)
        return (draw || UNKNOWN_DRAW) + MARGIN
    }
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const entities = QCT.meta.parse(data).get('entities') || []
    const mlo = QCT.joaatCase('CMloInstanceDef')
    const done = new Set()
    for (const spot of spots) {
        const hit = entities.find(e => e && e.get('position') && !done.has(e.at) && e.name !== mlo &&
            (e.get('archetypeName') >>> 0) === spot.hash && e.get('position').every((v, i) => Math.abs(v - spot.pos[i]) < 0.02))
        if (!hit) throw new Error('a prop is no longer where the scan found it, scan again')
        // its children hang off its position in the LOD tree
        if (hit.get('numChildren') > 0) continue
        data.writeFloatLE(Math.min(hit.get('position')[2] - drop(hit), FLOOR), hit.where('position') + 8)
        done.add(hit.at)
    }
    if (!done.size) throw new Error('every doubled prop is the far-distance version of others, none can be buried')
    return QCT.rsc7.write(res, data)
}

// Puts one prop somewhere else in its map file, with the orientation `rot` (the quaternion the game reads back)
// when one is given, and grows the file's bounds to reach it.
function moveEntity(buf, spot, to, rot) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const root = QCT.meta.parse(data)
    const hit = (root.get('entities') || []).find(e => e && e.get('position') && (e.get('archetypeName') >>> 0) === spot.hash &&
        e.get('position').every((v, i) => Math.abs(v - spot.pos[i]) < 0.02))
    if (!hit) throw new Error('a prop is no longer where the scan found it, scan again')
    if (hit.get('numChildren') > 0 || hit.get('parentIndex') >= 0) throw new Error('the prop is part of a LOD chain, move it in CodeWalker')
    to.forEach((v, i) => data.writeFloatLE(v, hit.where('position') + i * 4))
    if (rot) {
        // props store the inverse of their rotation, interiors do not
        const sign = hit.name === QCT.joaatCase('CMloInstanceDef') ? 1 : -1
        rot.forEach((v, i) => data.writeFloatLE(i < 3 ? sign * v : v, hit.where('rotation') + i * 4))
    }
    for (const [name, reach] of [['entitiesExtents', 5], ['streamingExtents', Math.max(hit.get('lodDist'), 100)]]) {
        for (const [end, sign, keep] of [['Min', -1, Math.min], ['Max', 1, Math.max]]) {
            const old = root.get(name + end), o = root.where(name + end)
            to.forEach((v, i) => data.writeFloatLE(keep(old[i], v + sign * reach), o + i * 4))
        }
    }
    return QCT.rsc7.write(res, data)
}

// Where an interior stands after a move: shifted by `by`, turned `yaw` degrees about its own origin.
// Its rotation is stored as it is (props store the inverse).
function movedPlace(p, r, by, yaw) {
    const half = yaw * Math.PI / 360, z = Math.sin(half), w = Math.cos(half), [a, b, c, d] = r
    return { p: p.map((v, i) => v + by[i]), r: [w * a - z * b, w * b + z * a, w * c + z * d, w * d - z * c] }
}

// Moves one interior (CMloInstanceDef) of a map and grows the map's bounds to hold it at its new place. What the
// interior contains goes with it; props, occluders and scripts around it do not.
function moveInterior(buf, spot, by, yaw) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const root = QCT.meta.parse(data)
    const mlo = QCT.joaatCase('CMloInstanceDef')
    const hit = (root.get('entities') || []).find(e => e && e.name === mlo && (e.get('archetypeName') >>> 0) === spot.hash &&
        e.get('position').every((v, i) => Math.abs(v - spot.pos[i]) < 0.02))
    if (!hit) throw new Error('the interior is no longer where the scan found it, scan again')
    if (hit.get('numChildren') > 0 || hit.get('parentIndex') >= 0) throw new Error('the interior is part of a LOD chain, move it in CodeWalker')
    const from = hit.get('position'), to = movedPlace(from, hit.get('rotation'), by, yaw)
    to.p.forEach((v, i) => data.writeFloatLE(v, hit.where('position') + i * 4))
    to.r.forEach((v, i) => data.writeFloatLE(v, hit.where('rotation') + i * 4))
    const turn = yaw * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn)
    // the game still finds an interior at its old place while the map's entity bounds reach there
    // shortcut: a map holding anything else keeps its old bounds; bounds worked out from all it holds would fix that
    const lists = [root.get('boxOccluders'), root.get('occludeModels'), root.get('carGenerators'), root.get('timeCycleModifiers'),
        root.get('instancedData')?.get('PropInstanceList'), root.get('instancedData')?.get('GrassInstanceList'),
        root.get('LODLightsSOA')?.get('hash'), root.get('DistantLODLightsSOA')?.get('RGBI')]
    const alone = root.get('entities').filter(Boolean).length === 1 && lists.every(l => !l?.length)
    for (const name of ['entitiesExtents', 'streamingExtents']) {
        const min = root.get(`${name}Min`), max = root.get(`${name}Max`)
        // the old bounds' corners, turned about the interior and shifted: the new bounds hold those, and the old
        // ones unless the interior is all the map has
        const held = !(alone && name === 'entitiesExtents')
        const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(n => {
            const [x, y, z] = [0, 1, 2].map(i => ((n >> i) & 1 ? max : min)[i] - from[i])
            return [x * cos - y * sin, x * sin + y * cos, z].map((v, i) => v + to.p[i])
        })
        for (const [end, keep, old] of [['Min', Math.min, min], ['Max', Math.max, max]]) {
            old.forEach((v, i) => data.writeFloatLE(keep(...(held ? [v] : []), ...corners.map(c => c[i])), root.where(name + end) + i * 4))
        }
    }
    return QCT.rsc7.write(res, data)
}

// Every prop of the map shifted by the same amount, its bounds with it. The LOD links inside the file stay
// right; a LOD version kept in another file does not move.
function moveAll(buf, by) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const root = QCT.meta.parse(data)
    const shift = (from, at) => from.forEach((v, i) => data.writeFloatLE(v + by[i], at + i * 4))
    for (const e of root.get('entities') || []) {
        if (e && e.get('position')) shift(e.get('position'), e.where('position'))
    }
    for (const name of ['entitiesExtentsMin', 'entitiesExtentsMax', 'streamingExtentsMin', 'streamingExtentsMax']) shift(root.get(name), root.where(name))
    return QCT.rsc7.write(res, data)
}

// Box occluders with no size hide nothing, and the others keep their place in the list.
function zeroOccluders(buf, indices) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const boxes = QCT.meta.parse(data).get('boxOccluders') || []
    for (const i of indices) {
        const box = boxes[i]
        if (!box) throw new Error('an occluder is no longer there, scan again')
        for (const name of ['iLength', 'iWidth', 'iHeight']) data.writeInt16LE(0, box.where(name))
    }
    return QCT.rsc7.write(res, data)
}

// An occluder mesh is its corners followed by three one byte indices a triangle. With every index zero the
// triangles have no area and hide nothing, and the file keeps its layout.
function zeroOccluderMeshes(buf, indices) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const meshes = QCT.meta.parse(data).get('occludeModels') || []
    for (const i of indices) {
        const mesh = meshes[i]
        const size = mesh?.get('dataSize'), corners = mesh?.get('numVertsInBytes')
        if (!(size > corners)) throw new Error('an occluder is no longer there, scan again')
        const at = mesh.target('verts', size)
        data.fill(0, at + corners, at + size)
    }
    return QCT.rsc7.write(res, data)
}

// appends the hashes of an array field that the file does not list yet
function addHashes(tree, other, name) {
    const from = QCT.metawrite.field(other, other.root.hash, name)
    const theirs = from && other.root.refs.get(from.offset)
    if (!theirs) return
    const to = QCT.metawrite.field(tree, tree.root.hash, name)
    const mine = tree.root.refs.get(to.offset)
    const have = new Set(mine ? QCT.metawrite.values(mine) : [])
    const all = [...have, ...QCT.metawrite.values(theirs).filter(h => !have.has(h))]
    if (all.length === have.size) return
    const raw = Buffer.alloc(all.length * 4)
    all.forEach((h, i) => raw.writeUInt32LE(h >>> 0, i * 4))
    tree.root.refs.set(to.offset, QCT.metawrite.prims(theirs.type, raw))
}

// true when `other` holds occluders, car generators, lights or grass that the winner lacks
function hasMore(tree, other, merged = []) {
    const at = name => QCT.metawrite.field(other, other.root.hash, name).offset
    const skip = new Set([at('entities'), at('physicsDictionaries'), ...merged])
    const end = at('block') // the last field: export notes, always different
    const prints = ref => ref.items ? ref.items.map(QCT.metawrite.digest) : [ref.node ? QCT.metawrite.digest(ref.node) : ref.raw.toString('base64')]
    return [...other.root.refs].some(([offset, ref]) => {
        if (skip.has(offset) || offset >= end) return false
        const mine = tree.root.refs.get(offset)
        const have = new Set(mine ? prints(mine) : [])
        return prints(ref).some(p => !have.has(p))
    })
}

// The indices of the props in `theirs` that the winner does not have. Props: { a: model, g: guid, p, mlo }.
// Each winner prop answers for one loser prop at most, closest pairs first: the same place, then moved
// (same guid, or close by). `added` (taken from an earlier copy) only counts in the same place.
function missingProps(mine, theirs, added = []) {
    const SAME = 0.25, FAR = 50
    const left = new Set(theirs.keys())
    const pass = (pool, fits) => {
        const byModel = new Map()
        for (const q of pool) {
            if (!byModel.has(q.a)) byModel.set(q.a, [])
            byModel.get(q.a).push(q)
        }
        const pairs = []
        for (const i of left) {
            const p = theirs[i]
            for (const q of byModel.get(p.a) || []) {
                const d = Math.hypot(p.p[0] - q.p[0], p.p[1] - q.p[1], p.p[2] - q.p[2])
                if (fits(p, q, d)) pairs.push({ i, q, d })
            }
        }
        for (const { i, q } of pairs.sort((x, y) => x.d - y.d)) {
            if (left.has(i) && pool.delete(q)) left.delete(i)
        }
    }
    const free = new Set(mine)
    pass(free, (p, q, d) => d < SAME)
    pass(new Set(added), (p, q, d) => d < SAME)
    pass(free, (p, q, d) => p.g && p.g === q.g && d < FAR)
    pass(free, (p, q, d) => d < (p.mlo ? FAR : 3))
    return [...left]
}

// Puts the props that only the losing copies have into the copy that loads.
function mergeYmaps(winnerBuf, loserBufs) {
    const { src, tree } = open(winnerBuf)
    const mine = list(tree, 'entities')
    // empty slots stay: the LOD links of other files count positions in this list
    const items = [...mine.items]
    const parent = get(tree, tree.root, 'parent')
    const mlo = QCT.joaatCase('CMloInstanceDef')
    const read = t => n => ({ a: get(t, n, 'archetypeName') >>> 0, g: get(t, n, 'guid') >>> 0, p: get(t, n, 'position'), mlo: n.hash === mlo })
    const original = items.filter(Boolean).map(read(tree)), earlier = []
    const bounds = {}
    for (const name of ['entitiesExtentsMin', 'entitiesExtentsMax', 'streamingExtentsMin', 'streamingExtentsMax']) bounds[name] = get(tree, tree.root, name)
    let added = 0
    for (const buf of loserBufs) {
        const other = open(buf).tree
        if (get(other, other.root, 'parent') !== parent) throw new Error('the copies belong to different LOD parents, merge them in CodeWalker')
        QCT.metawrite.adoptInfos(tree, other)
        if (hasMore(tree, other)) throw new Error('a copy has occluders, car generators, lights or grass that differ, merge them in CodeWalker')
        const theirs = list(other, 'entities').items.filter(Boolean)
        const props = theirs.map(read(other))
        const taken = []
        for (const i of missingProps(original, props, earlier)) {
            const node = theirs[i]
            // a prop with LOD children or a parent in its own file is tied to positions in the list
            if (get(other, node, 'numChildren') > 0 || get(other, node, 'parentIndex') >= 0) {
                throw new Error('the missing props are part of a LOD chain, merge them in CodeWalker')
            }
            const copy = QCT.metawrite.clone(node)
            const guid = get(tree, copy, 'guid')
            if (guid && items.some(n => n && get(tree, n, 'guid') === guid)) {
                QCT.metawrite.set(tree, copy, 'guid', crypto.randomBytes(4).readUInt32LE(0))
            }
            items.push(copy)
            taken.push(props[i])
            added++
        }
        earlier.push(...taken)
        // the header has to announce what the file now holds, or the game may not load it
        QCT.metawrite.set(tree, tree.root, 'contentFlags', (get(tree, tree.root, 'contentFlags') | get(other, other.root, 'contentFlags')) >>> 0)
        addHashes(tree, other, 'physicsDictionaries')
        for (const name of Object.keys(bounds)) {
            const v = get(other, other.root, name)
            bounds[name] = bounds[name].map((x, i) => (name.endsWith('Min') ? Math.min : Math.max)(x, v[i]))
        }
    }
    if (!added) throw new Error('the copy that loads already has every prop')
    tree.root.refs.set(mine.offset, { kind: 'ptrs', items })
    for (const [name, v] of Object.entries(bounds)) QCT.metawrite.set(tree, tree.root, name, v)
    return pack(src, tree)
}

// The lists inside one of the two LOD light structs, in file order. Read by position: tools name them differently.
function soa(tree, name) {
    const f = QCT.metawrite.field(tree, tree.root.hash, name)
    if (!f) throw new Error(`the file has no ${name}`)
    const size = tree.structs.get(f.key).head.readUInt32LE(24)
    return [...tree.root.refs].filter(([o]) => o >= f.offset && o < f.offset + size).sort((a, b) => a[0] - b[0]).map(([offset, ref]) => {
        const count = tree.root.data.readUInt16LE(offset + 8)
        const items = ref.items || Array.from({ length: count }, (_, i) => ref.raw.subarray(i * ref.raw.length / count, (i + 1) * ref.raw.length / count))
        return { offset, ref, items }
    })
}

const scalar = (tree, soaName, name) => {
    const f = QCT.metawrite.field(tree, tree.root.hash, soaName)
    return f.offset + QCT.metawrite.field(tree, f.key, name).offset
}

// Light i of a LOD lights file takes its place and colour from entry i of its distant lights file
function lightPair(pair) {
    const lod = open(pair.lod), distant = open(pair.distant)
    const a = soa(lod.tree, 'LODLightsSOA'), b = soa(distant.tree, 'DistantLODLightsSOA')
    const n = b[0] ? b[0].items.length : 0
    if (a.length !== 8 || b.length !== 2 || !n || [...a, ...b].some(x => x.items.length !== n)) throw new Error('the LOD light lists do not line up')
    for (const t of [lod.tree, distant.tree]) {
        if (list(t, 'entities').items.length) throw new Error('a LOD light file also holds props, merge them in CodeWalker')
    }
    const lights = Array.from({ length: n }, (_, i) => ({
        i, a: a[4].items[i].readUInt32LE(0), p: [0, 4, 8].map(o => b[0].items[i].data.readFloatLE(o))
    }))
    const street = distant.tree.root.data.readUInt16LE(scalar(distant.tree, 'DistantLODLightsSOA', 'numStreetLights'))
    return { lod, distant, lists: [...a, ...b], lights, street }
}

const EXTENTS = ['entitiesExtentsMin', 'entitiesExtentsMax', 'streamingExtentsMin', 'streamingExtentsMax']

// the header of `tree` has to cover what came from `other`
function widen(tree, other) {
    for (const name of EXTENTS) {
        const v = get(other, other.root, name)
        QCT.metawrite.set(tree, tree.root, name, get(tree, tree.root, name).map((x, i) => (name.endsWith('Min') ? Math.min : Math.max)(x, v[i])))
    }
    QCT.metawrite.set(tree, tree.root, 'contentFlags', (get(tree, tree.root, 'contentFlags') | get(other, other.root, 'contentFlags')) >>> 0)
}

// Adds the lights only the losing copies have. A pair is { lod, distant }: both files change together.
function mergeLodLights(winnerPair, loserPairs) {
    const win = lightPair(winnerPair)
    const category = pair => pair.distant.tree.root.data.readUInt16LE(scalar(pair.distant.tree, 'DistantLODLightsSOA', 'category'))
    const parent = pair => get(pair.lod.tree, pair.lod.tree.root, 'parent')
    const have = [...win.lights], street = [], other = []
    for (const buffers of loserPairs) {
        const lose = lightPair(buffers)
        if (category(lose) !== category(win) || parent(lose) !== parent(win)) throw new Error('the copies are different sets of lights, merge them in CodeWalker')
        for (const half of ['lod', 'distant']) {
            const mine = win[half].tree, theirs = lose[half].tree
            QCT.metawrite.adoptInfos(mine, theirs)
            const merged = soa(theirs, half === 'lod' ? 'LODLightsSOA' : 'DistantLODLightsSOA').map(x => x.offset)
            if (hasMore(mine, theirs, merged)) throw new Error('a copy holds more than lights that differs, merge it in CodeWalker')
            widen(mine, theirs)
        }
        for (const i of missingProps(have, lose.lights)) {
            const light = lose.lights[i]
            const entry = lose.lists.map(x => x.items[i])
            ;(i < lose.street ? street : other).push(entry)
            have.push(light)
        }
    }
    if (!street.length && !other.length) throw new Error('the copy that loads already has every light')
    // street lights come first in both files, and the distant file counts them
    const own = win.lights.map((_, i) => win.lists.map(x => x.items[i]))
    const rows = [...own.slice(0, win.street), ...street, ...own.slice(win.street), ...other]
    if (rows.length > 0xffff) throw new Error('too many lights for one file')
    win.lists.forEach((x, k) => {
        const tree = (k < 8 ? win.lod : win.distant).tree
        const column = rows.map(r => r[k])
        tree.root.refs.set(x.offset, x.ref.items ? { kind: 'structs', items: column } : QCT.metawrite.prims(x.ref.type, Buffer.concat(column)))
    })
    win.distant.tree.root.data.writeUInt16LE(win.street + street.length, scalar(win.distant.tree, 'DistantLODLightsSOA', 'numStreetLights'))
    return { lod: pack(win.lod.src, win.lod.tree), distant: pack(win.distant.src, win.distant.tree) }
}

// Removes definitions the other ytyp provides byte for byte. One that differs, or an interior, stays:
// removing it would change which version the game uses.
function dropArchetypes(buf, keeperBuf, hashes) {
    const { src, tree } = open(buf)
    const keeper = open(keeperBuf).tree
    const same = new Set(list(keeper, 'archetypes').items.map(n => QCT.metawrite.digest(n)))
    const defs = list(tree, 'archetypes')
    const drop = new Set(hashes)
    const mlo = QCT.joaatCase('CMloArchetypeDef')
    const items = defs.items.filter(n => !(drop.has(get(tree, n, 'name') >>> 0) && n.hash !== mlo && same.has(QCT.metawrite.digest(n))))
    if (items.length === defs.items.length) throw new Error('no identical definition to remove: they differ in other fields, both are left as they are')
    tree.root.refs.set(defs.offset, { kind: 'ptrs', items })
    return pack(src, tree)
}

// Points a map file at a renamed model. null when the file never named it. `textures` and `physics` say whether
// the texture dictionary and the collision of that name were renamed too: a reference follows only its file.
function renameRefs(buf, from, to, { textures, physics }) {
    const { src, tree } = open(buf)
    let changed = 0
    const swap = (node, name) => {
        const f = QCT.metawrite.field(tree, node.hash, name)
        if (f && get(tree, node, name) >>> 0 === from) {
            QCT.metawrite.set(tree, node, name, to)
            changed++
        }
    }
    const walk = node => {
        if (!node) return
        swap(node, 'archetypeName')
        for (const ref of node.refs.values()) (ref.items || (ref.node ? [ref.node] : [])).forEach(walk)
    }
    walk(tree.root)
    // definitions only: other structs have a name too, the file's own among them
    const f = QCT.metawrite.field(tree, tree.root.hash, 'archetypes')
    const defs = f && tree.root.refs.get(f.offset)
    const names = ['name', 'assetName', ...(textures ? ['textureDictionary'] : []), ...(physics ? ['physicsDictionary'] : [])]
    for (const node of defs ? defs.items : []) if (node) names.forEach(name => swap(node, name))
    // a ymap lists the collision its props need by name
    const dicts = physics && QCT.metawrite.field(tree, tree.root.hash, 'physicsDictionaries')
    const listed = dicts && tree.root.refs.get(dicts.offset)
    if (listed) {
        const names = QCT.metawrite.values(listed)
        if (names.includes(from)) {
            const raw = Buffer.alloc(names.length * 4)
            names.forEach((h, i) => raw.writeUInt32LE(h === from ? to : h, i * 4))
            tree.root.refs.set(dicts.offset, QCT.metawrite.prims(listed.type, raw))
            changed++
        }
    }
    return changed ? pack(src, tree) : null
}

// a print of each whole definition, in file order: equal prints mean nothing differs
function prints(buf) {
    const { tree } = open(buf)
    return list(tree, 'archetypes').items.filter(Boolean).map(n => QCT.metawrite.digest(n))
}

QCT.experimental = { zeroOccluderMeshes, moveInterior, movedPlace, bury, moveEntity, moveAll, zeroOccluders, mergeYmaps, mergeLodLights, renameRefs, missingProps, dropArchetypes, prints }
})()
