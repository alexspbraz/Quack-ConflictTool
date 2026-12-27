// Collision merging: read back by this project and by CodeWalker. REAL_MAPS=<folder of .ybn> gives it real files;
// no two of them share a name, so each pair here is made: a file with a changed copy of itself, and two files.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT, RES } = require('../load')
if (!QCT.ybnmerge) require(path.join(RES, 'server', 'ybnmerge.js'))

const CW = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop', 'FiveM', 'TOOLS', 'CodeWalker30_dev47')
const noCW = !fs.existsSync(path.join(CW, 'CodeWalker.Core.dll')) && 'no CodeWalker'
const ybns = root => fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.ybn')).map(f => path.join(root, f))
const fixtures = path.join(__dirname, '..', 'fixtures', 'resources')
const real = process.env.REAL_MAPS ? ybns(process.env.REAL_MAPS) : []

function cw(files) {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), ...files],
        { maxBuffer: 1 << 29 }).toString('utf8').replace(/^﻿/, '')
    return JSON.parse(out).map(o => o.xml)
}
// per bound of CodeWalker's XML: [vertices, polygons]; a bound without a mesh counts as [0, 0]
const counts = xml => xml.split(/<Item type="/).slice(1).map(text => {
    const block = name => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text) || [, ''])[1]
    return [block('Vertices').trim().split('\n').filter(Boolean).length, (block('Polygons').match(/<\w+ m="/g) || []).length]
})

// the bytes a mesh bound points at, followed through its pointers, with the pointers themselves left out
function blocks(buf, bound) {
    const res = QCT.rsc7.parse(buf), d = res.data, system = QCT.rsc7.sizeFromFlags(res.systemFlags)
    const block = (field, n) => d.readUInt32LE(field) ? d.subarray(QCT.rsc7.resolve(d.readUInt32LE(field), system)).subarray(0, n) : Buffer.alloc(0)
    const verts = d.readUInt32LE(bound + 0xd0), polys = d.readUInt32LE(bound + 0xd4)
    const head = Buffer.from(d.subarray(bound, bound + 0x150))
    for (const o of [0x88, 0xb0, 0xb8, 0xf0, 0xf8, 0x118, 0x130]) head.fill(0, o, o + 8)
    const out = [head, block(bound + 0x88, polys * 16), block(bound + 0xb0, verts * 6), block(bound + 0xb8, verts * 4),
        block(bound + 0xf0, d.readUInt8(bound + 0x120) * 8), block(bound + 0xf8, d.readUInt8(bound + 0x121) * 4), block(bound + 0x118, polys)]
    if (d.readUInt32LE(bound + 0x130)) {
        const bvh = QCT.rsc7.resolve(d.readUInt32LE(bound + 0x130), system)
        const tree = Buffer.from(d.subarray(bvh, bvh + 0x80))
        tree.fill(0, 0, 8)
        tree.fill(0, 0x70, 0x78)
        out.push(tree, block(bvh, d.readUInt32LE(bvh + 8) * 16), block(bvh + 0x70, d.readUInt16LE(bvh + 0x78) * 16))
    }
    return Buffer.concat(out)
}

// the composite's search tree: every leaf box holds its bound's box, and every bound is in one leaf
function checkTree(buf) {
    const res = QCT.rsc7.parse(buf), d = res.data, system = QCT.rsc7.sizeFromFlags(res.systemFlags)
    const ptr = o => QCT.rsc7.resolve(d.readUInt32LE(o), system)
    const bvh = ptr(0xa8), nodes = ptr(bvh), boxes = ptr(0x88), count = d.readUInt16LE(0xa0)
    const vec = o => [0, 4, 8].map(k => d.readFloatLE(o + k))
    const centre = vec(bvh + 0x40), quantum = vec(bvh + 0x60)
    const seen = []
    const total = d.readUInt32LE(bvh + 8)
    assert.strictEqual(d.readInt16LE(nodes + 12), total, 'the root spans every node')
    for (let n = 0; n < total; n++) {
        const at = nodes + n * 16, items = d.readUInt8(at + 14), id = d.readInt16LE(at + 12)
        const low = k => d.readInt16LE(at + k * 2) * quantum[k] + centre[k], high = k => d.readInt16LE(at + 6 + k * 2) * quantum[k] + centre[k]
        if (!items) continue
        assert.strictEqual(items, 1)
        seen.push(id)
        vec(boxes + id * 32).forEach((x, k) => assert.ok(low(k) <= x + 1e-4, `node ${n} axis ${k}`))
        vec(boxes + id * 32 + 16).forEach((x, k) => assert.ok(high(k) >= x - 1e-4, `node ${n} axis ${k}`))
    }
    assert.deepStrictEqual(seen.sort((a, b) => a - b), Array.from({ length: count }, (_, i) => i))
    assert.strictEqual(d.readUInt16LE(bvh + 0x78), 1)
    assert.deepStrictEqual([d.readUInt16LE(ptr(bvh + 0x70) + 12), d.readUInt16LE(ptr(bvh + 0x70) + 14)], [0, total])
}

test('a single bound is not merged, and nothing is written for it', () => {
    const [a, b] = ybns(fixtures).map(f => fs.readFileSync(f))
    assert.throws(() => QCT.ybnmerge.merge(a, b), e => e.refused && /single bound/.test(e.message))
    assert.throws(() => QCT.ybnmerge.merge(Buffer.from('nope'), b), /not an RSC7/)
})

test('the search tree over bounds holds each bound in a leaf', () => {
    // a made composite: the tree is all that is read from it
    const boxes = Array.from({ length: 13 }, (_, i) => ({ min: [i * 3, (i % 4) * -7, 0], max: [i * 3 + 2 + (i % 3), (i % 4) * -7 + 5, 1 + i] }))
    const t = QCT.ybnmerge.tree(boxes)
    const d = Buffer.alloc(0x400 + t.nodeBytes.length)
    d.writeUInt32LE(0x50000000 + 0x100, 0x88)
    boxes.forEach((b, i) => [...b.min, 0, ...b.max, 0].forEach((x, k) => d.writeFloatLE(x, 0x100 + i * 32 + k * 4)))
    t.head.writeUInt32LE(0x50000000 + 0x400, 0)
    t.head.writeUInt32LE(0x50000000 + 0x340, 0x70)
    t.head.copy(d, 0x2c0)
    t.treeBytes.copy(d, 0x340)
    t.nodeBytes.copy(d, 0x400)
    d.writeUInt32LE(0x50000000 + 0x2c0, 0xa8)
    d.writeUInt16LE(boxes.length, 0xa0)
    checkTree(QCT.rsc7.pack({ version: 43, graphicsFlags: 0 }, QCT.rsc7.onePageFlags(d.length, 2), d))
})

test('merged collision keeps both files\' bounds as CodeWalker reads them', { skip: (!real.length && 'needs REAL_MAPS') || noCW }, t => {
    const composites = real.map(f => [f, fs.readFileSync(f)]).filter(([, b]) => QCT.rsc7.parse(b).data.readUInt8(0x10) === 10)
    const [file, a] = composites.map(c => c).sort((x, y) => QCT.ybn.parse(y[1]).children - QCT.ybn.parse(x[1]).children)
        .find(([, b]) => QCT.ybn.geometry(b).some(p => p.polygons.length > 20))
    const parts = QCT.ybn.geometry(a), p = parts.findIndex(x => x.polygons.length > 20)
    const moved = QCT.ybnedit.move(a, { part: p, by: [0, 0, 3], pivot: [0, 0, 0] })
    const cut = QCT.ybnedit.remove(a, { faces: parts[p].polygons.map((_, i) => [p, i]).filter((_, i) => i % 2) })

    // the same file twice adds nothing; a copy with one bound moved adds that bound in both modes; a copy with
    // faces cut away adds its cut bound when all is kept, and nothing to the base
    assert.throws(() => QCT.ybnmerge.merge(a, a), e => e.refused)
    const n = parts.length
    const cases = {
        movedAll: [QCT.ybnmerge.merge(a, moved, 'all'), [a, moved], [...parts.map((_, i) => [0, i]), [1, p]]],
        movedBase: [QCT.ybnmerge.merge(a, moved, 'base'), [a, moved], [...parts.map((_, i) => [0, i]), [1, p]]],
        cutAll: [QCT.ybnmerge.merge(a, cut, 'all'), [a, cut], [...parts.map((_, i) => [0, i]), [1, p]]]
    }
    assert.throws(() => QCT.ybnmerge.merge(a, cut, 'base'), e => e.refused && /adds no collision/.test(e.message))
    // two different files: every bound of both
    const other = composites.find(([f, b]) => f !== file && QCT.ybn.parse(b).children + n >= 6)
    const otherParts = QCT.ybn.geometry(other[1])
    cases.two = [QCT.ybnmerge.merge(a, other[1], 'all'), [a, other[1]], [...parts.map((_, i) => [0, i]), ...otherParts.map((_, i) => [1, i])]]
    // a merged file merged again with a third: it reads a file with unused bytes and a rewritten root
    const third = composites.find(([f]) => f !== file && f !== other[0])
    cases.again = [QCT.ybnmerge.merge(cases.two[0].file, third[1], 'all'), [cases.two[0].file, third[1]],
        [...cases.two[2].map((_, i) => [0, i]), ...QCT.ybn.geometry(third[1]).map((_, i) => [1, i])]]
    assert.match(cases.cutAll[0].notes.join('\n'), /edited differently/)

    // each creator cut a different third of one bound: the base gets back only the third it cut itself, and
    // given the original file not even that
    const all = parts[p].polygons.map((_, i) => [p, i]), third_ = Math.floor(all.length / 3)
    const winner = QCT.ybnedit.remove(a, { faces: all.slice(2 * third_) }), loser = QCT.ybnedit.remove(a, { faces: all.slice(0, third_) })
    const back = QCT.ybn.geometry(QCT.ybnmerge.merge(winner, loser, 'base').file)
    assert.strictEqual(back.length, n + 1)
    const live = back[n].polygons.map((f, i) => new Set(f.v).size > 1 || f.radius > 0 ? i : -1).filter(i => i >= 0)
    assert.deepStrictEqual(live, all.slice(2 * third_).map(([, i]) => i))
    assert.throws(() => QCT.ybnmerge.merge(winner, loser, 'base', a), e => e.refused && /adds no collision/.test(e.message))

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-merge-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const written = []
    for (const [name, [result, sources, want]] of Object.entries(cases)) {
        const from = sources.map(s => QCT.ybn.geometry(s))
        const mine = QCT.ybn.geometry(result.file)
        assert.strictEqual(mine.length, want.length, `${name}: bounds`)
        assert.strictEqual(QCT.ybn.parse(result.file).children, want.length)
        // each bound is its source's, vertex for vertex and face for face
        want.forEach(([s, i], k) => {
            const was = from[s][i], is = mine[k]
            assert.deepStrictEqual(is.vertices, was.vertices, `${name} bound ${k}: vertices`)
            assert.deepStrictEqual(is.polygons, was.polygons, `${name} bound ${k}: faces`)
            assert.deepStrictEqual(is.materials, was.materials, `${name} bound ${k}: materials`)
            // and every block it points at, the mesh's own search tree and colours too, which the face reader skips
            assert.ok(blocks(result.file, is.bound).equals(blocks(sources[s], was.bound)), `${name} bound ${k}: blocks`)
        })
        // the first file's bounds are where they were, byte for byte
        const before = QCT.rsc7.parse(a).data, after = QCT.rsc7.parse(result.file).data
        for (const part of parts) assert.ok(after.subarray(part.bound, part.bound + 0x150).equals(before.subarray(part.bound, part.bound + 0x150)), `${name}: first file kept`)
        if (want.length >= 6) checkTree(result.file)
        else assert.strictEqual(after.readUInt32LE(0xa8), 0, `${name}: no tree under six bounds`)
        const to = path.join(dir, `${name}.ybn`)
        fs.writeFileSync(to, result.file)
        written.push([to, from, want])
    }
    cw(written.map(w => w[0])).forEach((xml, i) => {
        const [to, from, want] = written[i]
        assert.deepStrictEqual(counts(xml), want.map(([s, k]) => [from[s][k].vertices.length, from[s][k].polygons.length]), path.basename(to))
    })
    console.log(`merged ${path.basename(file)} (${n} bounds) with changed copies and with ${path.basename(other[0])}`)
})

test('two files with search trees and different makers merge', { skip: (!real.length && 'needs REAL_MAPS') || noCW }, t => {
    const trees = real.filter(f => { const d = QCT.rsc7.parse(fs.readFileSync(f)).data; return d.readUInt8(0x10) === 10 && d.readUInt32LE(0xa8) })
    // one of each maker where the samples allow: their bounds carry different class markers
    const maker = f => fs.readFileSync(f).length && QCT.rsc7.parse(fs.readFileSync(f)).data.readUInt32LE(0)
    const second = trees.find(f => maker(f) !== maker(trees[0])) || trees[1]
    if (!second) return t.skip('needs two files with a tree over their bounds')
    const [a, b] = [trees[0], second].map(f => fs.readFileSync(f))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-merge-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const files = ['all', 'base'].map(mode => {
        const { file } = QCT.ybnmerge.merge(a, b, mode)
        checkTree(file)
        const to = path.join(dir, `${mode}.ybn`)
        fs.writeFileSync(to, file)
        return to
    })
    const want = [...QCT.ybn.geometry(a), ...QCT.ybn.geometry(b)].map(p => [p.vertices.length, p.polygons.length])
    for (const xml of cw(files)) assert.deepStrictEqual(counts(xml), want)
})
