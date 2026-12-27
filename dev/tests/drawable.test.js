// Model merging (.ydd, .ydr, .yft). Hand-made files check the merge and its refusals anywhere; with CodeWalker
// (CODEWALKER=<folder>) and REAL_MAPS=<folder>[;<folder>] every real .ydr is moved and merged and CodeWalker
// must read the same models back, and a .ydd is made with CodeWalker, and .yft files
// (and the game test copies) are merged with themselves.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT, RES } = require('../load')
require(path.join(RES, 'server/drawable.js'))

const P = 0x50000000
// one drawable at base: a shader, one model with one 3-vertex geometry, box lo..hi, optional one-bone skeleton
function drawableAt(d, base, { shader = 0x1234, layout = 0x59, lo = -1, hi = 1, bones = 0, lights = 0 } = {}) {
    const w32 = (v, o) => d.writeUInt32LE(v >>> 0, base + o), p = (o, to) => w32(P + base + to, o)
    for (let k = 0; k < 3; k++) {
        d.writeFloatLE(lo, base + 0x30 + k * 4)
        d.writeFloatLE(hi, base + 0x40 + k * 4)
        d.writeFloatLE((lo + hi) / 2, base + 0x20 + k * 4)
    }
    d.writeFloatLE((hi - lo), base + 0x2c)
    p(0x10, 0xd0)
    p(0x50, 0x150)
    p(0xa0, 0x150)
    d.writeFloatLE(100, base + 0x70)
    w32(0xff01, 0x80)
    // shader group, shader array, shader
    p(0xd0 + 0x10, 0x110)
    d.writeUInt16LE(1, base + 0xd0 + 0x18)
    d.writeUInt16LE(1, base + 0xd0 + 0x1a)
    p(0x110, 0x120)
    w32(shader, 0x120 + 0x18)
    // LOD list, model array, model
    p(0x150, 0x160)
    d.writeUInt16LE(1, base + 0x158)
    d.writeUInt16LE(1, base + 0x15a)
    p(0x160, 0x170)
    p(0x170 + 0x08, 0x1a0)
    d.writeUInt16LE(1, base + 0x170 + 0x10)
    d.writeUInt16LE(1, base + 0x170 + 0x12)
    p(0x170 + 0x18, 0x1b0)
    p(0x170 + 0x20, 0x1d0)
    p(0x1a0, 0x1e0)
    // geometry, vertex buffer, index buffer, layout, vertices, indices
    p(0x1e0 + 0x18, 0x280)
    p(0x1e0 + 0x38, 0x300)
    d.writeUInt16LE(3, base + 0x1e0 + 0x60)
    d.writeUInt16LE(12, base + 0x1e0 + 0x70)
    p(0x1e0 + 0x78, 0x380)
    d.writeUInt16LE(12, base + 0x280 + 0x08)
    p(0x280 + 0x10, 0x380)
    w32(3, 0x280 + 0x18)
    p(0x280 + 0x20, 0x380)
    p(0x280 + 0x30, 0x360)
    w32(3, 0x300 + 0x08)
    p(0x300 + 0x10, 0x3c0)
    w32(layout, 0x360)
    d.writeUInt16LE(12, base + 0x364)
    if (bones) {
        p(0x18, 0x400)
        p(0x400 + 0x20, 0x480)
        d.writeUInt16LE(bones, base + 0x400 + 0x5e)
        d.writeUInt16LE(0xbeef, base + 0x480 + 0x44)
        d.writeInt16LE(-1, base + 0x480 + 0x32)
    }
    if (lights) {
        p(0xb0, 0x500)
        d.writeUInt16LE(lights, base + 0xb8)
        d.writeUInt16LE(lights, base + 0xba)
        d.fill(lights, base + 0x500, base + 0x500 + 0xa8 * lights)
    }
}
const SIZE = 0x700
const resource = (version, d) => QCT.rsc7.pack({ version, graphicsFlags: QCT.rsc7.onePageFlags(0, version & 15) }, QCT.rsc7.onePageFlags(d.length, version >>> 4), d)
function ydr(opts) {
    const d = Buffer.alloc(SIZE)
    drawableAt(d, 0, opts)
    return resource(165, d)
}
// a dictionary of drawables, each { hash, ...drawableAt options }
function ydd(list) {
    const d = Buffer.alloc(0x100 + list.length * SIZE)
    d.writeUInt32LE(P + 0x40, 0x20)
    d.writeUInt32LE(P + 0x80, 0x30)
    for (const o of [0x28, 0x2a, 0x38, 0x3a]) d.writeUInt16LE(list.length, o)
    list.forEach((e, i) => {
        d.writeUInt32LE(e.hash, 0x40 + i * 4)
        d.writeUInt32LE(P + 0x100 + i * SIZE, 0x80 + i * 8)
        drawableAt(d, 0x100 + i * SIZE, e)
    })
    return resource(165, d)
}

