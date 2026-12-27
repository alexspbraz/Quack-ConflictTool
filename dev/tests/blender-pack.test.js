// "Prepare for Blender": the package holds exact copies, leaves the originals alone and lists locked files.
const test = require('node:test')
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { scanFolder } = require('../scan-folder')
const QCT = globalThis.QCT

const fixtures = path.join(__dirname, '..', 'fixtures', 'resources')
const scripts = path.join(__dirname, '..', '..', 'Quack-ConflictTool', 'blender')

test('a package for Blender has exact copies, the steps and the opener', async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-pack-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const res = path.join(tmp, 'res')
    fs.cpSync(fixtures, res, { recursive: true })
    const { scan, conflicts } = await scanFolder(res)
    const rootOf = name => scan.resources.find(r => r.name === name).path
    const c = conflicts.find(c => c.kind === 'duplicate' && c.ext === 'ybn')
    assert.ok(QCT.blenderable(c))
    assert.ok(!conflicts.some(c => c.kind === 'manifest' && QCT.blenderable(c)))
    // one of the two copies is locked
    fs.writeFileSync(QCT.inside(rootOf(c.items[1].resource), c.items[1].rel), 'FXAP locked')
    const out = path.join(tmp, 'out')
    const done = QCT.blenderPack(scan, c, rootOf, out, scripts)
    const files = JSON.parse(fs.readFileSync(path.join(out, 'files.json')))
    assert.strictEqual(done.copied, files.length)
    assert.ok(done.locked >= 1)
    for (const f of files) {
        assert.ok(!/(^|\/)stream\//.test(f.copy))
        assert.ok(fs.readFileSync(path.join(out, f.copy)).equals(fs.readFileSync(path.join(rootOf(f.resource), f.rel))), f.copy)
    }
    const steps = fs.readFileSync(path.join(out, 'STEPS.md'), 'utf8')
    assert.ok(steps.includes(c.items[1].rel) && steps.includes('Locked'))
    assert.ok(steps.includes('remove the other copy'))
    const other = path.join(tmp, 'other')
    QCT.blenderPack(scan, { ...c, kind: 'collision-overlap' }, rootOf, other, scripts)
    assert.ok(fs.readFileSync(path.join(other, 'STEPS.md'), 'utf8').includes('remove nothing'))
    for (const name of ['open.py', 'open.cmd', 'keep_both_sides.py']) assert.ok(fs.existsSync(path.join(out, name)), name)
    assert.match(fs.readFileSync(path.join(out, 'STEPS.md'), 'utf8'), /## With CodeWalker instead/)
    // one copy is locked: there is nothing to merge
    assert.ok(!fs.existsSync(path.join(out, 'fix.py')))
})

test('two copies of a collision file also get the script that merges them', async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-fix-'))
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
    const { scan, conflicts } = await scanFolder(fixtures)
    const rootOf = name => scan.resources.find(r => r.name === name).path
    const c = conflicts.find(c => c.kind === 'duplicate' && c.ext === 'ybn')
    QCT.blenderPack(scan, c, rootOf, tmp, scripts)
    for (const name of ['fix.py', 'fix.cmd', 'merge_collision.py', 'sollumz_setup.py']) assert.ok(fs.existsSync(path.join(tmp, name)), name)
    const fix = JSON.parse(fs.readFileSync(path.join(tmp, 'fix.json')))
    assert.strictEqual(fix.copies.length, c.items.length)
    for (const f of fix.copies) assert.strictEqual(f.shapes, QCT.ybn.parse(fs.readFileSync(path.join(tmp, f.copy))).tris)
    assert.match(fs.readFileSync(path.join(tmp, 'STEPS.md'), 'utf8'), /fix\.cmd/)
})
