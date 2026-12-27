// The collision merge, run for real: Blender + Sollumz write the file, CodeWalker reads it.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { merge } = require('../../tools/merge-collision')

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const blender = process.env.BLENDER || 'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe'
const skip = !(fs.existsSync(path.join(cw, 'CodeWalker.Core.dll')) && fs.existsSync(blender)) && 'needs Blender and CodeWalker'
const check = (...args) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), ...args], { maxBuffer: 1 << 29 }).toString()

const vec = (name, x, y, z) => `<${name} x="${x}" y="${y}" z="${z}" />`
const body = (min, max, centre, margin) => `${vec('BoxMin', ...min)}${vec('BoxMax', ...max)}${vec('BoxCenter', ...centre)}${vec('SphereCenter', ...centre)}<SphereRadius value="30" /><Margin value="${margin}" /><Volume value="1" />${vec('Inertia', 1, 1, 1)}<MaterialIndex value="0" /><MaterialColourIndex value="0" /><ProceduralID value="0" /><RoomID value="0" /><PedDensity value="0" /><UnkFlags value="0" /><PolyFlags value="0" /><UnkType value="1" />`

// a collision file around (100,100) made of squares: [x, y, z, width, height]; height stands it up as a wall
function xml(squares) {
    const verts = [], tris = []
    for (const [x, y, z, w, h] of squares) {
        const n = verts.length
        if (h) verts.push([x, y, z], [x + w, y, z], [x + w, y, z + h], [x, y, z + h])
        else verts.push([x, y, z], [x + w, y, z], [x + w, y + w, z], [x, y + w, z])
        for (const [a, b, c] of [[0, 1, 2], [0, 2, 3]]) tris.push(`<Triangle m="0" v1="${n + a}" v2="${n + b}" v3="${n + c}" f1="0" f2="0" f3="0" />`)
    }
    const min = [0, 1, 2].map(i => Math.min(...verts.map(v => v[i]))), max = [0, 1, 2].map(i => Math.max(...verts.map(v => v[i])))
    const centre = min.map((v, i) => (v + max[i]) / 2)
    return `<?xml version="1.0"?><BoundsFile><Bounds type="Composite">${body(min, max, centre, 0)}<Children><Item type="GeometryBVH">${body(min, max, centre, 0.005)}` +
        `<CompositeTransform>1 0 0 0\n0 1 0 0\n0 0 1 0\n0 0 0 1</CompositeTransform><CompositeFlags1>MAP_WEAPON, MAP_DYNAMIC</CompositeFlags1><CompositeFlags2>MAP_WEAPON, PED, OBJECT</CompositeFlags2>` +
        `${vec('GeometryCenter', ...centre)}<UnkFloat1 value="0" /><UnkFloat2 value="0" /><Materials><Item><Type value="0" /><ProceduralID value="0" /><RoomID value="0" /><PedDensity value="0" /><Flags>NONE</Flags><MaterialColourIndex value="0" /><Unk value="0" /></Item></Materials>` +
        `<Vertices>${verts.map(v => v.map((x, i) => x - centre[i]).join(', ')).join('\n')}</Vertices><Polygons>${tris.join('\n')}</Polygons></Item></Children></Bounds></BoundsFile>`
}

// ground of 3x3 squares; map A cut the middle one out and built a wall, map B built another wall
const ground = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => [100 + i * 4, 100 + j * 4, 0, 4]))
const hole = ground.filter(([x, y]) => !(x === 104 && y === 104))
const wallA = [100, 100, 0, 4, 3], wallB = [108, 112, 0, 4, 3]