// what the merged file holds, read by hand
function read(buf, base = 0) {
    const { data, systemFlags } = QCT.rsc7.parse(buf), system = QCT.rsc7.sizeFromFlags(systemFlags)
    const at = o => QCT.rsc7.resolve(data.readUInt32LE(o), system)
    const group = at(base + 0x10), shaders = data.readUInt16LE(group + 0x18)
    const list = at(base + 0x50), n = data.readUInt16LE(list + 8)
    const models = [...Array(n)].map((_, i) => {
        const m = at(at(list) + i * 8)
        return { vertices: data.readUInt16LE(at(at(m + 8)) + 0x60), shader: data.readUInt32LE(at(at(group + 0x10) + data.readUInt16LE(at(m + 0x20)) * 8) + 0x18) }
    })
    const box = [0x30, 0x40].map(o => data.readFloatLE(base + o))
    return { shaders, models, box, high: data.readUInt32LE(base + 0x50) === data.readUInt32LE(base + 0xa0), lights: data.readUInt16LE(base + 0xb8) }
}

test('a .ydr merge holds both models, each with its own shader', () => {
    const out = QCT.drawable.merge('ydr', ydr({ shader: 0xa }), ydr({ shader: 0xb, lo: 0, hi: 3, lights: 2 }))
    assert.deepStrictEqual(read(out.file), {
        shaders: 2,
        models: [{ vertices: 3, shader: 0xa }, { vertices: 3, shader: 0xb }],
        box: [-1, 3], high: true, lights: 2
    })
    // the walker follows every pointer of the result inside its bounds
    assert.ok(QCT.drawable.pointers(out.file, 'ydr').length > 20)
})

test('refuses fragments it cannot merge', () => {
    assert.throws(() => QCT.drawable.merge('yft', ydr(), ydr()), /gen8 \.yft/)
})

// one rigid part hung from a bone: a second bone one metre up, with its own tag
function boned(tag, opts) {
    const d = Buffer.alloc(SIZE)
    drawableAt(d, 0, { ...opts, bones: 2 })
    const bone = 0x480 + 0x50
    for (const [o, v] of [[0x0c, 1], [0x18, 1], [0x20, 1], [0x24, 1], [0x28, 1]]) d.writeFloatLE(v, bone + o)
    for (const o of [0x0c, 0x20, 0x24, 0x28]) d.writeFloatLE(1, 0x480 + o)
    d.writeUInt16LE(tag, bone + 0x44)
    d.writeInt16LE(0, bone + 0x32)
    for (let k = 0; k < 3; k++) [-1, 1].forEach((v, end) => d.writeFloatLE(v, 0x1b0 + end * 16 + k * 4)) // the part's box
    d.writeUInt32LE(1 << 24, 0x170 + 0x28) // the model hangs from bone 1
    d.writeUInt32LE(1, 0x360) // the layout: positions only, as three floats
    d.writeBigUInt64LE(6n, 0x368)
    return resource(165, d)
}
// the parts of a merged file: the bone each hangs from, and the height of its first vertex
function parts(buf) {
    const { data, systemFlags } = QCT.rsc7.parse(buf), system = QCT.rsc7.sizeFromFlags(systemFlags)
    const at = o => QCT.rsc7.resolve(data.readUInt32LE(o), system)
    const l = at(0x50)
    return [...Array(data.readUInt16LE(l + 8))].map((_, i) => {
        const m = at(at(l) + i * 8), vb = at(at(at(m + 8)) + 0x18)
        return [data.readUInt32LE(m + 0x28) >>> 24, data.readFloatLE(at(vb + 0x10) + 8)]
    })
}

