// FiveM side: who may use the tool, when to scan, and what each menu button does.
(() => {
const fs = require('fs')
const path = require('path')

const RES = GetCurrentResourceName()
const ROOT = GetResourcePath(RES)
const DATA = path.join(ROOT, 'data')
const ACE = 'quackconflict'
const TAG = '[Quack-ConflictTool]'

const rootOf = name => {
    const p = GetResourcePath(name)
    return p ? path.resolve(p) : null
}
const fixer = QCT.fixer(DATA, rootOf)
const config = () => global.exports[RES].getConfig()

let last = null // { scan, result, at, ms }
let busy = false
// what each file the tool touched held before the first touch (null: it was not there): what the server loaded
const loadedAs = new Map()

const hashNow = key => {
    const [resource, rel] = key.split('\n')
    try { return QCT.sha1(fs.readFileSync(QCT.inside(rootOf(resource), rel))) } catch { return null }
}
// called before a change, for every file it is about to touch
function noteLoaded(files) {
    for (const [resource, rel] of files) {
        const key = `${resource}\n${rel}`
        if (!loadedAs.has(key)) loadedAs.set(key, hashNow(key))
    }
}
// the resources that need a restart: one restored to what the server loaded does not
const restartList = () => [...new Set([...loadedAs].filter(([key, sha1]) => hashNow(key) !== sha1).map(([key]) => key.split('\n')[0]))]
const applyFiles = (ops, summary) => {
    noteLoaded(ops.map(o => [o.resource, o.rel]))
    return fixer.apply(ops, summary)
}

function readManifest(name) {
    const one = key => GetResourceMetadata(name, key, 0)
    const dataFiles = []
    for (let i = 0; i < GetNumResourceMetadata(name, 'data_file'); i++) {
        let file = GetResourceMetadata(name, 'data_file_extra', i)
        try { file = JSON.parse(file) } catch {}
        dataFiles.push({ type: GetResourceMetadata(name, 'data_file', i), path: String(file || '') })
    }
    const map = one('this_is_a_map')
    return { thisIsAMap: !!map && map !== 'no', replaceLevelMeta: one('replace_level_meta') || null, dataFiles }
}

function resourceList() {
    const skip = new Set([RES, ...Object.values(config().IgnoreResources || [])])
    const out = []
    for (let i = 0; i < GetNumResources(); i++) {
        const name = GetResourceByFindIndex(i)
        if (!name || skip.has(name) || GetResourceState(name) !== 'started') continue
        const root = rootOf(name)
        if (root) out.push({ name, path: root, order: i, manifest: readManifest(name) })
    }
    return out
}

// names of the game's own map files, written by tools/index-game.ps1; without it nothing is labelled
function gameFiles() {
    try { return new Set(fs.readFileSync(path.join(ROOT, 'data', 'basegame.txt'), 'utf8').split(/\r?\n/).filter(Boolean)) }
    catch { return new Set() }
}

async function runScan(progress) {
    const started = Date.now()
    const scan = await QCT.scan(resourceList(), progress)
    const c = config()
    const game = gameFiles()
    for (const f of scan.files) f.replacesGame = f.inStream && game.has(f.name.toLowerCase())
    const result = QCT.detect(scan, { doubleDistance: c.DoubleDistance, mloDistance: c.MloDistance, maxPerKind: c.MaxPerKind, experimental: c.Experimental })
    last = { scan, result, at: new Date().toISOString(), ms: Date.now() - started }
}

function summary() {
    const { scan, result, at, ms } = last
    const failed = scan.files.filter(f => f.error)
    return {
        at, ms,
        resources: scan.resources.length,
        files: scan.files.length,
        escrowed: scan.resources.filter(r => r.escrowed).map(r => r.name),
        errors: failed.slice(0, 100).map(f => ({ resource: f.resource, rel: f.rel, msg: f.error })),
        errorCount: failed.length,
        weights: weights(scan.files),
        replaced: replaced(scan.files),
        hidden: result.hidden,
        restart: restartList(),
        hides: hideList(),
        backups: backupList()
    }
}

// a bundle can hold thousands of files, the menu shows the first few (old restored changes drop off)
const backupList = () => fixer.list().filter((b, i) => !b.restored || i < 30).map(b => ({ ...b, files: b.files.slice(0, 20) }))
const hideList = () => fixer.hides.load().map(h => ({ id: h.id, title: h.title, count: h.spots.length }))

// spots and hash lists stay on the server: the menu only needs their count
function forClient(c, ignores) {
    const { spots, hashes, identical, areas, props, ...rest } = c
    // hashes of the models involved, so a model name typed in the search finds them
    const models = [...new Set([...(spots || []).map(s => s.hash), ...(props || []).map(p => p.a), ...(hashes || [])])].slice(0, 50)
    // two different versions of a map or collision file can be told apart in the world
    const readable = ['ymap', 'ybn'].includes(c.ext) || c.items.filter(i => !i.escrowed).length > 1
    const sides = c.kind === 'duplicate' && ['ymap', 'ybn', 'ydr', 'ydd', 'yft', 'ytd'].includes(c.ext) && readable && c.items.some(i => i.tags.includes('overridden'))
    const editable = QCT.hasProps(c)
    return { ...rest, blender: QCT.blenderable(c), models, names: models.slice(0, 3).map(hashName), editable, area: sides || QCT.highlight(c).length > 0, count: (spots || hashes || []).length || undefined, ignored: ignores.has(c.id) }
}

const draftSummary = src => {
    const d = drafts.get(keyOf(src))
    return d ? { id: d.id, resource: d.ops[0].resource, rel: d.ops[0].rel } : undefined
}
// the newest thing this admin can take back, for the button that does it
function nextUndo(src) {
    const top = (histories.get(keyOf(src)) || []).at(-1)
    if (!top) return undefined
    const step = [].concat(top)[0]
    if (step.action === 'restore') return { action: 'restore', title: fixer.list().find(b => b.id === step.id)?.summary }
    const list = step.action === 'unhide' ? fixer.hides.load() : last?.result.conflicts || []
    return { action: step.action, title: list.find(x => x.id === step.id)?.title }
}
function send(src) {
    if (!last) return emitNet('qct:results', src, [], { backups: backupList(), restart: restartList(), hides: hideList(), undo: nextUndo(src) }, true)
    const ignores = new Set(fixer.ignores.load())
    const list = last.result.conflicts.map(c => forClient(c, ignores))
    for (let i = 0; i === 0 || i < list.length; i += 40) {
        emitNet('qct:results', src, list.slice(i, i + 40), i === 0 ? { ...summary(), draft: draftSummary(src), undo: nextUndo(src) } : null, i + 40 >= list.length)
    }
}

const notice = (src, ...message) => emitNet('qct:notice', src, message)

function allowed(src) {
    // only a real false switches the check off: a missing or mistyped option keeps it
    if (config().RequireAce === false || IsPlayerAceAllowed(String(src), ACE)) return true
    notice(src, 'You do not have permission to use this tool.')
    return false
}

// one scan or change at a time, errors reach whoever asked
async function job(src, fn) {
    if (busy) {
        notice(src, 'Already working, wait a moment.')
        return emitNet('qct:idle', src)
    }
    busy = true
    try {
        await fn()
    } catch (e) {
        console.log(`${TAG} ${e.stack || e}`)
        notice(src, 'Something went wrong: %s', String(e.message || e))
    } finally {
        busy = false
        emitNet('qct:idle', src)
    }
}

function progressTo(src) {
    let sent = 0
    return (done, total, resource) => {
        if (Date.now() - sent < 200 && done !== total) return
        sent = Date.now()
        emitNet('qct:progress', src, done, total, resource)
    }
}

function report(src, out, done, what = out.changed) {
    for (const e of out.errors) console.log(`${TAG} ${e.resource}/${e.rel}: ${e.msg}`)
    const denied = [...new Set(out.errors.filter(e => e.denied).map(e => e.resource))]
    if (denied.length) {
        const lines = denied.map(r => `add_filesystem_permission ${RES} write ${r}`)
        fs.mkdirSync(DATA, { recursive: true })
        fs.writeFileSync(path.join(DATA, 'fs-permissions.cfg'), lines.join('\n') + '\n')
        console.log(`${TAG} the server blocked the write. Add to server.cfg and restart the server:\n${lines.join('\n')}`)
        notice(src, 'The server blocked the write to %s. Add these lines to server.cfg, then restart the server.', denied.join(', '), lines.join('\n'))
    } else if (out.errors.length) {
        notice(src, 'Changes that failed: %d. First: %s', out.errors.length, out.errors[0].msg)
    } else {
        notice(src, done, what)
    }
}

function scanned(resource, rel) {
    return last.scan.files.find(f => f.resource === resource && f.rel === rel)
}

// a file its manifest names in a data_file line: removing it leaves a broken line, as in detect.js
function requested(i) {
    const r = last.scan.resources.find(x => x.name === i.resource)
    return !!r && !!r.manifest && r.manifest.dataFiles.some(d => QCT.globMatch(d.path, i.rel))
}

// the remove changes for a button press; only files the last scan reported can be named
function removals(conflict, req) {
    const keys = conflict.items.map(i => `${i.resource}\n${i.rel}`)
    const chosen = `${req.resource}\n${req.rel}`
    let targets
    const dedupe = conflict.fixes.find(f => f.type === 'dedupe')
    if (req.action === 'dedupe' && dedupe) {
        targets = conflict.items.filter((i, n) => dedupe.targets.some(t => `${t.resource}\n${t.rel}` === keys[n]))
    } else if (req.action === 'keep' && conflict.kind === 'duplicate' && keys.includes(chosen)) {
        targets = conflict.items.filter((i, n) => keys[n] !== chosen)
    } else if (req.action === 'disable' && keys.includes(chosen) &&
        (conflict.kind === 'duplicate' || conflict.fixes.some(f => f.type === 'disable' && `${f.resource}\n${f.rel}` === chosen))) {
        targets = conflict.items.filter((i, n) => keys[n] === chosen)
    } else {
        throw new Error('that change is not available, scan again')
    }
    // 'keep this' leaves escrowed copies and copies a manifest asks for by path where they are, disabling one by name is refused
    if (req.action === 'disable' && targets.some(i => i.escrowed)) throw new Error('escrowed resources are never changed')
    return targets.filter(i => !i.escrowed && !requested(i))
        .map(i => ({ type: 'remove', resource: i.resource, rel: i.rel, sha1: scanned(i.resource, i.rel).sha1 }))
}

const arrayOf = v => Array.isArray(v) ? v : []

// 'keep map_a in all of them': only findings about two copies of one file in exactly two resources, one of them
// the one kept. Nothing of a third resource is ever removed, whatever the menu asks for.
function keepPair(ids, resource) {
    const wanted = new Set(ids), ops = [], seen = new Set()
    let skipped = 0, other = null
    const ignored = new Set(fixer.ignores.load())
    for (const c of last.result.conflicts) {
        if (!wanted.has(c.id) || c.kind !== 'duplicate' || ignored.has(c.id)) continue
        const names = [...new Set(c.items.map(i => i.resource))]
        if (names.length !== 2 || !names.includes(resource)) continue
        // one pair per button press
        other = other || names.find(n => n !== resource)
        if (!names.includes(other)) continue
        // the copy kept has to be one the game loads, and still what the scan saw
        const keeper = c.items.find(i => i.resource === resource && !i.tags.includes('outside stream'))
        const file = keeper && scanned(keeper.resource, keeper.rel)
        // never remove the other copy for one that cannot load: outside stream or unreadable
        const same = file && file.inStream && (keeper.escrowed || (!file.error && (!file.sha1 || sha1Of(keeper) === file.sha1)))
        const targets = c.items.filter(i => i.resource === other)
        const free = same ? targets.filter(i => !i.escrowed && !requested(i)) : []
        if (free.length < targets.length) skipped++
        for (const i of free) {
            const key = `${i.resource}\n${i.rel}`
            if (!seen.has(key)) ops.push({ type: 'remove', resource: i.resource, rel: i.rel, sha1: scanned(i.resource, i.rel).sha1 })
            seen.add(key)
        }
    }
    return { ops, skipped }
}
function sha1Of(i) {
    try { return QCT.sha1(fs.readFileSync(QCT.inside(rootOf(i.resource), i.rel))) } catch { return null }
}

const hideOf = c => ({ id: c.id, title: c.title, resources: c.items.map(i => i.resource), spots: c.spots.slice(0, 500) })

function manifestEdit(fix) {
    const root = rootOf(fix.resource)
    const rel = ['fxmanifest.lua', '__resource.lua'].find(f => fs.existsSync(path.join(root, f)))
    if (!rel) throw new Error('no manifest found')
    const before = fs.readFileSync(path.join(root, rel))
    const after = QCT.addManifestLines(before, fix.lines)
    return { type: 'edit', resource: fix.resource, rel, sha1: QCT.sha1(before), content: after }
}

// every player gets the list: past this many spots the rest stay visible
const MAX_HIDDEN_SPOTS = 10000

// starting: a resource in its start event may not read as started yet. Returns the spots left out.
function broadcastHides(target, starting) {
    // a hide whose maps are gone would put a lone copy where nothing is doubled any more
    const running = fixer.hides.load().filter(h => (h.resources || []).every(r => r === starting || GetResourceState(r) === 'started'))
    const sent = []
    let room = MAX_HIDDEN_SPOTS, dropped = 0
    for (const h of running) {
        const spots = h.spots.slice(0, room)
        room -= spots.length
        dropped += h.spots.length - spots.length
        if (spots.length) sent.push(spots.length === h.spots.length ? h : { ...h, spots })
    }
    if (dropped) console.log(`${TAG} hidden props over ${MAX_HIDDEN_SPOTS}: ${dropped} stay visible`)
    // latent: a big list goes out in the background instead of in one burst to every player
    TriggerLatentClientEvent('qct:hides', target, 200000, sent)
    return dropped
}
const tooMany = (src, dropped) => dropped && notice(src, 'Too many hidden props to send to players: %d of them stay visible.', dropped)

// how to take back the last decisions, for Ctrl+Z: each admin undoes only their own
const histories = new Map(Object.entries(fixer.histories.load()))
// a failed save must not stop the report of a change that is already made
const persistHistories = () => {
    try {
        fixer.histories.save(Object.fromEntries(histories))
    } catch (e) {
        console.log(`${TAG} undo history not saved: ${e.message}`)
    }
}
const keyOf = src => {
    // by license, not server id: a rejoin gets a new id but must keep undoing its last decisions
    let lic = null
    const got = GetPlayerIdentifierByType(src, 'license')
    if (got) lic = String(Array.isArray(got) ? got[0] : got)
    if (!lic) {
        // this artifact's native answers null: the license sits in the plain identifier list
        for (let i = 0; i < GetNumPlayerIdentifiers(src); i++) {
            const one = String(GetPlayerIdentifier(src, i) || '')
            if (one.startsWith('license:')) { lic = one.slice(8); break }
        }
    }
    if (lic) return 'license ' + lic
    // no license in this build: try hwid, then ip; both are stable across a client restart
    const hwid = GetPlayerIdentifierByType(src, 'hwid')
    if (hwid) return 'hwid ' + String(Array.isArray(hwid) ? hwid[0] : hwid)
    const ip = GetPlayerIdentifierByType(src, 'ip')
    if (ip) return 'ip ' + String(Array.isArray(ip) ? ip[0] : ip)
    return String(src)
}
const remember = (src, undo) => {
    const key = keyOf(src)
    const mine = histories.get(key) || []
    mine.push(undo)
    if (mine.length > 50) mine.shift()
    histories.set(key, mine)
    persistHistories()
}

// A merged collision file that is not written yet, one per admin: the operations of the merge, the first of which
// holds the merged file. The collision editor works on that buffer; nothing reaches the disk before Save.
const drafts = new Map()
let draftStates = 0
const draftOf = (src, file) => {
    const d = drafts.get(keyOf(src))
    return d && file && d.ops[0].resource === file.resource && d.ops[0].rel === file.rel ? d : null
}

// saving, dropping and stepping back through a draft; true when the request was one of those
async function draftChange(src, req) {
    const draft = drafts.get(keyOf(src))
    // only when no file was changed after that draft edit: Ctrl+Z takes back the newest change
    const step = draft?.history.at(-1)
    if (req.action === 'undo' && step && (histories.get(keyOf(src)) || []).at(-1) === step.after) {
        draft.ops[0].content = draft.history.pop().content
        draft.version = ++draftStates
        notice(src, 'Draft: the last change is taken back.')
        emitNet('qct:ybnChanged', src)
        return true
    }
    if (req.action !== 'draftSave' && req.action !== 'draftDiscard') return false
    if (!draft) notice(src, 'There is no draft.')
    else if (req.action === 'draftDiscard') {
        drafts.delete(keyOf(src))
        notice(src, 'Draft discarded. No file was changed.')
    } else {
        const out = applyFiles(draft.ops, `merged collision: ${draft.title}`)
        if (out.id) remember(src, { action: 'restore', id: out.id })
        // a file changed meanwhile: the draft stays, so the work on it is not lost
        if (!out.errors.length) {
            drafts.delete(keyOf(src))
        }
        report(src, out, 'Done: %s. Restart the server to apply.', `merged collision: ${draft.title}`)
        if (last) await runScan(progressTo(src))
    }
    emitNet('qct:ybnChanged', src)
    send(src)
    return true
}

async function change(src, req) {
    if (await draftChange(src, req)) return
    if (req.action === 'ignoreMany') {
        const set = new Set(fixer.ignores.load())
        const added = arrayOf(req.ids).filter(id => last?.result.conflicts.some(c => c.id === id) && !set.has(id))
        if (!added.length) return notice(src, 'Nothing to change.')
        added.forEach(id => set.add(id))
        fixer.ignores.save([...set])
        remember(src, added.map(id => ({ action: 'ignore', id })))
        notice(src, 'Ignored, no longer listed. Ctrl+Z in the menu brings it back.')
        return send(src)
    }
    if (req.action === 'undo') {
        const key = keyOf(src)
        if (req.editor && !(histories.get(key) || []).at(-1)?.editor) return notice(src, 'Nothing to undo in the editor.')
        const popped = (histories.get(key) || []).pop()
        if (!popped) return notice(src, 'Nothing to undo.')
        persistHistories()
        const steps = [].concat(popped)
        // one button press can have made several decisions: take them all back, the hides in one go
        const unhide = new Set(steps.filter(s => s.action === 'unhide').map(s => s.id))
        if (unhide.size) {
            fixer.hides.save(fixer.hides.load().filter(h => !unhide.has(h.id)))
            broadcastHides(-1)
            notice(src, 'Props shown again.')
        }
        const rest = steps.filter(s => s.action !== 'unhide')
        // the list goes out once, after the last step
        for (const [n, step] of rest.entries()) await change(src, { ...step, undoing: true, quiet: n < rest.length - 1 })
        if (!rest.length) send(src)
        // the collision view draws the file again
        if (req.editor) emitNet('qct:ybnChanged', src)
        return
    }
    if (req.action === 'restore') {
        const backup = fixer.list().find(b => b.id === req.id)
        if (backup) noteLoaded(backup.files.map(f => [f.slice(0, f.indexOf('/')), f.slice(f.indexOf('/') + 1)]))
        const out = fixer.restore(req.id)
        report(src, out, 'Files restored: %d. Restart the server to apply.')
    } else if (req.action === 'unhide') {
        fixer.hides.save(fixer.hides.load().filter(h => h.id !== req.id))
        broadcastHides(-1)
        notice(src, 'Props shown again.')
        return send(src)
    } else if (req.action === 'ignore') { // needs no scan: Ctrl+Z takes one back right after a restart
        const set = new Set(fixer.ignores.load())
        // 'on' is the editor's keep key: it never takes an ignore back
        if (!(req.on && set.has(req.id))) {
            if (!set.delete(req.id)) set.add(req.id)
            fixer.ignores.save([...set])
            if (!req.undoing) remember(src, { action: 'ignore', id: req.id })
        }
        if (req.on && !req.undoing) notice(src, 'Ignored, no longer listed. Ctrl+Z in the menu brings it back.')
        return req.quiet ? undefined : send(src)
    } else if (!last) {
        return notice(src, 'Scan first.')
    } else {
        const all = last.result.conflicts
        const conflict = all.find(c => c.id === req.id)
        let ops, skipped = 0
        const undo = []
        if (req.action === 'keepPair') {
            ({ ops, skipped } = keepPair(arrayOf(req.ids), String(req.resource)))
        } else if (req.action === 'dedupeAll') {
            // only what the menu lists, when it says what that is
            const listed = req.ids == null ? null : new Set(arrayOf(req.ids))
            const chosen = listed ? all.filter(c => listed.has(c.id)) : all
            const ignores = new Set(fixer.ignores.load())
            const seen = new Set()
            ops = chosen.filter(c => !ignores.has(c.id) && c.fixes.some(f => f.type === 'dedupe'))
                .flatMap(c => removals(c, { action: 'dedupe' }))
                .filter(o => !seen.has(`${o.resource}\n${o.rel}`) && seen.add(`${o.resource}\n${o.rel}`))
            // doubled props are safe to hide too: nothing on disk changes
            const hidden = new Set(fixer.hides.load().map(h => h.id))
            const doubled = chosen.filter(c => c.spots && !hidden.has(c.id) && !ignores.has(c.id) && c.fixes.some(f => f.type === 'hide'))
            if (doubled.length) {
                fixer.hides.save([...fixer.hides.load(), ...doubled.map(hideOf)])
                undo.push(...doubled.map(c => ({ action: 'unhide', id: c.id })))
                tooMany(src, broadcastHides(-1))
                notice(src, 'Doubled props hidden: %d. No files were changed.', doubled.reduce((n, c) => n + c.spots.length, 0))
                if (!ops.length) {
                    remember(src, undo)
                    return send(src)
                }
            }
        } else if (!conflict) {
            return notice(src, 'That conflict is gone, scan again.')
        } else if (req.action === 'hide' && conflict.spots) {
            const hides = fixer.hides.load().filter(h => h.id !== conflict.id)
            hides.push(hideOf(conflict))
            fixer.hides.save(hides)
            remember(src, { action: 'unhide', id: conflict.id })
            tooMany(src, broadcastHides(-1))
            if (conflict.spots.length > 500) notice(src, 'Only the first 500 of %d doubled props are hidden. No files were changed.', conflict.spots.length)
            else notice(src, 'Doubled props hidden: %d. No files were changed.', conflict.spots.length)
            return send(src)
        } else if (req.action === 'ybnDraftAll' || req.action === 'ybnDraftBase') {
            if (drafts.has(keyOf(src))) return notice(src, 'Save or discard the draft you have first.')
            const merge = rewrites(conflict, { action: req.action === 'ybnDraftAll' ? 'ybnAll' : 'ybnBase' })
            drafts.set(keyOf(src), { id: conflict.id, title: conflict.title, ops: merge, history: [], version: ++draftStates })
            notice(src, 'Draft ready: edit it, then write it or discard it. No file has changed.')
            return send(src)
        } else if (REWRITES.includes(req.action)) {
            ops = rewrites(conflict, req)
        } else if (req.action === 'manifest') {
            ops = conflict.fixes.filter(f => f.type === 'manifest').map(manifestEdit)
        } else if (req.action === 'disable' && requested(req)) {
            return notice(src, 'Its manifest names this file in a data_file line, so it is not removed.')
        } else {
            ops = removals(conflict, req)
        }
        if (skipped) notice(src, 'Left as they are: %d (locked, named by a manifest, or changed since the scan).', skipped)
        if (!ops.length) return notice(src, 'Nothing to change.')
        const what = `${req.action}: ${conflict ? conflict.title : ops.length + ' files'}`
        const out = applyFiles(ops, what)
        if (out.id) undo.push({ action: 'restore', id: out.id })
        if (undo.length) remember(src, undo)
        report(src, out, 'Done: %s. Restart the server to apply.', what)
        // audio occlusion files are made for one position
        if (req.action === 'moveInterior' && !out.errors.length && last.scan.files.some(f => f.resource === req.resource && /^-?\d+\.ymt$/.test(f.name))) {
            notice(src, 'This map has audio occlusion files, made for the old position: sound may be wrong there until they are made again.')
        }
    }
    if (last) await runScan(progressTo(src))
    send(src)
}

// spreadsheet programs run a cell that starts like a formula, and resource names are anyone's
const cell = v => `"${String(v).replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""')}"`
const COLUMNS = {
    severity: c => c.sev, kind: c => c.kind, title: c => c.title,
    resources: c => [...new Set(c.items.map(i => i.resource))].join(' '),
    files: c => c.items.map(i => `${i.resource}/${i.rel}`).join(' '),
    details: c => c.text.map(QCT.format).join(' '),
    position: c => c.pos ? c.pos.map(Math.round).join(' ') : ''
}
function table(conflicts, chosen) {
    const known = list => [].concat(list || []).filter(k => Object.prototype.hasOwnProperty.call(COLUMNS, k))
    const picked = known(chosen), set = known(config().ExportColumns)
    const columns = picked.length ? picked : set.length ? set : Object.keys(COLUMNS)
    return [columns, ...conflicts.map(c => columns.map(k => COLUMNS[k](c)))]
}

// memory the streamed files of each resource take, heaviest first
function weights(files) {
    const by = new Map()
    for (const f of files) {
        if (!f.inStream || !f.memory) continue
        const size = Math.max(f.memory.virtual, f.memory.physical) || f.size
        const w = by.get(f.resource) || { resource: f.resource, bytes: 0, files: 0 }
        w.bytes += size
        w.files++
        by.set(f.resource, w)
    }
    return [...by.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 30)
}

// game files each resource replaces: normal for a map, worth knowing when the world looks wrong
function replaced(files) {
    const by = new Map()
    for (const f of files) {
        if (!f.replacesGame) continue
        if (!by.has(f.resource)) by.set(f.resource, [])
        by.get(f.resource).push(f.name)
    }
    return [...by].map(([resource, names]) => ({ resource, count: names.length, names: names.slice(0, 20) })).sort((a, b) => b.count - a.count).slice(0, 30)
}

// req: { ids: the conflicts the menu is showing (none: all of them), columns: the ticked ones }
function exportReport(src, req = {}) {
    if (!last) return notice(src, 'Scan first.')
    const ids = Array.isArray(req.ids) ? new Set(req.ids) : null
    const conflicts = ids ? last.result.conflicts.filter(c => ids.has(c.id)) : last.result.conflicts
    const rows = table(conflicts, req.columns)
    const text = () => rows.map(r => r.join('\t')).join('\n')
    if (req.copy) return emitNet('qct:copy', src, text())
    const dir = path.join(ROOT, 'exports')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = last.at.replace(/[:.]/g, '-')
    fs.writeFileSync(path.join(dir, `report-${stamp}.json`), JSON.stringify({ scanned: last.at, conflicts, hidden: last.result.hidden }, null, 2))
    fs.writeFileSync(path.join(dir, `report-${stamp}.md`), QCT.markdown(conflicts, last.at))
    // the BOM makes Excel read it as UTF-8
    fs.writeFileSync(path.join(dir, `report-${stamp}.csv`), '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n'))
    fs.writeFileSync(path.join(dir, `report-${stamp}.txt`), text())
    notice(src, 'Report saved: %s', path.join(dir, `report-${stamp}.csv`))
}

onNet('qct:open', () => {
    const src = global.source
    if (!allowed(src)) return
    emitNet('qct:show', src)
    send(src)
})
onNet('qct:scan', () => {
    const src = global.source
    if (!allowed(src)) return
    job(src, async () => {
        await runScan(progressTo(src))
        // a draft made from files that have changed since could never be written
        const stale = drafts.get(keyOf(src))?.ops.some(o => scanned(o.resource, o.rel)?.sha1 !== o.sha1)
        if (stale && drafts.delete(keyOf(src))) notice(src, 'Draft discarded. No file was changed.')
        send(src)
    })
})
onNet('qct:change', req => {
    const src = global.source
    if (!allowed(src) || !req || typeof req !== 'object') return
    job(src, () => change(src, req))
})
// the ymaps and ytyps the game loads: one per name, the last in load order
const loaded = () => QCT.liveFiles(last.scan.files.filter(f => f.ext === 'ymap' || f.ext === 'ytyp'))
const vector = v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n))
// a model the game or a map streams is known by its file name. Hashing the game's list takes a while: once per scan
let named = { scan: null, map: null }
function modelName(hash) {
    if (named.scan !== last.scan) {
        const models = [...gameFiles(), ...last.scan.files.map(f => f.name)].filter(n => n.endsWith('.ydr') || n.endsWith('.yft'))
        named = { scan: last.scan, map: new Map(models.map(n => [QCT.joaat(n.slice(0, -4)) >>> 0, n.slice(0, -4)])) }
    }
    return named.map.get(hash)
}
const editable = src => allowed(src) && config().Experimental.editProps === true

