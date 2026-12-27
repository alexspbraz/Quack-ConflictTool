// Finds conflicts in a scan. Pure: no natives, no file access.
// A conflict: { id, kind, sev, title, text: [[key, ...args]], items: [{resource, rel, sha1, tags}], pos, fixes }
// Text is a key plus arguments so the menu can translate it.
(() => {
globalThis.QCT = globalThis.QCT || {}

const SEV_RANK = { high: 0, medium: 1, low: 2 }
const HIDDEN_Z = -150 // props parked below the map are already "removed"
const OVERSIZE = 16 * 1024 * 1024
const MIN_WHOLE = 5 // fewer doubled props than this say nothing about the whole map

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
// the copy that loads last wins: outside stream never streams, then resource name, then start order
const loadOrder = list => [...list].sort((a, b) =>
    (a.inStream - b.inStream) || byName(a.resource, b.resource) || (a.order - b.order))
const uniq = list => [...new Set(list)]
// escrowed (paid, encrypted) resources are reported and never changed
const item = (f, tags) => ({ resource: f.resource, rel: f.rel, sha1: f.sha1, escrowed: f.escrowed || undefined, tags: [...(tags || []), ...(f.replacesGame ? ['replaces a game file'] : []), ...(f.escrowed ? ['escrowed'] : [])] })
const disable = (...list) => list.filter(f => !f.escrowed).map(f => ({ type: 'disable', resource: f.resource, rel: f.rel }))

// identical copies: which to remove. Kept: escrowed copies (they cannot be removed) and copies a manifest
// asks for by path (removing one leaves a broken line). One of those is the copy to keep when it streams.
function dedupeFix(sorted, winner, requested) {
    const fixed = f => f.escrowed || requested(f)
    const keep = [...sorted].reverse().find(f => f.inStream && fixed(f)) || winner
    const targets = sorted.filter(f => f !== keep && !fixed(f)).map(f => ({ resource: f.resource, rel: f.rel }))
    return targets.length ? [{ type: 'dedupe', targets }] : []
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const entityKey = e => e.g ? `g${e.g}` : `a${e.a}_${e.p.map(v => Math.round(v * 4)).join('_')}`

function group(list, key) {
    const out = new Map()
    for (const v of list) {
        const k = key(v)
        if (!out.has(k)) out.set(k, [])
        out.get(k).push(v)
    }
    return out
}

// entities placed by `a` that `b` does not have, and ones both have at different spots
function ymapDiff(a, b) {
    const theirs = new Map(b.entities.map(e => [entityKey(e), e]))
    let missing = 0, moved = 0, lod = 0
    for (const e of a.entities) {
        const other = theirs.get(entityKey(e))
        if (!other) missing++
        else if (other.a !== e.a || dist(other.p, e.p) > 0.05) moved++
        else if (e.ld !== undefined && Math.abs(other.ld - e.ld) > 0.5) lod++
    }
    return { missing, moved, lod }
}

// the props only one version of a ymap has, or has elsewhere: green in the copy that loads, red in the others
QCT.ymapSides = (winner, losers, limit = 300) => {
    const only = (a, b, c) => {
        const theirs = new Map(b.entities.map(e => [entityKey(e), e]))
        return a.entities.filter(e => {
            const other = theirs.get(entityKey(e))
            return !e.mlo && (!other || other.a !== e.a || dist(other.p, e.p) > 0.05)
        }).map(e => ({ hash: e.a, pos: e.p, rot: e.r, c }))
    }
    return [
        ...losers.flatMap(l => only(l, winner, 'red')).slice(0, limit),
        ...losers.flatMap(l => only(winner, l, 'green')).slice(0, limit)
    ]
}

function extentsCentre(p) {
    const box = p && (p.entitiesExtents || p.streamingExtents)
    return box ? box.min.map((v, i) => (v + box.max[i]) / 2) : null
}

function filePos(f) {
    if (!f.parsed) return null
    if (f.ext === 'ymap') return (f.parsed.entities[0] && f.parsed.entities[0].p) || extentsCentre(f.parsed)
    if (f.ext === 'ybn') return f.parsed.bmin.map((v, i) => (v + f.parsed.bmax[i]) / 2)
    return null
}

// a child points at its LOD by index in the parent map: an index made for an older parent lands nowhere or on a prop with no children
function staleLod(map, parent) {
    return map.entities.filter(e => e.pi >= 0 && !(parent.entities[e.pi] && parent.entities[e.pi].nc > 0)).length
}

function duplicateFiles(files, add, experimental, requested) {
    const maps = new Map(liveFiles(files).filter(f => f.ext === 'ymap' && f.parsed.name).map(f => [f.parsed.name, f]))
    // a .ymt only matters when it streams; audio occlusion files are named after the interior's hash
    for (const [name, list] of group(files.filter(f => f.ext !== 'ymt' || f.inStream), f => f.name)) {
        if (list.length < 2) continue
        const sorted = loadOrder(list)
        const winner = sorted[sorted.length - 1]
        const streamed = sorted.filter(f => f.inStream)
        const resources = uniq(streamed.map(f => f.resource))
        const identical = uniq(sorted.map(f => f.sha1)).length === 1
        const items = sorted.map(f => item(f, [
            f.error ? 'unreadable' : f === winner ? 'likely loads' : !f.inStream && winner.inStream ? 'outside stream' : f.sha1 === winner.sha1 ? 'identical copy' : 'overridden'
        ]))
        const base = { kind: 'duplicate', title: name, items, pos: filePos(winner), key: name, ext: winner.ext }

        if (resources.length < 2) {
            // a second copy that never reaches the game, or two copies inside one resource
            add({ ...base, sev: streamed.length > 1 ? 'medium' : 'low',
                text: [streamed.length > 1
                    ? ['%s streams several copies of this file (%d). Only one of them can load.', winner.resource, streamed.length]
                    : ['There are spare copies of this file that never load.']],
                fixes: identical ? dedupeFix(sorted, winner, requested) : [] })
            continue
        }

        const text = []
        if (identical) {
            text.push(['The same file is in several resources (%d). One copy is enough.', resources.length])
        } else if (winner.ext === 'ytd') {
            text.push(['Different texture dictionaries share this name. Only one loads, so some models can show wrong or missing textures.'])
        } else if (winner.ext === 'ymt' && /^-?\d+\.ymt$/.test(name)) {
            text.push(['Different audio occlusion files are for the same interior. Only one loads, so sound can come through walls or go muffled.'])
        } else if (winner.ext === 'ybn') {
            text.push(['Different collision files share this name. Only one loads, so one map can have missing or wrong collision.'])
        } else {
            text.push(['Different files share this name. Only one loads and the others are ignored.'])
        }
        if (!identical && winner.ext === 'ymap' && winner.parsed) {
            for (const loser of streamed) {
                if (loser === winner || !loser.parsed || loser.sha1 === winner.sha1) continue
                const d = ymapDiff(loser.parsed, winner.parsed)
                if (d.missing || d.moved) text.push(['Lost from %s. Props missing: %d. Moved or changed: %d.', loser.resource, d.missing, d.moved])
                if (d.lod) text.push(['LOD distance differs from %s on props: %d.', loser.resource, d.lod])
            }
        }
        if (!identical && winner.ext === 'ymap') {
            for (const copy of streamed) {
                const parent = copy.parsed && maps.get(copy.parsed.parent)
                const n = parent ? staleLod(copy.parsed, parent.parsed) : 0
                if (n) text.push(['Stale LOD data: props in %s that point to the wrong LOD in %s: %d.', copy.resource, parent.name, n])
            }
        }
        const sev = identical ? 'low' : ['ybn', 'ymap', 'ytyp'].includes(winner.ext) ? 'high' : 'medium'
        const fixes = identical ? dedupeFix(sorted, winner, requested) : []
        // a copy equal to the one that loads goes with the others: left behind it would differ from the merged file
        // and be offered again
        const twins = streamed.filter(f => f !== winner && f.ext === winner.ext && f.sha1 === winner.sha1 && !f.escrowed && !requested(f))
        const gone = list => [...list, ...twins].map(f => ({ resource: f.resource, rel: f.rel }))
        const merge = !identical && winner.ext === 'ymap' && winner.parsed && !winner.escrowed &&
            streamed.filter(f => f !== winner && f.parsed && !f.escrowed && !requested(f) && f.sha1 !== winner.sha1 && QCT.experimental.missingProps(winner.parsed.entities, f.parsed.entities).length)
        if (experimental.mergeYmaps && merge && merge.length) {
            fixes.push({ type: 'merge', winner: { resource: winner.resource, rel: winner.rel }, losers: gone(merge) })
        }
        const lights = experimental.mergeYmaps && !identical && lightsFix(files, winner, streamed, requested)
        if (lights) fixes.push(lights)
        const models = experimental.mergeModels && !identical && QCT.drawable.kind(winner.name) && !winner.escrowed && !requested(winner) &&
            streamed.filter(f => f !== winner && f.ext === winner.ext && !f.escrowed && !f.error && !requested(f) && f.sha1 !== winner.sha1)
        if (models && models.length) fixes.push({ type: 'models', winner: { resource: winner.resource, rel: winner.rel }, losers: gone(models) })
        const solids = experimental.mergeCollision && !identical && winner.ext === 'ybn' && winner.parsed && !winner.escrowed && !requested(winner) &&
            streamed.filter(f => f !== winner && f.ext === 'ybn' && f.parsed && !f.escrowed && !requested(f) && f.sha1 !== winner.sha1)
        if (solids && solids.length) {
            for (const type of ['ybnBase', 'ybnAll']) {
                fixes.push({ type, winner: { resource: winner.resource, rel: winner.rel }, losers: gone(solids) })
            }
        }
        const rename = experimental.renameModels && !identical && renameFix(files, winner, streamed, requested)
        if (rename) {
            fixes.push(rename)
            text.push(['Renaming gives the other map its own model back. A script that spawns it by the old name keeps getting the one that loads now.'])
        }
        add({ ...base, sev, text, fixes })
    }
}

// Two different models under one name: a copy can take a new name when its resource defines the object itself,
// because only then can every place that uses it be found. Its ytyp and ymap files all have to be readable.
function renameFix(files, winner, streamed, requested) {
    if (!['ydr', 'yft'].includes(winner.ext)) return null
    const base = winner.name.slice(0, -4)
    if (base.endsWith('_hi')) return null
    const hash = QCT.joaat(base) >>> 0
    const can = f => {
        const own = files.filter(o => o.resource === f.resource && (o.ext === 'ytyp' || o.ext === 'ymap'))
        return !f.escrowed && !requested(f) && own.every(o => o.parsed && !o.escrowed) &&
            own.some(o => o.ext === 'ytyp' && o.parsed.archetypes.some(a => a.name >>> 0 === hash))
    }
    const losers = streamed.filter(f => f.resource !== winner.resource && f.sha1 !== winner.sha1 && can(f))
    return losers.length ? { type: 'rename', losers: losers.map(f => ({ resource: f.resource, rel: f.rel })) } : null
}

// LOD lights come as two files per resource: offered only when the same resources hold both, and one wins both
function lightsFix(files, winner, streamed, requested) {
    const usable = f => f && f.inStream && f.parsed && !f.escrowed && !requested(f)
    const isLod = f => usable(f) && f.ext === 'ymap' && f.parsed.lights && f.parsed.lights.lod > 0
    if (!isLod(winner)) return null
    const partner = f => files.find(o => o.resource === f.resource && o.ext === 'ymap' && usable(o) &&
        o.parsed.lights && o.parsed.lights.dist > 0 && QCT.joaat(o.name.slice(0, -5)) >>> 0 === f.parsed.parent >>> 0)
    const distant = partner(winner)
    if (!distant || loadOrder(files.filter(f => f.name === distant.name)).pop() !== distant) return null
    const losers = streamed.filter(f => f !== winner && f.sha1 !== winner.sha1)
    if (!losers.length || !losers.every(f => isLod(f) && partner(f) && partner(f).name === distant.name)) return null
    const ref = f => ({ resource: f.resource, rel: f.rel })
    return { type: 'lights', ...ref(winner), distant: ref(distant), losers: losers.map(f => ({ ...ref(f), distant: ref(partner(f)) })) }
}

// what the game actually loads: one copy per file name
function liveFiles(files) {
    const out = []
    for (const [, list] of group(files.filter(f => f.inStream), f => f.name)) {
        const sorted = loadOrder(list)
        const winner = sorted[sorted.length - 1]
        if (winner.parsed) out.push(winner) // if the copy that loads cannot be read, the others say nothing about the game
    }
    return out
}

// a grid cell as one number when all three fit in 17 bits (±6.5 km at 0.1 m cells, ±32 km at 0.5 m), else as text: a number
// and a text never match in a Map, so no two cells share a key
const CELL_HALF = 2 ** 16, CELL_SPAN = 2 ** 17
const fits = v => v >= -CELL_HALF && v < CELL_HALF
const cellKey = (x, y, z) => fits(x) && fits(y) && fits(z) ? ((x + CELL_HALF) * CELL_SPAN + y + CELL_HALF) * CELL_SPAN + z + CELL_HALF : `${x}_${y}_${z}`

function doublePlacements(live, opts, add, experimental) {
    const cell = Math.max(opts.doubleDistance, 0.1)
    const grid = new Map() // model hash -> cell key -> placed props
    const pairs = new Map()
    const count = new Map()
    const ymaps = live.filter(f => f.ext === 'ymap').sort((a, b) => byName(a.resource, b.resource) || byName(a.name, b.name))
    for (const f of ymaps) {
        const placed = f.parsed.entities.filter(e => !e.mlo && e.p[2] > HIDDEN_Z)
        count.set(f, placed.length)
        const mine = []
        for (const e of placed) {
            const c = e.p.map(v => Math.floor(v / cell))
            const cells = grid.get(e.a)
            let hit = null
            for (let dx = -1; dx <= 1 && !hit && cells; dx++) {
                for (let dy = -1; dy <= 1 && !hit; dy++) {
                    for (let dz = -1; dz <= 1 && !hit; dz++) {
                        for (const o of cells.get(cellKey(c[0] + dx, c[1] + dy, c[2] + dz)) || []) {
                            if (o.file.resource !== f.resource && dist(o.e.p, e.p) <= opts.doubleDistance) { hit = o; break }
                        }
                    }
                }
            }
            if (hit) {
                // against the first copy, not another spare one: only that one stays in place
                hit = hit.first || hit
                const k = `${hit.file.resource}/${hit.file.name}|${f.resource}/${f.name}`
                if (!pairs.has(k)) pairs.set(k, { a: hit.file, b: f, spots: [] })
                pairs.get(k).spots.push({ hash: e.a, pos: e.p, rot: e.r, keep: hit.e.p, keepRot: hit.e.r })
            }
            mine.push([cellKey(c[0], c[1], c[2]), { e, file: f, first: hit }])
        }
        for (const [k, v] of mine) {
            if (!grid.has(v.e.a)) grid.set(v.e.a, new Map())
            const cells = grid.get(v.e.a)
            if (!cells.has(k)) cells.set(k, [])
            cells.get(k).push(v)
        }
    }
    for (const [k, p] of pairs) {
        // only offered when the second file is nothing but those props: an interior or occluder in it would go too
        const whole = p.spots.length >= MIN_WHOLE && p.spots.length >= count.get(p.b) * 0.9 &&
            !p.b.parsed.entities.some(e => e.mlo) && !(p.b.parsed.boxOccluders || []).length
        const fixes = [{ type: 'hide' }]
        if (whole) fixes.push(...disable(p.b))
        if (experimental.buryProps && !p.b.escrowed) fixes.push({ type: 'bury', resource: p.b.resource, rel: p.b.rel })
        add({
            kind: 'double-prop', key: k, sev: whole ? 'medium' : 'low', title: `${p.a.name} + ${p.b.name}`,
            text: [whole
                ? ['Almost every prop in %s is already placed by %s. It is probably the same map installed twice.', p.b.name, p.a.resource]
                : ['Props placed twice, one on top of the other: %d.', p.spots.length]],
            items: [item(p.a, ['keeps']), item(p.b, ['second copy'])],
            pos: p.spots[0].pos, spots: p.spots, fixes
        })
    }
}

function rotate(q, v) {
    const [x, y, z, w] = q
    const [a, b, c] = v
    const tx = 2 * (y * c - z * b), ty = 2 * (z * a - x * c), tz = 2 * (x * b - y * a)
    return [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, c + w * tz + x * ty - y * tx]
}

function worldBox(pos, quat, bbMin, bbMax) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    for (let c = 0; c < 8; c++) {
        const p = rotate(quat, [c & 1 ? bbMax[0] : bbMin[0], c & 2 ? bbMax[1] : bbMin[1], c & 4 ? bbMax[2] : bbMin[2]])
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i] + pos[i])
            max[i] = Math.max(max[i], p[i] + pos[i])
        }
    }
    return { min, max }
}