test('different skeletons: the first is kept, parts of the second go to the same bone or are written where theirs stood', () => {
    const same = QCT.drawable.merge('ydr', boned(7), boned(7, { shader: 0xb }))
    assert.deepStrictEqual(parts(same.file), [[1, 0], [1, 0]])
    const other = QCT.drawable.merge('ydr', boned(7), boned(9, { shader: 0xb }))
    assert.deepStrictEqual(parts(other.file), [[1, 0], [0, 1]])
    assert.ok(other.notes.some(n => /skeletons differ/.test(n)))
    // parts written where their bone stood stay inside the drawable's own box, or the game stops drawing them early
    const merged = QCT.rsc7.parse(other.file).data
    assert.ok(merged.readFloatLE(0x48) >= 2, `box top ${merged.readFloatLE(0x48)}`)
    assert.deepStrictEqual(parts(QCT.drawable.merge('ydr', ydr(), boned(9, { shader: 0xb })).file)[1], [0, 1])
    const skinned = QCT.rsc7.parse(boned(9)), system = Buffer.from(skinned.data)
    system.writeUInt32LE(0x01000100, 0x170 + 0x28)
    assert.throws(() => QCT.drawable.merge('ydr', boned(7), resource(165, system)), e => e.refused && /skinned/.test(e.message))
    assert.ok(QCT.drawable.pointers(other.file, 'ydr').length > 20)
})

test('the faces of a model are read where its parts stand', () => {
    const file = QCT.rsc7.parse(boned(7)), d = Buffer.from(file.data)
    // one triangle: an index list of 0, 1, 2 for the part, which hangs one metre up
    d.writeUInt32LE(P + 0x600, 0x1e0 + 0x38)
    d.writeUInt32LE(3, 0x600 + 0x08)
    d.writeUInt32LE(P + 0x640, 0x600 + 0x10)
    for (const i of [0, 1, 2]) d.writeUInt16LE(i, 0x640 + i * 2)
    const faces = QCT.drawable.triangles(resource(165, d), 'ydr')
    assert.strictEqual(faces.length, 1)
    assert.deepStrictEqual(faces[0].map(v => v[2]), [1, 1, 1])
})

test('the copy that loads keeps its moving parts when only the other has collision', () => {
    const file = QCT.rsc7.parse(boned(9, { shader: 0xb })), d = Buffer.from(file.data)
    d.writeUInt32LE(P + 0x600, 0xc8)
    const out = QCT.drawable.merge('ydr', boned(7), resource(165, d))
    assert.deepStrictEqual(parts(out.file)[0], [1, 0], 'the first stays on its bone')
    assert.ok(out.notes.some(n => /collision is not kept/.test(n)))
})

test('one shader with two vertex layouts merges: each part keeps its own', () => {
    assert.doesNotThrow(() => QCT.drawable.merge('ydr', ydr(), ydr({ layout: 0x5b })))
})

// a fragment: its drawable at 0x200, a block standing in for the physics at 0x80
function yft({ physics = true, lamps = 0, extra = false, ...opts }) {
    const d = Buffer.alloc(0x200 + SIZE + 0x200)
    d.writeUInt32LE(P + 0x200, 0x30)
    if (physics) d.writeUInt32LE(P + 0x80, 0xf0)
    if (lamps) {
        d.writeUInt32LE(P + 0x200 + SIZE, 0x110)
        d.writeUInt16LE(lamps, 0x118)
        d.writeUInt16LE(lamps, 0x11a)
        d.fill(lamps, 0x200 + SIZE, 0x200 + SIZE + 0xa8 * lamps)
    }
    if (extra) d.writeUInt32LE(P + 0x80, 0x38)
    d.fill(7, 0x80, 0xc0)
    drawableAt(d, 0x200, opts)
    return resource(162, d)
}

