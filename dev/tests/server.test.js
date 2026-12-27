// server/main.js driven through its events, with the FiveM natives stubbed, on a copy of the fixtures.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { RES } = require('../load')
const { findResources } = require('../scan-folder')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-'))
fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true })
fs.mkdirSync(path.join(tmp, 'tool'))
const found = findResources(path.join(tmp, 'resources'))
const resources = [{ name: 'Quack-ConflictTool', path: path.join(tmp, 'tool') }, ...found]
const byName = name => resources.find(r => r.name === name)
const ADMIN = 1, PLAYER = 2, ADMIN2 = 3, REJOIN = 9  // REJOIN: admin 2 after a rejoin, a new server id, the same license

const events = {}, sent = [], handlers = {}
const experimental = {}
Object.assign(globalThis, {
    GetCurrentResourceName: () => 'Quack-ConflictTool',
    GetResourcePath: name => byName(name) && byName(name).path,
    GetNumResources: () => resources.length,
    GetResourceByFindIndex: i => resources[i].name,
    GetResourceState: () => 'started',
    GetNumResourceMetadata: (name, key) => key === 'data_file' ? byName(name).manifest.dataFiles.length : 0,
    GetResourceMetadata: (name, key, i) => {
        const m = byName(name).manifest
        if (key === 'data_file') return m.dataFiles[i].type
        if (key === 'data_file_extra') return JSON.stringify(m.dataFiles[i].path)
        if (key === 'this_is_a_map') return m.thisIsAMap ? 'yes' : null
        return null
    },
    IsPlayerAceAllowed: src => src === String(ADMIN) || src === String(ADMIN2) || src === String(REJOIN),
    GetPlayerIdentifierByType: () => null, // this game build's native answers null; the license comes from the identifier list below
    GetNumPlayerIdentifiers: () => 1,
    GetPlayerIdentifier: src => 'license:license-' + (Number(src) === REJOIN ? ADMIN2 : Number(src)),
    RegisterCommand: () => {},
    on: (name, fn) => { handlers[name] = fn },
    onNet: (name, fn) => { events[name] = fn },
    emitNet: (name, target, ...args) => sent.push({ name, target, args }),
    TriggerLatentClientEvent: (name, target, bps, ...args) => sent.push({ name, target, args, latent: bps }),
    exports: { 'Quack-ConflictTool': { getConfig: () => ({ DoubleDistance: 0.5, MloDistance: 15, MaxPerKind: 200, IgnoreResources: [], Experimental: experimental }) } }
})
require(path.join(RES, 'server', 'main.js'))

async function fire(name, src, ...args) {
    sent.length = 0
    globalThis.source = src
    events[name](...args)
    // scans and changes finish with qct:idle
    for (let i = 0; i < 500 && name !== 'qct:open' && (src === ADMIN || src === ADMIN2 || src === REJOIN) && !sent.some(m => m.name === 'qct:idle'); i++) {
        await new Promise(r => setTimeout(r, 10))
    }
}
const results = () => {
    const parts = sent.filter(m => m.name === 'qct:results')
    return { list: parts.flatMap(p => p.args[0] || []), summary: parts.map(p => p.args[1]).find(Boolean) }
}
const notices = () => sent.filter(m => m.name === 'qct:notice').map(m => m.args[0][0])
const file = rel => path.join(tmp, 'resources', rel)
const find = (kind, title) => results().list.find(c => c.kind === kind && (!title || c.title === title))

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

test('a player without the ace can do nothing', async () => {
    for (const name of ['qct:open', 'qct:scan', 'qct:export', 'qct:blender']) {
        await fire(name, PLAYER)
        assert.deepStrictEqual(sent.map(m => m.name), ['qct:notice'], name)
    }
    await fire('qct:change', PLAYER, { action: 'dedupeAll' })
    assert.deepStrictEqual(sent.map(m => m.name), ['qct:notice'])
})

test('scan, remove identical copies, restore', async () => {
    await fire('qct:scan', ADMIN)
    assert.strictEqual(results().list.length, 11)
    assert.strictEqual(results().summary.resources, 3)

    await fire('qct:change', ADMIN, { action: 'dedupeAll' })
    assert.ok(!fs.existsSync(file('map_a/stream/shared.ytd')), 'the spare copy is gone')
    assert.ok(fs.existsSync(file('map_c/stream/shared.ytd')), 'the loading copy stays')
    const after = results().summary
    assert.deepStrictEqual(after.restart, ['map_a'])
    assert.strictEqual(results().list.length, 10)

    await fire('qct:change', ADMIN, { action: 'restore', id: after.backups[0].id })
    assert.deepStrictEqual(results().summary.restart, [], 'put back as the server loaded it: no restart needed')
    assert.strictEqual(fs.readFileSync(file('map_a/stream/shared.ytd'), 'utf8'), 'same texture bytes')
    assert.strictEqual(results().list.length, 11)
})

test('keep one of two different files', async () => {
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
    assert.ok(fs.existsSync(file('map_a/stream/shared_city.ymap')))
    assert.ok(!fs.existsSync(file('map_b/stream/shared_city.ymap')))
    assert.ok(!find('duplicate', 'shared_city.ymap'))
})

test('a file the scan did not report cannot be named', async () => {
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared.ytd')
    await fire('qct:change', ADMIN, { action: 'disable', id: c.id, resource: 'map_a', rel: 'fxmanifest.lua' })
    assert.ok(fs.existsSync(file('map_a/fxmanifest.lua')))
    assert.ok(notices().includes('Something went wrong: %s'))
    await fire('qct:change', ADMIN, { action: 'restore', id: '../..' })
    assert.ok(notices().includes('Something went wrong: %s'))
})

test('manifest fixes add the lines and clear the conflicts', async () => {
    await fire('qct:scan', ADMIN)
    for (const c of results().list.filter(c => c.kind === 'manifest')) {
        await fire('qct:change', ADMIN, { action: 'manifest', id: c.id })
    }
    const text = fs.readFileSync(file('map_b/fxmanifest.lua'), 'utf8')
    assert.match(text, /this_is_a_map 'yes'/)
    assert.match(text, /fx_version 'cerulean'/)
})