const volume = b => Math.max(0, b.max[0] - b.min[0]) * Math.max(0, b.max[1] - b.min[1]) * Math.max(0, b.max[2] - b.min[2])
// share of the smaller box that the two have in common
function overlap(a, b) {
    const both = volume({ min: a.min.map((v, i) => Math.max(v, b.min[i])), max: a.max.map((v, i) => Math.min(v, b.max[i])) })
    const small = Math.min(volume(a), volume(b))
    return small > 0 ? both / small : 0
}

// sort on x once, then only compare boxes that can still touch
function overlappingPairs(list, box, fn) {
    const sorted = [...list].sort((a, b) => box(a).min[0] - box(b).min[0])
    for (let i = 0; i < sorted.length; i++) {
        for (let j = i + 1; j < sorted.length && box(sorted[j]).min[0] <= box(sorted[i]).max[0]; j++) fn(sorted[i], sorted[j])
    }
}

function mloInstances(live, opts) {
    const bounds = new Map()
    for (const f of live) {
        if (f.ext !== 'ytyp') continue
        for (const a of f.parsed.archetypes) if (a.mlo && a.bbMin && a.bbMax) bounds.set(a.name, a)
    }
    const half = opts.mloDistance / 2
    const out = []
    for (const f of live) {
        if (f.ext !== 'ymap') continue
        for (const e of f.parsed.entities) {
            if (!e.mlo || e.p[2] <= HIDDEN_Z) continue
            // many MLO archetypes carry all-zero bounds: then the extents of a ymap that only places
            // that interior, then an assumed size
            const a = bounds.get(e.a)
            const own = f.parsed.entities.length === 1 && f.parsed.entitiesExtents
            const box = a && volume({ min: a.bbMin, max: a.bbMax }) > 0 ? worldBox(e.p, e.r, a.bbMin, a.bbMax)
                : own && volume(own) > 0 ? own
                : { min: e.p.map(v => v - half), max: e.p.map(v => v + half) }
            out.push({ file: f, e, box })
        }
    }
    return out
}