onNet('qct:pick', (o, d) => {
    const src = global.source
    if (!editable(src) || !vector(o) || !vector(d)) return
    if (!last) return notice(src, 'Scan first.')
    const length = Math.hypot(...d)
    if (!length) return
    const hits = QCT.pick(loaded(), o, d.map(v => v / length))
    // a model the maps stream is known by its file name, any other only by its hash
    for (const h of hits) h.name = h.occluder !== undefined ? 'occluder' : modelName(h.hash) || `0x${h.hash.toString(16).padStart(8, '0')}`
    emitNet('qct:picked', src, hits, o, d.map(v => v / length))
})

onNet('qct:around', o => {
    const src = global.source
    if (!editable(src) || !vector(o)) return
    if (!last) return notice(src, 'Scan first.')
    const hits = QCT.around(loaded(), o)
    for (const h of hits) h.name = modelName(h.hash) || `0x${h.hash.toString(16).padStart(8, '0')}`
    emitNet('qct:around', src, hits)
})

async function editProp(src, req) {
    if (!last) return notice(src, 'Scan first.')
    const file = loaded().find(f => f.ext === 'ymap' && f.resource === req.resource && f.rel === req.rel)
    if (/occluder/i.test(req.action)) return editOccluder(src, req, file)
    const entity = file && !file.escrowed && file.parsed.entities.find(e => (e.a >>> 0) === req.hash && e.p.every((v, i) => Math.abs(v - req.pos[i]) < 0.02))
    if (!entity) return notice(src, 'That prop is gone, scan again.')
    // the whole map by what the chosen prop moved: every link in it stays as it was
    if (req.action === 'moveAll') return writeEdit(src, req, file, before => QCT.experimental.moveAll(before, req.by))
    if (entity.tied) return notice(src, 'Part of a LOD chain: it cannot be moved or removed here.')
    const spot = { hash: req.hash, pos: entity.p }
    return writeEdit(src, req, file, before => req.action === 'remove' ? QCT.experimental.bury(before, [spot], config().BuryDepth, loaded())
        : QCT.experimental.moveEntity(before, spot, entity.p.map((v, i) => v + req.by[i]), req.rot))
}
async function editOccluder(src, req, file) {
    const shape = QCT.occluders
    const stored = file && !file.escrowed && file.parsed.boxOccluders.find(b => b.bi === req.occluder)
    if (!stored) return notice(src, 'That prop is gone, scan again.')
    const write = box => before => shape.write(before, req.occluder, box)
    if (req.action === 'occluder') return writeEdit(src, req, file, before => QCT.experimental.zeroOccluders(before, [req.occluder]))
    if (req.action === 'setOccluder') return writeEdit(src, req, file, write(req.box))
    // the other boxes the game loads, from every map
    const others = loaded().filter(f => f.ext === 'ymap' && f.parsed).flatMap(f => f.parsed.boxOccluders
        .filter(b => !shape.empty(b) && !(f === file && b.bi === req.occluder)).map(b => ({ file: f, bi: b.bi, box: shape.boxOf(b) })))
    const mine = shape.boxOf(stored)
    if (req.action === 'shrinkOccluder') {
        const box = shape.shrink(mine, others.map(o => o.box))
        if (box === mine) return notice(src, 'Nothing overlaps this occluder.')
        if (!box) return notice(src, 'Nothing would be left of it: switch it off instead.')
        return writeEdit(src, req, file, write(box))
    }
    // merge: this box grows around the cluster, the rest of the cluster is switched off
    const group = shape.cluster(mine, others).filter(o => !o.file.escrowed)
    if (!group.length) return notice(src, 'Nothing overlaps this occluder.')
    const changes = new Map([[file, [write(shape.merge(mine, group.map(o => o.box)))]]])
    for (const other of new Set(group.map(o => o.file))) {
        const off = group.filter(o => o.file === other).map(o => o.bi)
        changes.set(other, [...changes.get(other) || [], before => QCT.experimental.zeroOccluders(before, off)])
    }
    return writeEdits(src, req, [...changes].map(([f, list]) => [f, before => list.reduce((buf, change) => change(buf), before)]))
}

