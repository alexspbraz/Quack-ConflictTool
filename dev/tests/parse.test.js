// The parsers against files CodeWalker wrote (dev/make-fixtures.ps1), with known contents.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { QCT } = require('../load')

const file = rel => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'resources', rel))

test('ymap entities', () => {
    const m = QCT.ymap.parse(file('map_a/stream/map_a.ymap'))
    assert.strictEqual(m.entities.length, 3)
    assert.deepStrictEqual(m.entities[0].p, [10, 10, 1])
    assert.strictEqual(m.entities[0].a, QCT.joaat('prop_bench_01a'))
    assert.strictEqual(m.entities[0].g, 1)
    assert.strictEqual(m.entities[0].mlo, false)
    assert.strictEqual(m.entities[2].mlo, true)
})

test('ymap box occluder is stored in quarter metres', () => {
    const [b, long] = QCT.ymap.parse(file('map_b/stream/b_occl.ymap')).boxOccluders
    assert.deepStrictEqual([b.c, b.l, b.w, b.h], [[100, 100, 11], 30, 30, 20])
    // 30 degrees, long side along (cos, sin)
    assert.ok(Math.abs(long.cz - Math.cos(Math.PI / 6)) < 0.001 && Math.abs(long.sz - 0.5) < 0.001)
})

test('ytyp archetypes with bounds', () => {
    const [mlo, crate] = QCT.ytyp.parse(file('map_a/stream/a_types.ytyp')).archetypes
    assert.strictEqual(mlo.name, QCT.joaat('quack_shop_mlo'))
    assert.strictEqual(mlo.mlo, true)
    assert.deepStrictEqual(mlo.bbMax, [6, 6, 4])
    assert.strictEqual(crate.mlo, false)
})

test('ybn bounds', () => {
    const b = QCT.ybn.parse(file('map_a/stream/area.ybn'))
    assert.deepStrictEqual([b.bmin, b.bmax], [[60, 60, 0], [100, 100, 10]])
})

test('the RSC7 header gives the memory the file needs', () => {
    const buf = file('map_a/stream/map_a.ymap')
    const size = QCT.rsc7.sizeFromFlags(buf.readUInt32LE(8)) + QCT.rsc7.sizeFromFlags(buf.readUInt32LE(12))
    assert.strictEqual(size, QCT.rsc7.parse(buf).data.length)
})

test('a file that is not a resource is refused', () => {
    assert.throws(() => QCT.ymap.parse(Buffer.from('not a ymap at all')), /RSC7/)
})