// shapes the menu can draw in the world: a box in its own space, moved and turned into place
const area = (box, c) => ({ pos: [0, 0, 0], rot: [0, 0, 0, 1], min: box.min, max: box.max, c })
const boundsOf = (mlos, file) => mlos.filter(m => m.file === file).map(m => area(m.box, 'blue'))
// a box occluder has a centre, a size and a heading
function turned(b) {
    const half = Math.atan2(b.sz, b.cz) / 2
    const size = [b.l / 2, b.w / 2, b.h / 2]
    return { pos: b.c, rot: [0, 0, Math.sin(half), Math.cos(half)], min: size.map(v => -v), max: size, c: 'yellow' }
}

// what to draw for one finding: the copy that stays in green and the extra one in red for doubled props
QCT.liveFiles = liveFiles
QCT.occluderShape = turned

QCT.highlight = function (c) {
    const prop = (hash, pos, rot, colour) => ({ hash, pos, rot, c: colour })
    return [
        ...c.areas || [],
        ...(c.props || []).map(p => prop(p.a, p.p, p.r, 'pink')),
        ...(c.spots || []).flatMap(s => [prop(s.hash, s.keep, s.keepRot, 'green'), prop(s.hash, s.pos, s.rot, 'red')])
    ].filter(s => [s.pos, s.rot].every(v => v && v.every(Number.isFinite))).slice(0, 600)
}