// one editor change to one ymap: backup, write, rescan
const writeEdit = (src, req, file, change) => writeEdits(src, req, [[file, change]])

async function writeEdits(src, req, changes) {
    const ops = []
    for (const [file, change] of changes) {
        const before = fs.readFileSync(QCT.inside(rootOf(file.resource), file.rel))
        if (file.sha1 && QCT.sha1(before) !== file.sha1) return notice(src, 'The file changed since the scan, scan again.')
        const content = change(before)
        // never write what cannot be read back
        if (file.ext === 'ybn') QCT.ybn.geometry(content)
        else QCT.ymap.parse(content)
        ops.push({ type: 'edit', together: changes.length > 1, resource: file.resource, rel: file.rel, sha1: QCT.sha1(before), content })
    }
    const out = applyFiles(ops, `${req.action} in editor: ${ops.map(o => o.rel).join(', ')}`)
    if (out.id) remember(src, { action: 'restore', id: out.id, editor: true })
    report(src, out, 'Saved in %s. You will see it after a server restart.', [...new Set(ops.map(o => o.resource))].join(', '))
    if (!out.errors.length) notice(src, req.action === 'remove' || req.action === 'occluder' ? 'Removed. %s: undo' : '%s: undo', 'Y')
    await runScan(progressTo(src))
    send(src)
}
onNet('qct:editProp', req => {
    const src = global.source
    if (!editable(src) || !req || !['remove', 'move', 'moveAll', 'occluder', 'setOccluder', 'shrinkOccluder', 'mergeOccluders'].includes(req.action) || !vector(req.pos) || !vector(req.by)) return
    if (Math.hypot(...req.by) > 100) return
    if (req.action === 'setOccluder') {
        const b = req.box
        if (!b || !vector(b.c) || ![b.l, b.w, b.h].every(v => Number.isFinite(v) && v >= 0.25 && v <= 4000) || !Number.isFinite(b.yaw)) return
    }
    // a rotation is a quaternion of length one
    if (req.rot !== undefined && req.rot !== null &&
        !(Array.isArray(req.rot) && req.rot.length === 4 && req.rot.every(Number.isFinite) && Math.abs(Math.hypot(...req.rot) - 1) < 0.01)) return
    job(src, () => editProp(src, req))
})

