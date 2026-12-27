// REAL_MAPS=<folder of map resources>: the fixes on real files. Needs CodeWalker for the comparisons.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { QCT, DEFAULTS } = require('../load')
const { scanFolder } = require('../scan-folder')

const cw = process.env.CODEWALKER || path.join(process.env.USERPROFILE || '', 'Desktop/FiveM/TOOLS/CodeWalker30_dev47')
const skip = !(process.env.REAL_MAPS && fs.existsSync(path.join(cw, 'CodeWalker.Core.dll'))) && 'set REAL_MAPS'
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

const open = buf => {
    const src = QCT.rsc7.parse(buf)
    const tree = QCT.metawrite.read(src.data)
    const f = QCT.metawrite.field(tree, tree.root.hash, 'entities')
    return { src, tree, at: f.offset, items: (tree.root.refs.get(f.offset) || { items: [] }).items }
}
const save = (y, items) => {
    y.tree.root.refs.set(y.at, { kind: 'ptrs', items })
    const out = QCT.metawrite.write(y.tree)
    return QCT.rsc7.pack(y.src, out.systemFlags, out.data)
}

test('merging cut props back into a real ymap gives the original', { skip }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-real-'))
    let tried = 0
    for (const file of walk(process.env.REAL_MAPS).filter(f => /\.ymap$/i.test(f))) {
        const original = fs.readFileSync(file)
        let y
        try {
            y = open(original)
            save(open(original), open(original).items)
        } catch (e) {
            if (!/cannot rewrite this file safely/.test(e.message)) throw e
            continue
        }
        const free = y.items.filter(n => QCT.metawrite.get(y.tree, n, 'parentIndex') < 0 && QCT.metawrite.get(y.tree, n, 'numChildren') === 0)
        const fancy = free.filter(n => [...n.refs.values()].some(r => r.items && r.items.length))
        const cut = new Set([...fancy, ...free.filter((n, i) => i % 40 === 0)])
        if (cut.size < 2) continue
        const kept = y.items.filter(n => !cut.has(n))
        const merged = QCT.experimental.mergeYmaps(save(y, kept), [original])
        const expected = save(open(original), (() => {
            const o = open(original)
            const at = new Set([...cut].map(n => y.items.indexOf(n)))
            return [...o.items.filter((n, i) => !at.has(i)), ...o.items.filter((n, i) => at.has(i))]
        })())
        const a = path.join(tmp, 'expected.ymap'), b = path.join(tmp, 'merged.ymap')
        fs.writeFileSync(a, expected)
        fs.writeFileSync(b, merged)
        const [x, z] = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '..', 'cw-check.ps1'), '-Xml', a, b], { maxBuffer: 1 << 29 }).toString())
        // a re-added prop whose guid the file already uses gets a random one, on purpose
        const guids = x.xml.match(/<guid value="\d+"/g) || [], twice = new Set(guids.filter((g, i) => guids.indexOf(g) !== i))
        const l = x.xml.split('\n'), r = z.xml.split('\n')
        const i = l.length === r.length ? l.findIndex((v, k) => v !== r[k] && !twice.has(v.trim().replace(/ \/>$/, ''))) : 0
        assert.ok(l.length === r.length && i < 0, `${file}: differs at line ${i} of ${l.length}/${r.length}: ${l[i]} <> ${r[i]}`)
        console.log(`merged ${cut.size} props (${fancy.length} with extensions) back into ${path.basename(file)}`)
        tried++
    }
    assert.ok(tried, 'no real ymap had props to merge')
    fs.rmSync(tmp, { recursive: true, force: true })
})

// a real MLO resource copied under a second name has to be found, and fixed
test('a real map installed twice is reported', { skip }, async () => {
    const milo = walk(process.env.REAL_MAPS).find(f => /ep_cigars_milo_\.ymap$/i.test(f))
    if (!milo) return
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-twice-'))
    for (const name of ['copy_a', 'copy_b']) fs.cpSync(path.dirname(path.dirname(milo)), path.join(tmp, name), { recursive: true })
    for (const f of walk(path.join(tmp, 'copy_b')).filter(f => /\.ymap$/i.test(f))) fs.renameSync(f, path.join(path.dirname(f), `x_${path.basename(f)}`))
    const { conflicts } = await scanFolder(tmp, { ...DEFAULTS, experimental: { buryProps: true } })
    assert.ok(conflicts.some(c => c.kind === 'mlo-overlap'))
    assert.ok(conflicts.some(c => c.kind === 'duplicate' && c.fixes.some(f => f.type === 'dedupe')))
    const doubled = conflicts.find(c => c.kind === 'double-prop')
    assert.ok(doubled.spots.length > 400)
    const file = path.join(tmp, 'copy_b', doubled.fixes.find(f => f.type === 'bury').rel)
    const before = QCT.ymap.parse(fs.readFileSync(file)).entities
    const after = QCT.ymap.parse(QCT.experimental.bury(fs.readFileSync(file), doubled.spots)).entities
    assert.strictEqual(after.filter((e, i) => e.p[2] !== before[i].p[2]).length, doubled.spots.length)
    fs.rmSync(tmp, { recursive: true, force: true })
})

test('every real ymap and ytyp survives a rewrite, with a page list slot for every page', { skip }, () => {
    let done = 0, several = 0
    const refused = []
    for (const file of walk(process.env.REAL_MAPS).filter(f => /\.(ymap|ytyp)$/i.test(f))) {
        const src = QCT.rsc7.parse(fs.readFileSync(file))
        let tree
        try {
            tree = QCT.metawrite.read(src.data)
        } catch (e) {
            refused.push(`${path.basename(file)}: ${e.message}`) // refusing is safe, writing a broken file is not
            continue
        }
        const out = QCT.metawrite.write(tree)
        const list = out.data.readUInt32LE(0x08) - 0x50000000, end = list + 16 + 8 * out.data[list + 8]
        const after = [0x20, 0x28, 0x30].map(o => out.data.readUInt32LE(o) - 0x50000000).filter(a => a > list)
        assert.ok(after.every(a => a >= end), `${file}: a table starts inside the page list`)
        const prints = t => QCT.metawrite.digest(t.root)
        assert.ok(prints(QCT.metawrite.read(out.data)) === prints(tree), `${file}: changed by a rewrite`)
        done++
        if (out.data[list + 8] > 1) several++
    }
    console.log(`${done} rewritten (${several} with several pages), ${refused.length} refused${refused.length ? `: ${refused.slice(0, 5).join('; ')}` : ''}`)
    assert.ok(done, 'nothing to rewrite')
})