test('a .yft merge adds the drawn models, grows the sphere and leaves the first file\'s physics alone', () => {
    const a = yft({ shader: 0xa }), out = QCT.drawable.merge('yft', a, yft({ shader: 0xb, lo: 0, hi: 9 }))
    const data = buf => QCT.rsc7.parse(buf).data
    const before = data(a), after = data(out.file)
    assert.deepStrictEqual(read(out.file, 0x200).models.map(m => m.shader), [0xa, 0xb])
    assert.ok(after.subarray(0x80, 0xc0).equals(before.subarray(0x80, 0xc0)) && after.readUInt32LE(0xf0) === before.readUInt32LE(0xf0), 'physics')
    assert.ok(after.subarray(0x20, 0x30).equals(after.subarray(0x220, 0x230)), 'the fragment sphere is the merged drawable\'s')
    assert.ok(after.readFloatLE(0x2c) > 5)
    assert.ok(out.notes.some(n => /physics is not kept/.test(n)))
    assert.ok(QCT.drawable.pointers(out.file, 'yft').length > 10)
    const said = (first, second) => QCT.drawable.merge('yft', yft(first), yft(second)).notes.join()
    assert.match(said({ physics: false }, {}), /physics is not kept/)
    assert.doesNotMatch(said({}, { physics: false }), /physics|lights/)
    assert.match(said({}, { extra: true }), /extra parts are not kept/)
    assert.doesNotMatch(said({ extra: true }, {}), /extra parts/)
    const lit = QCT.rsc7.parse(QCT.drawable.merge('yft', yft({ lamps: 1 }), yft({ lamps: 2 })).file)
    const lamps = QCT.rsc7.resolve(lit.data.readUInt32LE(0x110), QCT.rsc7.sizeFromFlags(lit.systemFlags))
    assert.strictEqual(lit.data.readUInt16LE(0x118), 3)
    assert.deepStrictEqual([0, 1, 2].map(i => lit.data[lamps + i * 0xa8]), [1, 2, 2])
})

test('a .ydd merge adds the missing drawables, sorted by hash, and keeps the first copy of shared ones', () => {
    const out = QCT.drawable.merge('ydd', ydd([{ hash: 30 }, { hash: 10, shader: 0xa }]), ydd([{ hash: 10, shader: 0xb }, { hash: 20, shader: 0xc }]))
    assert.strictEqual(out.added, 1)
    const { data, systemFlags } = QCT.rsc7.parse(out.file), system = QCT.rsc7.sizeFromFlags(systemFlags)
    const at = o => QCT.rsc7.resolve(data.readUInt32LE(o), system)
    const hashes = [0, 1, 2].map(i => data.readUInt32LE(at(0x20) + i * 4))
    assert.deepStrictEqual(hashes, [10, 20, 30])
    assert.deepStrictEqual([0, 1, 2].map(i => read(out.file, at(at(0x30) + i * 8)).models[0].shader), [0xa, 0xc, 0x1234])
    assert.ok(QCT.drawable.pointers(out.file, 'ydd').length > 40)
    assert.throws(() => QCT.drawable.merge('ydd', ydd([{ hash: 10 }]), ydd([{ hash: 10 }])), /nothing to merge/)
    // a dictionary drawable with its own collision cannot be moved
    const withBound = QCT.rsc7.parse(ydd([{ hash: 5 }]))
    const d = Buffer.from(withBound.data)
    d.writeUInt32LE(P + 0x100, 0x100 + 0xc8)
    assert.throws(() => QCT.drawable.merge('ydd', ydd([{ hash: 10 }]), QCT.rsc7.write(withBound, d)), /own collision/)
})