function mloOverlaps(mlos, add, experimental) {
    const seen = new Set()
    overlappingPairs(mlos, m => m.box, (a, b) => {
        if (a.file.resource === b.file.resource) return
        const share = overlap(a.box, b.box)
        if (share < 0.1) return
        const [x, y] = byName(a.file.resource, b.file.resource) < 0 ? [a, b] : [b, a]
        const key = `${x.file.resource}/${x.file.name}|${y.file.resource}/${y.file.name}`
        if (seen.has(key)) return
        seen.add(key)
        add({
            kind: 'mlo-overlap', key, sev: 'high', title: `${x.file.name} + ${y.file.name}`,
            text: [['Two interiors from different resources occupy the same space (%d%% of the smaller one). Expect walls inside rooms and flickering.', Math.round(share * 100)]],
            items: [item(x.file), item(y.file)], pos: x.e.p, areas: [area(x.box, 'pink'), area(y.box, 'blue')],
            fixes: [...disable(x.file, y.file), ...experimental.moveInteriors
                ? [x, y].filter(m => !m.file.escrowed).map(m => ({ type: 'moveInterior', resource: m.file.resource, rel: m.file.rel, hash: m.e.a >>> 0, pos: m.e.p }))
                : []]
        })
    })
}

function collisionOverlaps(live, add) {
    // interior collision is stored around the interior's own origin, not at its place in the world
    const bounds = live.filter(f => f.ext === 'ybn' && f.parsed.bmin && !QCT.ybn.local(f.parsed))
        .map(f => ({ file: f, box: { min: f.parsed.bmin, max: f.parsed.bmax } }))
    overlappingPairs(bounds, b => b.box, (a, b) => {
        if (a.file.resource === b.file.resource) return
        const share = overlap(a.box, b.box)
        if (share < 0.5) return
        const [x, y] = byName(a.file.resource, b.file.resource) < 0 ? [a, b] : [b, a]
        add({
            kind: 'collision-overlap', key: `${x.file.resource}/${x.file.name}|${y.file.resource}/${y.file.name}`, sev: 'low',
            title: `${x.file.name} + ${y.file.name}`,
            text: [['Collision files from two resources cover the same area (%d%%). This is fine if one map is built on the other, and a problem if you can feel invisible walls.', Math.round(share * 100)]],
            items: [item(x.file), item(y.file)], pos: filePos(x.file), areas: [area(x.box, 'pink'), area(y.box, 'blue')], fixes: []
        })
    })
}

