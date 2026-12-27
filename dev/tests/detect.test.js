const test = require('node:test')
const assert = require('node:assert')
const path = require('path')
const { QCT, DEFAULTS } = require('../load')
const { scanFolder, parseManifest } = require('../scan-folder')

const fixtures = path.join(__dirname, '..', 'fixtures', 'resources')

const file = (resource, name, extra) => ({
    resource, order: 0, rel: `stream/${name}`, name, ext: name.split('.').pop(), size: 10, sha1: `${resource}/${name}`,
    inStream: true, parsed: null, error: null, ...extra
})
const prop = (x, a = 1) => ({ a, g: 0, p: [x, 0, 0], r: [0, 0, 0, 1], s: [1, 1], ld: -1, mlo: false })
const ymap = entities => ({ entities, boxOccluders: [], occludeModels: [] })
const run = (files, opts, resources = []) => QCT.detect({ files, resources }, { ...DEFAULTS, ...opts })

test('every kind of conflict in the fixtures', async () => {
    const { conflicts, scan } = await scanFolder(fixtures)
    assert.deepStrictEqual(conflicts.map(c => `${c.kind} ${c.title}`).sort(), [
        'archetype a_types.ytyp + b_types.ytyp',
        'collision-overlap area.ybn + area_b.ybn',
        'double-prop map_a.ymap + map_b.ymap',
        'duplicate quack_floor.ybn',
        'duplicate shared.ytd',
        'duplicate shared_city.ymap',
        'manifest map_b: this_is_a_map',
        'mlo-no-collision a_types.ytyp',
        'mlo-no-collision b_types.ytyp',
        'mlo-overlap map_a.ymap + map_b.ymap',
        'occluder b_occl.ymap → map_a.ymap'
    ])
    assert.strictEqual(scan.files.filter(f => f.error).length, 0)
    assert.strictEqual(new Set(conflicts.map(c => c.id)).size, conflicts.length, 'ids are unique')
})

test('the copy that loads is the last resource by name', () => {
    const [c] = run([file('zeta', 'a.ytd'), file('alpha', 'a.ytd')]).conflicts
    assert.deepStrictEqual(c.items.map(i => [i.resource, i.tags[0]]), [['alpha', 'overridden'], ['zeta', 'likely loads']])
    assert.strictEqual(c.sev, 'medium')
    assert.deepStrictEqual(c.fixes, [], 'different files are never removed in one click')
})

test('a copy outside stream never wins and is not a conflict between resources', () => {
    const [c] = run([file('zeta', 'a.ytd', { inStream: false, rel: 'data/a.ytd' }), file('alpha', 'a.ytd')]).conflicts
    assert.strictEqual(c.items.find(i => i.resource === 'alpha').tags[0], 'likely loads')
    assert.strictEqual(c.sev, 'low')
})

test('doubled props are matched by model and distance, across resources only', () => {
    const files = [
        file('a', 'a.ymap', { parsed: ymap([prop(0), prop(10), prop(20)]) }),
        file('b', 'b.ymap', { parsed: ymap([prop(0.3), prop(10, 2), prop(30), prop(40)]) }),
        file('a', 'a2.ymap', { parsed: ymap([prop(20)]) })
    ]
    const found = run(files).conflicts.filter(c => c.kind === 'double-prop')
    assert.strictEqual(found.length, 1)
    assert.strictEqual(found[0].spots.length, 1)
    assert.deepStrictEqual(found[0].spots[0].keep, [0, 0, 0])
    assert.deepStrictEqual(found[0].fixes.map(f => f.type), ['hide'], 'a few doubles do not offer to disable the file')
})

test('props parked below the map are not doubled', () => {
    const low = () => ({ ...prop(0), p: [0, 0, -200] })
    const files = [file('a', 'a.ymap', { parsed: ymap([low()]) }), file('b', 'b.ymap', { parsed: ymap([low()]) })]
    assert.deepStrictEqual(run(files).conflicts, [])
})

