const test = require('node:test')
const assert = require('node:assert')
const { QCT } = require('../load')

const material = [{ type: 7 }]
const part = (vertices, polygons) => ({ transform: null, vertices, polygons, materials: material })

test('a box face set becomes the twelve triangles of the box', () => {
    const corners = [[0, 0, 0], [2, 4, 0], [2, 0, 6], [0, 4, 6]]
    const tris = QCT.collision.triangles([part(corners, [{ shape: 'box', v: [0, 1, 2, 3], material: 0 }])], null)
    assert.strictEqual(tris.length, 12)
    let area = 0
    for (const [a, b, c, surface] of tris) {
        assert.strictEqual(surface, 7)
        const u = b.map((x, i) => x - a[i]), v = c.map((x, i) => x - a[i])
        area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2
        // every triangle lies on a side of the box
        assert.ok([0, 1, 2].some(i => [a, b, c].every(p => p[i] === a[i]) && (a[i] === 0 || a[i] === [2, 4, 6][i])))
    }
    assert.strictEqual(area, 2 * (2 * 4 + 2 * 6 + 4 * 6))
})

test('an interior is placed where its MLO stands, and only near faces are sent, nearest first', () => {
    const half = Math.SQRT1_2
    const files = [{ ext: 'ymap', parsed: { entities: [{ mlo: true, a: QCT.joaat('room'), p: [100, 0, 0], r: [0, 0, half, half] }] } }]
    const place = QCT.collision.placement(files, 'stream/room.ybn')
    const tri = x => ({ shape: 'triangle', v: [x, x + 1, x + 2], material: 0 })
    const tris = QCT.collision.triangles([part([[1, 0, 0], [2, 0, 0], [2, 1, 0], [500, 0, 0], [501, 0, 0], [501, 1, 0]], [tri(3), tri(0)])], place)
    const found = QCT.collision.near(tris, [100, 0, 0])
    assert.strictEqual(found.total, 1)
    assert.deepStrictEqual(found.faces, [100, 1, 0, 100, 2, 0, 99, 2, 0, 7, 0, 0, 1])
    assert.strictEqual(QCT.collision.near(tris, [100, 0, 0], 1000, 1).faces.length, 13)
    const [probe] = QCT.collision.probes(tris.slice(1), 5)
    assert.deepStrictEqual(probe.n, [0, 0, 1])
})

test('only streamed collision is listed', () => {
    const file = (resource, rel, inStream) => ({ ext: 'ybn', resource, rel, inStream, parsed: { tris: 1 } })
    const listed = QCT.collision.list([file('a', 'stream/x.ybn', true), file('b', 'backup/x.ybn', false)])
    assert.deepStrictEqual(listed.map(f => [f.resource, f.copies]), [['a', 1]])
})

test('a move of an interior is turned into the file\'s own space', () => {
    const half = Math.SQRT1_2
    const to = QCT.collision.toLocal({ p: [100, 0, 0], r: [0, 0, half, half] }, { pivot: [100, 2, 0], by: [0, 3, 0], rot: [0, 0, 0, 1] })
    assert.deepStrictEqual([to.pivot, to.by].map(v => v.map(x => Math.round(x * 100) / 100 + 0)), [[2, 0, 0], [3, 0, 0]])
})

test('of two copies only the faces that differ are left', () => {
    const face = x => [[x, 0, 0], [x + 1, 0, 0], [x, 1, 0], 0, 0, 0, 0]
    const [a, b] = QCT.collision.differing([[face(0), face(5)], [face(0), face(9)]])
    assert.deepStrictEqual([a, b], [[face(5)], [face(9)]])
})
