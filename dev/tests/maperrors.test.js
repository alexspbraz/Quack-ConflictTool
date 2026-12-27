const test = require('node:test')
const assert = require('node:assert')
const path = require('path')
const { QCT, RES } = require('../load')
require(path.join(RES, 'server', 'maperrors.js'))

const file = (name, parsed, extra) => ({ resource: 'r', rel: `stream/${name}`, name, ext: name.split('.').pop(), inStream: true, parsed, ...extra })
const prop = (p, extra) => ({ a: 1, p, r: [0, 0, 0, 1], s: [1, 1], ld: 50, mlo: false, ...extra })
const box = (min, max) => ({ min, max })
const ymap = (entities, extra) => file('a.ymap', {
    entities, entitiesExtents: box([90, 90, 0], [110, 110, 20]), streamingExtents: box([40, 40, -50], [160, 160, 70]), ...extra
})
const ytyp = a => file('a.ytyp', { archetypes: [{ name: 1, lodDist: 50, bbMin: [-1, -1, 0], bbMax: [1, 1, 1], mlo: false, ...a }] })
const ybn = (min, max, name = 'a.ybn') => file(name, { bmin: min, bmax: max })
const types = files => QCT.mapErrors(files).map(f => `${f.type} ${f.count}`)
const at = [100, 100, 10]

test('a correct ymap has no findings', () => {
    assert.deepStrictEqual(types([ymap([prop(at), prop([91, 100, 10])])]), [])
})

test('stale extents', () => {
    assert.deepStrictEqual(types([ymap([prop([130, 100, 10])])]), ['entities-extents 1', 'streaming-extents 1'])
    assert.deepStrictEqual(types([ymap([prop(at, { ld: 500 })])]), ['streaming-extents 1'])
    // lodDist -1 comes from the model
    assert.deepStrictEqual(types([ymap([prop(at, { ld: -1 })]), ytyp({ lodDist: 500 })]), ['streaming-extents 1'])
    assert.deepStrictEqual(types([ymap([prop(at, { ld: -1 })])]), [])
})

test('a model whose box, not its pivot, is inside the extents is fine', () => {
    const e = prop([100, 100, -10], { ld: 40 })
    assert.deepStrictEqual(types([ymap([e]), ytyp({ bbMin: [-1, -1, 12], bbMax: [1, 1, 14] })]), [])
    assert.deepStrictEqual(types([ymap([e])]), ['entities-extents 1'])
})

test('a LOD model with unknown bounds is not judged by its pivot', () => {
    const lod = prop([30, 100, 10], { ll: 1, ld: 500 })
    assert.deepStrictEqual(types([ymap([lod])]), [])
    assert.deepStrictEqual(types([ymap([lod]), ytyp()]), ['entities-extents 1', 'streaming-extents 1'])
})

test('an interior with unknown bounds is not judged by its pivot', () => {
    assert.deepStrictEqual(types([ymap([prop([113, 100, 10], { mlo: true })])]), [])
})

test('broken values', () => {
    const bad = [
        prop([NaN, 0, 0]), prop([100, Infinity, 0]), prop([10001, 0, 0]), prop(at, { r: [0, 0, 0, 0] }),
        prop(at, { r: [0, 0, 0, 2] }), prop(at, { s: [0, 1] }), prop(at, { s: [1, -1] }), prop(at, { ld: NaN })
    ]
    assert.deepStrictEqual(types([ymap(bad)]), ['bad-value 8'])
    assert.deepStrictEqual(QCT.mapErrors([ymap(bad)])[0].pos, [10001, 0, 0])
    assert.deepStrictEqual(types([ymap([], { streamingExtents: box([NaN, 0, 0], [1, 1, 1]) })]), ['bad-value 1'])
    assert.deepStrictEqual(types([ybn([NaN, 0, 0], [1, 1, 1])]), ['bad-value 1'])
})

test('the same model twice at one spot', () => {
    const turned = prop(at, { r: [0, 0, 0.7071, 0.7071] })
    assert.deepStrictEqual(types([ymap([prop(at), prop(at), turned, prop(at, { a: 2 }), prop([100.1, 100, 10])])]), ['duplicate-entity 1'])
})

test('collision far from its ymaps', () => {
    const maps = ymap([prop(at)])
    assert.deepStrictEqual(types([maps, ybn([1000, 1000, 0], [1010, 1010, 5])]), ['far-collision 1'])
    // a file that replaces one of the game's sits where the game's maps are, not the resource's
    assert.deepStrictEqual(types([maps, { ...ybn([1000, 1000, 0], [1010, 1010, 5]), replacesGame: true }]), [])
    assert.deepStrictEqual(types([maps, ybn([250, 100, 0], [260, 110, 5])]), [])
    assert.deepStrictEqual(types([maps, ybn([-5, -5, 0], [5, 5, 5])]), [], 'local space')
    assert.deepStrictEqual(types([maps, ybn([-9, -9, -14], [10, 12, -3])]), [], 'local space below the origin')
    assert.deepStrictEqual(types([ybn([1000, 1000, 0], [1010, 1010, 5])]), [], 'no ymap to compare with')
})

test('interior without collision', () => {
    const mlo = ytyp({ mlo: true })
    assert.deepStrictEqual(types([mlo]), ['mlo-no-collision 1'])
    // replacing the game's interior types keeps the game's collision
    assert.deepStrictEqual(types([{ ...mlo, replacesGame: true }]), [])
    assert.deepStrictEqual(types([mlo, ybn([1000, 1000, 0], [1010, 1010, 5])]), ['mlo-no-collision 1'])
    assert.deepStrictEqual(types([mlo, ybn([-5, -5, 3], [5, 5, 8])]), [])
    assert.deepStrictEqual(types([mlo, file('b.ybn', null)]), [], 'unreadable collision is unknown')
    assert.deepStrictEqual(types([{ ...mlo, escrowed: true }]), [])
})

test('files outside stream are ignored', () => {
    assert.deepStrictEqual(types([{ ...ymap([prop([NaN, 0, 0])]), inStream: false }]), [])
})

test('a double on a rounding boundary is still found', () => {
    assert.ok(types([ymap([prop([10.499, 5, 1]), prop([10.501, 5, 1])], { entitiesExtents: box([0, 0, 0], [20, 20, 5]), streamingExtents: box([-99, -99, -99], [99, 99, 99]) })])
        .includes('duplicate-entity 1'))
})
