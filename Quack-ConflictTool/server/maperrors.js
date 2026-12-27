// Errors inside single maps. Pure: no natives, no file access.
// A finding: { type, resource, rel, count, pos, detail: [key, ...args], samples: [{ a, p, r }] }
(() => {
globalThis.QCT = globalThis.QCT || {}

const HIDDEN_Z = -150 // props parked below the map are already "removed"
const WORLD_LIMIT = 10000
const SLACK = 1 // parse rounds lodDist to whole metres
const SAME_SPOT = 0.01
const FAR = 200
const SAMPLES = 200 // what the menu can highlight

const DETAIL = {
    'entities-extents': 'Props outside the entitiesExtents of this ymap (%d). The extents are stale, so props can pop in late.',
    'streaming-extents': 'Props whose LOD distance reaches past the streamingExtents of this ymap (%d). They can pop in or never stream.',
    'bad-value': 'Entries with broken values: not a number, out of the world, broken rotation or scale (%d).',
    'duplicate-entity': 'The same model is placed twice at the same spot in this ymap (%d).',
    'far-collision': 'This collision file is more than 200 m from every ymap of its resource.',
    'mlo-no-collision': 'This resource defines interiors (%d) but has no interior collision.'
}

const cellKey = (x, y) => (x + 20000) * 40000 + y
const finite = list => list.every(Number.isFinite)

// copy of worldBox in detect.js: the box of a model's bounds, scaled, rotated and moved into the world
function worldBox(e, bbMin, bbMax) {
    const [x, y, z, w] = e.r
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
    for (let c = 0; c < 8; c++) {
        const [a, b, d] = [0, 1, 2].map(i => (c >> i & 1 ? bbMax : bbMin)[i] * e.s[i === 2 ? 1 : 0])
        const tx = 2 * (y * d - z * b), ty = 2 * (z * a - x * d), tz = 2 * (x * b - y * a)
        const p = [a + w * tx + y * tz - z * ty, b + w * ty + z * tx - x * tz, d + w * tz + x * ty - y * tx]
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i] + e.p[i])
            max[i] = Math.max(max[i], p[i] + e.p[i])
        }
    }
    return { min, max }
}

const holds = (outer, min, max, slack) => min.every((v, i) => v >= outer.min[i] - slack && max[i] <= outer.max[i] + slack)
const gap = (a, b) => Math.hypot(...[0, 1, 2].map(i => Math.max(0, a.min[i] - b.max[i], b.min[i] - a.max[i])))
const usable = box => box && finite(box.min) && finite(box.max)
const local = f => QCT.ybn.local(f.parsed)

function isBad(e) {
    if (!finite(e.p) || !finite(e.r) || !finite(e.s) || !Number.isFinite(e.ld)) return true
    return Math.abs(e.p[0]) > WORLD_LIMIT || Math.abs(e.p[1]) > WORLD_LIMIT ||
        Math.abs(Math.hypot(...e.r) - 1) > 0.01 || e.s[0] <= 0 || e.s[1] <= 0
}