test('the list is capped per kind', () => {
    const files = []
    for (let i = 0; i < 5; i++) files.push(file('a', `t${i}.ytd`), file('b', `t${i}.ytd`))
    const out = run(files, { maxPerKind: 2 })
    assert.strictEqual(out.conflicts.length, 2)
    assert.strictEqual(out.hidden.duplicate, 3)
})

test('an escrowed copy is kept and never offered for removal', () => {
    const escrowed = { escrowed: true, sha1: 'same' }
    const [c] = run([file('a', 'x.ytd', escrowed), file('b', 'x.ytd', { sha1: 'same' })]).conflicts
    assert.deepStrictEqual(c.fixes, [{ type: 'dedupe', targets: [{ resource: 'b', rel: 'stream/x.ytd' }] }])
    const [both] = run([file('a', 'x.ytd', escrowed), file('b', 'x.ytd', escrowed)]).conflicts
    assert.deepStrictEqual(both.fixes, [])
})

test('audio occlusion files clash by name, other ymt only when they stream', () => {
    const ymt = (res, name, sha1, rel) => file(res, name, { sha1, ...(rel && { rel, inStream: false }) })
    const found = run([ymt('a', '-12345.ymt', '1'), ymt('b', '-12345.ymt', '2'), ymt('a', 'meta.ymt', '1', 'meta.ymt'), ymt('b', 'meta.ymt', '2', 'meta.ymt')]).conflicts
    assert.deepStrictEqual(found.map(c => c.title), ['-12345.ymt'])
    assert.match(found[0].text[0][0], /audio occlusion/)
})

test('an occluder mesh around another interior is a hint, not an error', () => {
    const milo = { a: 1, g: 1, p: [10, 10, 5], r: [0, 0, 0, 1], s: [1, 1], ld: -1, mlo: true }
    const map = (res, parsed) => file(res, `${res}.ymap`, { sha1: res, parsed: { entities: [], boxOccluders: [], occludeModels: [], ...parsed } })
    const found = run([map('a', { entities: [milo] }), map('b', { occludeModels: [{ bmin: [0, 0, 0], bmax: [20, 20, 20], tris: 12 }] })]).conflicts
    assert.deepStrictEqual(found.filter(c => c.kind === 'occluder').map(c => [c.sev, c.title]), [['low', 'b.ymap → a.ymap']])
    // a mesh gives no box to pick, so the editor is not offered
    assert.ok(!QCT.hasProps(found.find(c => c.kind === 'occluder')))
    assert.ok(QCT.hasProps({ areas: [{ pos: [10, 0, 0], c: 'yellow' }] }))
})

test('timecycle names only clash across resources with different settings', () => {
    const res = (name, ...list) => ({ name, manifest: null, timecycles: list.map(([n, body]) => ({ name: n, body, rel: 'tc.xml' })) })
    const found = run([], {}, [res('a', ['bar', '1'], ['same', 'x']), res('b', ['bar', '2'], ['same', 'x'])]).conflicts
    assert.deepStrictEqual(found.map(c => [c.kind, c.title, c.text[0][1]]), [['timecycle', 'a + b', 'bar']])
})

