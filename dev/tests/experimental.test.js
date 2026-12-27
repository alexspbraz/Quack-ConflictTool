// Every file an experimental fix writes is read back with this project's parser and, when present, CodeWalker.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT, DEFAULTS } = require('../load')
const { scanFolder } = require('../scan-folder')

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const hasCodeWalker = fs.existsSync(path.join(cw, 'CodeWalker.Core.dll'))
const fixtures = path.join(__dirname, '..', 'fixtures', 'resources')
const file = rel => fs.readFileSync(path.join(fixtures, rel))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-x-'))
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

// what CodeWalker reads from a written file
function codewalker(buf, name) {
    const at = path.join(tmp, name)
    fs.writeFileSync(at, buf)
    return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), at]).toString())[0]
}
const check = (buf, name, fn) => { if (hasCodeWalker) fn(codewalker(buf, name)) }
// the page sizes in the header have to match the data, or the game refuses the file
const sized = buf => assert.strictEqual(QCT.rsc7.sizeFromFlags(buf.readUInt32LE(8)) + QCT.rsc7.sizeFromFlags(buf.readUInt32LE(12)), QCT.rsc7.parse(buf).data.length)

test('bury moves only the named props', () => {
    const before = file('map_b/stream/map_b.ymap')
    const old = QCT.ymap.parse(before)
    const spots = old.entities.filter(e => !e.mlo).map(e => ({ hash: e.a, pos: e.p }))
    const out = QCT.experimental.bury(before, spots, 1000)
    const now = QCT.ymap.parse(out).entities
    assert.deepStrictEqual(now.map(e => e.p[2]), old.entities.map(e => e.mlo ? e.p[2] : e.p[2] - 1000))
    check(out, 'bury.ymap', c => assert.deepStrictEqual(c.entities.map(e => Math.round(e.p[2])).sort((a, b) => a - b), [-999, -999, 10]))
    assert.throws(() => QCT.experimental.bury(out, spots), /no longer/)
})

test('bury goes past the draw distance of each prop, and always under the map', () => {
    const buf = file('map_b/stream/map_b.ymap')
    const props = QCT.ymap.parse(buf).entities.filter(e => !e.mlo)
    const spots = props.map(e => ({ hash: e.a, pos: e.p }))
    const withLod = (lod, depth, files) => {
        const src = QCT.rsc7.parse(buf)
        const data = Buffer.from(src.data)
        for (const e of QCT.meta.parse(data).get('entities')) data.writeFloatLE(lod, e.where('lodDist'))
        const out = QCT.experimental.bury(QCT.rsc7.write(src, data), spots, depth, files)
        return QCT.ymap.parse(out).entities.filter(e => !e.mlo).map(e => e.p[2])
    }
    const down = d => props.map(e => e.p[2] - d)
    const types = [{ ext: 'ytyp', parsed: { archetypes: props.map(e => ({ name: e.a, lodDist: 700 })) } }]
    assert.deepStrictEqual(withLod(500, 0, types), down(600), 'the prop says its own')
    assert.deepStrictEqual(withLod(-1, 0, types), down(800), 'its definition says')
    assert.deepStrictEqual(withLod(-1, 0, []), down(1100), 'nothing says')
    assert.deepStrictEqual(withLod(500, 300), down(300), 'the config says')
    assert.ok(withLod(20, 0).every(z => z <= -200), 'a short draw distance still goes under the map')
})

test('occluders are switched off one by one', () => {
    const out = QCT.experimental.zeroOccluders(file('map_b/stream/b_occl.ymap'), [0])
    assert.deepStrictEqual(QCT.ymap.parse(out).boxOccluders.map(b => b.l), [0, 40])
    check(out, 'occl.ymap', c => assert.deepStrictEqual(c.boxes.map(b => b.size[0]), [0, 40]))
})

test('merge keeps the props of both copies', () => {
    const out = QCT.experimental.mergeYmaps(file('map_b/stream/shared_city.ymap'), [file('map_a/stream/shared_city.ymap')])
    sized(out)
    const guids = QCT.ymap.parse(out).entities.map(e => e.g)
    assert.deepStrictEqual(guids, [10, 3, 11])
    check(out, 'merge.ymap', c => assert.deepStrictEqual(c.entities.map(e => e.g).sort((a, b) => a - b), [3, 10, 11]))
    assert.throws(() => QCT.experimental.mergeYmaps(out, [file('map_a/stream/shared_city.ymap')]), /already has/)
})

