// The face reader against CodeWalker, value by value. REAL_MAPS=<folder of .ybn> widens it to real files.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT } = require('../load')

const CW = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop', 'FiveM', 'TOOLS', 'CodeWalker30_dev47')
const ybns = root => fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.ybn')).map(f => path.join(root, f))
const files = [...ybns(path.join(__dirname, '..', 'fixtures', 'resources')), ...process.env.REAL_MAPS ? ybns(process.env.REAL_MAPS) : []]

// the geometry bounds of CodeWalker's XML: vertices are written relative to the geometry's centre
function theirs(xml) {
    return xml.split(/(?=type="Geometry(?:BVH)?")/).slice(1).map(text => {
        const block = name => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text) || [, ''])[1]
        const center = /<GeometryCenter x="([^"]+)" y="([^"]+)" z="([^"]+)"/.exec(text).slice(1).map(Number)
        const vertices = block('Vertices').trim().split('\n').filter(Boolean).map(l => l.split(',').map((v, i) => Number(v) + center[i]))
        const polygons = [...block('Polygons').matchAll(/<(\w+) m="(\d+)"([^/]*)\/>/g)].map(([, shape, material, rest]) => ({
            shape: shape.toLowerCase(), material: Number(material), v: [...rest.matchAll(/\bv\d?="(\d+)"/g)].map(m => Number(m[1]))
        }))
        const materials = [...block('Materials').matchAll(/<Type value="(\d+)"[\s\S]*?<RoomID value="(\d+)"/g)].map(m => [Number(m[1]), Number(m[2])])
        return { vertices, polygons, materials }
    })
}

test('every vertex, face and material is read as CodeWalker reads it', { skip: !fs.existsSync(path.join(CW, 'CodeWalker.Core.dll')) && 'no CodeWalker' }, () => {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), ...files],
        { maxBuffer: 1 << 29 }).toString('utf8').replace(/^﻿/, '')
    let faces = 0
    for (const { file, xml } of JSON.parse(out)) {
        const mine = QCT.ybn.geometry(fs.readFileSync(file)), other = theirs(xml), name = path.basename(file)
        assert.strictEqual(mine.length, other.length, `${name}: parts`)
        mine.forEach((part, n) => {
            const want = other[n]
            assert.strictEqual(part.vertices.length, want.vertices.length, `${name} ${n}: vertices`)
            part.vertices.forEach((v, i) => v.forEach((x, a) => assert.ok(Math.abs(x - want.vertices[i][a]) < 0.01, `${name} ${n} vertex ${i}: ${x} ${want.vertices[i][a]}`)))
            assert.strictEqual(part.polygons.length, want.polygons.length, `${name} ${n}: polygons`)
            part.polygons.forEach((p, i) => {
                const w = want.polygons[i]
                assert.deepStrictEqual([p.shape, p.material], [w.shape, w.material], `${name} ${n} face ${i}`)
                if (p.shape === 'triangle' || p.shape === 'box') assert.deepStrictEqual(p.v, w.v, `${name} ${n} face ${i}`)
            })
            assert.deepStrictEqual(part.materials.map(m => [m.type, m.room]), want.materials, `${name} ${n}: materials`)
            faces += part.polygons.length
        })
    }
    console.log(`compared ${files.length} files, ${faces} faces`)
})