test('timecycle files are read from the manifest', async () => {
    const fs = require('fs'), os = require('os')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-tc-'))
    fs.writeFileSync(path.join(tmp, 'tc.xml'), '<timecycle_modifier_data>\n<!-- <modifier name="old"></modifier> -->\n<modifier name="Bar" numMods="1" userFlags="0">\n  <light_dir_col_r>1 0</light_dir_col_r>\n</modifier>\n</timecycle_modifier_data>')
    const resources = [{ name: 'a', path: tmp, order: 0, manifest: { dataFiles: [{ type: 'TIMECYCLEMOD_FILE', path: 'tc.xml' }, { type: 'TIMECYCLEMOD_FILE', path: '../outside.xml' }] } }]
    await QCT.scan(resources)
    assert.deepStrictEqual(resources[0].timecycles.map(t => t.name), ['bar'])
    assert.strictEqual(resources[0].timecycles[0].body, '<light_dir_col_r>1 0</light_dir_col_r>')
    resources[0].manifest.dataFiles = [{ type: 'TIMECYCLEMOD_FILE', path: '*.xml' }]
    await QCT.scan(resources)
    assert.deepStrictEqual(resources[0].timecycles.map(t => t.name), ['bar'])
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a copy a manifest asks for is not removed', () => {
    const manifest = paths => ({ thisIsAMap: true, replaceLevelMeta: null, dataFiles: paths.map(path => ({ type: 'DLC_ITYP_REQUEST', path })) })
    const files = [file('a', 'x.ytyp', { sha1: 's', parsed: { archetypes: [] } }), file('b', 'x.ytyp', { sha1: 's', parsed: { archetypes: [] } })]
    const fixes = (a, b) => run(files, {}, [{ name: 'a', manifest: manifest(a) }, { name: 'b', manifest: manifest(b) }])
        .conflicts.find(c => c.kind === 'duplicate').fixes
    assert.deepStrictEqual(fixes(['stream/x.ytyp'], [])[0].targets, [{ resource: 'b', rel: 'stream/x.ytyp' }])
    assert.deepStrictEqual(fixes(['stream/x.ytyp'], ['stream/*.ytyp']), [])
})

test('interiors with empty bounds still overlap, interior collision does not', () => {
    const mlo = x => ({ ...prop(x), mlo: true })
    const zero = { archetypes: [{ name: 1, mlo: true, bbMin: [0, 0, 0], bbMax: [0, 0, 0] }] }
    const local = { bmin: [-9, -9, -3], bmax: [9, 9, 3] }
    const found = run([
        file('a', 'a.ytyp', { parsed: zero }),
        file('a', 'a.ymap', { parsed: ymap([mlo(100)]) }), file('b', 'b.ymap', { parsed: ymap([mlo(103)]) }),
        file('a', 'a.ybn', { parsed: local }), file('b', 'b.ybn', { parsed: local })
    ]).conflicts
    assert.deepStrictEqual(found.map(c => c.kind), ['mlo-overlap'])
})

test('an unregistered ytyp is only flagged for a prop pack', () => {
    const resources = [{ name: 'a', manifest: { thisIsAMap: true, replaceLevelMeta: null, dataFiles: [] } }]
    const ytyp = mlo => file('a', 'x.ytyp', { parsed: { archetypes: [{ name: 1, mlo }] } })
    assert.strictEqual(run([ytyp(false)], {}, resources).conflicts.length, 1)
    assert.ok(!run([ytyp(true)], {}, resources).conflicts.some(c => c.kind === 'manifest'))
    assert.strictEqual(run([ytyp(false), file('a', 'a.ymap', { parsed: ymap([]) })], {}, resources).conflicts.length, 0)
})

test('texture problems are reported for map resources only', () => {
    const big = [{ name: 'wall', width: 4096, height: 4096, format: 'DXT1', levels: 10, bytes: 100, hash: 'x' }]
    const ytd = file('a', 'x.ytd', { parsed: big })
    const found = extra => run([ytd, ...extra]).conflicts.filter(c => c.kind === 'texture').length
    assert.strictEqual(found([]), 0)
    assert.strictEqual(found([file('a', 'a.ymap', { parsed: ymap([]) })]), 1)
})

test('two sets of repeated textures are two findings', () => {
    const t = name => ({ name, width: 256, height: 256, format: 'DXT1', levels: 5, bytes: 2 * 1048576, hash: name })
    const ytd = (rel, names) => file('a', rel, { parsed: names.map(t) })
    const found = run([file('a', 'a.ymap', { parsed: ymap([]) }), ytd('a.ytd', ['x', 'y']), ytd('b.ytd', ['x']), ytd('c.ytd', ['y'])])
        .conflicts.filter(c => c.kind === 'texture' && c.items.length === 2)
    assert.strictEqual(new Set(found.map(c => c.id)).size, 2)
})