// is point inside a box occluder (centre, length, width, height, z rotation)
function inOccluder(box, p) {
    const dx = p[0] - box.c[0], dy = p[1] - box.c[1]
    const x = dx * box.cz + dy * box.sz, y = dy * box.cz - dx * box.sz
    return Math.abs(x) <= box.l / 2 && Math.abs(y) <= box.w / 2 && Math.abs(p[2] - box.c[2]) <= box.h / 2
}

// two maps each bring an occluder for the same spot: together they can hide what one of them means to show
function occluderOverlaps(live, add) {
    const boxes = []
    for (const f of live) {
        if (f.ext !== 'ymap') continue
        for (const b of f.parsed.boxOccluders) {
            const reach = Math.hypot(b.l, b.w) / 2 // any heading fits inside
            const spread = [Math.abs(b.cz * b.l / 2) + Math.abs(b.sz * b.w / 2), Math.abs(b.sz * b.l / 2) + Math.abs(b.cz * b.w / 2), b.h / 2]
                .map(v => Number.isFinite(v) ? v : reach)
            boxes.push({ file: f, b, box: { min: b.c.map((v, i) => v - spread[i]), max: b.c.map((v, i) => v + spread[i]) } })
        }
    }
    const pairs = new Map()
    overlappingPairs(boxes, x => x.box, (a, b) => {
        if (a.file.resource === b.file.resource || overlap(a.box, b.box) < 0.5) return
        const [x, y] = byName(a.file.resource, b.file.resource) < 0 ? [a, b] : [b, a]
        const key = `${x.file.resource}/${x.file.name}|${y.file.resource}/${y.file.name}`
        if (!pairs.has(key)) pairs.set(key, { x, y, shapes: new Set(), count: 0 })
        const pair = pairs.get(key)
        pair.count++
        pair.shapes.add(x.b).add(y.b)
    })
    for (const [key, p] of pairs) {
        add({
            kind: 'occluder-overlap', key, sev: 'low', title: `${p.x.file.name} + ${p.y.file.name}`,
            text: [['Occluders of two maps cover the same space (%d). Walls or objects can vanish there.', p.count]],
            items: [item(p.x.file), item(p.y.file)], pos: p.x.b.c, areas: [...p.shapes].slice(0, 100).map(turned), fixes: []
        })
    }
}

