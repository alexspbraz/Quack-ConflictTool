// Every change to a resource goes through here: the original is copied to a backup bundle and checked
// before anything is removed or rewritten, so each bundle can be restored.
(() => {
const fs = require('fs')
const path = require('path')

globalThis.QCT = globalThis.QCT || {}

// a path inside root, or an error: rel comes from a scan or a backup list, never trusted further than that
function inside(root, rel) {
    const base = path.resolve(root)
    const full = path.resolve(base, rel)
    if (!full.startsWith(base + path.sep)) throw new Error(`path leaves its folder: ${rel}`)
    return full
}

function readJson(file, fallback) {
    let text
    try {
        text = fs.readFileSync(file, 'utf8')
    } catch {
        return fallback
    }
    try {
        return JSON.parse(text)
    } catch {
        // keep the damaged file: the next save must not silently replace what the admin had
        fs.renameSync(file, `${file}.bad-${Date.now()}`)
        console.log(`[Quack-ConflictTool] ${path.basename(file)} was not valid JSON, kept as .bad`)
        return fallback
    }
}

// the new bytes land beside the file first: a full disk then leaves the file as it was
function write(dest, content) {
    const tmp = `${dest}.qct-tmp`
    try {
        fs.writeFileSync(tmp, content)
        fs.renameSync(tmp, dest)
    } catch (e) {
        fs.rmSync(tmp, { force: true })
        // a file held open by the server cannot be replaced, only written in place
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
        fs.writeFileSync(dest, content)
    }
}

function writeJson(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2))
    fs.renameSync(`${file}.tmp`, file)
}

