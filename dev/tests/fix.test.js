const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { QCT } = require('../load')

function setup() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-fix-'))
    const res = path.join(tmp, 'res')
    fs.mkdirSync(path.join(res, 'stream'), { recursive: true })
    fs.writeFileSync(path.join(res, 'stream', 'a.ymap'), 'original')
    return { tmp, res, fixer: QCT.fixer(path.join(tmp, 'data'), name => name === 'res' ? res : null), file: path.join(res, 'stream', 'a.ymap') }
}

// a file the server holds open: it cannot be replaced, only written in place
function hold() {
    const real = fs.renameSync
    fs.renameSync = (from, to) => {
        if (from.endsWith('.qct-tmp')) throw Object.assign(new Error('held'), { code: 'EPERM' })
        return real(from, to)
    }
    return () => { fs.renameSync = real }
}

test('a full disk leaves the file as it was', () => {
    const { tmp, fixer, file } = setup()
    const { id } = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }], 'x')
    const real = fs.writeFileSync
    fs.writeFileSync = (target, data, ...rest) => {
        if (!String(target).endsWith('.qct-tmp')) return real(target, data, ...rest)
        real(target, 'ha')
        throw Object.assign(new Error('ENOSPC: disk full'), { code: 'ENOSPC' })
    }
    try {
        assert.strictEqual(fixer.restore(id).errors.length, 1)
    } finally {
        fs.writeFileSync = real
    }
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'changed')
    assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['a.ymap'])
    assert.strictEqual(fixer.restore(id).errors.length, 0)
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('an edit is not restored over a later removal, and repeating it makes no backup', () => {
    const { tmp, fixer, file } = setup()
    const change = { type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }
    const edited = fixer.apply([change], 'x').id
    assert.strictEqual(fixer.apply([change], 'x').changed, 0)
    const removed = fixer.apply([{ type: 'remove', resource: 'res', rel: 'stream/a.ymap' }], 'x').id
    assert.strictEqual(fixer.restore(edited).errors.length, 1)
    assert.ok(!fs.existsSync(file))
    assert.strictEqual(fixer.restore(removed).errors.length, 0)
    assert.strictEqual(fixer.restore(edited).errors.length, 0)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original')
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('restore does not overwrite a newer file', () => {
    const { tmp, fixer, file } = setup()
    const { id } = fixer.apply([{ type: 'remove', resource: 'res', rel: 'stream/a.ymap' }], 'x')
    fs.writeFileSync(file, 'a newer version')
    const out = fixer.restore(id)
    assert.strictEqual(out.errors.length, 1)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'a newer version')
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('an edit is restorable', () => {
    const { tmp, fixer, file } = setup()
    const { id } = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }], 'x')
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'changed')
    assert.strictEqual(fixer.restore(id).errors.length, 0)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original')
    assert.strictEqual(fixer.list()[0].restored, true)
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a write that fails halfway keeps its backup, and restore repairs the file', () => {
    const { tmp, fixer, file } = setup()
    const real = fs.writeFileSync
    const release = hold()
    fs.writeFileSync = (target, data, ...rest) => {
        if (target !== file) return real(target, data, ...rest)
        real(target, 'ha')
        throw new Error('ENOSPC: disk full')
    }
    let out
    try {
        out = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }], 'x')
    } finally {
        fs.writeFileSync = real
        release()
    }
    assert.strictEqual(out.errors.length, 1)
    const half = fs.readFileSync(file)
    fs.writeFileSync(file, 'reinstalled by the admin')
    assert.strictEqual(fixer.restore(fixer.list()[0].id).errors.length, 1)
    fs.writeFileSync(file, half)
    assert.strictEqual(fixer.restore(fixer.list()[0].id).errors.length, 0)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original')
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a removal that depends on a failed write does not run', () => {
    const { tmp, fixer, file } = setup()
    const out = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', sha1: 'stale', content: Buffer.from('new') },
        { type: 'remove', resource: 'res', rel: 'stream/a.ymap', needsPrevious: true }], 'merge')
    assert.strictEqual(out.changed, 0)
    assert.ok(fs.existsSync(file))
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a crash in the middle of a write can still be restored', () => {
    const { tmp, fixer, file } = setup()
    const real = fs.writeFileSync
    const release = hold()
    let dead = false
    // the process dies: the file is cut and nothing after it reaches the disk
    fs.writeFileSync = (target, data, ...rest) => {
        if (dead) throw new Error('dead')
        if (target !== file) return real(target, data, ...rest)
        real(target, 'ha')
        dead = true
        throw new Error('crash')
    }
    try {
        fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }], 'x')
    } catch {} finally {
        fs.writeFileSync = real
        release()
    }
    assert.strictEqual(fixer.restore(fixer.list()[0].id).errors.length, 0)
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original')
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('paths cannot leave the resource, and a failed change leaves no bundle', () => {
    const { tmp, fixer } = setup()
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'x')
    const out = fixer.apply([{ type: 'remove', resource: 'res', rel: '../outside.txt' }], 'x')
    assert.strictEqual(out.changed, 0)
    assert.ok(fs.existsSync(path.join(tmp, 'outside.txt')))
    assert.deepStrictEqual(fixer.list(), [])
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a damaged store is set aside, not overwritten', () => {
    const { tmp, fixer } = setup()
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'data', 'ignores.json'), '{ broken')
    assert.deepStrictEqual(fixer.ignores.load(), [])
    assert.ok(fs.readdirSync(path.join(tmp, 'data')).some(f => f.startsWith('ignores.json.bad-')))
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('manifest lines are added once, keeping the line endings', () => {
    const once = QCT.addManifestLines(Buffer.from("fx_version 'cerulean'\r\n"), ["this_is_a_map 'yes'"])
    assert.ok(once.includes("\r\nthis_is_a_map 'yes'\r\n"))
    assert.strictEqual(QCT.addManifestLines(once, ["this_is_a_map 'yes'"]), once)
})

