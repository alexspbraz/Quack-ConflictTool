// What the player is aiming at, worked out from the scanned maps: most scenery has no handle a script can get.
(() => {
globalThis.QCT = globalThis.QCT || {}

// a model no scanned ytyp describes: cast wide here, the client then tests again with the size the game knows
const PLAIN = { bbMin: [-4, -4, -2], bbMax: [4, 4, 6], guessed: true }

// v turned by the quaternion q
function turn([qx, qy, qz, qw], [x, y, z]) {
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x)
    return [x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx]
}

// distance along the ray to where it meets the box, or null
function enter(o, d, min, max) {
    let near = 0, far = Infinity
    for (let i = 0; i < 3; i++) {
        if (!d[i]) {
            if (o[i] < min[i] || o[i] > max[i]) return null
            continue
        }
        const a = (min[i] - o[i]) / d[i], b = (max[i] - o[i]) / d[i]
        near = Math.max(near, Math.min(a, b))
        far = Math.min(far, Math.max(a, b))
    }
    return near <= far ? near : null
}

function sizesOf(files) {
    const sizes = new Map()
    for (const f of files) {
        if (f.ext === 'ytyp' && f.parsed) for (const a of f.parsed.archetypes) sizes.set(a.name >>> 0, a)
    }
    return sizes
}

// one prop of a map file as the editor holds it, t: how far away
function hitOf(f, e, sizes, t) {
    const size = sizes.get(e.a >>> 0) || PLAIN, scale = [e.s[0] || 1, e.s[0] || 1, e.s[1] || 1]
    return {
        guessed: !!size.guessed, scale, resource: f.resource, rel: f.rel, hash: e.a >>> 0, pos: e.p, rot: e.r, tied: !!e.tied, t,
        min: size.bbMin.map((v, i) => v * scale[i]), max: size.bbMax.map((v, i) => v * scale[i]), props: f.parsed.entities.length
    }
}

// the map files the game loads that place props
function maps(files) {
    return files.filter(f => f.ext === 'ymap' && f.parsed && f.parsed.entities.some(e => !e.mlo))
        .map(f => ({ resource: f.resource, rel: f.rel, props: f.parsed.entities.filter(e => !e.mlo).length }))
        .sort((a, b) => a.resource.localeCompare(b.resource) || a.rel.localeCompare(b.rel))
}

// the props of one map whose model name holds `search`; `index` is the place in the file
function mapProps(file, name, search = '', limit = 200) {
    const wanted = String(search).toLowerCase(), list = []
    let total = 0
    file.parsed.entities.forEach((e, index) => {
        if (e.mlo) return
        const model = name(e.a >>> 0)
        if (wanted && !model.toLowerCase().includes(wanted)) return
        if (++total <= limit) list.push({ index, model, hash: e.a >>> 0, pos: e.p, tied: !!e.tied })
    })
    return { list, total }
}

// the prop at that place in the file, checked against the model the menu showed
function propAt(files, file, index, hash) {
    const e = file.parsed.entities[index]
    return e && !e.mlo && (e.a >>> 0) === hash ? hitOf(file, e, sizesOf(files), 0) : null
}

// files: the ymaps and ytyps the game loads. dir has length 1. Nearest first.
function pick(files, origin, dir, reach = 100) {
    const sizes = sizesOf(files), hits = []
    for (const f of files) {
        if (f.ext !== 'ymap' || !f.parsed) continue
        for (const b of f.parsed.boxOccluders || []) {
            if (!b.l && !b.w && !b.h) continue // already switched off
            const shape = QCT.occluderShape(b), back = [0, 0, -shape.rot[2], shape.rot[3]]
            const t = enter(turn(back, origin.map((v, i) => v - b.c[i])), turn(back, dir), shape.min, shape.max)
            if (t !== null && t <= reach) hits.push({ occluder: b.bi, box: QCT.occluders.boxOf(b), resource: f.resource, rel: f.rel, hash: 0, ...shape, t })
        }
        for (const e of f.parsed.entities) {
            // an interior is one huge box around everything in it
            if (e.mlo || Math.hypot(...e.p.map((v, i) => v - origin[i])) > reach + 50) continue
            const size = sizes.get(e.a >>> 0) || PLAIN
            const back = [-e.r[0], -e.r[1], -e.r[2], e.r[3]], scale = [e.s[0] || 1, e.s[0] || 1, e.s[1] || 1]
            const local = v => turn(back, v).map((x, i) => x / scale[i])
            const t = enter(local(origin.map((v, i) => v - e.p[i])), local(dir), size.bbMin, size.bbMax)
            if (t === null || t > reach) continue
            hits.push({
                guessed: !!size.guessed, scale,
                resource: f.resource, rel: f.rel, hash: e.a >>> 0, pos: e.p, rot: e.r, tied: !!e.tied, t,
                min: size.bbMin.map((v, i) => v * scale[i]), max: size.bbMax.map((v, i) => v * scale[i]), props: f.parsed.entities.length
            })
        }
    }
    return hits.sort((a, b) => a.t - b.t).slice(0, 40)
}

// every prop the maps place within reach of a point, nearest first
function around(files, origin, reach = 60) {
    const sizes = sizesOf(files), hits = []
    for (const f of files) {
        if (f.ext !== 'ymap' || !f.parsed) continue
        for (const e of f.parsed.entities) {
            const t = Math.hypot(e.p[0] - origin[0], e.p[1] - origin[1])
            if (e.mlo || t > reach) continue
            hits.push(hitOf(f, e, sizes, t))
        }
    }
    return hits.sort((a, b) => a.t - b.t).slice(0, 300)
}

// the props and occluders one finding is about, in the files the game loads: the copies of one spot follow each other
function conflictProps(files, c, limit = 40) {
    const mine = new Set(c.items.map(i => `${i.resource}\n${i.rel}`))
    const wanted = [...(c.spots || []).flatMap(s => [[s.hash, s.keep], [s.hash, s.pos]]), ...(c.props || []).map(p => [p.a, p.p])]
    const boxes = (c.areas || []).filter(a => a.c === 'yellow')
    const sizes = sizesOf(files), at = (p, q) => p.every((v, i) => Math.abs(v - q[i]) < 0.02), found = []
    for (const f of files) {
        if (f.ext !== 'ymap' || !f.parsed || f.escrowed || !mine.has(`${f.resource}\n${f.rel}`)) continue
        for (const e of f.parsed.entities) {
            const n = e.mlo ? -1 : wanted.findIndex(([hash, pos]) => (e.a >>> 0) === (hash >>> 0) && at(pos, e.p))
            if (n >= 0) found.push([n, hitOf(f, e, sizes, 0)])
        }
        for (const b of f.parsed.boxOccluders || []) {
            const n = b.l || b.w || b.h ? boxes.findIndex(a => at(a.pos, b.c)) : -1
            if (n >= 0) found.push([n, { occluder: b.bi, box: QCT.occluders.boxOf(b), resource: f.resource, rel: f.rel, hash: 0, ...QCT.occluderShape(b), t: 0 }])
        }
    }
    return found.sort((a, b) => a[0] - b[0]).slice(0, limit).map(x => x[1])
}

QCT.conflictProps = conflictProps
// a yellow box at the origin is an occluder mesh's bounds, not a box occluder: nothing there to pick
QCT.hasProps = c => Boolean(c.spots?.length || c.props?.length || (c.areas || []).some(a => a.c === 'yellow' && a.pos.some(Boolean)))
QCT.pick = pick
QCT.maps = maps
QCT.mapProps = mapProps
QCT.propAt = propAt
QCT.around = around
})()