// the winner of the fixture, with `change` applied to its tree
function variant(change) {
    const src = QCT.rsc7.parse(file('map_b/stream/shared_city.ymap'))
    const tree = QCT.metawrite.read(src.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'entities')
    change(tree, tree.root.refs.get(f.offset).items)
    const out = QCT.metawrite.write(tree)
    return QCT.rsc7.pack(src, out.systemFlags, out.data)
}

test('merge does not add back a moved prop, a LOD child or content it cannot carry', () => {
    const winner = file('map_b/stream/shared_city.ymap')
    const loser = variant((tree, items) => items.forEach(n => {
        QCT.metawrite.set(tree, n, 'guid', 0)
        const [x, y, z] = QCT.metawrite.get(tree, n, 'position')
        QCT.metawrite.set(tree, n, 'position', [x + 1, y, z])
    }))
    const still = variant((tree, items) => items.forEach(n => QCT.metawrite.set(tree, n, 'guid', 0)))
    assert.throws(() => QCT.experimental.mergeYmaps(still, [loser]), /already has/)
    const child = variant((tree, items) => items.forEach(n => {
        QCT.metawrite.set(tree, n, 'guid', 99)
        QCT.metawrite.set(tree, n, 'parentIndex', 3)
        const [x, y, z] = QCT.metawrite.get(tree, n, 'position')
        QCT.metawrite.set(tree, n, 'position', [x + 200, y, z]) // far away: a new prop, not a moved one
    }))
    assert.throws(() => QCT.experimental.mergeYmaps(winner, [child]), /LOD chain/)
    assert.throws(() => QCT.experimental.mergeYmaps(winner, [file('map_b/stream/b_occl.ymap')]), /occluders/)
})

test('one moved prop does not stand in for two, and a reused guid is still a new prop', () => {
    const winner = file('map_b/stream/shared_city.ymap')
    const first = QCT.ymap.parse(winner).entities[0]
    const [x, y, z] = first.p
    // two copies of the first winner prop, 1 m and 2 m away, sharing its guid
    const loser = variant((tree, items) => {
        const copies = [1, 2].map(d => {
            const n = QCT.metawrite.clone(items[0])
            QCT.metawrite.set(tree, n, 'position', [x + d, y, z])
            return n
        })
        items.splice(0, items.length, ...copies)
    })
    const out = QCT.experimental.mergeYmaps(winner, [loser])
    assert.strictEqual(QCT.ymap.parse(out).entities.length, QCT.ymap.parse(winner).entities.length + 1)
})