// dataDir: this resource's data folder. rootOf(resource): that resource's folder, or null.
QCT.fixer = function (dataDir, rootOf) {
    const backups = path.join(dataDir, 'backups')

    function root(resource) {
        const r = rootOf(resource)
        if (!r) throw new Error(`resource ${resource} not found`)
        return r
    }

    // ops: [{ type: 'remove' | 'edit', resource, rel, sha1?, content? }]
    function apply(ops, summary) {
        const id = `b${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
        const dir = path.join(backups, id)
        const manifest = { id, createdAt: new Date().toISOString(), summary, ops: [] }
        if (ops.some(o => o.together)) manifest.together = true
        const errors = []
        let writeFailed = false
        for (const op of ops) {
            // a removal that depends on an earlier write never runs after a failure
            if (op.needsPrevious && writeFailed) {
                errors.push({ resource: op.resource, rel: op.rel, msg: 'left in place, the write before it failed' })
                continue
            }
            try {
                const src = inside(root(op.resource), op.rel)
                if (op.type === 'add') {
                    if (fs.existsSync(src)) throw new Error('a file with the new name is already there')
                    manifest.ops.push({ type: 'add', resource: op.resource, rel: op.rel, sha1: null, newSha1: QCT.sha1(op.content) })
                    fs.mkdirSync(dir, { recursive: true })
                    writeJson(path.join(dir, 'manifest.json'), manifest)
                    try {
                        write(src, op.content)
                    } catch (e) {
                        fs.rmSync(src, { force: true })
                        manifest.ops.pop()
                        writeJson(path.join(dir, 'manifest.json'), manifest)
                        throw e
                    }
                    continue
                }
                const original = fs.readFileSync(src)
                const sum = QCT.sha1(original)
                if (op.sha1 && sum !== op.sha1) throw new Error('the file changed since the scan, scan again')
                if (op.type === 'edit' && QCT.sha1(op.content) === sum) continue // already done
                const copy = inside(path.join(dir, 'files', op.resource), op.rel)
                fs.mkdirSync(path.dirname(copy), { recursive: true })
                fs.writeFileSync(copy, original)
                if (QCT.sha1(fs.readFileSync(copy)) !== sum) throw new Error('the backup copy did not verify')
                const done = { type: op.type, resource: op.resource, rel: op.rel, sha1: sum }
                if (op.type === 'edit') done.newSha1 = QCT.sha1(op.content)
                // until cleared, a crash may have left the file half written
                if (op.type === 'edit') done.pending = true
                // listed before the change, so a crash in between is still restorable
                manifest.ops.push(done)
                writeJson(path.join(dir, 'manifest.json'), manifest)
                try {
                    if (op.type === 'remove') fs.unlinkSync(src)
                    else if (op.type === 'edit') write(src, op.content)
                    else throw new Error(`unknown change ${op.type}`)
                    if (done.pending) {
                        delete done.pending
                        writeJson(path.join(dir, 'manifest.json'), manifest)
                    }
                } catch (e) {
                    // a write that failed halfway may have cut the file: then the backup has to stay listed
                    delete done.pending
                    let left = null
                    try {
                        left = QCT.sha1(fs.readFileSync(src))
                    } catch {}
                    if (left === sum) manifest.ops.pop()
                    else if (left) done.newSha1 = left // what restore expects to find, anything else is newer work
                    else done.failed = true // unreadable: restore may overwrite it
                    writeJson(path.join(dir, 'manifest.json'), manifest)
                    throw e
                }
            } catch (e) {
                if (op.type !== 'remove') writeFailed = true
                errors.push({ resource: op.resource, rel: op.rel, msg: e.message, denied: /EACCES|EPERM|permission/i.test(`${e.code} ${e.message}`) })
            }
        }
        note(id, manifest)
        if (!manifest.ops.length) fs.rmSync(dir, { recursive: true, force: true })
        // files that only work as a set are all put back when one of them could not be changed
        else if (errors.length && ops.some(o => o.together) && !restore(id).errors.length) return { id: null, changed: 0, errors }
        return { id: manifest.ops.length ? id : null, changed: manifest.ops.length, errors }
    }

    // the backup list in memory: read from disk once, then kept up to date by apply and restore
    // shortcut: a backup folder added or deleted by hand shows after a restart, re-read the folder if that matters
    let known = null // id -> menu entry
    const removes = new Map(), edits = new Map() // id -> the files that backup removed
    function index() {
        if (known) return known
        known = new Map()
        let names = []
        try {
            names = fs.readdirSync(backups)
        } catch {}
        for (const name of names) note(name, readJson(path.join(backups, name, 'manifest.json'), null))
        return known
    }
    function note(id, m) {
        index()
        if (!m || !m.ops.length) return
        const files = m.ops.map(o => `${o.resource}/${o.rel}`)
        known.set(id, { id, createdAt: m.createdAt, summary: m.summary, restored: !!m.restored, files })
        removes.set(id, files.filter((_, i) => m.ops[i].type === 'remove'))
        edits.set(id, files.filter((_, i) => m.ops[i].type === 'edit'))
    }

    // blocked: a file it edited was removed by a later change, which has to be restored first
    const list = () => [...index().values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(b => {
        const gone = !b.restored && removedElsewhere(b.id)
        const lost = gone && (edits.get(b.id) || []).find(f => gone.has(f) && missing(f))
        if (!lost) return b
        const by = [...index().values()].find(o => o.id !== b.id && !o.restored && removes.get(o.id).includes(lost))
        return { ...b, blocked: true, blockedBy: by.id }
    })

    // a map uploaded again brings the file back
    function missing(file) {
        const cut = file.indexOf('/')
        try { return !fs.existsSync(inside(rootOf(file.slice(0, cut)), file.slice(cut + 1))) } catch { return true }
    }

    // files another change has removed since: its own restore brings them back
    function removedElsewhere(id) {
        const gone = new Set()
        for (const b of index().values()) {
            if (b.id === id || b.restored) continue
            for (const f of removes.get(b.id)) gone.add(f)
        }
        return gone
    }

    function restore(id) {
        if (!/^b[a-z0-9]+$/.test(String(id))) throw new Error('unknown backup')
        const dir = path.join(backups, id)
        const file = path.join(dir, 'manifest.json')
        const m = readJson(file, null)
        if (!m) throw new Error('unknown backup')
        const errors = []
        let restored = 0
        const gone = removedElsewhere(id)
        const failure = (op, e) => ({ resource: op.resource, rel: op.rel, msg: e.message, denied: /EACCES|EPERM|permission/i.test(`${e.code} ${e.message}`) })
        // where the file is and what it holds now; throws when putting it back would lose newer work
        const check = op => {
            const dest = inside(root(op.resource), op.rel)
            const now = fs.existsSync(dest) ? QCT.sha1(fs.readFileSync(dest)) : null
            if (op.type === 'add') {
                if (now !== null && now !== op.newSha1) throw new Error('the added file changed, not removed')
            } else if (now !== op.sha1) {
                if (now === null && op.type === 'edit' && !op.failed && !op.pending && gone.has(`${op.resource}/${op.rel}`)) {
                    throw new Error('removed by a later change, restore that one first')
                }
                if (now !== null && now !== op.newSha1 && !op.failed && !op.pending) throw new Error('the file changed after this backup, not overwritten')
            }
            return { dest, now }
        }
        // files that only work as a set go back together or not at all
        if (m.together) {
            for (const op of m.ops) {
                try {
                    check(op)
                } catch (e) {
                    errors.push(failure(op, e))
                }
            }
            if (errors.length) return { changed: 0, errors }
        }
        for (const op of m.ops) {
            try {
                const { dest, now } = check(op)
                if (op.type === 'add') {
                    fs.rmSync(dest, { force: true })
                    restored++
                    continue
                }
                if (now !== op.sha1) {
                    const original = fs.readFileSync(inside(path.join(dir, 'files', op.resource), op.rel))
                    if (QCT.sha1(original) !== op.sha1) throw new Error('the backup copy is damaged')
                    fs.mkdirSync(path.dirname(dest), { recursive: true })
                    write(dest, original)
                }
                restored++
            } catch (e) {
                errors.push(failure(op, e))
            }
        }
        if (!errors.length) {
            m.restored = true
            writeJson(file, m)
            note(id, m)
        }
        return { changed: restored, errors }
    }

    const store = (name, fallback) => ({
        load: () => readJson(path.join(dataDir, name), fallback()),
        save: value => writeJson(path.join(dataDir, name), value)
    })

    // hides.json in memory: it is read on every map start or stop, every menu refresh and every join
    // shortcut: an edit to hides.json by hand shows after a restart, watch the file if that matters
    const hideFile = store('hides.json', () => [])
    let hidden = null
    const hides = { load: () => hidden || (hidden = hideFile.load()), save: value => { hideFile.save(value); hidden = value } }

    return { apply, list, restore, ignores: store('ignores.json', () => []), hides, histories: store('histories.json', () => ({})) }
}

// lines appended to a manifest; ones already there are left alone. The file is handled byte for byte, so
// it keeps whatever encoding it is in, and the new lines go in as UTF-8
QCT.addManifestLines = function (file, lines) {
    const text = file.toString('latin1')
    const have = new Set(text.split(/\r?\n/).map(l => l.trim()))
    const add = lines.map(l => Buffer.from(l).toString('latin1')).filter(l => !have.has(l.trim()))
    if (!add.length) return file
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    // not \s: in latin1 it also matches half of letters like à
    return Buffer.from(`${text.replace(/[ \t\r\n]*$/, '')}${eol}${eol}-- added by Quack-ConflictTool${eol}${add.join(eol)}${eol}`, 'latin1')
}

QCT.inside = inside
})()