const hashName = hash => modelName(hash) || `0x${hash.toString(16).padStart(8, '0')}`
// the loading ymap the menu names, when it may be changed
const openMap = req => req && loaded().find(f => f.ext === 'ymap' && f.parsed && !f.escrowed && f.resource === req.resource && f.rel === req.rel)

// the map editor: the files, the props of one, one prop picked from that list
onNet('qct:maps', () => {
    const src = global.source
    if (!editable(src)) return
    if (!last) return notice(src, 'Scan first.')
    emitNet('qct:maps', src, QCT.maps(loaded().filter(f => !f.escrowed)))
})
onNet('qct:mapProps', req => {
    const src = global.source
    if (!editable(src) || !last) return
    const file = openMap(req)
    if (!file) return notice(src, 'That prop is gone, scan again.')
    emitNet('qct:mapProps', src, { resource: file.resource, rel: file.rel, ...QCT.mapProps(file, hashName, req.search) })
})
onNet('qct:selectProp', req => {
    const src = global.source
    if (!editable(src) || !last) return
    const file = openMap(req), hit = file && QCT.propAt(loaded(), file, req.index, req.hash)
    if (!hit) return notice(src, 'That prop is gone, scan again.')
    emitNet('qct:selected', src, [{ ...hit, name: hashName(hit.hash) }])
})