function checkYmap(f, archetypes, add) {
    const { entities, entitiesExtents, streamingExtents } = f.parsed
    const bad = [], outside = [], unstreamed = [], twice = []
    const grid = new Map()
    // the model's box in the world is only worked out for a prop that looks out of bounds by its position
    const checkExtents = (e, arch, bounded) => {
        let world
        const box = () => bounded ? world || (world = worldBox(e, arch.bbMin, arch.bbMax)) : null
        // either is accepted: CodeWalker takes the model's box when it knows the model, else the position
        if (usable(entitiesExtents) && !holds(entitiesExtents, e.p, e.p, SLACK) &&
            !(box() && holds(entitiesExtents, box().min, box().max, SLACK))) outside.push(e)
        const lod = e.ld > 0 ? e.ld : arch ? arch.lodDist : 0
        if (lod > 0 && usable(streamingExtents) &&
            !holds(streamingExtents, e.p.map(v => v - lod), e.p.map(v => v + lod), SLACK) &&
            !(box() && holds(streamingExtents, box().min.map(v => v - lod), box().max.map(v => v + lod), SLACK))) unstreamed.push(e)
    }
    // NaN extents never stream
    if ([entitiesExtents, streamingExtents].some(b => b && !usable(b))) bad.push({})
    for (const e of entities) {
        if (isBad(e)) { bad.push(e); continue }
        if (e.p[2] <= HIDDEN_Z) continue

        const arch = archetypes.get(e.a)
        // many MLO archetypes carry all-zero bounds
        const bounded = !!(arch && arch.bbMin && arch.bbMax && arch.bbMin.some((v, i) => v !== arch.bbMax[i]))
        // shortcut: a LOD model (vanilla hei_ch1_01: 77 m) or an interior (bounds come from its rooms) can sit
        // far from its pivot, so without bounds nothing is said; read those bounds if it matters. ll 5 is orphan HD
        if (bounded || !(e.mlo || (e.ll > 0 && e.ll !== 5))) checkExtents(e, arch, bounded)

        // crossed copies of one model are on purpose, so rotation and scale have to match too
        const same = o => o.p.every((v, i) => Math.abs(v - e.p[i]) <= SAME_SPOT) &&
            Math.abs(o.r.reduce((s, v, i) => s + v * e.r[i], 0)) > 0.9999 &&
            o.s.every((v, i) => Math.abs(v - e.s[i]) <= SAME_SPOT)
        let cells = grid.get(e.a)
        if (!cells) grid.set(e.a, cells = new Map())
        // two copies can round into neighbouring cells, only those within reach are looked in
        let found = false
        for (let x = Math.round(e.p[0] - SAME_SPOT); !found && x <= Math.round(e.p[0] + SAME_SPOT); x++) {
            for (let y = Math.round(e.p[1] - SAME_SPOT); !found && y <= Math.round(e.p[1] + SAME_SPOT); y++) {
                found = !!cells.get(cellKey(x, y))?.some(same)
            }
        }
        if (found) { twice.push(e); continue }
        const k = cellKey(Math.round(e.p[0]), Math.round(e.p[1]))
        const list = cells.get(k)
        if (list) list.push(e)
        else cells.set(k, [e])
    }
    add('bad-value', f, bad)
    add('entities-extents', f, outside)
    add('streaming-extents', f, unstreamed)
    add('duplicate-entity', f, twice)
}

function checkCollision(own, add) {
    const bounds = own.filter(f => f.ext === 'ybn' && f.parsed && f.parsed.bmin)
    for (const f of bounds) {
        if (!finite(f.parsed.bmin) || !finite(f.parsed.bmax)) add('bad-value', f, [{}])
    }

    const ymaps = own.filter(f => f.ext === 'ymap' && f.parsed)
    const extents = ymaps.map(f => f.parsed.entitiesExtents || f.parsed.streamingExtents).filter(usable)
    const props = ymaps.flatMap(f => f.parsed.entities).filter(e => finite(e.p))
    if (extents.length || props.length) {
        for (const f of bounds) {
            const box = { min: f.parsed.bmin, max: f.parsed.bmax }
            // a replaced game file stands where the game's own maps are
            if (f.replacesGame || !usable(box) || local(f) || extents.some(b => gap(box, b) <= FAR)) continue
            // stale extents must not make good collision look lost. Props only now: there can be many
            if (props.some(e => gap(box, { min: e.p, max: e.p }) <= FAR)) continue
            add('far-collision', f, [{ p: box.min.map((v, i) => Math.round((v + box.max[i]) / 2)) }])
        }
    }

    // an encrypted or unreadable .ybn means unknown, not missing
    if (own.some(f => f.escrowed || (f.ext === 'ybn' && !f.parsed))) return
    if (bounds.some(local)) return
    for (const f of own) {
        if (f.ext !== 'ytyp' || !f.parsed || f.replacesGame) continue
        const mlos = f.parsed.archetypes.filter(a => a.mlo)
        if (mlos.length) add('mlo-no-collision', f, mlos.map(a => ({ a: a.name })))
    }
}

QCT.mapErrors = function (files) {
    // what is outside a stream folder never loads
    const live = files.filter(f => f.inStream !== false)
    const archetypes = new Map()
    const resources = new Map()
    for (const f of live) {
        if (!resources.has(f.resource)) resources.set(f.resource, [])
        resources.get(f.resource).push(f)
        if (f.ext === 'ytyp' && f.parsed) for (const a of f.parsed.archetypes) archetypes.set(a.name, a)
    }

    const out = []
    const add = (type, f, hits) => {
        if (!hits.length) return
        out.push({
            type, resource: f.resource, rel: f.rel, count: hits.length, pos: hits.map(e => e.p).find(p => p && finite(p)) || null,
            detail: [DETAIL[type], hits.length],
            samples: hits.slice(0, SAMPLES).map(e => ({ a: e.a, p: e.p, r: e.r }))
        })
    }
    for (const f of live) if (f.ext === 'ymap' && f.parsed) checkYmap(f, archetypes, add)
    for (const own of resources.values()) checkCollision(own, add)
    return out
}
})()