test('survives truncated, random and hostile files', { timeout: 20000 }, () => {
    let seed = 7
    const random = n => Buffer.from({ length: n }, () => (seed = (seed * 48271) % 2147483647) & 0xff)
    const safe = (type, a, b) => {
        try {
            assert.ok(Buffer.isBuffer(QCT.drawable.merge(type, a, b).file))
        } catch (e) {
            assert.ok(e instanceof Error && !(e instanceof RangeError) && e.code !== 'ERR_ASSERTION', e.stack)
        }
    }
    const good = ydr(), plain = QCT.rsc7.parse(good).data, dict = QCT.rsc7.parse(ydd([{ hash: 1 }, { hash: 2 }])).data
    for (let n = 0; n < good.length; n += 5) safe('ydr', good, good.subarray(0, n))
    for (let i = 0; i < 300; i++) {
        safe('ydr', random(i), good)
        for (const [type, d] of [['ydr', plain], ['ydd', dict]]) {
            const bent = Buffer.from(d)
            for (let k = 0; k < 4; k++) random(4).copy(bent, random(4).readUInt32LE() % (bent.length - 4))
            safe(type, resource(165, Buffer.from(d)), resource(165, bent))
            safe(type, resource(165, bent), resource(165, Buffer.from(d)))
        }
    }
    // a pointer list that loops back on itself
    const loop = Buffer.from(plain)
    loop.writeUInt32LE(P + 0x400, 0x18)
    loop.writeUInt16LE(1, 0x400 + 0x18)
    loop.writeUInt32LE(P + 0x420, 0x400 + 0x10)
    loop.writeUInt32LE(P + 0x430, 0x420)
    loop.writeUInt32LE(P + 0x430, 0x430 + 8)
    assert.doesNotThrow(() => QCT.drawable.pointers(resource(165, loop), 'ydr'))
})

// ---- against CodeWalker ----

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
const real = (process.env.REAL_MAPS || '').split(path.delimiter).filter(Boolean).flatMap(walk)
// escrowed files start with FXAP and cannot be read by anyone, the tool only lists them
const open4 = f => { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.toString() === 'RSC7' }
const props = path.join(process.env.QCT_TESTSERVER || path.join(__dirname, '..', '..', '..', '_testserver'), 'data', 'gameprops')
const ydrs = real.filter(f => /\.ydr$/i.test(f) && open4(f))
const yfts = real.concat(fs.existsSync(props) ? walk(props) : []).filter(f => /\.yft$/i.test(f) && open4(f))
if (real.length) console.log(`${ydrs.length} of ${real.filter(f => /\.ydr$/i.test(f)).length} .ydr are readable, the rest are escrowed`)
const skip = (!fs.existsSync(path.join(cw, 'CodeWalker.Core.dll')) && 'CodeWalker not found') || (!ydrs.length && 'no .ydr in REAL_MAPS')