// one finding opened in the editor, or with 'next' the one after it that has something to edit
onNet('qct:editConflict', req => {
    const src = global.source
    if (!editable(src) || !req) return
    if (!last) return notice(src, 'Scan first.')
    const all = last.result.conflicts, next = req.next === true
    let from = all.findIndex(c => c.id === req.id)
    // the conflict is gone: what stands in its place now is the next one
    if (from < 0 && next && Number.isInteger(req.at) && req.at >= 0) from = Math.min(req.at, all.length) - 1
    if (from < 0 && !next) return notice(src, 'That conflict is gone, scan again.')
    const ignores = new Set(fixer.ignores.load()), files = loaded()
    const listed = Array.isArray(req.ids) ? new Set(req.ids) : null
    for (let i = next ? 1 : 0; i <= (next ? all.length : 0); i++) {
        const c = all[(from + i) % all.length]
        if (!c || !QCT.hasProps(c) || (next && (c.id === req.id || ignores.has(c.id) || (listed && !listed.has(c.id))))) continue
        const hits = QCT.conflictProps(files, c, 41)
        if (!hits.length) continue
        if (hits.length > 40) {
            hits.length = 40
            notice(src, 'Only the first 40 props of this conflict are listed.')
        }
        for (const h of hits) {
            h.name = h.occluder !== undefined ? 'occluder' : hashName(h.hash)
            // the menu's colours: of two doubled props, the second map's is the extra one
            if (c.kind === 'double-prop') h.extra = h.resource === c.items[1].resource
        }
        return emitNet('qct:selected', src, hits, c.id, all.indexOf(c))
    }
    notice(src, next ? 'No other conflict has props to edit.' : 'Nothing here can be edited.')
})

