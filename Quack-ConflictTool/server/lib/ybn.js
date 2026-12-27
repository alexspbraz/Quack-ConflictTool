// .ybn: static collision. parse() reads the outline: root type, box, parts and polygon count. geometry() reads
// every face. The layout was checked against what CodeWalker reads from the same files.
(() => {
globalThis.QCT = globalThis.QCT || {}

const VERSION = 43
const TYPES = new Set([0, 1, 3, 4, 8, 10, 12, 13, 15])
const GEOMETRY = new Set([4, 8])
const COMPOSITE = 10
const BVH = 8
const SHAPES = ['triangle', 'sphere', 'capsule', 'box', 'cylinder']
// metres from the origin, per axis, that collision in an interior's own space stays within
const LOCAL = 20

const bad = () => new Error('bad bounds file')
const round = v => Math.round(v * 1000) / 1000 + 0

QCT.ybn = {
    parse(buf) {
        const { version, systemFlags, data } = QCT.rsc7.parse(buf)
        if (version !== VERSION) throw new Error(`not a bounds file (version ${version})`)
        const system = QCT.rsc7.sizeFromFlags(systemFlags)
        const at = (off, bytes) => {
            const to = QCT.rsc7.resolve(data.readUInt32LE(off), system)
            if (to < 0 || to + bytes > data.length) throw bad()
            return to
        }
        const vec = off => [0, 4, 8].map(i => round(data.readFloatLE(off + i)))

        // the polygon count of a geometry bound: every shape, not only triangles
        const polygons = bound => GEOMETRY.has(data.readUInt8(bound + 0x10)) ? data.readUInt32LE(bound + 0xd4) : 0

        const type = data.readUInt8(0x10)
        if (!TYPES.has(type)) throw bad()
        let children = 0, tris = polygons(0)
        if (type === COMPOSITE) {
            const count = data.readUInt16LE(0xa0)
            const list = count ? at(0x70, count * 8) : 0
            for (let i = 0; i < count; i++) {
                if (!data.readUInt32LE(list + i * 8)) continue // empty slot
                children++
                tris += polygons(at(list + i * 8, 0x70))
            }
        }
        return { type, bmin: vec(0x30), bmax: vec(0x20), children, tris }
    },

    // Every face of every part. Each part: where its bytes are (so a change can be written in place), its
    // materials, its vertices in the file's own space and its polygons. `transform` places a composite's child:
    // three axes and a translation, null when the file is one bound.
    geometry(buf) {
        const res = QCT.rsc7.parse(buf)
        if (res.version !== VERSION) throw new Error(`not a bounds file (version ${res.version})`)
        const { data } = res, system = QCT.rsc7.sizeFromFlags(res.systemFlags)
        const at = (off, bytes) => {
            const to = QCT.rsc7.resolve(data.readUInt32LE(off), system)
            if (to < 0 || to + bytes > data.length) throw bad()
            return to
        }
        const floats = (off, n) => Array.from({ length: n }, (_, i) => data.readFloatLE(off + i * 4))

        const part = (bound, transform) => {
            const type = data.readUInt8(bound + 0x10)
            if (!GEOMETRY.has(type)) return null
            const count = data.readUInt32LE(bound + 0xd4), vertexCount = data.readUInt32LE(bound + 0xd0)
            const materialCount = data.readUInt8(bound + 0x120)
            const quantum = floats(bound + 0x90, 3), center = floats(bound + 0xa0, 3)
            const vertexAt = vertexCount ? at(bound + 0xb0, vertexCount * 6) : 0
            const polygonAt = count ? at(bound + 0x88, count * 16) : 0
            const materialAt = materialCount ? at(bound + 0xf0, materialCount * 8) : 0
            const indexAt = count ? at(bound + 0x118, count) : 0
            const vertices = Array.from({ length: vertexCount }, (_, v) =>
                [0, 1, 2].map(i => data.readInt16LE(vertexAt + v * 6 + i * 2) * quantum[i] + center[i]))
            const materials = Array.from({ length: materialCount }, (_, m) => {
                const a = data.readUInt32LE(materialAt + m * 8), b = data.readUInt32LE(materialAt + m * 8 + 4)
                return {
                    type: a & 0xff, procedural: a >>> 8 & 0xff, room: a >>> 16 & 0x1f, pedDensity: a >>> 21 & 7,
                    flags: (a >>> 24 | (b & 0xff) << 8) >>> 0, colour: b >>> 8 & 0xff
                }
            })
            const polygons = Array.from({ length: count }, (_, n) => {
                const o = polygonAt + n * 16, shape = SHAPES[data.readUInt8(o) & 7]
                if (!shape) throw bad()
                const index = i => data.readUInt16LE(o + i)
                // the corners each shape is made of
                const v = shape === 'triangle' ? [4, 6, 8].map(i => index(i) & 0x7fff)
                    : shape === 'box' ? [4, 6, 8, 10].map(i => data.readInt16LE(o + i))
                    : shape === 'sphere' ? [index(2)] : [index(2), index(8)]
                if (v.some(i => !(i >= 0 && i < vertexCount))) throw bad()
                const radius = shape === 'triangle' || shape === 'box' ? 0 : data.readFloatLE(o + 4)
                const material = data.readUInt8(indexAt + n)
                if (material >= materialCount) throw bad()
                return { shape, v, radius, material }
            })
            return { bound, type, bvh: type === BVH, center, quantum, transform, vertexAt, polygonAt, materialAt, indexAt, vertices, materials, polygons }
        }

        if (data.readUInt8(0x10) !== COMPOSITE) return [part(0, null)].filter(Boolean)
        const count = data.readUInt16LE(0xa0)
        const list = count ? at(0x70, count * 8) : 0
        const transforms = count && data.readUInt32LE(0x78) ? at(0x78, count * 64) : 0
        const parts = []
        for (let i = 0; i < count; i++) {
            if (!data.readUInt32LE(list + i * 8)) continue
            const m = transforms ? floats(transforms + i * 64, 16) : null
            const one = part(at(list + i * 8, 0x130), m && [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11), m.slice(12, 15)])
            if (one) parts.push({ ...one, child: i })
        }
        return parts
    },

    // a vertex of a part where the file puts it: through its child transform
    place(part, [x, y, z]) {
        const t = part.transform
        return t ? [0, 1, 2].map(i => x * t[0][i] + y * t[1][i] + z * t[2][i] + t[3][i]) : [x, y, z]
    },

    // collision built around its own origin (an interior's), not at its place in the world: it comes within LOCAL
    // metres of 0,0,0. shortcut: world collision that close to the map centre, which is sea, counts as local too
    local: ({ bmin, bmax }) => !!bmin && !!bmax && Math.hypot(...[0, 1, 2].map(i => Math.max(bmin[i], -bmax[i], 0))) <= LOCAL
}
})()