// -Read list: what CodeWalker reads from each file named in the list. -Ydd out: a dictionary of the given .ydr files, without collision.
const SCRIPT = String.raw`
[CmdletBinding(PositionalBinding = $false)]
param([string]$Read, [string]$Ydd, [Parameter(ValueFromRemainingArguments)][string[]]$Files)
if ($Read) { $Files = Get-Content $Read }
$ErrorActionPreference = 'Stop'
# never write over a file: the inputs are someone's game files
foreach ($o in @($Ydd)) { if ($o -and (Test-Path $o)) { throw "$o exists" } }
Add-Type -Path (Join-Path $env:QCT_CW 'CodeWalker.Core.dll')
$md5 = [Security.Cryptography.MD5]::Create()
function Get-Md5([byte[]]$b) { if ($b) { [BitConverter]::ToString($md5.ComputeHash($b)) -replace '-', '' } else { 'none' } }
function Get-Drawable($d) {
    $sg = $d.ShaderGroup
    @{
        name = [string]$d.Name
        shaders = @($sg.Shaders.data_items | % { [string]$_.FileName })
        textures = @($(if ($sg.TextureDictionary) { $sg.TextureDictionary.Textures.data_items }) | % { [string]$_.Name + ':' + (Get-Md5 $_.Data.FullData) })
        bones = $(if ($d.Skeleton) { [int]$d.Skeleton.Bones.Count } else { 0 })
        lights = $(if ($d.LightAttributes.data_items) { [int]$d.LightAttributes.data_items.Length } else { 0 })
        lods = @(foreach ($l in @($d.DrawableModels.High, $d.DrawableModels.Med, $d.DrawableModels.Low, $d.DrawableModels.VLow)) {
            , @(foreach ($m in @($l)) { if ($m) { , @($m.Geometries | % { [int]$_.VerticesCount }) } })
        })
    }
}
$tex = Join-Path ([IO.Path]::GetTempPath()) ('qct-cw-' + [guid]::NewGuid())
[void](New-Item -ItemType Directory $tex)
try {
    if ($Ydd) {
        $doc = New-Object Xml.XmlDocument
        $root = $doc.AppendChild($doc.CreateElement('DrawableDictionary'))
        foreach ($f in $Files) {
            $y = New-Object CodeWalker.GameFiles.YdrFile; $y.Load([IO.File]::ReadAllBytes($f))
            $x = New-Object Xml.XmlDocument; $x.LoadXml([CodeWalker.GameFiles.YdrXml]::GetXml($y, $tex))
            $item = $root.AppendChild($doc.CreateElement('Item'))
            foreach ($c in @($x.DocumentElement.ChildNodes)) { if ($c.Name -ne 'Bounds') { [void]$item.AppendChild($doc.ImportNode($c, $true)) } }
        }
        [IO.File]::WriteAllBytes($Ydd, [CodeWalker.GameFiles.XmlYdd]::GetYdd($doc, $tex).Save())
        return
    }
    $out = foreach ($file in $Files) {
        try {
            $bytes = [IO.File]::ReadAllBytes($file)
            switch -wildcard ($file) {
                '*.ydr' { $y = New-Object CodeWalker.GameFiles.YdrFile; $y.Load($bytes); $x = [CodeWalker.GameFiles.YdrXml]::GetXml($y, ''); $ds = @(Get-Drawable $y.Drawable) }
                '*.ydd' { $y = New-Object CodeWalker.GameFiles.YddFile; $y.Load($bytes); $x = [CodeWalker.GameFiles.YddXml]::GetXml($y, ''); $ds = @($y.Drawables | % { Get-Drawable $_ }) }
                '*.yft' { $y = New-Object CodeWalker.GameFiles.YftFile; $y.Load($bytes); $x = [CodeWalker.GameFiles.YftXml]::GetXml($y, ''); $ds = @(Get-Drawable $y.Fragment.Drawable) }
            }
            @{ file = $file; xml = (Get-Md5 ([Text.Encoding]::UTF8.GetBytes($x))); drawables = $ds; physics = (Get-Md5 ([Text.Encoding]::UTF8.GetBytes([regex]::Match($x, '(?s)<Physics\b.*</Physics>').Value))) }
        } catch { @{ file = $file; error = [string]$_ } }
    }
    ConvertTo-Json -InputObject @($out) -Depth 8 -Compress
} finally { Remove-Item -Recurse -Force $tex }
`
function codewalker(tmp, ...args) {
    const script = path.join(tmp, 'cw.ps1')
    if (!fs.existsSync(script)) fs.writeFileSync(script, SCRIPT)
    // a list file: the command line cannot hold hundreds of paths
    if (args[0] === '-Read') {
        fs.writeFileSync(path.join(tmp, 'files.txt'), args.slice(1).join('\n'))
        args = ['-Read', path.join(tmp, 'files.txt')]
    } else assert.ok(args[1].startsWith(tmp + path.sep), 'CodeWalker only writes in the temp folder')
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
        { maxBuffer: 1 << 28, env: { ...process.env, QCT_CW: cw } }).toString()
    return out.trim() ? JSON.parse(out) : null
}
const withTmp = fn => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-drawable-'))
    try { return fn(tmp) } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
}
const noCollision = buf => {
    const res = QCT.rsc7.parse(buf), d = Buffer.from(res.data)
    d.writeBigUInt64LE(0n, 0xc8)
    return QCT.rsc7.write(res, d)
}