// the collision view. The last file read is kept: moving around asks for it again and again.
let mesh = null
const ybnOf = req => req && QCT.collision.streamed(last.scan.files).find(f => f.resource === req.resource && f.rel === req.rel)
function meshOf(file, draft) {
    const full = QCT.inside(rootOf(file.resource), file.rel)
    const stamp = `${full}|${fs.statSync(full).mtimeMs}|${last.at}|${draft ? `draft ${draft.version}` : ''}`
    if (mesh?.stamp !== stamp) {
        const place = QCT.ybn.local(file.parsed) ? QCT.collision.placement(loaded(), file.rel) : null
        mesh = { stamp, tris: QCT.collision.triangles(QCT.ybn.geometry(draft ? draft.ops[0].content : fs.readFileSync(full)), place) }
    }
    return mesh.tris
}
const point = v => Array.isArray(v) && v.length === 3 && v.every(x => Number.isFinite(x) && Math.abs(x) < 20000)
// each handler: only an editor, only a file of the last scan, and a file that cannot be read is said, not thrown
function collision(event, answer) {
    onNet(event, req => {
        const src = global.source
        if (!editable(src)) return
        if (!last) return notice(src, 'Scan first.')
        try {
            answer(src, req)
        } catch (error) {
            console.log(`[ConflictTool] ${error.message}`)
            notice(src, 'That file could not be read, scan again.')
        }
    })
}
collision('qct:ybns', src => emitNet('qct:ybns', src, QCT.collision.list(last.scan.files)))
collision('qct:ybnMesh', (src, req) => {
    const file = ybnOf(req)
    if (!file || !point(req.pos)) return
    const tris = meshOf(file, draftOf(src, file))
    const centre = tris.length ? tris[0][0] : null
    emitNet('qct:ybnMesh', src, { resource: file.resource, rel: file.rel, centre, draft: !!draftOf(src, file), ...QCT.collision.near(tris, req.pos) })
})
collision('qct:ybnProbes', (src, req) => {
    const file = ybnOf(req)
    if (!file) return
    const name = file.rel.split('/').pop().toLowerCase()
    const copies = QCT.collision.streamed(last.scan.files).filter(f => f.rel.split('/').pop().toLowerCase() === name)
    emitNet('qct:ybnProbes', src, copies.map(f => ({ resource: f.resource, rel: f.rel, probes: QCT.collision.probes(meshOf(f)) })))
})

// the surface names the game gives the numbers, by number
const SURFACES = (() => {
    try { return fs.readFileSync(path.join(ROOT, 'data', 'materials.txt'), 'utf8').split(/\r?\n/).filter(Boolean) }
    // without tools/index-game.ps1 the surfaces have numbers only
    catch { return Array.from({ length: 256 }, (_, i) => `surface ${i}`) }
})()
collision('qct:ybnSurfaces', src => emitNet('qct:ybnSurfaces', src, SURFACES))

const uint = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
collision('qct:ybnEdit', (src, req) => {
    const file = ybnOf(req)
    if (!file) return notice(src, 'The file changed since the scan, scan again.')
    const pairs = Array.isArray(req.faces) ? req.faces : []
    if (pairs.length > 200000) return notice(src, 'Too many faces chosen at once: choose fewer, or a whole surface.')
    const selection = {
        faces: pairs.filter((_, i) => i % 2 === 0).map((p, i) => [p, pairs[i * 2 + 1]]).filter(f => uint(f[0], 65535) && uint(f[1], 65535)),
        surfaces: Array.isArray(req.surfaces) ? req.surfaces.filter(s => uint(s, 255)) : []
    }
    let change
    if (req.action === 'remove') change = before => QCT.ybnedit.remove(before, selection)
    else if (req.action === 'paint') {
        const to = { type: uint(req.type, 255) ? req.type : undefined, set: uint(req.set, 0xffff) ? req.set : 0, clear: uint(req.clear, 0xffff) ? req.clear : 0 }
        if (to.type === undefined && !to.set && !to.clear) return
        change = before => QCT.ybnedit.paint(before, selection, to)
    } else if (req.action === 'move') {
        const rot = req.rot || [0, 0, 0, 1]
        if (!point(req.by) || !point(req.pivot) || Math.hypot(...req.by) > 100 || !Number.isInteger(req.part) ||
            !(Array.isArray(rot) && rot.length === 4 && rot.every(Number.isFinite) && Math.abs(Math.hypot(...rot) - 1) < 0.01)) {
            return notice(src, 'That change could not be made.')
        }
        let to = { rot, by: req.by, pivot: req.pivot }
        if (QCT.ybn.local(file.parsed)) {
            const place = QCT.collision.placement(loaded(), file.rel)
            if (place) to = QCT.collision.toLocal(place, to)
        }
        change = before => QCT.ybnedit.move(before, { part: req.part, ...to, selection: req.chosen === true ? selection : undefined })
    } else return
    job(src, async () => {
        try {
            const draft = draftOf(src, file)
            if (draft) {
                const content = change(draft.ops[0].content)
                QCT.ybn.geometry(content)
                draft.history.push({ content: draft.ops[0].content, after: (histories.get(keyOf(src)) || []).at(-1) })
                if (draft.history.length > 50) draft.history.shift()
                draft.ops[0].content = content
                draft.version = ++draftStates
                notice(src, 'Draft changed. No file is written until you save it.')
            } else await writeEdits(src, { action: req.action }, [[file, change]])
        } catch (error) {
            console.log(`[ConflictTool] ${error.message}`)
            notice(src, 'That change could not be made.')
        }
        emitNet('qct:ybnChanged', src)
    })
})

