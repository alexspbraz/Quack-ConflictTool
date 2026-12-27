// The collision view: the streamed .ybn files, the faces of one near a point, and test points that tell which
// copy of a file the game loaded.
(() => {
const base = rel => rel.split('/').pop().toLowerCase()
const cm = v => Math.round(v * 100) / 100 + 0

// an interior's collision is built around its own origin: the loading MLO of the same name says where it sits
function placement(files, rel) {
    const hash = QCT.joaat(base(rel).replace(/\.ybn$/, ''))
    for (const f of files) {
        if (f.ext !== 'ymap' || !f.parsed) continue
        const mlo = f.parsed.entities.find(e => e.mlo && (e.a >>> 0) === hash)
        if (mlo) return { p: mlo.p, r: mlo.r }
    }
    return null
}

const turn = ([x, y, z, w], v) => {
    const c = [y * v[2] - z * v[1] + w * v[0], z * v[0] - x * v[2] + w * v[1], x * v[1] - y * v[0] + w * v[2]]
    return [v[0] + 2 * (y * c[2] - z * c[1]), v[1] + 2 * (z * c[0] - x * c[2]), v[2] + 2 * (x * c[1] - y * c[0])]
}

// a move given in the world, as the file of an interior standing at `place` sees it
function toLocal(place, { pivot, by, rot }) {
    const back = [-place.r[0], -place.r[1], -place.r[2], place.r[3]]
    return {
        pivot: turn(back, pivot.map((v, i) => v - place.p[i])),
        by: turn(back, by),
        rot: [...turn(back, rot.slice(0, 3)), rot[3]]
    }
}

const BOX = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]] // by corner of a box face: see corners()
// the eight corners of a box from the four the file keeps (no two of them share an edge)
function boxTriangles(four) {
    const centre = [0, 1, 2].map(i => four.reduce((n, v) => n + v[i], 0) / 4)
    const mirror = v => v.map((x, i) => 2 * centre[i] - x)
    const [a, b, c, d] = four, far = four.map(mirror)
    const quad = (p, q, r, s) => [[p, q, r], [p, r, s]]
    return [
        ...quad(a, far[2], b, far[3]), ...quad(c, far[0], d, far[1]),
        ...quad(a, far[3], c, far[1]), ...quad(b, far[2], d, far[0]),
        ...quad(a, far[1], d, far[2]), ...quad(b, far[3], c, far[0])
    ]
}

// shortcut: a sphere, capsule or cylinder is shown as the box around it; round it when they are edited
function around(ends, r) {
    const lo = [0, 1, 2].map(i => Math.min(...ends.map(v => v[i])) - r), hi = [0, 1, 2].map(i => Math.max(...ends.map(v => v[i])) + r)
    const at = (x, y, z) => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]]
    return boxTriangles([at(0, 0, 0), at(1, 1, 0), at(1, 0, 1), at(0, 1, 1)])
}

// every face as triangles in the world: [a, b, c, surface, flags, part, polygon]. A removed face (a point) is left out.
function triangles(geometry, place) {
    const out = []
    for (const [p, part] of geometry.entries()) {
        const world = part.vertices.map(v => {
            const p = QCT.ybn.place(part, v)
            return place ? turn(place.r, p).map((x, i) => x + place.p[i]) : p
        })
        part.polygons.forEach((face, n) => {
            if (new Set(face.v).size < 2 && !face.radius) return
            const { type = 0, flags = 0 } = part.materials[face.material] || {}, corners = face.v.map(i => world[i])
            const list = face.shape === 'triangle' ? [corners] : face.shape === 'box' ? boxTriangles(corners) : around(corners, face.radius)
            for (const [a, b, c] of list) out.push([a, b, c, type, flags, p, n])
        })
    }
    return out
}

// the faces within reach of a point, nearest first, flat: nine coordinates, surface, flags, part and polygon
function near(tris, origin, reach = 60, cap = 1500) {
    const found = []
    for (const t of tris) {
        const [a, b, c] = t
        // distance to the box around the face, so a large floor is not lost for having its middle far away
        const d = Math.hypot(...[0, 1, 2].map(i => Math.max(Math.min(a[i], b[i], c[i]) - origin[i], 0, origin[i] - Math.max(a[i], b[i], c[i]))))
        if (d <= reach) found.push([d, t])
    }
    found.sort((x, y) => x[0] - y[0])
    return { total: found.length, faces: found.slice(0, cap).flatMap(([, [a, b, c, ...about]]) => [...a.map(cm), ...b.map(cm), ...c.map(cm), ...about]) }
}

// up to `count` faces spread over the file, the largest of each stretch: the middle and the normal of each
function probes(tris, count = 40) {
    const out = [], stretch = Math.max(1, Math.ceil(tris.length / count))
    for (let i = 0; i < tris.length; i += stretch) {
        let best = null, size = 0
        for (const [a, b, c] of tris.slice(i, i + stretch)) {
            const u = b.map((x, n) => x - a[n]), v = c.map((x, n) => x - a[n])
            const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
            const length = Math.hypot(...n)
            if (length > size) [best, size] = [{ p: [0, 1, 2].map(k => cm((a[k] + b[k] + c[k]) / 3)), n: n.map(x => cm(x / length)) }, length]
        }
        if (best) out.push(best)
    }
    return out
}

// of several copies of one file, the faces each has that not every copy has
function differing(lists) {
    const key = t => t.slice(0, 3).flat().map(cm).join()
    const count = new Map()
    for (const list of lists) for (const k of new Set(list.map(key))) count.set(k, (count.get(k) || 0) + 1)
    return lists.map(list => list.filter(t => count.get(key(t)) < lists.length))
}

// only what the game streams: a copy outside stream is never loaded, and editing it changes nothing
const streamed = files => files.filter(f => f.ext === 'ybn' && f.inStream && f.parsed && !f.escrowed)

function list(files) {
    const all = streamed(files)
    const count = new Map()
    for (const f of all) count.set(base(f.rel), (count.get(base(f.rel)) || 0) + 1)
    return all.map(f => ({ resource: f.resource, rel: f.rel, name: base(f.rel), copies: count.get(base(f.rel)), faces: f.parsed.tris }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.resource.localeCompare(b.resource))
}

QCT.turn = turn
QCT.collision = { list, differing, toLocal, streamed, placement, triangles, near, probes }
})()