test('disabling a whole file is only offered when it holds nothing but doubled props', () => {
    const props = [0, 10, 20, 30, 40].map(x => prop(x))
    const fixes = extra => run([file('a', 'a.ymap', { parsed: ymap(props) }), file('b', 'b.ymap', { parsed: ymap([...props, ...extra]) })])
        .conflicts.find(c => c.kind === 'double-prop').fixes.map(f => f.type)
    assert.deepStrictEqual(fixes([]), ['hide', 'disable'])
    assert.deepStrictEqual(fixes([{ ...prop(99), mlo: true }]), ['hide'])
})

test('an unreadable copy that loads is not replaced by the one it overrides', () => {
    const files = [
        file('a', 'x.ymap', { parsed: ymap([prop(0)]) }), file('z', 'x.ymap', { error: 'encrypted' }),
        file('b', 'y.ymap', { parsed: ymap([prop(0)]) })
    ]
    assert.deepStrictEqual(run(files).conflicts.map(c => c.kind), ['duplicate'])
})

test('oversized is about memory, not the size on disk', () => {
    const big = file('a', 'x.ytd', { size: 100, memory: { virtual: 8192, physical: 32 * 1024 * 1024 } })
    const small = file('a', 'y.ytd', { size: 20 * 1024 * 1024, memory: { virtual: 8192, physical: 8192 } })
    assert.deepStrictEqual(run([big, small]).conflicts.map(c => c.title), ['x.ytd'])
})

test('a rotated occluder covers along its long side only', () => {
    const box = { bi: 0, c: [0, 0, 0], l: 40, w: 4, h: 10, cz: Math.cos(Math.PI / 6), sz: 0.5 }
    const at = (x, y) => run([
        file('a', 'o.ymap', { parsed: { entities: [], boxOccluders: [box], occludeModels: [] } }),
        file('b', 'm.ymap', { parsed: ymap([{ ...prop(x), p: [x, y, 0], mlo: true }]) })
    ]).conflicts.filter(c => c.kind === 'occluder').length
    assert.strictEqual(at(15.6, 9), 1)
    assert.strictEqual(at(9, 15.6), 0)
})

test('manifest globs cover ytyp files', () => {
    const resources = [{ name: 'a', manifest: { thisIsAMap: true, replaceLevelMeta: null, dataFiles: [{ type: 'DLC_ITYP_REQUEST', path: 'stream/**/*.ytyp' }] } }]
    const files = [file('a', 'x.ytyp', { rel: 'stream/sub/x.ytyp', parsed: { archetypes: [{ name: 1 }] } }), file('a', 'y.ytyp', { parsed: { archetypes: [{ name: 2 }] } })]
    assert.deepStrictEqual(run(files, {}, resources).conflicts, [])
})

test('the manifest reader skips comments', () => {
    const m = parseManifest("-- this_is_a_map 'yes'\n--[[\ndata_file 'DLC_ITYP_REQUEST' 'old.ytyp'\n]]\ndata_file('DLC_ITYP_REQUEST')('stream/new.ytyp')")
    assert.strictEqual(m.thisIsAMap, false)
    assert.deepStrictEqual(m.dataFiles, [{ type: 'DLC_ITYP_REQUEST', path: 'stream/new.ytyp' }])
})

test('a finding can be drawn: doubled props in two colours, overlapping maps as two boxes', () => {
    const [doubled] = run([file('a', 'a.ymap', { parsed: ymap([prop(1)]) }), file('b', 'b.ymap', { parsed: ymap([prop(1)]) })])
        .conflicts.filter(c => c.kind === 'double-prop')
    assert.deepStrictEqual(QCT.highlight(doubled).map(s => [s.hash, s.c]), [[1, 'green'], [1, 'red']])
    const ybn = (r, x) => file(r, `${r}.ybn`, { parsed: { bmin: [1000 + x, 1000, 0], bmax: [1100 + x, 1100, 20] } })
    const [over] = run([ybn('a', 0), ybn('b', 10)]).conflicts.filter(c => c.kind === 'collision-overlap')
    assert.deepStrictEqual(QCT.highlight(over).map(s => [s.c, s.min[0]]), [['pink', 1000], ['blue', 1010]])
    assert.deepStrictEqual(QCT.highlight({ props: [{ a: 1, p: [NaN, 0, 0], r: [0, 0, 0, 1] }] }), [])
})