// reads the last scan only, so it needs no queue
onNet('qct:highlight', id => {
    const src = global.source
    if (!allowed(src) || !last) return
    const c = last.result.conflicts.find(x => x.id === id)
    if (!c) return
    let shapes = QCT.highlight(c), meshes = [], here = false
    // a file that cannot be read any more still gets its boxes
    try {
        if (c.kind === 'duplicate' && c.ext === 'ymap') {
            const copies = c.items.map(i => ({ tags: i.tags, parsed: scanned(i.resource, i.rel)?.parsed }))
            const winner = copies.find(f => f.tags.includes('likely loads'))
            if (winner?.parsed) shapes = QCT.ymapSides(winner.parsed, copies.filter(f => f.tags.includes('overridden') && f.parsed).map(f => f.parsed))
        }
        meshes = redFaces(c)
        if (c.kind === 'duplicate' && ['ydr', 'ydd', 'yft'].includes(c.ext)) ({ meshes, here } = modelFaces(c))
        if (c.kind === 'duplicate' && c.ext === 'ytd') TriggerLatentClientEvent('qct:pictures', src, 200000, id, pictures(c))
    } catch (error) {
        console.log(`${TAG} ${error.message}`)
    }
    emitNet('qct:highlight', src, id, shapes, meshes, here)
})
// the box of an interior, and its collision, where a move would put it: drawn like the finding's own shapes
onNet('qct:interiorPreview', req => {
    const src = global.source
    if (!allowed(src) || !last || !req || !shift(req)) return
    const c = last.result.conflicts.find(x => x.id === req.id)
    const fix = c?.fixes.find(f => f.type === 'moveInterior' && f.resource === req.resource && f.rel === req.rel)
    if (!fix) return notice(src, 'That conflict is gone, scan again.')
    try {
        const live = loaded()
        const e = scanned(fix.resource, fix.rel)?.parsed.entities.find(x => x.mlo && (x.a >>> 0) === fix.hash && x.p.every((v, i) => Math.abs(v - fix.pos[i]) < 0.02))
        if (!e) return notice(src, 'That conflict is gone, scan again.')
        const to = QCT.experimental.movedPlace(e.p, e.r, req.by, req.yaw)
        const type = live.filter(f => f.ext === 'ytyp').flatMap(f => f.parsed.archetypes).find(a => (a.name >>> 0) === fix.hash)
        const box = type?.bbMin && type.bbMin.some((v, i) => v !== type.bbMax[i]) ? type : { bbMin: [-5, -5, -2], bbMax: [5, 5, 3] }
        const shapes = [...QCT.highlight(c), { pos: to.p, rot: to.r, min: box.bbMin, max: box.bbMax, c: 'yellow' }]
        const solid = QCT.collision.streamed(last.scan.files).find(f => f.resource === fix.resource && QCT.joaat(f.name.replace(/\.ybn$/, '')) >>> 0 === fix.hash)
        const meshes = []
        if (solid) {
            const tris = QCT.collision.triangles(QCT.ybn.geometry(fs.readFileSync(QCT.inside(rootOf(solid.resource), solid.rel))), { p: to.p, r: to.r })
            meshes.push(QCT.collision.near(tris, to.p, 60, 600).faces)
        }
        emitNet('qct:highlight', src, c.id, shapes, meshes)
    } catch (error) {
        console.log(`${TAG} ${error.message}`)
        notice(src, 'That file could not be read, scan again.')
    }
})

// the copies of a finding, the one that loads last
const sidesOf = c => c.items.map(i => ({ ...i, file: scanned(i.resource, i.rel) })).filter(i => i.file && !i.file.escrowed)
    .sort((a, b) => a.tags.includes('likely loads') - b.tags.includes('likely loads'))
// Two models under one name: the faces each has that the other has not, where a map places the model. With no
// placement they come around the origin and `here` tells the game to put them in front of the player.
function modelFaces(c) {
    const copies = sidesOf(c)
    if (copies.length < 2) return { meshes: [], here: false }
    const placed = loaded().filter(f => f.ext === 'ymap').flatMap(f => f.parsed.entities).filter(x => !x.mlo)
    const buffers = copies.map(i => fs.readFileSync(QCT.inside(rootOf(i.file.resource), i.file.rel)))
    // a dictionary holds many models, so one that every copy has and that differs is chosen, a placed one first
    let hashes = [QCT.joaat(copies[0].file.name.replace(/\.[^.]+$/, '')) >>> 0]
    if (c.ext === 'ydd') {
        const [first, ...rest] = buffers.map(b => new Set(QCT.drawable.hashes(b)))
        const spot = new Set(placed.map(e => e.a >>> 0))
        hashes = [...first].filter(h => rest.every(set => set.has(h))).sort((a, b) => spot.has(b) - spot.has(a)).slice(0, 24)
    }
    for (const hash of hashes) {
        let lists = buffers.map(b => QCT.drawable.triangles(b, c.ext, new Set([hash])) || [])
        const e = placed.find(x => (x.a >>> 0) === hash)
        if (e) {
            const scale = [e.s?.[0] || 1, e.s?.[0] || 1, e.s?.[1] || 1]
            lists = lists.map(l => l.map(t => t.map(v => QCT.turn(e.r, v.map((x, i) => x * scale[i])).map((x, i) => x + e.p[i]))))
        }
        lists = QCT.collision.differing(lists.map(l => l.map(t => [...t, 0, 0, 0, 0])))
        const centre = lists.find(l => l.length)?.[0][0]
        if (centre) return { meshes: lists.map(l => QCT.collision.near(l, centre, 60, 600).faces), here: !e }
    }
    return { meshes: [], here: false }
}
// Two texture files under one name: small pictures of the textures that differ, each copy's side by side
function pictures(c) {
    const copies = sidesOf(c).slice(-2).map(i => ({ resource: i.resource, buf: fs.readFileSync(QCT.inside(rootOf(i.resource), i.file.rel)) }))
    if (copies.length < 2) return []
    const dicts = copies.map(x => QCT.ytd.open(x.buf)) // each file is unpacked once
    const lists = dicts.map(d => new Map(d.list.map(t => [t.name, t])))
    const names = [...new Set(lists.flatMap(l => [...l.keys()]))].filter(n => lists[0].get(n)?.hash !== lists[1].get(n)?.hash)
    return names.slice(0, 6).map(name => ({
        name,
        sides: copies.map(({ resource }, i) => {
            const t = lists[i].get(name)
            const p = t && dicts[i].picture(name)
            return { resource, size: t ? `${t.width}x${t.height} ${t.format}` : null, ...p && { width: p.width, height: p.height, rgba: p.rgba.toString('base64') } }
        })
    }))
}
// the collision a finding is about, one list of faces per file, drawn in red: two copies of a name only where
// they differ, two overlapping files around the middle of what they share
function redFaces(c) {
    if (c.kind !== 'collision-overlap' && !(c.kind === 'duplicate' && c.ext === 'ybn')) return []
    let lists = c.items.map(ybnOf).filter(Boolean).map(f => meshOf(f))
    if (c.kind === 'duplicate') lists = QCT.collision.differing(lists)
    // an interior's faces are placed by its MLO, so the finding's own position says nothing about them
    const centre = c.kind === 'duplicate' ? lists.find(l => l.length)?.[0][0]
        : [0, 1, 2].map(i => (Math.max(...c.areas.map(a => a.min[i])) + Math.min(...c.areas.map(a => a.max[i]))) / 2)
    return centre ? lists.map(l => QCT.collision.near(l, centre, 60, 300).faces) : []
}
onNet('qct:export', req => {
    const src = global.source
    if (allowed(src)) job(src, async () => exportReport(src, req && typeof req === 'object' ? req : {}))
})
function prepareBlender(src, id) {
    if (!last) return notice(src, 'Scan first.')
    const conflict = last.result.conflicts.find(c => c.id === id)
    if (!conflict || !QCT.blenderable(conflict)) return notice(src, 'That conflict is gone, scan again.')
    const name = `blender-${conflict.id.replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}-${new Date().toISOString().replace(/[:.]/g, '-')}`
    const out = QCT.blenderPack(last.scan, conflict, rootOf, path.join(ROOT, 'exports', name), path.join(ROOT, 'blender'))
    console.log(`${TAG} Blender files: ${path.join(ROOT, 'exports', name)} (${out.copied} copied, ${out.locked} locked)`)
    notice(src, 'Files for Blender are in exports/%s. Read STEPS.md there.', name, path.join(ROOT, 'exports', name))
}
onNet('qct:blender', id => {
    const src = global.source
    if (allowed(src)) job(src, async () => prepareBlender(src, id))
})