test('a scan sees a definition that differs only in a field it does not show', async () => {
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-print-'))
    const src = QCT.rsc7.parse(file('map_a/stream/a_types.ytyp'))
    const tree = QCT.metawrite.read(src.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'archetypes')
    tree.root.refs.get(f.offset).items.forEach(n => QCT.metawrite.set(tree, n, 'flags', 4096))
    const out = QCT.metawrite.write(tree)
    for (const [name, buf] of [['a', file('map_a/stream/a_types.ytyp')], ['b', QCT.rsc7.pack(src, out.systemFlags, out.data)]]) {
        fs.mkdirSync(path.join(tmp2, name, 'stream'), { recursive: true })
        fs.writeFileSync(path.join(tmp2, name, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'")
        fs.writeFileSync(path.join(tmp2, name, 'stream', `${name}.ytyp`), buf)
    }
    const { conflicts } = await scanFolder(tmp2, { ...DEFAULTS, experimental: { dedupeArchetypes: true } })
    assert.deepStrictEqual(conflicts.find(c => c.kind === 'archetype').fixes, [])
    fs.rmSync(tmp2, { recursive: true, force: true })
})

test('a LOD parent is not buried', () => {
    const buf = variant((tree, items) => items.forEach(n => QCT.metawrite.set(tree, n, 'numChildren', 2)))
    const spots = QCT.ymap.parse(buf).entities.map(e => ({ hash: e.a, pos: e.p }))
    assert.throws(() => QCT.experimental.bury(buf, spots), /far-distance/)
})

test('merge adds a struct type the winner does not use', () => {
    const out = QCT.experimental.mergeYmaps(file('map_a/stream/shared_city.ymap'), [file('map_a/stream/map_a.ymap')])
    sized(out)
    assert.strictEqual(QCT.ymap.parse(out).entities.filter(e => e.mlo).length, 1)
    const flags = QCT.ymap.parse(file('map_a/stream/map_a.ymap')).contentFlags
    assert.strictEqual(QCT.ymap.parse(out).contentFlags & flags, flags)
    check(out, 'mlo.ymap', c => {
        assert.strictEqual(c.entities.length, 5)
        assert.strictEqual(c.entities.filter(e => e.mlo).length, 1)
    })
})

test('dropping a definition leaves the others', () => {
    const before = file('map_b/stream/b_types.ytyp'), keeper = file('map_a/stream/a_types.ytyp')
    const out = QCT.experimental.dropArchetypes(before, keeper, [QCT.joaat('quack_crate')])
    sized(out)
    assert.deepStrictEqual(QCT.ytyp.parse(out).archetypes.map(a => a.name), [QCT.joaat('quack_garage_mlo')])
    check(out, 'drop.ytyp', c => assert.deepStrictEqual(c.archetypes, [QCT.joaat('quack_garage_mlo')]))
    assert.throws(() => QCT.experimental.dropArchetypes(out, keeper, [QCT.joaat('quack_crate')]), /identical/)
})

test('an interior definition, or one that differs, is never dropped', () => {
    const b = file('map_b/stream/b_types.ytyp')
    assert.throws(() => QCT.experimental.dropArchetypes(b, b, [QCT.joaat('quack_garage_mlo')]), /identical/)
    // same name, other LOD distance
    const src = QCT.rsc7.parse(b)
    const tree = QCT.metawrite.read(src.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'archetypes')
    tree.root.refs.get(f.offset).items.forEach(n => QCT.metawrite.set(tree, n, 'lodDist', 500))
    const written = QCT.metawrite.write(tree)
    const other = QCT.rsc7.pack(src, written.systemFlags, written.data)
    assert.throws(() => QCT.experimental.dropArchetypes(b, other, [QCT.joaat('quack_crate')]), /identical/)
})

// rewrite every ymap and ytyp unchanged (REAL_MAPS=<folder> adds yours) and compare all CodeWalker reads
test('rewriting a file changes nothing CodeWalker can see', { skip: !hasCodeWalker && 'CodeWalker not found' }, () => {
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
    const files = [fixtures, process.env.REAL_MAPS].filter(Boolean).flatMap(walk).filter(f => /\.(ymap|ytyp)$/i.test(f))
    const refused = new Set()
    const written = files.map((f, i) => {
        const at = path.join(tmp, `${i}${path.extname(f)}`)
        const src = QCT.rsc7.parse(fs.readFileSync(f))
        let out
        try {
            out = QCT.metawrite.write(QCT.metawrite.read(src.data))
        } catch (e) {
            // a real file may be refused, a fixture may not
            assert.ok(!f.startsWith(fixtures) && /cannot rewrite this file safely/.test(e.message), `${f}: ${e.stack}`)
            refused.add(f)
            return
        }
        fs.writeFileSync(at, QCT.rsc7.pack(src, out.systemFlags, out.data))
        return at
    }).filter(Boolean)
    const kept = files.filter(f => !refused.has(f))
    const read = list => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), '-Xml', ...list], { maxBuffer: 1 << 29 }).toString())
    const before = read(kept), after = read(written)
    before.forEach((b, i) => {
        assert.ok(b.xml.length > 100, kept[i])
        // not strictEqual: a failure would print megabytes
        // a padded room name makes CodeWalker show its hash with a zero byte in front: same hash
        const got = after[i].xml.replace(/\0/g, '')
        const at = [...b.xml].findIndex((ch, n) => ch !== got[n])
        assert.ok(b.xml === got, `${kept[i]} differs: ${b.xml.slice(at - 200, at + 100)} <> ${got.slice(at - 200, at + 100)}`)
    })
    console.log(`rewrote ${kept.length} files, ${refused.size} refused`)
})

test('a large file is split over several pages and still reads', () => {
    let count = 0
    const buf = variant((tree, items) => {
        for (let i = 0; i < 10000; i++) items.push(QCT.metawrite.clone(items[0]))
        count = items.length
    })
    sized(buf)
    assert.strictEqual(QCT.ymap.parse(buf).entities.length, count)
    check(buf, 'large.ymap', c => assert.strictEqual(c.entities.length, count))
})