test('occluders of two maps in one spot are reported, a LOD distance difference is named', () => {
    const occ = (r, x) => file(r, `${r}.ymap`, { parsed: { ...ymap([]), boxOccluders: [{ bi: 0, c: [x, 0, 0], l: 10, w: 4, h: 6, cz: 1, sz: 0 }] } })
    const found = (x) => run([occ('a', 0), occ('b', x)]).conflicts.filter(c => c.kind === 'occluder-overlap')
    assert.strictEqual(found(1).length, 1)
    assert.strictEqual(QCT.highlight(found(1)[0]).length, 2)
    assert.strictEqual(found(9).length, 0)
    const copy = (r, ld) => file(r, 'same.ymap', { parsed: ymap([{ ...prop(1), g: 7, ld }]) })
    const [dup] = run([copy('a', 50), copy('b', 300)]).conflicts.filter(c => c.kind === 'duplicate')
    assert.ok(dup.text.some(t => t[0].startsWith('LOD distance differs') && t[2] === 1))
})

test('in-world editor lines fit one text component in every language', () => {
    const fs = require('fs'), path = require('path')
    const root = path.join(__dirname, '..', '..', 'Quack-ConflictTool')
    const used = [...fs.readFileSync(path.join(root, 'client', 'editor.lua'), 'utf8').matchAll(/say\(\s*(?:off > 0 and )?'([^']+)'(?: or '([^']+)')?/g)].flatMap(m => [m[1], m[2]]).filter(Boolean)
    assert.ok(used.length >= 6, used.join('|'))
    const locale = fs.readFileSync(path.join(root, 'locales', 'pt-pt.lua'), 'utf8')
    for (const english of used) {
        const other = locale.split(`['${english}'] = '`)[1]
        assert.ok(other, `not translated: ${english}`)
        for (const text of [english, other.split("',")[0]]) assert.ok(Buffer.byteLength(text) <= 99, text)
    }
})

test('a copy whose LOD links do not fit the parent map is marked stale', () => {
    const parent = file('a', 'area_lod.ymap', { parsed: { ...ymap([{ ...prop(0), nc: 1, pi: -1 }, { ...prop(5), nc: 0, pi: -1 }]), name: 77, parent: 0 } })
    const child = (resource, pi) => file(resource, 'area.ymap', { parsed: { ...ymap([{ ...prop(0), pi, nc: 0 }]), name: 88, parent: 77 } })
    const stale = files => run([parent, ...files]).conflicts.find(c => c.title === 'area.ymap').text.filter(t => t[0].startsWith('Stale LOD data'))
    assert.deepStrictEqual(stale([child('b', 1), child('c', 0)]).map(t => [t[1], t[3]]), [['b', 1]])
    assert.deepStrictEqual(stale([child('b', 9), child('c', 0)]).map(t => [t[1], t[3]]), [['b', 1]], 'past the end of the parent')
    assert.deepStrictEqual(stale([child('b', -1), child('c', 0)]), [], 'no link is not stale')
})

test('three copies of a prop all point at the first one, wherever the cell borders fall', () => {
    // b and c sit in a lower grid cell than a, so c meets b before a
    const map = (res, x) => file(res, `${res}.ymap`, { sha1: res, parsed: ymap([prop(x)]) })
    const spots = run([map('a', 100.05), map('b', 99.95), map('c', 99.9)]).conflicts.flatMap(c => c.spots || [])
    assert.deepStrictEqual(spots.map(s => s.keep[0]), [100.05, 100.05])
})