// the changes of an experimental fix: new file contents, built from what is on disk now
function rewrites(conflict, req) {
    // one finding can offer to move either of two interiors: the request says which
    const fix = conflict.fixes.find(f => f.type === req.action && (req.action !== 'moveInterior' || (f.resource === req.resource && f.rel === req.rel)))
    if (!fix) throw new Error('that change is not available, scan again')
    const read = t => {
        const file = scanned(t.resource, t.rel)
        const buf = fs.readFileSync(QCT.inside(rootOf(t.resource), t.rel))
        if (file.sha1 && QCT.sha1(buf) !== file.sha1) throw new Error('the file changed since the scan, scan again')
        return buf
    }
    const edit = (t, before, content) => ({ type: 'edit', resource: t.resource, rel: t.rel, sha1: QCT.sha1(before), content })
    // A merge takes in each different content once and removes every copy. All or nothing: a removal that fails
    // would leave the merged file beside what it was made from, to be merged in a second time.
    const combine = (join, check) => {
        const before = read(fix.winner), seen = new Set([QCT.sha1(before)])
        const contents = fix.losers.map(read).filter(b => !seen.has(QCT.sha1(b)) && seen.add(QCT.sha1(b)))
        const content = join(before, contents)
        check(content) // never write what cannot be read back
        return [{ ...edit(fix.winner, before, content), together: true },
            ...fix.losers.map(l => ({ type: 'remove', together: true, needsPrevious: true, resource: l.resource, rel: l.rel, sha1: scanned(l.resource, l.rel).sha1 }))]
    }
    const noted = merged => {
        for (const note of merged.notes) console.log(`[Quack-ConflictTool] ${fix.winner.rel}: ${note}`)
        return merged.file
    }
    if (req.action === 'ybnAll' || req.action === 'ybnBase') {
        const mode = req.action === 'ybnAll' ? 'all' : 'base'
        return combine((first, others) => others.reduce((file, other) => noted(QCT.ybnmerge.merge(file, other, mode)), first), file => QCT.ybn.geometry(file))
    }
    if (req.action === 'models') {
        const ext = QCT.drawable.kind(fix.winner.rel)
        return combine((first, others) => others.reduce((file, other) => noted(QCT.drawable.merge(ext, file, other)), first), file => QCT.drawable.pointers(file, ext))
    }
    if (req.action === 'merge') return combine((first, others) => QCT.experimental.mergeYmaps(first, others), file => QCT.ymap.parse(file))
    if (req.action === 'rename') {
        return fix.losers.flatMap(loser => {
            const model = scanned(loser.resource, loser.rel)
            const base = model.name.slice(0, -(model.ext.length + 1))
            const renamed = `${base}_q${model.sha1.slice(0, 6)}`
            const ops = []
            const own = last.scan.files.filter(f => f.resource === loser.resource)
            const move = (file, content) => {
                const rel = file.rel.slice(0, -file.name.length) + renamed + file.name.slice(base.length)
                ops.push({ type: 'add', together: true, resource: file.resource, rel, content })
                ops.push({ type: 'remove', together: true, needsPrevious: true, resource: file.resource, rel: file.rel, sha1: QCT.sha1(content) })
            }
            // the high detail fragment goes by the same name
            own.filter(f => f.rel === loser.rel || (model.ext === 'yft' && f.name === `${base}_hi.yft`)).forEach(f => move(f, read(f)))
            // textures and collision of the same name belong to the model, unless every map has the very same file
            const companion = ext => {
                const mine = own.filter(f => f.name === `${base}.${ext}` && f.inStream)
                if (!mine.length) return 'none'
                const content = mine.map(read)
                const elsewhere = last.scan.files.filter(f => f.resource !== loser.resource && f.name === `${base}.${ext}` && f.inStream)
                if (elsewhere.length && elsewhere.every(f => f.sha1 === QCT.sha1(content[0]))) return 'shared'
                mine.forEach((f, i) => move(f, content[i]))
                return 'moved'
            }
            const textures = companion('ytd') === 'moved'
            // with no .ybn the collision is inside the model, and goes by the model's name
            const physics = companion('ybn') !== 'shared'
            for (const file of last.scan.files.filter(f => f.resource === loser.resource && (f.ext === 'ytyp' || f.ext === 'ymap'))) {
                const before = read(file)
                const content = QCT.experimental.renameRefs(before, QCT.joaat(base) >>> 0, QCT.joaat(renamed) >>> 0, { textures, physics })
                if (!content) continue
                QCT[file.ext].parse(content)
                ops.push({ ...edit(file, before, content), together: true })
            }
            return ops
        })
    }
    if (req.action === 'lights') {
        const pair = t => ({ lod: read(t), distant: read(t.distant) })
        const before = pair(fix)
        const content = QCT.experimental.mergeLodLights(before, fix.losers.map(pair))
        QCT.ymap.parse(content.lod)
        QCT.ymap.parse(content.distant)
        const gone = t => ({ type: 'remove', together: true, needsPrevious: true, resource: t.resource, rel: t.rel, sha1: scanned(t.resource, t.rel).sha1 })
        return [{ ...edit(fix, before.lod, content.lod), together: true },
            { ...edit(fix.distant, before.distant, content.distant), together: true },
            ...fix.losers.flatMap(l => [gone(l), gone(l.distant)])]
    }
    const before = read(fix)
    if (req.action === 'moveInterior') {
        if (!shift(req)) throw new Error('that move is not possible')
        const content = QCT.experimental.moveInterior(before, fix, req.by, req.yaw)
        QCT.ymap.parse(content)
        return [edit(fix, before, content)]
    }
    const content = req.action === 'bury' ? QCT.experimental.bury(before, conflict.spots, config().BuryDepth, loaded())
        : req.action === 'occluder' ? QCT.experimental.zeroOccluders(before, fix.boxes)
        : req.action === 'occluderMesh' ? QCT.experimental.zeroOccluderMeshes(before, fix.meshes)
        : QCT.experimental.dropArchetypes(before, read(fix.keeper), conflict.identical)
    QCT[req.action === 'archetypes' ? 'ytyp' : 'ymap'].parse(content)
    return [edit(fix, before, content)]
}

// a move of an interior: up to 200 m each way, any turn, and not nothing
const shift = req => vector(req.by) && Math.hypot(...req.by) <= 200 && Number.isFinite(req.yaw) && Math.abs(req.yaw) <= 180 && (req.yaw !== 0 || req.by.some(v => v !== 0))
const REWRITES = ['moveInterior', 'occluderMesh', 'bury', 'occluder', 'merge', 'lights', 'rename', 'archetypes', 'models', 'ybnAll', 'ybnBase']

// a map that stops or starts takes its hidden props with it, or brings them back
for (const event of ['onResourceStop', 'onResourceStart']) {
    on(event, name => {
        if (fixer.hides.load().some(h => (h.resources || []).includes(name))) setImmediate(() => broadcastHides(-1, event === 'onResourceStart' ? name : undefined))
    })
}

// every player needs the hidden props, so no permission here: it sends nothing but positions
// any client can send this, and it reads from disk: once in a while per player is enough
const asked = new Map()
onNet('qct:requestHides', () => {
    const src = global.source
    if (Date.now() - (asked.get(src) || 0) < 10000) return
    asked.set(src, Date.now())
    broadcastHides(src)
})

// server console: conflictscan
RegisterCommand('conflictscan', async src => {
    if (src !== 0 || busy) return
    busy = true
    try {
        console.log(`${TAG} scanning...`)
        await runScan()
        console.log(QCT.markdown(last.result.conflicts, last.at))
    } catch (e) {
        console.log(`${TAG} ${e.stack || e}`)
    } finally {
        busy = false
    }
}, true)
})()