test('hide doubled props and show them again, without touching files', async () => {
    await fire('qct:scan', ADMIN)
    const c = find('double-prop')
    const before = fs.readFileSync(file('map_b/stream/map_b.ymap'))
    await fire('qct:change', ADMIN, { action: 'hide', id: c.id })
    const hides = sent.find(m => m.name === 'qct:hides')
    assert.strictEqual(hides.target, -1)
    assert.strictEqual(hides.args[0][0].spots.length, 2)
    assert.ok(fs.readFileSync(file('map_b/stream/map_b.ymap')).equals(before))
    await fire('qct:change', ADMIN, { action: 'unhide', id: c.id })
    assert.deepStrictEqual(sent.find(m => m.name === 'qct:hides').args[0], [])
})

test('ignored conflicts stay marked, and the report is written', async () => {
    await fire('qct:scan', ADMIN)
    const id = results().list[0].id
    await fire('qct:change', ADMIN, { action: 'ignore', id })
    assert.strictEqual(results().list.find(c => c.id === id).ignored, true)
    await fire('qct:change', ADMIN, { action: 'ignore', id })
    assert.strictEqual(results().list.find(c => c.id === id).ignored, false)
    await fire('qct:export', ADMIN)
    assert.strictEqual(fs.readdirSync(path.join(tmp, 'tool', 'exports')).length, 4)
})

test('files for Blender are written only for a finding of the last scan', async () => {
    fs.cpSync(path.join(__dirname, '..', '..', 'Quack-ConflictTool', 'blender'), path.join(tmp, 'tool', 'blender'), { recursive: true })
    await fire('qct:scan', ADMIN)
    const exports = path.join(tmp, 'tool', 'exports')
    const packs = () => (fs.existsSync(exports) ? fs.readdirSync(exports) : []).filter(n => n.startsWith('blender-'))
    const id = results().list.find(c => c.blender).id
    await fire('qct:blender', ADMIN, '../..')
    assert.deepStrictEqual(packs(), [])
    await fire('qct:blender', ADMIN, id)
    assert.strictEqual(packs().length, 1)
    assert.ok(fs.existsSync(path.join(exports, packs()[0], 'STEPS.md')))
})

test('an escrowed resource is never changed', async () => {
    fs.writeFileSync(file('map_c/.fxap'), '')
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared.ytd')
    assert.strictEqual(c.items.find(i => i.resource === 'map_c').escrowed, true)
    await fire('qct:change', ADMIN, { action: 'disable', id: c.id, resource: 'map_c', rel: 'stream/shared.ytd' })
    assert.ok(fs.existsSync(file('map_c/stream/shared.ytd')))
    await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared.ytd' })
    assert.ok(fs.existsSync(file('map_c/stream/shared.ytd')), 'keeping the other copy does not remove the escrowed one')
    await fire('qct:change', ADMIN, { action: 'dedupeAll' })
    assert.ok(fs.existsSync(file('map_c/stream/shared.ytd')))
    assert.ok(!fs.existsSync(file('map_a/stream/shared.ytd')), 'the open copy goes')
    await fire('qct:change', ADMIN, { action: 'restore', id: results().summary.backups[0].id })
    fs.unlinkSync(file('map_c/.fxap'))
})

test('experimental fixes are refused until enabled, then are undoable', async () => {
    // earlier tests removed copies for good: start from clean resources
    fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true, force: true })
    await fire('qct:scan', ADMIN)
    let c = find('double-prop')
    const at = file('map_b/stream/map_b.ymap')
    const before = fs.readFileSync(at)
    await fire('qct:change', ADMIN, { action: 'bury', id: c.id })
    assert.ok(fs.readFileSync(at).equals(before))

    Object.assign(experimental, { buryProps: true, disableOccluders: true, mergeYmaps: true, dedupeArchetypes: true })
    await fire('qct:scan', ADMIN)
    c = find('double-prop')
    await fire('qct:change', ADMIN, { action: 'bury', id: c.id })
    assert.ok(!fs.readFileSync(at).equals(before))
    assert.ok(!find('double-prop'), 'buried props are no longer doubled')
    await fire('qct:change', ADMIN, { action: 'restore', id: results().summary.backups[0].id })
    assert.ok(fs.readFileSync(at).equals(before))

    for (const [kind, action] of [['occluder', 'occluder'], ['archetype', 'archetypes']]) {
        await fire('qct:change', ADMIN, { action, id: find(kind).id })
        assert.ok(!find(kind), kind)
        await fire('qct:change', ADMIN, { action: 'restore', id: results().summary.backups[0].id })
        assert.ok(find(kind), `${kind} is back`)
    }

    c = find('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'merge', id: c.id })
    assert.ok(!fs.existsSync(file('map_a/stream/shared_city.ymap')), 'the losing copy is moved out')
    assert.ok(!find('duplicate', 'shared_city.ymap'))
    await fire('qct:change', ADMIN, { action: 'restore', id: results().summary.backups[0].id })
    assert.ok(find('duplicate', 'shared_city.ymap'))
    for (const key of Object.keys(experimental)) delete experimental[key]
})

test('a change to a file edited after the scan is refused', async () => {
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared.ytd')
    fs.appendFileSync(file('map_a/stream/shared.ytd'), 'edited')
    await fire('qct:change', ADMIN, { action: 'disable', id: c.id, resource: 'map_a', rel: 'stream/shared.ytd' })
    assert.ok(fs.existsSync(file('map_a/stream/shared.ytd')))
})

test('highlight shapes go only to someone allowed to use the tool', async () => {
    await fire('qct:scan', ADMIN)
    // collision-overlap draws real shapes; duplicate-ybn's flag comes from the sides, and its differing faces can be empty
    const c = results().list.find(x => x.kind === 'collision-overlap')
    assert.ok(c && c.area && !c.spots && !c.areas, 'the list says there is something to draw, without the shapes')
    const named = results().list.find(x => x.models.length)
    assert.ok(named.names.length && named.names.every(n => typeof n === 'string'), 'the markers can name the models')
    sent.length = 0
    await fire('qct:highlight', PLAYER, c.id)
    assert.ok(!sent.some(s => s.name === 'qct:highlight'))
    await fire('qct:highlight', ADMIN, c.id)
    const reply = sent.find(s => s.name === 'qct:highlight')
    assert.strictEqual(reply.args[0], c.id)
    assert.ok(reply.args[1].length > 0)
})