test('a file holding anything unexplained is refused', () => {
    const data = QCT.rsc7.parse(file('map_b/stream/shared_city.ymap')).data
    const bad = change => { const copy = Buffer.from(data); change(copy); return () => QCT.metawrite.read(copy) }
    const at = o => data.readUInt32LE(o) - 0x50000000
    const blocks = Array.from({ length: data.readUInt16LE(0x4c) }, (_, i) => at(0x30) + 16 * i)
    const slots = at(blocks.find(o => data.readUInt32LE(o) === 7) + 8)
    assert.throws(bad(d => d.copy(d, slots + 8, slots, slots + 8)), /share/)
    assert.throws(bad(d => d.fill(0, slots + 8, slots + 16)), /does not understand/) // the second entity is orphaned
    assert.throws(bad(d => { d[0x50] = 1 }), /header/)
})

// the game writes each page's address into the page list while loading, so nothing may sit inside its slots
test('a rewritten file keeps one page list slot per page', () => {
    for (const many of [1, 60, 250, 1200]) {
        const out = variant((tree, items) => { for (let i = 1; i < many; i++) items.push(QCT.metawrite.clone(items[0])) })
        const { data } = QCT.rsc7.parse(out)
        const list = data.readUInt32LE(0x08) - 0x50000000, end = list + 16 + 8 * data[list + 8]
        const next = [0x20, 0x28, 0x30].map(o => data.readUInt32LE(o) - 0x50000000).filter(a => a > list)
        assert.ok(next.every(a => a >= end), `${many} props, ${data[list + 8]} pages: the list ends at ${end}, a table starts at ${Math.min(...next)}`)
        assert.strictEqual(QCT.ymap.parse(out).entities.length, QCT.ymap.parse(file('map_b/stream/shared_city.ymap')).entities.length + many - 1)
    }
})

test('LOD lights of two copies are merged, each light keeping its own place, colour and settings', () => {
    const at = (map, name) => file(`lights/${map}/stream/quack_${name}.ymap`)
    const pair = map => ({ lod: at(map, 'lodlights'), distant: at(map, 'distlodlights') })
    const out = QCT.experimental.mergeLodLights(pair('map_b'), [pair('map_a')])
    // light n has hash n, falloff n, colour 0xff000000 + n and stands at x = (n % 50) * 2
    const read = (buf, soaName) => {
        const t = QCT.metawrite.read(QCT.rsc7.parse(buf).data), f = QCT.metawrite.field(t, t.root.hash, soaName)
        const refs = [...t.root.refs].filter(([o]) => o >= f.offset && o < f.offset + t.structs.get(f.key).head.readUInt32LE(24)).sort((a, b) => a[0] - b[0])
        return { t, f, refs: refs.map(r => r[1]) }
    }
    const lod = read(out.lod, 'LODLightsSOA'), far = read(out.distant, 'DistantLODLightsSOA')
    const falloff = lod.refs[1].raw, hash = lod.refs[4].raw, colour = far.refs[1].raw, places = far.refs[0].items
    const ids = places.map((_, i) => hash.readUInt32LE(i * 4))
    assert.strictEqual(ids.length, 2010)
    assert.strictEqual(new Set(ids).size, 2010)
    ids.forEach((id, i) => {
        assert.strictEqual(falloff.readFloatLE(i * 4), id)
        assert.strictEqual(colour.readUInt32LE(i * 4), 0xff000000 + id)
        assert.strictEqual(places[i].data.readFloatLE(0), (id % 50) * 2)
    })
    assert.deepStrictEqual(ids.slice(0, 9), [1, 2, 101, 3, 4, 5, 6, 7, 8])
    assert.deepStrictEqual(QCT.ymap.parse(out.distant).lights, { lod: 0, dist: 2010, street: 3 })
    assert.deepStrictEqual(QCT.ymap.parse(out.lod).lights, { lod: 2010, dist: 0, street: 0 })
    sized(out.lod)
    sized(out.distant)
    if (hasCodeWalker) {
        const names = ['quack_lodlights.ymap', 'quack_distlodlights.ymap'].map(n => path.join(tmp, n))
        fs.writeFileSync(names[0], out.lod)
        fs.writeFileSync(names[1], out.distant)
        const [a, b] = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), '-Xml', ...names], { maxBuffer: 1 << 26 }).toString())
        const numbers = (xml, tag) => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)[1].trim().split(/\s+/).map(Number)
        assert.deepStrictEqual(numbers(a.xml, 'hash'), ids)
        assert.deepStrictEqual(numbers(a.xml, 'falloff'), ids)
        assert.deepStrictEqual(numbers(b.xml, 'RGBI'), ids.map(id => 0xff000000 + id))
    }
    assert.throws(() => QCT.experimental.mergeLodLights(out, [pair('map_a')]), /already has/)
    assert.throws(() => QCT.experimental.mergeLodLights(pair('map_b'), [{ lod: at('map_a', 'lodlights'), distant: at('map_b', 'distlodlights') }]), /line up/)
})