// every change, then read back by CodeWalker as well as by this project
test('painted, removed and moved files read back as meant', { skip: !fs.existsSync(path.join(CW, 'CodeWalker.Core.dll')) && 'no CodeWalker' }, t => {
    const os = require('os'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-'))
    const source = files.map(f => [f, QCT.ybn.geometry(fs.readFileSync(f))]).find(([, g]) => g.some(p => p.polygons.length > 3))
    if (!source) return t.skip('needs REAL_MAPS: the small fixtures hold no mesh')
    const [file, parts] = source, buf = fs.readFileSync(file), p = parts.findIndex(x => x.polygons.length > 3)
    const selection = { faces: [[p, 0], [p, 2]] }
    const painted = QCT.ybnedit.paint(buf, selection, { type: 55, flags: 0x8001 })
    const removed = QCT.ybnedit.remove(buf, selection)
    // faces are shrunk, never taken out: a part with every face removed still has its polygons (the game could crash on none)
    const emptied = QCT.ybnedit.remove(buf, { faces: parts[p].polygons.map((_, i) => [p, i]) })
    assert.strictEqual(QCT.ybn.geometry(emptied)[p].polygons.length, parts[p].polygons.length)
    const half = Math.SQRT1_2
    const moved = QCT.ybnedit.move(buf, { rot: [0, 0, half, half], by: [10, 0, 2], pivot: [0, 0, 0] })
    const whole = QCT.ybnedit.paint(buf, { surfaces: [parts[p].materials[parts[p].polygons[0].material].type] }, { type: 56 })

    const now = QCT.ybn.geometry(painted)[p]
    now.polygons.forEach((face, n) => {
        const was = parts[p].materials[parts[p].polygons[n].material], is = now.materials[face.material]
        assert.deepStrictEqual([is.type, is.flags], n === 0 || n === 2 ? [55, 0x8001] : [was.type, was.flags], `face ${n}`)
        assert.strictEqual(is.room, was.room)
    })
    const gone = QCT.ybn.geometry(removed)[p].polygons
    assert.deepStrictEqual([new Set(gone[0].v).size, new Set(gone[2].v).size, gone[1].v], [1, 1, parts[p].polygons[1].v])
    const after = QCT.ybn.geometry(moved)[p]
    const at = (part, i) => QCT.ybn.place(part, part.vertices[i])
    const [x, y, z] = at(parts[p], 0)
    at(after, 0).forEach((v, k) => assert.ok(Math.abs(v - [10 - y, x, z + 2][k]) < 0.01, `axis ${k}`))
    assert.ok(QCT.ybn.geometry(whole)[p].materials.some(m => m.type === 56))
    // every node of the turned file's search tree still holds the faces under it
    const res = QCT.rsc7.parse(moved), system = QCT.rsc7.sizeFromFlags(res.systemFlags), d = res.data
    const ptr = o => QCT.rsc7.resolve(d.readUInt32LE(o), system)
    const bound = ptr(ptr(0x70) + after.child * 8), bvh = ptr(bound + 0x130), nodes = ptr(bvh)
    const vec = o => [0, 4, 8].map(k => d.readFloatLE(o + k))
    const centre = vec(bvh + 0x40), quantum = vec(bvh + 0x60)
    let leaves = 0
    for (let n = 0; n < d.readUInt32LE(bvh + 8); n++) {
        const items = d.readUInt8(nodes + n * 16 + 14), first = d.readUInt16LE(nodes + n * 16 + 12)
        for (let f = first; f < first + items; f++) {
            leaves++
            for (const i of after.polygons[f].v) after.vertices[i].forEach((x, k) => {
                const low = d.readInt16LE(nodes + n * 16 + k * 2) * quantum[k] + centre[k]
                const high = d.readInt16LE(nodes + n * 16 + 6 + k * 2) * quantum[k] + centre[k]
                assert.ok(x > low - 0.02 && x < high + 0.02, `node ${n} face ${f} axis ${k}: ${x} not in ${low}..${high}`)
            })
        }
    }
    assert.strictEqual(leaves, after.polygons.length, 'every face is in one leaf')

    const made = { painted, removed, moved, whole }
    const paths = Object.entries(made).map(([name, content]) => {
        const to = path.join(dir, `${name}.ybn`)
        fs.writeFileSync(to, content)
        return to
    })
    const out = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), ...paths],
        { maxBuffer: 1 << 29 }).toString('utf8').replace(/^﻿/, ''))
    const read = Object.fromEntries(out.map(o => [path.basename(o.file, '.ybn'), o.xml]))
    assert.match(read.painted, /<Type value="55"[\s\S]{0,300}FLAG_STAIRS, FLAG_NO_CAM_COLLISION_ALLOW_CLIPPING/)
    assert.strictEqual(theirs(read.painted)[p].polygons.length, parts[p].polygons.length)
    assert.deepStrictEqual(new Set(theirs(read.removed)[p].polygons[0].v).size, 1)
    assert.ok(Math.abs(theirs(read.moved)[p].vertices[0][0] - (10 - y)) < 0.01, 'CodeWalker reads the turned vertex')
    fs.rmSync(dir, { recursive: true, force: true })
})

test('a moved composite with a tree over its bounds keeps every bound inside it', { skip: !process.env.REAL_MAPS && 'needs REAL_MAPS' }, () => {
    let checked = 0
    for (const file of files) {
        const buf = fs.readFileSync(file), first = QCT.rsc7.parse(buf)
        if (first.data.readUInt8(0x10) !== 10 || !first.data.readUInt32LE(0xa8)) continue
        const res = QCT.rsc7.parse(QCT.ybnedit.move(buf, { by: [50, 0, 0], pivot: [0, 0, 0] })), d = res.data
        const ptr = o => QCT.rsc7.resolve(d.readUInt32LE(o), QCT.rsc7.sizeFromFlags(res.systemFlags))
        const bvh = ptr(0xa8), nodes = ptr(bvh), boxes = ptr(0x88), vec = o => [0, 4, 8].map(k => d.readFloatLE(o + k))
        const centre = vec(bvh + 0x40), quantum = vec(bvh + 0x60)
        for (let n = 0; n < d.readUInt32LE(bvh + 8); n++) {
            const items = d.readUInt8(nodes + n * 16 + 14), start = d.readUInt16LE(nodes + n * 16 + 12)
            for (let c = start; c < start + items; c++, checked++) {
                vec(boxes + c * 32).forEach((low, k) => assert.ok(d.readInt16LE(nodes + n * 16 + k * 2) * quantum[k] + centre[k] <= low + 0.05, `${path.basename(file)} node ${n}`))
                vec(boxes + c * 32 + 16).forEach((high, k) => assert.ok(d.readInt16LE(nodes + n * 16 + 6 + k * 2) * quantum[k] + centre[k] >= high - 0.05, `${path.basename(file)} node ${n}`))
            }
        }
    }
    assert.ok(checked > 0, 'no such file among the samples')
    console.log(`bounds in composite trees: ${checked}`)
})

test('moving chosen faces moves their corners and nothing else', { skip: !process.env.REAL_MAPS && 'needs REAL_MAPS' }, () => {
    let checked = 0
    for (const file of files) {
        const buf = fs.readFileSync(file), parts = QCT.ybn.geometry(buf), p = parts.findIndex(x => x.bvh && x.polygons.length > 3)
        if (p < 0 || QCT.rsc7.parse(buf).data.readUInt8(0x10) !== 10) continue
        const picked = new Set(parts[p].polygons[0].v), before = parts[p]
        const after = QCT.ybn.geometry(QCT.ybnedit.move(buf, { by: [0, 0, 3], pivot: [0, 0, 0], selection: { faces: [[p, 0]] } }))[p]
        const slack = Math.max(...before.quantum, ...after.quantum) + 1e-3
        before.vertices.forEach((v, n) => v.forEach((x, k) => assert.ok(Math.abs(after.vertices[n][k] - x - (k === 2 && picked.has(n) ? 3 : 0)) <= slack, `${path.basename(file)} vertex ${n}`)))
        checked++
    }
    assert.ok(checked > 0, 'no mesh among the samples')
})