function occluders(live, mlos, add, experimental) {
    const inside = (m, p) => p.every((v, i) => v >= m.bmin[i] && v <= m.bmax[i])
    for (const f of live) {
        if (f.ext !== 'ymap') continue
        const meshes = (f.parsed.occludeModels || []).filter(m => m.bmin && m.bmax && !m.flat)
        if (!f.parsed.boxOccluders.length && !meshes.length) continue
        const hit = new Map()
        for (const m of mlos) {
            if (m.file.resource === f.resource) continue
            const at = m.box.min.map((v, i) => (v + m.box.max[i]) / 2)
            const boxes = f.parsed.boxOccluders.filter(b => inOccluder(b, at)).map(b => b.bi)
            if (!boxes.length) continue
            const h = hit.get(m.file) || { boxes: new Set(), at }
            boxes.forEach(i => h.boxes.add(i))
            hit.set(m.file, h)
        }
        // meshes only give their bounds, which may be much bigger than the shape: reported as low
        const meshHit = new Map()
        for (const m of mlos) {
            if (m.file.resource === f.resource || hit.has(m.file)) continue
            const at = m.box.min.map((v, i) => (v + m.box.max[i]) / 2)
            if (meshes.some(o => inside(o, at))) meshHit.set(m.file, at)
        }
        for (const [other, at] of meshHit) {
            add({
                kind: 'occluder', key: `mesh|${f.resource}/${f.name}|${other.resource}/${other.name}`, sev: 'low',
                title: `${f.name} → ${other.name}`,
                text: [['An occluder mesh from %s reaches around an interior from %s. If walls vanish inside, check it in CodeWalker.', f.resource, other.resource]],
                items: [item(f, ['occluder']), item(other, ['interior'])], pos: at,
                off: !experimental.disableOccluders && !f.escrowed ? 'disableOccluders' : undefined,
                fixes: experimental.disableOccluders && !f.escrowed
                    ? [{ type: 'occluderMesh', resource: f.resource, rel: f.rel, meshes: f.parsed.occludeModels.flatMap((o, i) => o.bmin && o.bmax && !o.flat && inside(o, at) ? [i] : []) }]
                    : [],
                areas: [...boundsOf(mlos, other), ...meshes.filter(o => inside(o, at)).map(o => area({ min: o.bmin, max: o.bmax }, 'yellow'))]
            })
        }
        for (const [other, h] of hit) {
            add({
                kind: 'occluder', key: `${f.resource}/${f.name}|${other.resource}/${other.name}`, sev: 'medium',
                title: `${f.name} → ${other.name}`,
                text: [['An occluder box from %s covers an interior from %s. Parts of the interior or the world can vanish when you look at it.', f.resource, other.resource]],
                items: [item(f, ['occluder']), item(other, ['interior'])], pos: h.at,
                areas: [...boundsOf(mlos, other), ...f.parsed.boxOccluders.filter(b => h.boxes.has(b.bi)).map(turned)],
                off: !experimental.disableOccluders && !f.escrowed ? 'disableOccluders' : undefined,
                fixes: experimental.disableOccluders && !f.escrowed ? [{ type: 'occluder', resource: f.resource, rel: f.rel, boxes: [...h.boxes] }] : []
            })
        }
    }
}

function duplicateArchetypes(live, add, experimental) {
    const seen = new Map()
    const pairs = new Map()
    const same = (x, y) => !x.mlo && !!x.print && JSON.stringify(x) === JSON.stringify(y)
    const ytyps = live.filter(f => f.ext === 'ytyp').sort((a, b) => byName(a.resource, b.resource) || byName(a.name, b.name))
    for (const f of ytyps) {
        for (const a of f.parsed.archetypes) {
            if (!seen.has(a.name)) { seen.set(a.name, { f, a }); continue }
            const { f: first, a: def } = seen.get(a.name)
            if (first.resource === f.resource) continue
            const k = `${first.resource}/${first.name}|${f.resource}/${f.name}`
            if (!pairs.has(k)) pairs.set(k, { a: first, b: f, hashes: [], same: [] })
            pairs.get(k).hashes.push(a.name)
            if (same(a, def)) pairs.get(k).same.push(a.name)
        }
    }
    for (const [k, p] of pairs) {
        add({
            kind: 'archetype', key: k, sev: 'medium', title: `${p.a.name} + ${p.b.name}`,
            text: [['Object definitions present in both files: %d. The game keeps one, so LOD distance or flags can be wrong for the other map.', p.hashes.length]],
            items: [item(p.a), item(p.b)], pos: null, hashes: p.hashes, identical: p.same,
            off: !experimental.dedupeArchetypes && !p.b.escrowed && p.same.length ? 'dedupeArchetypes' : undefined,
            fixes: experimental.dedupeArchetypes && !p.b.escrowed && p.same.length
                ? [{ type: 'archetypes', resource: p.b.resource, rel: p.b.rel, keeper: { resource: p.a.resource, rel: p.a.rel } }] : []
        })
    }
}