test('the LOD lights fix is offered for a complete pair and applied to both files or neither', async () => {
    const dir = path.join(tmp, 'lights')
    fs.cpSync(path.join(fixtures, 'lights'), dir, { recursive: true })
    for (const map of ['map_a', 'map_b']) fs.writeFileSync(path.join(dir, map, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n")
    const find = async on => (await scanFolder(dir, { ...DEFAULTS, experimental: { mergeYmaps: on } })).conflicts.flatMap(c => c.fixes).filter(f => f.type === 'lights')
    assert.strictEqual((await find(false)).length, 0)
    const [fix] = await find(true)
    assert.deepStrictEqual([fix.resource, fix.rel, fix.distant.rel, fix.losers.length], ['map_b', 'stream/quack_lodlights.ymap', 'stream/quack_distlodlights.ymap', 1])

    const fixer = QCT.fixer(path.join(tmp, 'data'), r => path.join(dir, r))
    const lod = path.join(dir, 'map_b/stream/quack_lodlights.ymap'), before = fs.readFileSync(lod)
    const out = fixer.apply([
        { type: 'edit', together: true, resource: 'map_b', rel: 'stream/quack_lodlights.ymap', content: Buffer.from('new') },
        { type: 'edit', together: true, resource: 'map_b', rel: 'stream/gone.ymap', content: Buffer.from('new') }
    ], 'test')
    assert.strictEqual(out.changed, 0)
    assert.strictEqual(out.errors.length, 1)
    assert.ok(fs.readFileSync(lod).equals(before))
})

test('a clashing model is renamed with every reference in its own map, and undo takes it back', async () => {
    const dir = path.join(tmp, 'rename')
    const ytyp = file('map_b/stream/b_types.ytyp'), ymap = file('map_b/stream/map_b.ymap')
    const base = 'quack_crate', name = QCT.joaat(base) >>> 0
    const def = buf => QCT.ytyp.parse(buf).archetypes.find(x => !x.mlo)
    for (const [res, model] of [['map_a', 'one model'], ['map_b', 'another']]) {
        fs.mkdirSync(path.join(dir, res, 'stream'), { recursive: true })
        fs.writeFileSync(path.join(dir, res, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n")
        fs.writeFileSync(path.join(dir, res, 'stream', `${base}.ydr`), model)
    }
    fs.writeFileSync(path.join(dir, 'map_a/stream/a_types.ytyp'), ytyp)
    fs.writeFileSync(path.join(dir, 'map_a/stream/map_a.ymap'), ymap)
    const { conflicts } = await scanFolder(dir, { ...DEFAULTS, experimental: { renameModels: true } })
    const fix = conflicts.flatMap(c => c.fixes).find(f => f.type === 'rename')
    assert.deepStrictEqual(fix.losers, [{ resource: 'map_a', rel: `stream/${base}.ydr` }])

    const to = QCT.joaat(`${base}_q1`) >>> 0
    const keep = QCT.experimental.renameRefs(ytyp, name, to, { textures: false, physics: false })
    const types = QCT.experimental.renameRefs(ytyp, name, to, { textures: true, physics: true })
    assert.ok(keep && types)
    assert.strictEqual(def(types).name >>> 0, to)
    assert.strictEqual(def(types).assetName >>> 0, to)
    assert.strictEqual(QCT.ytyp.parse(types).name, QCT.ytyp.parse(ytyp).name)
    assert.strictEqual(QCT.experimental.renameRefs(types, name, to, { textures: true, physics: true }), null)

    const fixer = QCT.fixer(path.join(tmp, 'rename-data'), r => path.join(dir, r))
    const added = path.join(dir, 'map_a/stream/new.ydr')
    const out = fixer.apply([{ type: 'add', resource: 'map_a', rel: 'stream/new.ydr', content: Buffer.from('one model') }], 'test')
    assert.strictEqual(out.changed, 1)
    assert.ok(fs.existsSync(added))
    assert.strictEqual(fixer.restore(out.id).errors.length, 0)
    assert.ok(!fs.existsSync(added))
})

test('textures and collision are only repointed when their files were renamed with the model', () => {
    const name = QCT.joaat('quack_crate') >>> 0, to = QCT.joaat('quack_crate_q1') >>> 0
    const src = QCT.rsc7.parse(file('map_b/stream/b_types.ytyp')), tree = QCT.metawrite.read(src.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'archetypes')
    const crate = tree.root.refs.get(f.offset).items.find(n => QCT.metawrite.get(tree, n, 'name') >>> 0 === name)
    for (const field of ['textureDictionary', 'physicsDictionary']) QCT.metawrite.set(tree, crate, field, name)
    const out = QCT.metawrite.write(tree), buf = QCT.rsc7.pack(src, out.systemFlags, out.data)
    const read = b => {
        const t = QCT.metawrite.read(QCT.rsc7.parse(b).data)
        const n = t.root.refs.get(f.offset).items.find(n => QCT.metawrite.get(t, n, 'name') >>> 0 === to)
        return ['textureDictionary', 'physicsDictionary'].map(k => QCT.metawrite.get(t, n, k) >>> 0)
    }
    for (const [textures, physics] of [[false, false], [true, false], [false, true], [true, true]]) {
        assert.deepStrictEqual(read(QCT.experimental.renameRefs(buf, name, to, { textures, physics })), [textures ? to : name, physics ? to : name])
    }
})

test('the encrypted blob only the game files carry is dropped, not refused', () => {
    const src = QCT.rsc7.parse(file('map_b/stream/shared_city.ymap'))
    const data = Buffer.from(src.data)
    data.writeUInt32LE(0x50000000, 0x40)
    const out = QCT.metawrite.write(QCT.metawrite.read(data)).data
    assert.strictEqual(out.readBigUInt64LE(0x40), 0n)
})

test('aiming finds every copy of a prop, nearest first, and a moved prop lands where asked', () => {
    const box = { bbMin: [-1, -0.25, 0], bbMax: [1, 0.25, 1] }
    const prop = (p, r = [0, 0, 0, 1]) => ({ a: 7, p, r, s: [1, 1], mlo: false })
    const files = [
        { ext: 'ytyp', parsed: { archetypes: [{ name: 7, ...box }] } },
        { ext: 'ymap', resource: 'a', rel: 'a.ymap', parsed: { entities: [prop([0, 10, 0]), prop([50, 10, 0])] } },
        // turned a quarter: its long side now runs along y
        { ext: 'ymap', resource: 'b', rel: 'b.ymap', parsed: { entities: [prop([0, 10, 0], [0, 0, Math.SQRT1_2, Math.SQRT1_2])] } }
    ]
    assert.deepStrictEqual(QCT.pick(files, [0, 0, 0.5], [0, 1, 0]).map(h => [h.resource, Math.round(h.t * 100) / 100]), [['b', 9], ['a', 9.75]])
    assert.deepStrictEqual(QCT.pick(files, [0.9, 0, 0.5], [0, 1, 0]).map(h => h.resource), ['a'])
    assert.strictEqual(QCT.pick(files, [0, 0, 5], [0, 1, 0]).length, 0)

    const buf = file('map_b/stream/shared_city.ymap'), first = QCT.ymap.parse(buf).entities[0]
    const to = [first.p[0] + 30, first.p[1], first.p[2] + 2]
    const out = QCT.experimental.moveEntity(buf, { hash: first.a >>> 0, pos: first.p }, to)
    const now = QCT.ymap.parse(out)
    assert.deepStrictEqual(now.entities[0].p, to)
    assert.ok(now.streamingExtents.max[0] >= to[0] + 100 && now.entitiesExtents.max[0] >= to[0])
    assert.throws(() => QCT.experimental.moveEntity(out, { hash: first.a >>> 0, pos: first.p }, to), /no longer/)
})

test('a moved prop keeps the orientation it was given, as the game will read it back', () => {
    const buf = file('map_b/stream/shared_city.ymap'), first = QCT.ymap.parse(buf).entities[0]
    const spot = { hash: first.a >>> 0, pos: first.p }
    const rot = [0.3, -0.2, 0.4, Math.sqrt(1 - 0.29)]
    const out = QCT.experimental.moveEntity(buf, spot, first.p, rot)
    QCT.ymap.parse(out).entities[0].r.forEach((v, i) => assert.ok(Math.abs(v - rot[i]) < 0.001, `${i}: ${v} ${rot[i]}`))
    // a prop's rotation is stored inverted: the file must hold the conjugate, not what was given
    const stored = QCT.meta.open(out, 'CMapData').get('entities')[0].get('rotation')
    assert.ok(Math.abs(stored[0] + rot[0]) < 0.001 && Math.abs(stored[3] - rot[3]) < 0.001, stored.join())
    QCT.ymap.parse(QCT.experimental.moveEntity(buf, spot, first.p)).entities[0].r.forEach((v, i) => assert.strictEqual(v, first.r[i]))
})

test('aiming finds an occluder box by its heading, and a switched-off one no longer', () => {
    // 10 long, 1 wide, turned a quarter: it now runs along y
    const box = { bi: 0, c: [0, 10, 2], l: 10, w: 1, h: 4, cz: 0, sz: 1 }
    const files = b => [{ ext: 'ymap', resource: 'a', rel: 'a.ymap', parsed: { entities: [], boxOccluders: [b] } }]
    const [hit] = QCT.pick(files(box), [0, 0, 2], [0, 1, 0])
    assert.deepStrictEqual([hit.occluder, Math.round(hit.t)], [0, 5])
    assert.strictEqual(QCT.pick(files(box), [3, 0, 2], [0, 1, 0]).length, 0)
    assert.strictEqual(QCT.pick(files({ ...box, l: 0, w: 0, h: 0 }), [0, 0, 2], [0, 1, 0]).length, 0)
})

test('the map editor lists the files and their props, and finds one by its place in the file', () => {
    const map = { ext: 'ymap', resource: 'a', rel: 'stream/a.ymap', parsed: { entities: [
        { a: 1, p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1], mlo: false, tied: false },
        { a: 2, p: [5, 0, 0], r: [0, 0, 0, 1], s: [2, 1], mlo: false, tied: true },
        { a: 3, p: [9, 0, 0], r: [0, 0, 0, 1], s: [1, 1], mlo: true }
    ] } }
    assert.deepStrictEqual(QCT.maps([map]), [{ resource: 'a', rel: 'stream/a.ymap', props: 2 }])
    const name = h => ({ 1: 'prop_Bench', 2: 'prop_bin' })[h]
    assert.deepStrictEqual(QCT.mapProps(map, name, 'bench').list.map(p => p.index), [0])
    assert.deepStrictEqual([QCT.mapProps(map, name, '', 1).list.length, QCT.mapProps(map, name, '', 1).total], [1, 2])
    assert.strictEqual(QCT.propAt([map], map, 1, 2).max[0], 8, 'twice as wide as the plain box')
    assert.strictEqual(QCT.propAt([map], map, 1, 1), null, 'another model is there now')
    assert.strictEqual(QCT.propAt([map], map, 2, 3), null, 'interiors are not offered')
})

test('moving a whole map shifts every prop and the bounds by the same amount', () => {
    const buf = file('map_b/stream/map_b.ymap'), before = QCT.ymap.parse(buf), by = [3, -2, 1]
    const after = QCT.ymap.parse(QCT.experimental.moveAll(buf, by))
    assert.ok(before.entities.length > 1)
    before.entities.forEach((e, n) => e.p.forEach((v, i) => assert.ok(Math.abs(after.entities[n].p[i] - v - by[i]) < 0.01)))
    for (const key of ['entitiesExtents', 'streamingExtents']) {
        before[key].min.forEach((v, i) => assert.ok(Math.abs(after[key].min[i] - v - by[i]) < 0.01, key))
    }
})

test('an occluder shrinks clear of its neighbour by the side that loses least', () => {
    const O = QCT.occluders, at = (x, l = 10) => ({ c: [x, 0, 0], l, w: 4, h: 4, yaw: 0 })
    const got = O.shrink(at(0), [at(8)])
    assert.deepStrictEqual([got.l, got.c[0], got.w, got.h], [8, -1, 4, 4])
    assert.ok(!O.overlaps(got, at(8)))
    const clear = at(0)
    assert.strictEqual(O.shrink(clear, [at(20)]), clear, 'nothing overlaps')
    assert.strictEqual(O.shrink(at(0, 2), [at(0, 10)]), null, 'swallowed whole')
    // turned a quarter, the long side runs along y
    const turned = O.shrink({ ...at(0), yaw: Math.PI / 2 }, [{ c: [0, 8, 0], l: 4, w: 10, h: 4, yaw: 0 }])
    assert.ok(Math.abs(turned.l - 8) < 0.001 && Math.abs(turned.c[1] + 1) < 0.001, JSON.stringify(turned))
})

test('a cluster is found through its links and merged into one box around it', () => {
    const O = QCT.occluders, at = x => ({ box: { c: [x, 0, 0], l: 4, w: 2, h: 2, yaw: 0 } })
    const found = O.cluster(at(0).box, [at(3), at(6), at(20)])
    assert.deepStrictEqual(found.map(f => f.box.c[0]).sort((a, b) => a - b), [3, 6])
    const one = O.merge(at(0).box, found.map(f => f.box))
    assert.deepStrictEqual([one.c[0], one.l, one.w, one.h], [3, 10, 2, 2])
})

test('a written occluder reads back with its place, size and heading', () => {
    const buf = file('map_b/stream/b_occl.ymap'), before = QCT.ymap.parse(buf).boxOccluders[0]
    const want = { c: [before.c[0] + 2.5, before.c[1] - 1, before.c[2] + 0.25], l: 7.25, w: 3, h: 2.5, yaw: 0.5 }
    const after = QCT.ymap.parse(QCT.occluders.write(buf, 0, want))
    const got = QCT.occluders.boxOf(after.boxOccluders[0])
    want.c.forEach((v, i) => assert.ok(Math.abs(got.c[i] - v) < 0.13, `${i}`))
    assert.deepStrictEqual([got.l, got.w, got.h], [7.25, 3, 2.5])
    assert.ok(Math.abs(got.yaw - 0.5) < 0.001, String(got.yaw))
    assert.ok(after.streamingExtents.max[0] >= want.c[0] + 3)
    assert.throws(() => QCT.occluders.write(buf, 0, { ...want, c: [99999, 0, 0] }), /reach/)
})

test('a set that only works together is restored whole or not at all', () => {
    const dir = path.join(tmp, 'set')
    const at = rel => path.join(dir, 'map_a', rel)
    fs.mkdirSync(at('stream'), { recursive: true })
    fs.writeFileSync(at('stream/one.ymap'), 'one')
    fs.writeFileSync(at('stream/two.ymap'), 'two')
    const fixer = QCT.fixer(path.join(tmp, 'set-data'), r => path.join(dir, r))
    const out = fixer.apply([
        { type: 'edit', together: true, resource: 'map_a', rel: 'stream/one.ymap', content: Buffer.from('one, merged') },
        { type: 'remove', together: true, resource: 'map_a', rel: 'stream/two.ymap' }
    ], 'test')
    fs.writeFileSync(at('stream/one.ymap'), 'edited since')
    const back = fixer.restore(out.id)
    assert.strictEqual(back.changed, 0)
    assert.strictEqual(back.errors.length, 1)
    assert.strictEqual(fs.existsSync(at('stream/two.ymap')), false)
    fs.writeFileSync(at('stream/one.ymap'), 'one, merged')
    assert.strictEqual(fixer.restore(out.id).errors.length, 0)
    assert.strictEqual(fs.readFileSync(at('stream/two.ymap'), 'utf8'), 'two')
})

test('switching off an occluder mesh flattens its triangles and keeps its corners', () => {
    const { parse } = QCT.meta, { write } = QCT.rsc7, open = QCT.rsc7.parse
    const data = Buffer.alloc(64, 7)
    // one mesh: 24 bytes of corners at 8, then 12 of indices
    const fields = { dataSize: 36, numVertsInBytes: 24 }
    QCT.rsc7.parse = () => ({ data })
    QCT.rsc7.write = (res, out) => out
    QCT.meta.parse = () => ({ get: () => [{ get: n => fields[n], target: () => 8 }] })
    // that the reader then calls such a mesh flat, and the finding goes, is checked on the fixtures' occluders
    try {
        const out = QCT.experimental.zeroOccluderMeshes(data, [0])
        assert.deepStrictEqual([...out], [...Array(64)].map((_, i) => i >= 32 && i < 44 ? 0 : 7))
        assert.throws(() => QCT.experimental.zeroOccluderMeshes(data, [1]), /scan again/)
    } finally { Object.assign(QCT.meta, { parse }); Object.assign(QCT.rsc7, { write, parse: open }) }
})