test('manifest lines go in as UTF-8 and the rest keeps its bytes', () => {
    // an ANSI file ending in a byte that latin1 counts as a space
    const ansi = Buffer.from("-- obrigado \xe0", 'latin1')
    const line = "data_file 'DLC_ITYP_REQUEST' 'stream/上海.ytyp'"
    const out = QCT.addManifestLines(ansi, [line])
    assert.ok(out.subarray(0, ansi.length).equals(ansi))
    assert.ok(out.includes(Buffer.from(line)))
    assert.strictEqual(QCT.addManifestLines(out, [line]), out)
})

// counts the manifest and hides.json reads while fn runs
function reads(fn) {
    const real = fs.readFileSync, realDir = fs.readdirSync
    let n = 0
    fs.readFileSync = (f, ...rest) => { if (/manifest\.json$|hides\.json$/.test(String(f))) n++; return real(f, ...rest) }
    fs.readdirSync = (...args) => { n++; return realDir(...args) }
    try { fn() } finally { fs.readFileSync = real; fs.readdirSync = realDir }
    return n
}

test('the backup list is read from disk once, then kept up to date in memory', () => {
    const { tmp, res, fixer } = setup()
    const one = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('one') }], 'first')
    fs.writeFileSync(path.join(res, 'stream', 'b.ymap'), 'b')
    const two = fixer.apply([{ type: 'remove', resource: 'res', rel: 'stream/b.ymap' }], 'second')
    // a new fixer, as after a server restart, reads what is on disk
    const fresh = QCT.fixer(path.join(tmp, 'data'), name => name === 'res' ? res : null)
    assert.deepStrictEqual(fresh.list().map(b => b.id).sort(), [one.id, two.id].sort())
    assert.strictEqual(reads(() => fresh.list()), 0, 'a second look reads nothing')
    // restore reads its own manifest only, and the list shows it restored
    assert.strictEqual(reads(() => assert.strictEqual(fresh.restore(two.id).errors.length, 0)), 1)
    assert.strictEqual(fresh.list().find(b => b.id === two.id).restored, true)
    const three = fresh.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('three') }], 'third')
    assert.deepStrictEqual(fresh.list().map(b => b.summary).sort(), ['first', 'second', 'third'])
    assert.ok(three.id && fresh.list().some(b => b.id === three.id))
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('hides.json is read once and written on save', () => {
    const { tmp, fixer } = setup()
    assert.deepStrictEqual(fixer.hides.load(), [])
    fixer.hides.save([{ id: 'x', spots: [] }])
    assert.strictEqual(reads(() => assert.deepStrictEqual(fixer.hides.load(), [{ id: 'x', spots: [] }])), 0)
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'hides.json'), 'utf8')), [{ id: 'x', spots: [] }])
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('a blocked backup names the change that has to be restored first', () => {
    const { tmp, fixer } = setup()
    const edited = fixer.apply([{ type: 'edit', resource: 'res', rel: 'stream/a.ymap', content: Buffer.from('changed') }], 'first').id
    const removed = fixer.apply([{ type: 'remove', resource: 'res', rel: 'stream/a.ymap' }], 'second').id
    const blocked = fixer.list().find(b => b.id === edited)
    assert.strictEqual(blocked.blocked, true)
    assert.strictEqual(blocked.blockedBy, removed)
    fs.rmSync(tmp, { recursive: true, force: true })
})