// The walker's proof: every pointer of every real .ydr moved by 0x1000 (system) and 0x2000 (graphics), the root
// copied back to the start. One missed or wrong pointer changes what CodeWalker reads.
test('every real .ydr moved through the walker reads the same in CodeWalker', { skip, timeout: 600000 }, () => withTmp(tmp => {
    const S = 0x1000, G = 0x2000, files = []
    for (const [i, f] of ydrs.entries()) {
        const buf = noCollision(fs.readFileSync(f)), res = QCT.rsc7.parse(buf), system = QCT.rsc7.sizeFromFlags(res.systemFlags)
        const copy = Buffer.from(res.data.subarray(0, system))
        for (const at of QCT.drawable.pointers(buf, 'ydr')) {
            const v = copy.readUInt32LE(at)
            copy.writeUInt32LE(v + (v >>> 28 === 5 ? S : G), at)
        }
        const sys = Buffer.concat([copy.subarray(0, S), copy]), gfx = Buffer.concat([Buffer.alloc(G), res.data.subarray(system)])
        const gf = QCT.rsc7.onePageFlags(gfx.length, res.version & 15), tail = Buffer.alloc(QCT.rsc7.sizeFromFlags(gf))
        gfx.copy(tail)
        const a = path.join(tmp, `${i}.ydr`), b = path.join(tmp, `${i}m.ydr`)
        fs.writeFileSync(a, buf)
        fs.writeFileSync(b, QCT.rsc7.pack({ version: res.version, graphicsFlags: gf }, QCT.rsc7.onePageFlags(sys.length, res.version >>> 4), sys, tail))
        files.push(a, b)
    }
    const out = codewalker(tmp, '-Read', ...files)
    for (let i = 0; i < out.length; i += 2) {
        assert.ok(!out[i].error && !out[i + 1].error, `${ydrs[i / 2]}: ${out[i].error || out[i + 1].error}`)
        assert.deepStrictEqual(out[i + 1], { ...out[i], file: out[i + 1].file }, ydrs[i / 2])
    }
    console.log(`moved ${ydrs.length} .ydr files, CodeWalker read each one the same`)
}))

const names = list => list.map(t => t.split(':')[0])
// b's textures that a already names are dropped; the rest are kept with the same pixels
const union = (a, b) => a.concat(b.filter(t => !names(a).includes(t.split(':')[0])))

test('every real .ydr merged with the next one holds both in CodeWalker', { skip, timeout: 600000 }, () => withTmp(tmp => {
    const jobs = []
    let refused = 0
    // short copies: the command line holds every path
    const copies = ydrs.map((f, i) => (fs.copyFileSync(f, path.join(tmp, `${i}in.ydr`)), path.join(tmp, `${i}in.ydr`)))
    for (const [i, a] of copies.entries()) {
        const b = copies[(i + 1) % copies.length]
        let out
        try {
            out = QCT.drawable.merge('ydr', fs.readFileSync(a), fs.readFileSync(b))
        } catch (e) {
            assert.ok(e.refused, `${a} + ${b}: ${e.stack}`)
            refused++
            continue
        }
        const m = path.join(tmp, `${i}.ydr`)
        QCT.drawable.pointers(out.file, 'ydr') // the read-back main.js runs before writing
        fs.writeFileSync(m, out.file)
        // the copy with collision is the base
        // unless the first has moving parts that another skeleton would take from it
        const moving = out.notes.some(n => /collision is not kept/.test(n))
        const swapped = !moving && !QCT.rsc7.parse(fs.readFileSync(a)).data.readUInt32LE(0xc8) && QCT.rsc7.parse(fs.readFileSync(b)).data.readUInt32LE(0xc8)
        jobs.push(swapped ? [b, a, m] : [a, b, m])
    }
    const out = codewalker(tmp, '-Read', ...jobs.flat())
    for (let i = 0; i < out.length; i += 3) {
        const [a, b, m] = out.slice(i, i + 3)
        assert.ok(!a.error && !b.error && !m.error, `${jobs[i / 3]}: ${a.error || b.error || m.error}`)
        const [x, y] = [a.drawables[0], b.drawables[0]], z = m.drawables[0]
        assert.deepStrictEqual(z.shaders, x.shaders.concat(y.shaders), m.file)
        assert.deepStrictEqual(z.lods, x.lods.map((l, k) => l.concat(y.lods[k])), m.file)
        assert.deepStrictEqual(z.textures.slice().sort(), union(x.textures, y.textures).sort(), m.file)
        assert.deepStrictEqual([z.bones, z.lights], [x.bones, x.lights + y.lights], m.file)
    }
    console.log(`merged ${jobs.length} .ydr pairs, refused ${refused}`)
}))

