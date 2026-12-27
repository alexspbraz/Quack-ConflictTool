// Box occluders: the geometry of shrinking one clear of its neighbours or merging a cluster, and writing one
// back. A box is { c: centre, l, w, h, yaw }: l runs along its own x, w along y, h is upright, yaw in radians.
(() => {
globalThis.QCT = globalThis.QCT || {}

const boxOf = b => ({ c: b.c, l: b.l, w: b.w, h: b.h, yaw: Math.atan2(b.sz, b.cz) })
const empty = b => !b.l && !b.w && !b.h

// a world point in the box's own frame, and back
function local(box, p) {
    const dx = p[0] - box.c[0], dy = p[1] - box.c[1], cos = Math.cos(box.yaw), sin = Math.sin(box.yaw)
    return [dx * cos + dy * sin, dy * cos - dx * sin, p[2] - box.c[2]]
}
function world(box, [x, y, z]) {
    const cos = Math.cos(box.yaw), sin = Math.sin(box.yaw)
    return [box.c[0] + x * cos - y * sin, box.c[1] + x * sin + y * cos, box.c[2] + z]
}

// the other box as seen from this one: the upright box around it, in this one's frame
function around(box, other) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < 8; i++) {
        const p = local(box, world(other, [(i & 1 ? 0.5 : -0.5) * other.l, (i & 2 ? 0.5 : -0.5) * other.w, (i & 4 ? 0.5 : -0.5) * other.h]))
        p.forEach((v, a) => { lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v) })
    }
    return { lo, hi }
}

const sides = box => ({ lo: [-box.l / 2, -box.w / 2, -box.h / 2], hi: [box.l / 2, box.w / 2, box.h / 2] })
const meets = (a, b) => [0, 1, 2].every(i => Math.min(a.hi[i], b.hi[i]) - Math.max(a.lo[i], b.lo[i]) > 0.01)
const overlaps = (a, b) => meets(sides(a), around(a, b)) && meets(sides(b), around(b, a))
// the box again, from its sides in its own frame
const fromSides = (box, { lo, hi }) => ({
    c: world(box, lo.map((v, i) => (v + hi[i]) / 2)), l: hi[0] - lo[0], w: hi[1] - lo[1], h: hi[2] - lo[2], yaw: box.yaw
})

// Pulls sides in until the box touches none of the others, each time the side that loses the least.
// The same box when nothing overlaps, null when nothing would be left.
function shrink(box, others) {
    const mine = sides(box)
    let changed = false
    for (const other of others) {
        const theirs = around(box, other)
        if (!meets(mine, theirs)) continue
        const cuts = [0, 1, 2].flatMap(a => [
            { a, end: 'hi', to: theirs.lo[a], lost: (mine.hi[a] - theirs.lo[a]) / (mine.hi[a] - mine.lo[a]) },
            { a, end: 'lo', to: theirs.hi[a], lost: (theirs.hi[a] - mine.lo[a]) / (mine.hi[a] - mine.lo[a]) }
        ]).sort((x, y) => x.lost - y.lost)
        // a box thinner than a quarter metre cannot be stored
        if (cuts[0].lost >= 1 || (mine.hi[cuts[0].a] - mine.lo[cuts[0].a]) * (1 - cuts[0].lost) < 0.25) return null
        mine[cuts[0].end][cuts[0].a] = cuts[0].to
        changed = true
    }
    return changed ? fromSides(box, mine) : box
}

// every box that hangs together with this one through overlaps
function cluster(box, others) {
    const found = [], rest = [...others], queue = [box]
    while (queue.length) {
        const at = queue.pop()
        for (let i = rest.length - 1; i >= 0; i--) {
            if (!overlaps(at, rest[i].box)) continue
            queue.push(rest[i].box)
            found.push(...rest.splice(i, 1))
        }
    }
    return found
}

// one box, in the first one's heading, around all of them
function merge(box, others) {
    const all = sides(box)
    for (const other of others) {
        const { lo, hi } = around(box, other)
        for (let i = 0; i < 3; i++) { all.lo[i] = Math.min(all.lo[i], lo[i]); all.hi[i] = Math.max(all.hi[i], hi[i]) }
    }
    return fromSides(box, all)
}

// stored in quarter metres as int16; the heading is a (cos, sin) pair, in the fields named the other way round
function write(buf, index, box) {
    const res = QCT.rsc7.parse(buf)
    const data = Buffer.from(res.data)
    const root = QCT.meta.parse(data)
    const stored = (root.get('boxOccluders') || [])[index]
    if (!stored) throw new Error('an occluder is no longer there, scan again')
    const put = (name, value) => {
        const v = Math.round(value)
        if (!(v >= -32768 && v <= 32767)) throw new Error('an occluder cannot reach that far')
        data.writeInt16LE(v, stored.where(name))
    }
    ;['iCenterX', 'iCenterY', 'iCenterZ'].forEach((name, i) => put(name, box.c[i] * 4))
    put('iLength', box.l * 4)
    put('iWidth', box.w * 4)
    put('iHeight', box.h * 4)
    put('iSinZ', Math.cos(box.yaw) * 32767)
    put('iCosZ', Math.sin(box.yaw) * 32767)
    const reach = Math.hypot(box.l, box.w, box.h) / 2
    for (const name of ['entitiesExtents', 'streamingExtents']) {
        for (const [end, sign, keep] of [['Min', -1, Math.min], ['Max', 1, Math.max]]) {
            const old = root.get(name + end), at = root.where(name + end)
            box.c.forEach((v, i) => data.writeFloatLE(keep(old[i], v + sign * reach), at + i * 4))
        }
    }
    return QCT.rsc7.write(res, data)
}

QCT.occluders = { boxOf, empty, overlaps, shrink, cluster, merge, write }
})()