test('collision of two maps is merged, and a cut hole stays cut with the original', { skip }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-blend-'))
    const files = { original: ground, a: [...hole, wallA], b: [...ground, wallB] }
    for (const [name, squares] of Object.entries(files)) {
        fs.mkdirSync(path.join(tmp, name))
        fs.writeFileSync(path.join(tmp, name, 'area.ybn.xml'), xml(squares))
        check('-Build', path.join(tmp, name, 'area.ybn.xml'))
    }
    const at = name => path.join(tmp, name, 'area.ybn')
    // 18 ground triangles, 2 of them the hole, 2 for each wall
    const plain = merge(at('a'), at('b'))
    assert.deepStrictEqual([plain.total, plain.added, plain.cut], [22, 4, 0])
    const smart = merge(at('a'), at('b'), at('original'))
    assert.deepStrictEqual([smart.total, smart.added, smart.cut], [20, 2, 0])
    // map B as the winner has to lose the two triangles A cut out
    const other = merge(at('b'), at('a'), at('original'))
    assert.deepStrictEqual([other.total, other.added, other.cut], [20, 2, 2])
    fs.writeFileSync(path.join(tmp, 'merged.ybn'), other.content)
    const read = JSON.parse(check(path.join(tmp, 'merged.ybn')))[0].xml
    assert.strictEqual(read.match(/<Triangle /g).length, 20)
    assert.ok(read.includes('MAP_WEAPON, MAP_DYNAMIC'), 'collision flags are kept')
    if (process.env.KEEP) fs.cpSync(tmp, process.env.KEEP, { recursive: true })
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('the script in a Blender package merges the copies into fixed/', { skip }, () => {
    require('../scan-folder')
    const QCT = globalThis.QCT
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-fixpy-'))
    const scan = { files: [] }, items = []
    for (const [name, squares] of [['map_a', [...hole, wallA]], ['map_b', [...ground, wallB]]]) {
        const dir = path.join(tmp, name, 'stream')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'area.ybn.xml'), xml(squares))
        check('-Build', path.join(dir, 'area.ybn.xml'))
        scan.files.push({ resource: name, rel: 'stream/area.ybn', name: 'area.ybn', inStream: true })
        items.push({ resource: name, rel: 'stream/area.ybn', tags: [] })
    }
    const pack = path.join(tmp, 'pack')
    QCT.blenderPack(scan, { kind: 'duplicate', ext: 'ybn', title: 'area.ybn', text: [], items }, name => path.join(tmp, name), pack,
        path.join(__dirname, '..', '..', 'Quack-ConflictTool', 'blender'))
    const run = () => execFileSync(blender, ['--background', '--python-exit-code', '1', '--python', path.join(pack, 'fix.py')], { encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 })
    run()
    const read = JSON.parse(check(path.join(pack, 'fixed', 'area.ybn')))[0].xml
    assert.strictEqual(read.match(/<Triangle /g).length, 22)
    // a file Sollumz reads short of what it holds: nothing is written
    fs.rmSync(path.join(pack, 'fixed'), { recursive: true })
    const fix = JSON.parse(fs.readFileSync(path.join(pack, 'fix.json')))
    fix.copies[1].shapes += 50
    fs.writeFileSync(path.join(pack, 'fix.json'), JSON.stringify(fix))
    assert.throws(run)
    assert.ok(!fs.existsSync(path.join(pack, 'fixed')))
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('only the one streamed copy of a file is picked, from two different resources', () => {
    const { main, streamed } = require('../../tools/merge-collision')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-pick-'))
    const put = rel => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), 'x') }
    put('backup/area.ybn')
    assert.throws(() => streamed(tmp, 'area.ybn'), /no area/)
    put('stream/Area.ybn')
    assert.strictEqual(streamed(tmp, 'area.ybn'), path.join(tmp, 'stream', 'Area.ybn'))
    put('stream/old/area.ybn')
    assert.throws(() => streamed(tmp, 'area.ybn'), /has 2/)
    assert.throws(() => main([tmp, 'map_a', 'Map_A', 'area.ybn']), /same resource/)
    fs.rmSync(tmp, { recursive: true, force: true })
})

// REAL_MAPS=<folder or file>: two edited copies of a real file, each with other triangles cut, merged
test('a real collision file cut in two places merges back with both cuts', { skip: skip || (!process.env.REAL_MAPS && 'set REAL_MAPS') }, () => {
    const walk = dir => fs.statSync(dir).isFile() ? [dir] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-blendr-'))
    let n = 0
    for (const file of walk(process.env.REAL_MAPS).filter(f => f.endsWith('.ybn'))) {
        let faces = 0 // of the mesh both copies are cut from
        const cut = (end, count) => {
            const out = path.join(tmp, `${n}_${end}`)
            fs.mkdirSync(out)
            const log = execFileSync(blender, ['--background', '--python', path.join(__dirname, '..', 'cut_collision.py'), '--', path.resolve(file), out, end, String(count)], { encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 })
            faces = +/^FACES (\d+)/m.exec(log)[1]
            return path.join(out, path.basename(file))
        }
        let whole
        try {
            whole = merge(file, file)
        } catch (e) {
            // only composite files are handled, and a refusal is safe
            console.log(`${path.basename(file)}: refused, ${e.message.split('\n')[0]}`)
            continue
        }
        if (whole.total < 200) continue
        const result = merge(cut('first', 20), cut('last', 30), file)
        // on a small mesh the two cuts overlap, and a triangle cannot be cut twice
        const off = Math.abs(result.total - (whole.total - Math.min(50, faces)))
        assert.ok(off <= (result.skipped || 0), `${path.basename(file)}: ${off} off, ${result.skipped || 0} skipped`)
        console.log(`${path.basename(file)}: merged, both cuts kept`)
        n++
    }
    fs.rmSync(tmp, { recursive: true, force: true })
})