test('a .ydd made by CodeWalker merged with another holds the union', { skip, timeout: 300000 }, () => withTmp(tmp => {
    // the smallest files, to keep CodeWalker quick; the second dictionary shares one drawable with the first
    const small = ydrs.slice().sort((x, y) => fs.statSync(x).size - fs.statSync(y).size).slice(0, 5)
    const a = path.join(tmp, 'a.ydd'), b = path.join(tmp, 'b.ydd'), m = path.join(tmp, 'm.ydd')
    codewalker(tmp, '-Ydd', a, ...small.slice(0, 2))
    codewalker(tmp, '-Ydd', b, ...small.slice(1))
    const out = QCT.drawable.merge('ydd', fs.readFileSync(a), fs.readFileSync(b))
    QCT.drawable.pointers(out.file, 'ydd')
    fs.writeFileSync(m, out.file)
    const [ra, rb, rm] = codewalker(tmp, '-Read', a, b, m)
    const shared = rb.drawables.filter(d => ra.drawables.some(e => e.name === d.name))
    assert.strictEqual(out.added, rb.drawables.length - shared.length)
    assert.strictEqual(out.notes.length, shared.length ? 1 : 0)
    assert.ok(!rm.error, rm.error)
    const key = d => d.name
    const want = ra.drawables.concat(rb.drawables.filter(d => !ra.drawables.some(e => e.name === d.name)))
    const sort = list => list.slice().sort((x, y) => key(x) < key(y) ? -1 : 1)
    assert.deepStrictEqual(sort(rm.drawables), sort(want))
}))

test('a real .yft merged with itself keeps its physics and holds its models twice', { skip: (!fs.existsSync(path.join(cw, 'CodeWalker.Core.dll')) && 'CodeWalker not found') || (!yfts.length && 'no .yft'), timeout: 300000 }, () => withTmp(tmp => {
    let merged = 0
    // the smallest few: CodeWalker starts once per file
    for (const [i, f] of yfts.slice().sort((x, y) => fs.statSync(x).size - fs.statSync(y).size).slice(0, 4).entries()) {
        const buf = fs.readFileSync(f)
        let out
        try {
            out = QCT.drawable.merge('yft', buf, buf)
        } catch (e) {
            assert.ok(e.refused, e.stack)
            continue
        }
        const m = path.join(tmp, `${i}m.yft`)
        fs.writeFileSync(m, out.file)
        const [x, z] = codewalker(tmp, '-Read', f, m).map(r => (assert.ok(!r.error, r.error), r))
        assert.strictEqual(z.physics, x.physics)
        assert.deepStrictEqual(z.drawables[0].shaders, x.drawables[0].shaders.concat(x.drawables[0].shaders))
        assert.deepStrictEqual(z.drawables[0].lods, x.drawables[0].lods.map(l => l.concat(l)))
        assert.deepStrictEqual(z.drawables[0].textures, x.drawables[0].textures)
        merged++
    }
    assert.ok(merged, 'no .yft merged')
}))