test('doubled props are found the same on both sides of zero, on cell edges and far out', () => {
    // pairs 0.05 m apart with 0.1 m cells, straddling 0, both edges of the packed cells (±6553.6 m) and beyond
    const xs = [-0.03, 6553.57, -6553.62, 15000.03, -15000.07, 1e7]
    const at = (x, d) => ({ ...prop(x + d, 7), p: [x + d, xs.indexOf(x) * 10 - 20, 5] })
    const files = [file('a', 'a.ymap', { parsed: ymap(xs.map(x => at(x, 0))) }), file('b', 'b.ymap', { parsed: ymap(xs.map(x => at(x, 0.05))) })]
    const [c] = run(files, { doubleDistance: 0.1 }).conflicts.filter(c => c.kind === 'double-prop')
    assert.deepStrictEqual(c.spots.map(s => s.keep[0]), xs)
    // the same model a cell away, but too far, and another model on the same spot are not doubled
    const near = [file('a', 'a.ymap', { parsed: ymap([prop(6553.55, 7)]) }), file('b', 'b.ymap', { parsed: ymap([prop(6553.75, 7), prop(6553.55, 8)]) })]
    assert.ok(!run(near, { doubleDistance: 0.1 }).conflicts.some(c => c.kind === 'double-prop'))
})

test('a big server is checked for doubled props in well under a second', () => {
    // 100k props, half of them a second copy: this took 1.5 s with a text key per cell
    const one = [], two = []
    for (let i = 0; i < 50000; i++) {
        const p = prop((i % 300) * 7 - 1000, 1 + (i % 40))
        p.p = [p.p[0], Math.floor(i / 300) * 7 - 500, 30]
        one.push(p)
        two.push({ ...p, p: [p.p[0] + 0.1, p.p[1], p.p[2]] })
    }
    const files = [file('a', 'a.ymap', { parsed: ymap(one) }), file('b', 'b.ymap', { parsed: ymap(two) })]
    // the in-file checks of mapErrors take their own 300 ms here: timed apart from them (about 150 ms against 900 before).
    // The best of three, as the other test files run beside this one.
    const real = QCT.mapErrors
    QCT.mapErrors = () => []
    let found, ms = Infinity
    try {
        for (let i = 0; i < 3; i++) {
            const started = Date.now()
            found = run(files, {}).conflicts.filter(c => c.kind === 'double-prop')
            ms = Math.min(ms, Date.now() - started)
        }
    } finally { QCT.mapErrors = real }
    assert.strictEqual(found[0].spots.length, 50000)
    assert.ok(ms < 500, `${ms} ms`)
})

test('the parse cache keeps only the file versions of the last scan', async () => {
    const fs = require('fs'), os = require('os')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-cache-'))
    fs.mkdirSync(path.join(tmp, 'stream'))
    const ymapFile = path.join(tmp, 'stream', 'a.ymap'), source = fs.readFileSync(path.join(fixtures, 'map_a', 'stream', 'map_a.ymap'))
    const resources = () => [{ name: 'a', path: tmp, order: 0, manifest: { dataFiles: [] } }]
    fs.writeFileSync(ymapFile, source)
    await QCT.scan(resources())
    const size = QCT.scan.parses.size
    // each editor save makes a new version: the old one must not stay parsed
    for (let i = 1; i <= 3; i++) {
        const moved = QCT.experimental.moveEntity(fs.readFileSync(ymapFile), { hash: QCT.ymap.parse(source).entities[2].a, pos: QCT.ymap.parse(fs.readFileSync(ymapFile)).entities[2].p }, [100 + i, 100, 10])
        fs.writeFileSync(ymapFile, moved)
        await QCT.scan(resources())
        assert.strictEqual(QCT.scan.parses.size, size, `after edit ${i}`)
    }
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a finding whose fix is switched off says which switch', () => {
    const types = (r, name) => file(r, name, { parsed: { archetypes: [{ name: 5, print: 'x' }] } })
    const [c] = run([types('a', 'a.ytyp'), types('b', 'b.ytyp')], { experimental: {} }).conflicts.filter(x => x.kind === 'archetype')
    assert.strictEqual(c.off, 'dedupeArchetypes')
})