test('the permission is skipped only when the config says false', async () => {
    const real = global.exports['Quack-ConflictTool'].getConfig
    const shown = async value => {
        global.exports['Quack-ConflictTool'].getConfig = () => ({ ...real(), RequireAce: value })
        sent.length = 0
        await fire('qct:open', PLAYER)
        return sent.some(s => s.name === 'qct:show')
    }
    try {
        assert.strictEqual(await shown(undefined), false)
        assert.strictEqual(await shown('false'), false)
        assert.strictEqual(await shown(false), true)
    } finally {
        global.exports['Quack-ConflictTool'].getConfig = real
    }
})

test('reports come as csv and txt too, sizes are ranked, and the last decision is undone', async () => {
    await fire('qct:scan', ADMIN)
    assert.ok(results().summary.weights.length > 0)
    const dir = path.join(tmp, 'tool', 'exports')
    fs.rmSync(dir, { recursive: true, force: true })
    await fire('qct:change', ADMIN, { action: 'dedupeAll' })
    await fire('qct:export', ADMIN)
    const csv = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.csv'))), 'utf8')
    assert.ok(csv.startsWith('\ufeff"severity","kind","title"'))
    assert.ok(fs.readdirSync(dir).some(f => f.endsWith('.txt')))

    await fire('qct:open', ADMIN)
    const c = results().list[0]
    await fire('qct:change', ADMIN, { action: 'ignore', id: c.id })
    assert.strictEqual(results().list.find(x => x.id === c.id).ignored, true)
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.strictEqual(results().list.find(x => x.id === c.id).ignored, false)
})

