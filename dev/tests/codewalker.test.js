// The JavaScript readers against CodeWalker on the same files. Skipped without CodeWalker (CODEWALKER=<folder>).
// REAL_MAPS=<folder> adds your own map resources to the comparison.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT } = require('../load')

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

test('entities, occluders and archetypes match CodeWalker', { skip: !fs.existsSync(path.join(cw, 'CodeWalker.Core.dll')) && 'CodeWalker not found' }, () => {
    const roots = [path.join(__dirname, '..', 'fixtures'), process.env.REAL_MAPS].filter(Boolean)
    const files = roots.flatMap(walk).filter(f => /\.(ymap|ytyp)$/i.test(f))
    const out = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), ...files],
        { maxBuffer: 1 << 28 }).toString())
    assert.strictEqual(out.length, files.length)
    const near = (a, b, what) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.01, `${what}: ${a} / ${b}`))
    let entities = 0
    for (const theirs of out) {
        const buf = fs.readFileSync(theirs.file)
        if (/\.ytyp$/i.test(theirs.file)) {
            assert.deepStrictEqual(QCT.ytyp.parse(buf).archetypes.map(a => a.name).sort(), theirs.archetypes.sort(), theirs.file)
            continue
        }
        const mine = QCT.ymap.parse(buf)
        const order = (x, y) => x.a - y.a || x.g - y.g || x.p[0] - y.p[0] || x.p[1] - y.p[1] || x.p[2] - y.p[2]
        const a = [...mine.entities].sort(order), c = [...theirs.entities].sort(order)
        assert.strictEqual(a.length, c.length, theirs.file)
        a.forEach((e, i) => {
            assert.deepStrictEqual([e.a, e.g, e.mlo], [c[i].a, c[i].g, c[i].mlo], theirs.file)
            near(e.p, c[i].p, theirs.file)
        })
        entities += mine.entities.length
        assert.strictEqual(mine.boxOccluders.length, theirs.boxes.length, theirs.file)
        mine.boxOccluders.forEach((b, i) => {
            const t = theirs.boxes[i]
            near(b.c, t.c, theirs.file)
            near([b.l, b.w, b.h], t.size, theirs.file)
            // rotation about z as a quaternion: cos = 1 - 2z², sin = 2zw
            near([b.cz, b.sz], [1 - 2 * t.q[2] ** 2, 2 * t.q[2] * t.q[3]], theirs.file)
        })
    }
    console.log(`compared ${files.length} files, ${entities} entities`)
})
