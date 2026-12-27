// EXPERIMENTAL: merge two .ybn files with the same name, using Blender + Sollumz on this PC.
//   node merge-collision.js <resources folder> <winner resource> <loser resource> <file.ybn> [original.ybn]
// The winner gets the merged file, the loser's copy is moved out. Both are backed up in
// Quack-ConflictTool/data/backups, so the Undo tab restores them.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const lib = path.join(__dirname, '..', 'Quack-ConflictTool', 'server')
for (const f of ['lib/joaat', 'lib/rsc7', 'lib/meta', 'lib/ybn', 'scan', 'fix']) require(path.join(lib, f))
const QCT = globalThis.QCT

const BLENDER = process.env.BLENDER || 'C:/Program Files/Blender Foundation/Blender 5.2/blender.exe'

// the folder of a resource, also inside [category] folders
function find(dir, name) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        const full = path.join(dir, e.name)
        if (e.name === name && fs.existsSync(path.join(full, 'fxmanifest.lua'))) return full
        if (e.name.startsWith('[')) {
            const inside = find(full, name)
            if (inside) return inside
        }
    }
}

function findFiles(dir, name, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) findFiles(full, name, out)
        else if (e.name.toLowerCase() === name) out.push(full)
    }
    return out
}

// the copy the game streams: one in a stream folder, and only one, or nothing is touched
function streamed(dir, name) {
    const found = findFiles(dir, name).filter(f => path.relative(dir, f).toLowerCase().split(path.sep).slice(0, -1).includes('stream'))
    if (found.length !== 1) throw new Error(`${path.basename(dir)} has ${found.length || 'no'} ${name} in a stream folder`)
    return found[0]
}

// interiors keep their collision around 0,0,0: merging that into world collision makes no sense

// how many triangles may be missing after reading: the ones with no size. shortcut: a fixed share
// instead of measuring each one, tighten if a real loss ever hides under it
const flat = (file, stored) => Math.ceil(stored * 0.003)

// returns the merged file and the counts, without changing anything
function merge(winner, loser, original) {
    const [a, b] = [winner, loser].map(f => QCT.ybn.parse(fs.readFileSync(f)))
    if (QCT.ybn.local(a) !== QCT.ybn.local(b)) throw new Error('one file is interior collision and the other is world collision')
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-ybn-'))
    try {
        const args = ['--background', '--python', path.join(__dirname, '..', 'Quack-ConflictTool', 'blender', 'merge_collision.py'), '--', path.resolve(winner), path.resolve(loser), out]
        if (original) args.push(path.resolve(original))
        const log = execFileSync(BLENDER, args, { encoding: 'utf8', maxBuffer: 1 << 26, stdio: 'pipe' })
        const line = log.split('\n').find(l => l.startsWith('MERGE '))
        const made = fs.readdirSync(out).find(f => f.endsWith('.ybn'))
        if (!line || !made) throw new Error(`Blender did not produce a file:\n${log.slice(-1500)}`)
        const content = fs.readFileSync(path.join(out, made))
        QCT.ybn.parse(content) // never write what cannot be read back
        const result = JSON.parse(line.slice(6))
        // a shortfall would be a hole in the floor: refuse. Triangles with no size are the exception
        const files = [winner, loser, original].filter(Boolean)
        files.forEach((f, i) => {
            const stored = QCT.ybn.parse(fs.readFileSync(f)).tris
            const lost = stored - result.read[i]
            if (!(lost <= flat(f, stored))) throw new Error(`Sollumz read only ${result.read[i]} of the ${stored} shapes in ${path.basename(f)}, merge it in CodeWalker`)
            if (lost > 0) result.skipped = Math.max(result.skipped || 0, lost)
        })
        return { content, ...result }
    } finally {
        fs.rmSync(out, { recursive: true, force: true })
    }
}

function main([root, winnerName, loserName, file, original]) {
    if (!file) throw new Error('usage: node merge-collision.js <resources folder> <winner> <loser> <file.ybn> [original.ybn]')
    // the loser's copy is removed: of the same resource that would be the file just written
    if (winnerName.toLowerCase() === loserName.toLowerCase()) throw new Error('winner and loser are the same resource')
    const dirs = {}
    for (const name of [winnerName, loserName, 'Quack-ConflictTool']) {
        dirs[name] = find(root, name)
        if (!dirs[name]) throw new Error(`resource ${name} is not in ${root}`)
        if (name !== 'Quack-ConflictTool' && fs.existsSync(path.join(dirs[name], '.fxap'))) throw new Error(`${name} is escrowed, it is not changed`)
    }
    const [winner, loser] = [winnerName, loserName].map(n => streamed(dirs[n], file.toLowerCase()))
    const result = merge(winner, loser, original)
    const rel = (name, full) => path.relative(dirs[name], full).replace(/\\/g, '/')
    const fixer = QCT.fixer(path.join(dirs['Quack-ConflictTool'], 'data'), name => dirs[name])
    const done = fixer.apply([
        { type: 'edit', resource: winnerName, rel: rel(winnerName, winner), content: result.content },
        { type: 'remove', resource: loserName, rel: rel(loserName, loser), needsPrevious: true }
    ], `merge collision: ${file}`)
    // pymateria does not hand over this one number, so Sollumz cannot keep it
    console.log('note: the colour index of surfaces (dust and tyre mark colour) is now 0 in the merged file')
    if (result.skipped) console.log(`note: ${result.skipped} triangles with no size were left out`)
    for (const e of done.errors) console.error(`${e.resource}/${e.rel}: ${e.msg}`)
    console.log(`added ${result.added}, cut ${result.cut}, ${result.total} triangles and shapes in the merged file. Restart the server.`)
    if (done.errors.length) process.exitCode = 1
}

module.exports = { main, merge, streamed }
if (require.main === module) {
    try {
        main(process.argv.slice(2))
    } catch (e) {
        console.error(e.message)
        process.exitCode = 1
    }
}