test('files the game also ships are labelled when the list is there', async () => {
    await fire('qct:scan', ADMIN)
    assert.deepStrictEqual(results().summary.replaced, [])
    const name = results().list.flatMap(c => c.items).map(i => i.rel).find(r => r.startsWith('stream/')).split('/').pop().toLowerCase()
    const file = path.join(tmp, 'tool', 'data', 'basegame.txt')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${name}\r\n`)
    await fire('qct:scan', ADMIN)
    assert.ok(results().summary.replaced.length > 0)
    assert.ok(results().list.some(c => c.items.some(i => i.tags.includes('replaces a game file'))))
    fs.rmSync(file)
})

test('renaming a model takes its textures and collision with it, and undo puts all back', async () => {
    const fixture = rel => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'resources', rel))
    for (const [name, mark, ybn] of [['set_a', 'one', 'map_a/stream/area.ybn'], ['set_b', 'another', 'map_b/stream/area_b.ybn']]) {
        const dir = path.join(tmp, 'resources', name)
        fs.mkdirSync(path.join(dir, 'stream'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n")
        fs.writeFileSync(path.join(dir, 'stream', 'quack_crate.ydr'), `${mark} model`)
        fs.writeFileSync(path.join(dir, 'stream', 'quack_crate.ytd'), `${mark} textures`)
        fs.writeFileSync(path.join(dir, 'stream', 'quack_crate.ybn'), fixture(ybn))
        if (name === 'set_a') fs.writeFileSync(path.join(dir, 'stream', 'set_a.ytyp'), fixture('map_a/stream/a_types.ytyp'))
        resources.push({ name, path: dir, manifest: { thisIsAMap: true, replaceLevelMeta: null, dataFiles: [] } })
    }
    const has = () => fs.readdirSync(file('set_a/stream')).sort()
    const before = has()
    experimental.renameModels = true
    await fire('qct:scan', ADMIN)
    const card = find('duplicate', 'quack_crate.ydr')
    await fire('qct:change', ADMIN, { action: 'rename', id: card.id })
    const renamed = has()
    assert.strictEqual(renamed.length, 4)
    assert.ok(renamed.filter(n => n.startsWith('quack_crate_q')).length === 3, renamed.join(' '))
    assert.strictEqual(fs.readFileSync(file('set_b/stream/quack_crate.ytd'), 'utf8'), 'another textures')
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.deepStrictEqual(has(), before)
    experimental.renameModels = false
})

test('safe fixes remove spare copies and hide doubled props, and one undo takes back both', async () => {
    fs.writeFileSync(file('map_a/stream/shared.ytd'), 'same texture bytes') // an earlier test edits it
    await fire('qct:scan', ADMIN)
    // earlier tests apply the safe fixes too and leave the doubled props hidden
    for (const h of results().summary.hides) await fire('qct:change', ADMIN, { action: 'unhide', id: h.id })
    await fire('qct:change', ADMIN, { action: 'dedupeAll' })
    assert.ok(!fs.existsSync(file('map_a/stream/shared.ytd')))
    assert.strictEqual(results().summary.hides.length, 1)
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.ok(fs.existsSync(file('map_a/stream/shared.ytd')))
    await fire('qct:open', ADMIN) // each step of the undo sent its own list: ask for the state now
    assert.strictEqual(results().summary.hides.length, 0)
})

test('the report holds what the menu shows, in the ticked columns, and can be copied', async () => {
    await fire('qct:scan', ADMIN)
    const [one, two] = results().list
    await fire('qct:export', ADMIN, { copy: true, ids: [two.id], columns: ['title', 'nonsense'] })
    assert.strictEqual(sent.find(m => m.name === 'qct:copy').args[0], `title\n${two.title}`)
    const dir = path.join(tmp, 'tool', 'exports')
    fs.rmSync(dir, { recursive: true, force: true })
    await fire('qct:export', ADMIN, { ids: [one.id] })
    const json = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.json'))), 'utf8'))
    assert.deepStrictEqual(json.conflicts.map(c => c.id), [one.id])
    sent.length = 0
    await fire('qct:export', PLAYER, { copy: true })
    assert.ok(!sent.some(m => m.name === 'qct:copy'))
})

test('a conflict opens in the editor on the props it is about, keep never takes an ignore back', async () => {
    fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true, force: true })
    experimental.editProps = true
    await fire('qct:scan', ADMIN)
    for (const c of results().list.filter(c => c.ignored)) await fire('qct:change', ADMIN, { action: 'ignore', id: c.id })
    const c = find('double-prop')
    assert.ok(c.editable)
    const open = req => { sent.length = 0; globalThis.source = ADMIN; events['qct:editConflict'](req); return sent.find(m => m.name === 'qct:selected') }
    const [hits, id] = open({ id: c.id }).args
    assert.strictEqual(id, c.id)
    assert.deepStrictEqual([...new Set(hits.map(h => h.resource))].sort(), ['map_a', 'map_b'])
    assert.strictEqual(hits[0].hash, hits[1].hash, 'the two copies of one spot follow each other')
    const after = open({ id: c.id, next: true })
    assert.ok(!after || after.args[1] !== c.id)
    assert.ok(open({ id: 'gone', next: true }), 'next still works once the conflict is solved')

    await fire('qct:change', ADMIN, { action: 'ignore', id: c.id, on: true })
    await fire('qct:change', ADMIN, { action: 'ignore', id: c.id, on: true })
    assert.strictEqual(results().list.find(x => x.id === c.id).ignored, true)
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.strictEqual(results().list.find(x => x.id === c.id).ignored, false)
    const covered = find('occluder')
    assert.ok(open({ id: covered.id }).args[0].some(h => h.occluder !== undefined), 'the occluder itself is picked')
    delete experimental.editProps
})

test('two versions of a map or collision file, and overlapping collision, have something to draw', async () => {
    await fire('qct:scan', ADMIN)
    const list = results().list
    const draw = c => { sent.length = 0; globalThis.source = ADMIN; events['qct:highlight'](c.id); return sent.find(m => m.name === 'qct:highlight').args }
    const map = list.find(c => c.kind === 'duplicate' && c.title === 'shared_city.ymap')
    assert.ok(map.area)
    assert.ok(draw(map)[1].some(s => s.hash && s.c === 'red'))
    // the small fixtures hold no mesh: one huge face per file stands in, a different one for each content
    const real = globalThis.QCT.ybn.geometry
    globalThis.QCT.ybn.geometry = buf => [{ transform: null, materials: [{ type: 1 }], polygons: [{ shape: 'triangle', v: [0, 1, 2], material: 0 }],
        vertices: [[-9000, -9000, -9000], [9000, -9000, 9000], [buf.length % 97, 9000, 0]] }]
    try {
        for (const kind of ['collision-overlap', 'duplicate']) {
            const c = list.find(c => c.kind === kind && (kind !== 'duplicate' || c.ext === 'ybn'))
            assert.ok(c, kind)
            const meshes = draw(c)[2]
            assert.ok(meshes.length === 2 && meshes.every(m => m.length === 13), c.title)
        }
    } finally { globalThis.QCT.ybn.geometry = real }
})

test('two models under one name send the faces that differ, two texture files their pictures', async () => {
    const dirs = found.filter(r => r.name === 'map_a' || r.name === 'map_b').map(r => path.join(r.path, 'stream'))
    const made = dirs.flatMap(d => [path.join(d, 'quack_look.ydr'), path.join(d, 'quack_look.ytd')])
    made.forEach((f, i) => fs.writeFileSync(f, QCT.rsc7.pack({ version: f.endsWith('ydr') ? 165 : 13, graphicsFlags: 0 }, 0, Buffer.alloc(0x200, i))))
    const { triangles } = QCT.drawable, { open } = QCT.ytd
    QCT.drawable.triangles = buf => [[[0, 0, buf.length % 7], [1, 0, 0], [0, 1, QCT.rsc7.parse(buf).data[0]]]]
    QCT.ytd.open = buf => ({ list: [{ name: 'skin', width: 4, height: 4, format: 'DXT1', hash: String(QCT.rsc7.parse(buf).data[0]) }], picture: () => ({ width: 4, height: 4, rgba: Buffer.alloc(64) }) })
    try {
        await fire('qct:scan', ADMIN)
        const draw = c => { sent.length = 0; globalThis.source = ADMIN; events['qct:highlight'](c.id); return sent }
        const model = find('duplicate', 'quack_look.ydr'), skin = find('duplicate', 'quack_look.ytd')
        assert.ok(model.area && skin.area)
        const [, , meshes, here] = draw(model).find(m => m.name === 'qct:highlight').args
        assert.ok(meshes.length === 2 && meshes.every(m => m.length === 13))
        assert.strictEqual(here, true, 'no map places it: shown in front of the player')
        const [, list] = draw(skin).find(m => m.name === 'qct:pictures').args
        assert.deepStrictEqual([list.length, list[0].name, list[0].sides.length, list[0].sides[0].width], [1, 'skin', 2, 4])
    } finally {
        Object.assign(QCT.drawable, { triangles })
        Object.assign(QCT.ytd, { open })
        made.forEach(f => fs.rmSync(f))
    }
})

test('a merged collision draft is edited in memory and written only on save', async () => {
    Object.assign(experimental, { mergeCollision: true, editProps: true })
    const merge = QCT.ybnmerge.merge, paint = QCT.ybnedit.paint, geometry = QCT.ybn.geometry
    // the fixtures hold no mesh: the merge and the edit are stood in for, by growing the file
    QCT.ybnmerge.merge = file => ({ file: Buffer.concat([file, Buffer.from('m')]), notes: [] })
    QCT.ybnedit.paint = before => Buffer.concat([before, Buffer.from('p')])
    QCT.ybn.geometry = () => []
    try {
        await fire('qct:scan', ADMIN)
        const c = results().list.find(x => x.kind === 'duplicate' && x.ext === 'ybn' && x.fixes.some(f => f.type === 'ybnAll'))
        assert.ok(c, 'a collision conflict to merge')
        const fix = c.fixes.find(f => f.type === 'ybnAll')
        const winner = file(path.join(fix.winner.resource, fix.winner.rel)), loser = file(path.join(fix.losers[0].resource, fix.losers[0].rel))
        const before = fs.readFileSync(winner)
        await fire('qct:change', ADMIN, { action: 'ybnDraftAll', id: c.id })
        assert.strictEqual(results().summary.draft.id, c.id)
        assert.ok(fs.readFileSync(winner).equals(before) && fs.existsSync(loser), 'nothing is written')
        const edit = () => fire('qct:ybnEdit', ADMIN, { resource: fix.winner.resource, rel: fix.winner.rel, action: 'paint', type: 1, faces: [0, 0] })
        await edit()
        await edit()
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(winner).equals(before), 'editing the draft writes nothing')
        // a second draft of the same conflict is read anew, not shown from the first one's cache
        const faces = () => { let n; const real = QCT.collision.triangles; QCT.collision.triangles = (g, p) => (n = true, real(g, p)); events['qct:ybnMesh']({ resource: fix.winner.resource, rel: fix.winner.rel, pos: [0, 0, 0] }); QCT.collision.triangles = real; return n }
        globalThis.source = ADMIN
        assert.ok(faces())
        await fire('qct:change', ADMIN, { action: 'draftDiscard' })
        await fire('qct:change', ADMIN, { action: 'ybnDraftBase', id: c.id })
        globalThis.source = ADMIN
        assert.ok(faces(), 'the other draft has its own faces')
        await fire('qct:change', ADMIN, { action: 'draftDiscard' })
        await fire('qct:change', ADMIN, { action: 'ybnDraftAll', id: c.id })
        await edit()
        // Scan keeps a draft whose files are as it found them
        await fire('qct:scan', ADMIN)
        assert.strictEqual(results().summary.draft?.id, c.id, 'the draft outlives a scan')
        await edit()
        // Ctrl+Z takes back the newest change: a file written after the draft edit, then the draft edit
        const other = file(path.join('map_a', 'stream', 'area.ybn')), untouched = fs.readFileSync(other)
        await fire('qct:ybnEdit', ADMIN, { action: 'paint', resource: 'map_a', rel: 'stream/area.ybn', faces: [0, 1], type: 5 })
        assert.ok(!fs.readFileSync(other).equals(untouched))
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(other).equals(untouched), 'the file change is taken back first')
        await fire('qct:change', ADMIN, { action: 'undo' })
        await fire('qct:change', ADMIN, { action: 'draftSave' })
        assert.strictEqual(fs.readFileSync(winner).subarray(before.length).toString(), 'mp', 'one edit was taken back')
        assert.ok(!fs.existsSync(loser))
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(winner).equals(before) && fs.existsSync(loser), 'one undo brings both back')
        // a file changed behind a draft makes it stale: Scan drops it
        await fire('qct:scan', ADMIN)
        await fire('qct:change', ADMIN, { action: 'ybnDraftAll', id: c.id })
        fs.writeFileSync(winner, Buffer.concat([before, Buffer.from('x')]))
        await fire('qct:scan', ADMIN)
        assert.strictEqual(results().summary.draft, undefined)
        fs.writeFileSync(winner, before)
    } finally {
        Object.assign(QCT.ybnmerge, { merge })
        Object.assign(QCT.ybnedit, { paint })
        Object.assign(QCT.ybn, { geometry })
        delete experimental.mergeCollision
        delete experimental.editProps
    }
})

test('an interior is previewed and moved with its turn and bounds, and one undo puts it back', async () => {
    experimental.moveInteriors = true
    try {
        await fire('qct:scan', ADMIN)
        const c = find('mlo-overlap')
        assert.ok(c, 'two overlapping interiors in the fixtures')
        const fix = c.fixes.find(f => f.type === 'moveInterior')
        const rel = file(path.join(fix.resource, fix.rel)), before = fs.readFileSync(rel)
        const was = QCT.ymap.parse(before)
        const mine = was.entities.find(e => e.mlo)
        const req = { id: c.id, resource: fix.resource, rel: fix.rel, by: [40, -3, 1], yaw: 90 }
        sent.length = 0
        globalThis.source = ADMIN
        events['qct:interiorPreview'](req)
        const [, shapes] = sent.find(m => m.name === 'qct:highlight').args
        assert.deepStrictEqual(shapes.at(-1).pos.map(v => Math.round(v)), mine.p.map((v, i) => Math.round(v + req.by[i])))
        assert.ok(fs.readFileSync(rel).equals(before), 'a preview writes nothing')
        await fire('qct:change', ADMIN, { action: 'moveInterior', ...req, yaw: 400 })
        assert.ok(fs.readFileSync(rel).equals(before), 'a turn out of range is refused')
        await fire('qct:change', ADMIN, { action: 'moveInterior', ...req })
        const now = QCT.ymap.parse(fs.readFileSync(rel))
        const moved = now.entities.find(e => e.mlo)
        assert.deepStrictEqual(moved.p.map(v => Math.round(v * 100)), mine.p.map((v, i) => Math.round((v + req.by[i]) * 100)))
        assert.ok(Math.abs(Math.abs(moved.r[2] * mine.r[3] - moved.r[3] * mine.r[2]) - Math.SQRT1_2) < 0.01, 'turned a quarter')
        assert.ok(moved.p.every((v, i) => v >= now.entitiesExtents.min[i] - 0.01 && v <= now.entitiesExtents.max[i] + 0.01))
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(rel).equals(before))
    } finally {
        delete experimental.moveInteriors
    }
})

test('a map that holds only the moved interior drops its old entity bounds', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'resources', 'map_a', 'stream', 'map_a.ymap'))
    const was = QCT.ymap.parse(src)
    assert.ok(was.entities.length > 1)
    const res = QCT.rsc7.parse(src), tree = QCT.metawrite.read(res.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'entities'), all = tree.root.refs.get(f.offset)
    all.items = all.items.filter(n => n.hash === QCT.joaatCase('CMloInstanceDef')).slice(0, 1)
    const out = QCT.metawrite.write(tree)
    const only = QCT.rsc7.pack(res, out.systemFlags, out.data)
    const [mine] = QCT.ymap.parse(only).entities
    const spot = { hash: mine.a >>> 0, pos: mine.p }
    const now = QCT.ymap.parse(QCT.experimental.moveInterior(only, spot, [150, 0, 0], 0))
    assert.ok(Math.abs(now.entitiesExtents.min[0] - was.entitiesExtents.min[0] - 150) < 0.01)
    // with anything else in the map, here occluder boxes, the old bounds stay
    const boxes = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'resources', 'map_b', 'stream', 'b_occl.ymap'))
    const both = QCT.experimental.mergeYmaps(boxes, [only])
    const kept = QCT.ymap.parse(QCT.experimental.moveInterior(both, spot, [150, 0, 0], 0))
    assert.ok(kept.entitiesExtents.min[0] <= was.entitiesExtents.min[0] + 0.01)
})

test('a merge takes every copy away, the ones equal to the loading copy too', async () => {
    fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true, force: true })
    fs.copyFileSync(file('map_b/stream/shared_city.ymap'), file('map_c/stream/shared_city.ymap'))
    Object.assign(experimental, { mergeYmaps: true })
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'merge', id: c.id })
    assert.deepStrictEqual(['map_a', 'map_b', 'map_c'].map(r => fs.existsSync(file(`${r}/stream/shared_city.ymap`))), [false, false, true])
})

const fresh = () => fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true, force: true })

test('one Ctrl+Z after the safe fixes shows every hidden prop again with one list to the players', async () => {
    fresh()
    // a third copy of the map gives a second doubled-prop pair, so the undo takes back two hides
    fs.copyFileSync(file('map_b/stream/map_b.ymap'), file('map_c/stream/map_c.ymap'))
    try {
        await fire('qct:scan', ADMIN)
        for (const h of results().summary.hides) await fire('qct:change', ADMIN, { action: 'unhide', id: h.id })
        await fire('qct:open', ADMIN)
        for (const c of results().list.filter(c => c.ignored)) await fire('qct:change', ADMIN, { action: 'ignore', id: c.id })
        await fire('qct:change', ADMIN, { action: 'dedupeAll' })
        assert.strictEqual(results().summary.hides.length, 2)
        await fire('qct:change', ADMIN, { action: 'undo' })
        const lists = sent.filter(m => m.name === 'qct:hides')
        assert.strictEqual(lists.length, 1, 'one list for every player, not one per hide')
        assert.deepStrictEqual(lists[0].args[0], [])
        assert.strictEqual(results().summary.hides.length, 0)
    } finally {
        fs.rmSync(file('map_c/stream/map_c.ymap'), { force: true })
    }
})

test('Ctrl+Z takes back only your own changes, never over newer work, and survives a rejoin', async () => {
    fresh()
    experimental.editProps = true
    try {
        await fire('qct:scan', ADMIN)
        const c = find('duplicate', 'shared_city.ymap')
        await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
        assert.ok(!fs.existsSync(file('map_b/stream/shared_city.ymap')))
        await fire('qct:change', ADMIN2, { action: 'undo' })
        assert.deepStrictEqual(notices(), ['Nothing to undo.'])
        assert.ok(!fs.existsSync(file('map_b/stream/shared_city.ymap')), 'another admin cannot take it back')
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.existsSync(file('map_b/stream/shared_city.ymap')))

        // admin 1 moves a prop, admin 2 moves it again: admin 1's undo must not put the older file back
        const at = file('map_b/stream/map_b.ymap')
        const move = (src, x) => fire('qct:editProp', src, { action: 'move', resource: 'map_b', rel: 'stream/map_b.ymap', hash: 2196508422, pos: [x, 101, 10], by: [1, 0, 0] })
        await move(ADMIN, 104)
        const first = fs.readFileSync(at)
        await move(ADMIN2, 105)
        const second = fs.readFileSync(at)
        assert.ok(!first.equals(second), 'both moves were written')
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(notices().includes('Changes that failed: %d. First: %s'))
        assert.ok(fs.readFileSync(at).equals(second), 'the newer move stays')
        await fire('qct:change', ADMIN2, { action: 'undo' })
        assert.ok(fs.readFileSync(at).equals(first))

        // admin 2 leaves and comes back: the server id is new, the license is the same, the decision stays undoable
        await move(ADMIN2, 105)
        await fire('qct:change', REJOIN, { action: 'undo' })
        assert.ok(!notices().includes('Nothing to undo.'), 'the rejoin keeps its undo history')
        assert.ok(fs.readFileSync(at).equals(first), 'the rejoin can still take its move back')
    } finally {
        delete experimental.editProps
    }
})

test("the editor's undo takes back only what the editor wrote, and next goes on from the place in the list", async () => {
    fresh()
    experimental.editProps = true
    try {
        await fire('qct:scan', ADMIN)
        const c = find('duplicate', 'shared_city.ymap')
        await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
        await fire('qct:change', ADMIN, { action: 'undo', editor: true })
        assert.deepStrictEqual(notices(), ['Nothing to undo in the editor.'])
        assert.ok(!fs.existsSync(file('map_b/stream/shared_city.ymap')), 'a change made in the menu stays')

        const at = file('map_b/stream/map_b.ymap'), before = fs.readFileSync(at)
        await fire('qct:editProp', ADMIN, { action: 'move', resource: 'map_b', rel: 'stream/map_b.ymap', hash: 2196508422, pos: [104, 101, 10], by: [1, 0, 0] })
        assert.ok(!fs.readFileSync(at).equals(before))
        await fire('qct:change', ADMIN, { action: 'undo', editor: true })
        assert.ok(fs.readFileSync(at).equals(before))

        const selected = req => { sent.length = 0; globalThis.source = ADMIN; events['qct:editConflict'](req); return sent.find(m => m.name === 'qct:selected') }
        await fire('qct:open', ADMIN)
        const first = find('double-prop')
        const [, id, place] = selected({ id: first.id }).args
        assert.strictEqual(id, first.id)
        const [, after] = selected({ id: 'gone', next: true, at: place + 1 }).args
        assert.notStrictEqual(after, first.id, 'it goes on from the place, not from the top')
    } finally {
        delete experimental.editProps
    }
})

test('keeping one map in a pair never touches a third map, a locked file or a changed one, and one undo puts all back', async () => {
    fresh()
    const put = (rel, text) => { fs.mkdirSync(path.dirname(file(rel)), { recursive: true }); fs.writeFileSync(file(rel), text) }
    put('map_a/stream/both.ytd', 'a'); put('map_b/stream/both.ytd', 'b')
    put('map_a/stream/three.ytd', 'a3'); put('map_b/stream/three.ytd', 'b3'); put('map_c/stream/three.ytd', 'c3')
    put('map_a/stream/late.ytd', 'a4'); put('map_b/stream/late.ytd', 'b4')
    await fire('qct:scan', ADMIN)
    const ids = results().list.filter(c => c.kind === 'duplicate').map(c => c.id)
    put('map_b/stream/late.ytd', 'changed since the scan')
    await fire('qct:change', ADMIN, { action: 'keepPair', resource: 'map_a', ids })
    assert.ok(!fs.existsSync(file('map_b/stream/both.ytd')) && !fs.existsSync(file('map_b/stream/shared_city.ymap')))
    assert.ok(fs.existsSync(file('map_a/stream/both.ytd')), 'the kept copy stays')
    assert.ok(['map_a', 'map_b', 'map_c'].every(r => fs.existsSync(file(`${r}/stream/three.ytd`))), 'a finding with a third map is left alone')
    assert.strictEqual(fs.readFileSync(file('map_b/stream/late.ytd'), 'utf8'), 'changed since the scan')
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.strictEqual(fs.readFileSync(file('map_b/stream/both.ytd'), 'utf8'), 'b')
    assert.ok(fs.existsSync(file('map_b/stream/shared_city.ymap')))

    await fire('qct:change', ADMIN, { action: 'ignoreMany', ids: ids.slice(0, 2) })
    assert.strictEqual(results().list.filter(c => c.ignored).length, 2)
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.strictEqual(results().list.filter(c => c.ignored).length, 0)
})

test('the editor merges occluders across two maps and paints collision, and Ctrl+Z puts every file back byte for byte', async () => {
    fresh()
    experimental.editProps = true
    const { occluders: O, ymap, ybnedit, ybn: reader } = globalThis.QCT
    const theirsAt = file('map_b/stream/b_occl.ymap'), mineAt = file('map_a/stream/a_occl.ymap')
    const theirs = fs.readFileSync(theirsAt)
    const box = O.boxOf(ymap.parse(theirs).boxOccluders[0])
    fs.writeFileSync(mineAt, O.write(theirs, 0, { ...box, c: [box.c[0] + 10, box.c[1], box.c[2]] }))
    const mine = fs.readFileSync(mineAt)
    const ybnAt = file('map_a/stream/area.ybn'), original = fs.readFileSync(ybnAt)
    const realPaint = ybnedit.paint, realGeometry = reader.geometry
    try {
        await fire('qct:scan', ADMIN)
        await fire('qct:editProp', ADMIN, { action: 'mergeOccluders', resource: 'map_a', rel: 'stream/a_occl.ymap', occluder: 0, pos: [0, 0, 0], by: [0, 0, 0] })
        assert.ok(!fs.readFileSync(mineAt).equals(mine), 'this box grows')
        assert.ok(O.empty(ymap.parse(fs.readFileSync(theirsAt)).boxOccluders[0]), "the other map's box is switched off")
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(mineAt).equals(mine))
        assert.ok(fs.readFileSync(theirsAt).equals(theirs))

        // the fixtures hold no faces: the paint itself is stubbed, the path through main.js is not
        ybnedit.paint = (buf, selection, to) => Buffer.concat([buf, Buffer.from(`painted ${selection.faces.length} ${to.type}`)])
        reader.geometry = () => []
        const paint = () => fire('qct:ybnEdit', ADMIN, { action: 'paint', resource: 'map_a', rel: 'stream/area.ybn', faces: [0, 1], type: 5 })
        await paint()
        assert.ok(fs.readFileSync(ybnAt).equals(Buffer.concat([original, Buffer.from('painted 1 5')])))
        assert.ok(sent.some(m => m.name === 'qct:ybnChanged'))
        await fire('qct:change', ADMIN, { action: 'undo' })
        assert.ok(fs.readFileSync(ybnAt).equals(original))
        fs.appendFileSync(ybnAt, 'by hand')
        await paint()
        assert.ok(notices().includes('The file changed since the scan, scan again.'))
        assert.ok(fs.readFileSync(ybnAt).equals(Buffer.concat([original, Buffer.from('by hand')])), 'a file changed after the scan is not written')
    } finally {
        ybnedit.paint = realPaint
        reader.geometry = realGeometry
        fs.writeFileSync(ybnAt, original)
        fs.rmSync(mineAt, { force: true })
        delete experimental.editProps
    }
})

test('the LOD lights merge removes nothing when the merged file cannot be written', async () => {
    fresh()
    for (const [name, from] of [['lights_a', 'map_a'], ['lights_b', 'map_b']]) {
        const dir = path.join(tmp, 'resources', name)
        fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources', 'lights', from), dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n")
        resources.push({ name, path: dir, manifest: { thisIsAMap: true, replaceLevelMeta: null, dataFiles: [] } })
    }
    experimental.mergeYmaps = true
    const realRename = fs.renameSync, realUnlink = fs.unlinkSync, unlinked = []
    const winner = path.resolve(file('lights_b/stream/quack_lodlights.ymap'))
    try {
        await fire('qct:scan', ADMIN)
        const c = find('duplicate', 'quack_lodlights.ymap')
        assert.ok(c.fixes.some(f => f.type === 'lights'))
        fs.renameSync = (from, to) => {
            if (path.resolve(to) === winner) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
            return realRename(from, to)
        }
        fs.unlinkSync = f => { unlinked.push(String(f)); return realUnlink(f) }
        await fire('qct:change', ADMIN, { action: 'lights', id: c.id })
        fs.renameSync = realRename
        fs.unlinkSync = realUnlink
        assert.deepStrictEqual(unlinked.filter(f => f.includes('lights_a')), [], 'the other copies were never removed')
        for (const n of ['quack_lodlights', 'quack_distlodlights']) assert.ok(fs.existsSync(file(`lights_a/stream/${n}.ymap`)))
    } finally {
        fs.renameSync = realRename
        fs.unlinkSync = realUnlink
        delete experimental.mergeYmaps
        resources.splice(resources.findIndex(r => r.name === 'lights_a'), 2)
    }
})

test('keep and disable leave a copy its manifest names by path', async () => {
    fresh()
    const m = byName('map_b').manifest
    m.dataFiles.push({ type: 'DLC_ITYP_REQUEST', path: 'stream/shared_city.ymap' })
    try {
        await fire('qct:scan', ADMIN)
        const c = find('duplicate', 'shared_city.ymap')
        await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
        assert.ok(fs.existsSync(file('map_b/stream/shared_city.ymap')), 'keep leaves it')
        await fire('qct:change', ADMIN, { action: 'disable', id: c.id, resource: 'map_b', rel: 'stream/shared_city.ymap' })
        assert.ok(fs.existsSync(file('map_b/stream/shared_city.ymap')), 'disable refuses it')
        assert.ok(notices().includes('Its manifest names this file in a data_file line, so it is not removed.'))
        await fire('qct:change', ADMIN, { action: 'disable', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
        assert.ok(!fs.existsSync(file('map_a/stream/shared_city.ymap')), 'a copy no manifest names can still go')
    } finally {
        m.dataFiles.pop()
    }
})

// undo histories are persisted to disk: they survive a full resource restart, not just a rejoin
test('undo histories survive a server restart', async () => {
    fresh()
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
    assert.ok(!fs.existsSync(file('map_b/stream/shared_city.ymap')))
    const histFile = path.join(tmp, 'tool', 'data', 'histories.json')
    assert.ok(fs.existsSync(histFile), 'the undo history was written to disk')
    delete require.cache[require.resolve(path.join(RES, 'server', 'main.js'))]
    require(path.join(RES, 'server', 'main.js'))
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.ok(fs.existsSync(file('map_b/stream/shared_city.ymap')), 'the undo survived the restart')
})

test('an ignore can be taken back after a restart, before any scan', async () => {
    fresh()
    await fire('qct:scan', ADMIN)
    const c = find('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'ignore', id: c.id })
    delete require.cache[require.resolve(path.join(RES, 'server', 'main.js'))]
    require(path.join(RES, 'server', 'main.js'))
    await fire('qct:change', ADMIN, { action: 'undo' })
    assert.ok(!notices().includes('Scan first.'))
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'tool', 'data', 'ignores.json'), 'utf8')), [])
})

// last: it loads main.js again, as a server restart would
test('players get the hidden props as a latent event, capped in total', async () => {
    const data = path.join(tmp, 'tool', 'data')
    fs.mkdirSync(data, { recursive: true })
    const spots = Array.from({ length: 500 }, (_, i) => ({ hash: 1, pos: [i, 0, 0], rot: [0, 0, 0, 1], keep: [i, 0, 0], keepRot: [0, 0, 0, 1] }))
    fs.writeFileSync(path.join(data, 'hides.json'), JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ id: `h${i}`, title: 't', resources: ['map_a'], spots }))))
    delete require.cache[require.resolve(path.join(RES, 'server', 'main.js'))]
    require(path.join(RES, 'server', 'main.js'))
    await fire('qct:requestHides', PLAYER)
    const lists = sent.filter(m => m.name === 'qct:hides')
    assert.strictEqual(lists.length, 1)
    assert.ok(lists[0].latent > 0, 'sent as a latent event')
    assert.strictEqual(lists[0].target, PLAYER)
    assert.strictEqual(lists[0].args[0].reduce((n, h) => n + h.spots.length, 0), 10000)
})

test('keeping one map never removes the only copy that loads, and leaves ignored findings alone', async () => {
    fresh()
    const put = (rel, text) => { fs.mkdirSync(path.dirname(file(rel)), { recursive: true }); fs.writeFileSync(file(rel), text) }
    put('map_a/stream/broken.ymap', 'not a ymap'); put('map_b/stream/broken.ymap', 'nor this')
    put('map_a/stream/quiet.ytd', 'a'); put('map_b/stream/quiet.ytd', 'b')
    put('map_a/stream/twin.ydr', 'same'); put('map_b/stream/twin.ydr', 'same')
    await fire('qct:scan', ADMIN)
    const ids = results().list.filter(c => c.kind === 'duplicate' && c.title !== 'twin.ydr').map(c => c.id)
    const quiet = results().list.find(c => c.title === 'quiet.ytd').id
    await fire('qct:change', ADMIN, { action: 'ignore', id: quiet, on: true })
    await fire('qct:change', ADMIN, { action: 'keepPair', resource: 'map_a', ids })
    assert.ok(fs.existsSync(file('map_b/stream/broken.ymap')), 'the kept copy cannot be read, so the other stays')
    assert.ok(fs.existsSync(file('map_b/stream/quiet.ytd')), 'ignored')
    await fire('qct:change', ADMIN, { action: 'dedupeAll', ids: {} })
    assert.ok(fs.existsSync(file('map_a/stream/twin.ydr')) && fs.existsSync(file('map_b/stream/twin.ydr')), 'a list that arrives empty is nothing, not everything')
})

test('a change says what was done: the editor where it saved, the menu what it changed', async () => {
    fs.cpSync(path.join(__dirname, '..', 'fixtures', 'resources'), path.join(tmp, 'resources'), { recursive: true, force: true })
    experimental.editProps = true
    await fire('qct:scan', ADMIN)
    let listed = results().list
    const find0 = (kind, title) => listed.find(c => c.kind === kind && (!title || c.title === title))
    const said = () => sent.filter(m => m.name === 'qct:notice').map(m => m.args[0])

    sent.length = 0
    globalThis.source = ADMIN
    events['qct:editConflict']({ id: find0('double-prop').id })
    const hit = sent.find(m => m.name === 'qct:selected').args[0][0]
    const ymap = QCT.ymap.parse(fs.readFileSync(file(`${hit.resource}/${hit.rel}`)))
    assert.strictEqual(hit.props, ymap.entities.length, 'how many props "move the whole map" would move')

    await fire('qct:editProp', ADMIN, { action: 'move', resource: hit.resource, rel: hit.rel, hash: hit.hash, pos: hit.pos, by: [1, 0, 0] })
    assert.deepStrictEqual(said()[0], ['Saved in %s. You will see it after a server restart.', hit.resource])

    await fire('qct:scan', ADMIN)
    listed = results().list
    const c = find0('duplicate', 'shared_city.ymap')
    await fire('qct:change', ADMIN, { action: 'keep', id: c.id, resource: 'map_a', rel: 'stream/shared_city.ymap' })
    assert.strictEqual(said()[0][0], 'Done: %s. Restart the server to apply.')
    assert.match(said()[0][1], /^keep: /)
    delete experimental.editProps
})
