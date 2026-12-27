// The .ytd reader and the texture checks. REAL_MAPS=<folder>[;<folder>] compares the reader with CodeWalker
// on every .ytd there; skipped without CodeWalker (CODEWALKER=<folder>) or without files.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT, RES } = require('../load')
require(path.join(RES, 'server/lib/ytd.js'))
require(path.join(RES, 'server/textures.js'))

// one-texture dictionary, laid out by hand
function dictionary() {
    const d = Buffer.alloc(0x200 + 512 * 512) // system part, then the top level's pixels (systemFlags 0)
    d.writeUInt32LE(0x60000200, 0x50 + 0x70)
    d.writeUInt32LE(0x50000040, 0x30)
    d.writeUInt16LE(1, 0x38)
    d.writeUInt32LE(0x50000050, 0x40)
    d.writeUInt32LE(0x500000f0, 0x50 + 0x28)
    d.writeUInt16LE(1024, 0x50 + 0x50)
    d.writeUInt16LE(512, 0x50 + 0x52)
    d.writeUInt16LE(512, 0x50 + 0x56)
    d.writeUInt32LE(0x31545844, 0x50 + 0x58)
    d.writeUInt8(2, 0x50 + 0x5d)
    d.write('wall\0', 0xf0)
    return d
}
const fixture = (version = 13, d = dictionary()) => QCT.rsc7.pack({ version, graphicsFlags: 0 }, 0, d)
const HASH = require('crypto').createHash('md5').update(Buffer.alloc(512 * 512)).digest('hex')

test('a picture is decoded from the first mip that is small enough', () => {
    const d = Buffer.concat([dictionary(), Buffer.alloc(65536)])
    // the top level stays black; the mip after it is pure red with an alpha-less DXT1 block
    for (let o = 0x200 + 1024 * 256; o + 8 <= d.length; o += 8) d.writeUInt16LE(0xf800, o) // the second mip
    const p = QCT.ytd.picture(fixture(13, d), 'wall', 512)
    assert.deepStrictEqual([p.width, p.height, ...p.rgba.subarray(0, 4)], [512, 256, 255, 0, 0, 255])
    assert.strictEqual(QCT.ytd.picture(fixture(13, d), 'wall', 64), null, 'no mip that small')
    assert.strictEqual(QCT.ytd.picture(fixture(13, d), 'absent'), null)
})

test('reads a texture, refuses other files', () => {
    assert.deepStrictEqual(QCT.ytd.parse(fixture()), [{ name: 'wall', width: 1024, height: 512, format: 'DXT1', levels: 2, bytes: 327680, hash: HASH }])
    assert.throws(() => QCT.ytd.parse(fixture(5)), /gen8/)
    assert.throws(() => QCT.ytd.parse(Buffer.from('not a resource, not at all')), /RSC7/)
})

test('survives truncated, random and hostile files', { timeout: 10000 }, () => {
    let seed = 1
    const random = n => Buffer.from({ length: n }, () => (seed = (seed * 48271) % 2147483647) & 0xff)
    const safe = buf => {
        try {
            assert.ok(Array.isArray(QCT.ytd.parse(buf)))
        } catch (e) {
            assert.ok(e.code !== 'ERR_ASSERTION' && typeof e.message === 'string', e.message)
        }
    }
    const d = dictionary(), whole = fixture()
    for (let n = 0; n < 0x200; n++) safe(fixture(13, d.subarray(0, n)))
    for (let n = 0; n < whole.length; n += 7) safe(whole.subarray(0, n))
    for (let i = 0; i < 200; i++) {
        safe(random(i))
        safe(fixture(13, random(i * 8)))
        const bent = Buffer.from(d)
        random(2).copy(bent, random(2).readUInt16LE() % 0x1fe)
        safe(fixture(13, bent))
    }
    // 65535 entries, all the same texture, its name never ending
    const many = Buffer.alloc(0x100000, 0x41)
    d.copy(many, 0, 0, 0x200)
    many.writeUInt16LE(0xffff, 0x38)
    many.writeUInt32LE(0x50001000, 0x30)
    for (let i = 0; i < 0xffff; i++) many.writeBigUInt64LE(0x50000050n, 0x1000 + i * 8)
    many.writeUInt32LE(0x500f0000, 0x50 + 0x28)
    assert.throws(() => QCT.ytd.parse(fixture(13, many)), /pixel data/)
})

test('flags each kind of texture problem once', () => {
    const t = (name, width, format, levels, bytes = 1000) => ({ name, width, height: width, format, levels, bytes })
    const file = (resource, rel, textures) => ({ resource, rel, name: rel, textures })
    const found = QCT.textureProblems([
        file('a', '1.ytd', [t('big', 4096, 'DXT1', 9), t('flat', 1024, 'DXT5', 1), t('raw', 2048, 'A8R8G8B8', 9), t('Same', 256, 'DXT1', 5, 2 * 1048576)]),
        file('a', '2.ytd', [t('same', 256, 'DXT1', 5, 2 * 1048576), t('fat', 512, 'DXT1', 5, 17 * 1048576)]),
        file('b', '4.ytd', [{ ...t('small', 512, 'DXT1', 1), hash: 'other pixels' }]),
        file('b', '3.ytd', [t('same', 256, 'DXT1', 5, 2 * 1048576), t('script_rt_dials', 2048, 'A8R8G8B8', 1), t('small', 512, 'DXT1', 1), t('icon', 1024, 'A8R8G8B8', 5)])
    ])
    assert.deepStrictEqual(found.map(p => [p.type, p.resource, p.rel, p.textures]), [
        ['huge', 'a', '1.ytd', ['big']],
        ['nomips', 'a', '1.ytd', ['flat']],
        ['uncompressed', 'a', '1.ytd', ['raw']],
        ['heavy', 'a', '2.ytd', ['fat', 'same']],
        ['duplicate', 'a', '1.ytd', ['Same']]
    ])
})

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
const files = (process.env.REAL_MAPS || '').split(path.delimiter).filter(Boolean).flatMap(walk).filter(f => /\.ytd$/i.test(f))
const skip = (!fs.existsSync(path.join(cw, 'CodeWalker.Core.dll')) && 'CodeWalker not found') || (!files.length && 'no .ytd in REAL_MAPS')

test('textures match CodeWalker', { skip }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-'))
    let out
    try {
        const list = path.join(tmp, 'files.txt')
        fs.writeFileSync(list, files.join('\n'))
        out = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-ytd.ps1'), list],
            { maxBuffer: 1 << 28 }).toString())
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
    assert.strictEqual(out.length, files.length)
    const order = (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : a.width - b.width
    let textures = 0, unread = 0
    for (const theirs of out) {
        const buf = fs.readFileSync(theirs.file)
        if (theirs.error) {
            assert.throws(() => QCT.ytd.parse(buf), undefined, `${theirs.file}: ${theirs.error}`)
            unread++
            continue
        }
        const mine = QCT.ytd.parse(buf)
        assert.deepStrictEqual(mine.sort(order), theirs.textures.sort(order), theirs.file)
        textures += mine.length
    }
    console.log(`compared ${files.length} files, ${textures} textures, ${unread} unreadable by both`)
})