// fxmanifest data_file paths may hold globs
function globMatch(pattern, rel) {
    const re = pattern.replace(/^\.?\//, '').split(/(\*\*\/|\*\*|\*)/).map(part =>
        part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*'
            : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('')
    return new RegExp(`^${re}$`, 'i').test(rel)
}

QCT.globMatch = globMatch

function manifests(resources, files, add) {
    const byResource = group(files, f => f.resource)
    const levelMeta = []
    for (const r of resources) {
        const m = r.manifest
        if (!m || r.escrowed) continue
        const own = byResource.get(r.name) || []
        const streamed = own.filter(f => f.inStream)
        if (m.replaceLevelMeta) levelMeta.push(r)

        const mapFiles = streamed.filter(f => f.ext === 'ymap' || f.ext === 'ybn')
        if (mapFiles.length && !m.thisIsAMap) {
            add({ kind: 'manifest', key: `map|${r.name}`, sev: 'medium', title: `${r.name}: this_is_a_map`,
                text: [['This resource streams map files (%d) but does not say this_is_a_map. The map can fail to load properly, mostly after a restart of the resource.', mapFiles.length]],
                items: [], pos: filePos(mapFiles[0]),
                fixes: [{ type: 'manifest', resource: r.name, lines: ["this_is_a_map 'yes'"] }] })
        }

        const requests = m.dataFiles.filter(d => d.type === 'DLC_ITYP_REQUEST').map(d => d.path)
        // working maps often leave this out (their ymaps load the ytyp), so only a prop pack is flagged
        const unregistered = streamed.some(f => f.ext === 'ymap') ? [] : streamed.filter(f => f.ext === 'ytyp' && f.parsed &&
            f.parsed.archetypes.some(a => !a.mlo) && !requests.some(p => globMatch(p, f.rel)))
        if (unregistered.length) {
            add({ kind: 'manifest', key: `ityp|${r.name}`, sev: 'low', title: `${r.name}: DLC_ITYP_REQUEST`,
                text: [['This resource has props but no map, and its ytyp files are not registered with DLC_ITYP_REQUEST (%d). Props spawned by scripts can be invisible.', unregistered.length]],
                items: unregistered.slice(0, 50).map(f => item(f)), pos: null,
                fixes: [{ type: 'manifest', resource: r.name, lines: unregistered.map(f => `data_file 'DLC_ITYP_REQUEST' '${f.rel.replace(/'/g, "\\'")}'`) }] })
        }

        // game files served by name (dlc_name/x.ytyp) live in stream, so compare file names too
        const names = new Set(own.map(f => f.name))
        for (const p of requests) {
            if (p.includes('*') || own.some(f => globMatch(p, f.rel)) || names.has(p.split('/').pop().toLowerCase())) continue
            add({ kind: 'manifest', key: `missing|${r.name}|${p}`, sev: 'low', title: r.name,
                text: [['The manifest asks for %s, which is not in the resource.', p]],
                items: [], pos: null, fixes: [] })
        }
    }
    if (levelMeta.length > 1) {
        add({ kind: 'manifest', key: 'level_meta', sev: 'high', title: 'replace_level_meta',
            text: [['%s all replace the level meta. Only one can win, so the others lose their changes.', levelMeta.map(r => r.name).join(', ')]],
            items: [], pos: null, fixes: [] })
    }
}

// two resources giving one timecycle name different settings: interiors get the wrong lighting
function timecycleNames(resources, add) {
    const all = resources.flatMap(r => (r.timecycles || []).map(t => ({ ...t, resource: r.name })))
    const clashes = new Map()
    for (const [name, list] of group(all, t => t.name)) {
        const owners = uniq(list.map(t => t.resource)).sort(byName)
        if (owners.length < 2 || uniq(list.map(t => t.body)).length < 2) continue
        const key = owners.join('|')
        if (!clashes.has(key)) clashes.set(key, { owners, names: [], files: new Set() })
        clashes.get(key).names.push(name)
        for (const t of list) clashes.get(key).files.add(`${t.resource}\n${t.rel}`)
    }
    for (const [key, c] of clashes) {
        add({ kind: 'timecycle', key, sev: 'medium', title: c.owners.join(' + '),
            text: [['Timecycle names defined differently by both: %s. Only one is used, so an interior can get the wrong lighting. Rename one in its timecycle file and ytyp.', c.names.slice(0, 10).join(', ')]],
            items: [...c.files].map(f => ({ resource: f.split('\n')[0], rel: f.split('\n')[1], tags: [] })), pos: null, fixes: [] })
    }
}

// errors inside single maps, from maperrors.js
function mapErrors(files, add) {
    const byPath = new Map(files.map(f => [`${f.resource}\n${f.rel}`, f]))
    for (const e of QCT.mapErrors(files)) {
        const f = byPath.get(`${e.resource}\n${e.rel}`)
        add({ kind: e.type, key: `${e.resource}/${e.rel}`, sev: e.type === 'duplicate-entity' ? 'low' : 'medium',
            title: f.name, text: [e.detail], items: [item(f)], pos: e.pos, fixes: [],
            props: e.samples.filter(s => s.a !== undefined),
            areas: e.type === 'far-collision' ? [area({ min: f.parsed.bmin, max: f.parsed.bmax }, 'pink')] : [] })
    }
}

function oversized(files, add) {
    for (const f of files) {
        const size = f.memory ? Math.max(f.memory.virtual, f.memory.physical) : 0
        if (!f.inStream || size <= OVERSIZE) continue
        add({ kind: 'oversized', key: `${f.resource}/${f.rel}`, sev: 'low', title: f.name,
            text: [['This file takes %d MB of memory when loaded. Above 16 MB it can cause texture loss and missing objects.', Math.round(size / 1048576)]],
            items: [item(f)], pos: filePos(f), fixes: [] })
    }
}

// texture dictionaries, from textures.js
function textures(files, add) {
    // this is a map tool: vehicle and clothing packs are left alone
    const maps = new Set(files.filter(f => ['ymap', 'ytyp', 'ybn'].includes(f.ext)).map(f => f.resource))
    const read = files.filter(f => f.ext === 'ytd' && f.parsed && f.inStream && maps.has(f.resource))
    const byPath = new Map(read.map(f => [`${f.resource}\n${f.rel}`, f]))
    for (const e of QCT.textureProblems(read.map(f => ({ resource: f.resource, rel: f.rel, textures: f.parsed })))) {
        const f = byPath.get(`${e.resource}\n${e.rel}`)
        // the key names every file: two sets of repeated textures can start with the same one
        add({ kind: 'texture', key: `${f.resource}/${e.rels.join('|')}/${e.type}`, sev: 'low', title: f.name,
            text: [e.detail], items: e.rels.map(rel => item(byPath.get(`${e.resource}\n${rel}`))), pos: null, fixes: [] })
    }
}

// opts: { doubleDistance, mloDistance, maxPerKind, experimental: { buryProps, disableOccluders, mergeYmaps, dedupeArchetypes } }
QCT.detect = function (scan, opts) {
    const found = []
    const add = c => {
        c.id = `${c.kind}|${c.key}`
        delete c.key
        found.push(c)
    }
    const { files, resources } = scan
    const live = liveFiles(files)
    const mlos = mloInstances(live, opts)

    const experimental = opts.experimental || {}
    const manifestOf = new Map(resources.map(r => [r.name, r.manifest]))
    const requested = f => !!manifestOf.get(f.resource) &&
        manifestOf.get(f.resource).dataFiles.some(d => globMatch(d.path, f.rel))
    duplicateFiles(files, add, experimental, requested)
    doublePlacements(live, opts, add, experimental)
    mloOverlaps(mlos, add, experimental)
    collisionOverlaps(live, add)
    occluderOverlaps(live, add)
    occluders(live, mlos, add, experimental)
    duplicateArchetypes(live, add, experimental)
    manifests(resources, files, add)
    timecycleNames(resources, add)
    mapErrors(files, add)
    oversized(files, add)
    textures(files, add)

    found.sort((a, b) => SEV_RANK[a.sev] - SEV_RANK[b.sev] || byName(a.kind, b.kind) || byName(a.title, b.title))
    const kept = [], seen = {}, hidden = {}
    for (const c of found) {
        seen[c.kind] = (seen[c.kind] || 0) + 1
        if (seen[c.kind] <= opts.maxPerKind) kept.push(c)
        else hidden[c.kind] = (hidden[c.kind] || 0) + 1
    }
    return { conflicts: kept, hidden }
}

// '%s' and '%d' take the arguments in order, '%%' is a percent sign
const format = ([key, ...args]) => key.replace(/%([sd%])/g, (m, c) => c === '%' ? '%' : String(args.shift()))

QCT.markdown = function (conflicts, at) {
    const out = [`# Map conflicts, scanned ${at}`, '', `${conflicts.length} found`, '']
    for (const c of conflicts) {
        out.push(`## [${c.sev}] ${c.kind}: ${c.title}`, ...c.text.map(format))
        for (const i of c.items) out.push(`- ${i.resource}/${i.rel}${i.tags.length ? ` (${i.tags.join(', ')})` : ''}`)
        out.push('')
    }
    return out.join('\n')
}

QCT.format = format
QCT.entityKey = entityKey
})()
