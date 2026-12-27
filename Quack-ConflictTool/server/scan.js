// Walks started resources, hashes and parses their map assets, and reads what their manifests declare.
(() => {
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const crypto = require('crypto')

globalThis.QCT = globalThis.QCT || {}

const EXTS = new Set(['.ymap', '.ytyp', '.ybn', '.ydr', '.ydd', '.ytd', '.yft', '.ymt'])
const PARSED = new Set(['.ymap', '.ytyp', '.ybn', '.ytd'])
const SKIP_DIRS = new Set(['node_modules', '.git', '.vscode'])
const MAX_DEPTH = 12

const hashes = new Map() // abs|size|mtime -> sha1, so unchanged files are not read twice
const parses = new Map() // ext:sha1 -> parsed

const sha1 = buf => crypto.createHash('sha1').update(buf).digest('hex')

async function walk(dir, depth, out, exts = EXTS) {
    if (depth > MAX_DEPTH) return
    let entries
    try {
        entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
        return
    }
    for (const e of entries) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name.toLowerCase())) await walk(full, depth + 1, out, exts)
        } else if (exts.has(path.extname(e.name).toLowerCase())) {
            out.push(full)
        }
    }
}

const tick = () => new Promise(res => setImmediate(res))

// memory the file takes once loaded, from the RSC7 header: what FiveM's own size warning counts
async function memorySize(abs) {
    const head = Buffer.alloc(16)
    const handle = await fsp.open(abs, 'r')
    try {
        await handle.read(head, 0, 16, 0)
    } finally {
        await handle.close()
    }
    if (head.readUInt32LE(0) !== 0x37435352) return { virtual: 0, physical: 0 }
    return { virtual: QCT.rsc7.sizeFromFlags(head.readUInt32LE(8)), physical: QCT.rsc7.sizeFromFlags(head.readUInt32LE(12)) }
}

// hash: only files that are parsed or share a name are ever compared, the rest are not read in full
async function readEntry(resource, abs, hash, mapResource) {
    const rel = path.relative(resource.path, abs).replace(/\\/g, '/')
    const ext = path.extname(abs).toLowerCase()
    const entry = {
        resource: resource.name,
        order: resource.order,
        rel,
        abs,
        name: path.basename(abs).toLowerCase(),
        ext: ext.slice(1),
        size: 0,
        sha1: null,
        memory: null,
        inStream: rel.toLowerCase().split('/').slice(0, -1).includes('stream'),
        escrowed: !!resource.escrowed,
        parsed: null,
        error: null
    }
    try {
        const st = await fsp.stat(abs)
        entry.size = st.size
        entry.memory = await memorySize(abs)
        const key = `${abs}|${st.size}|${st.mtimeMs}`
        let buf = null
        entry.sha1 = hashes.get(key) || null
        // textures are unpacked only where they are reported: thousands of clothing and car files are not
        const parse = PARSED.has(ext) && (ext !== '.ytd' || (mapResource && entry.inStream && !entry.escrowed))
        if (!entry.sha1 && (hash || parse)) {
            buf = await fsp.readFile(abs)
            entry.sha1 = sha1(buf)
            hashes.set(key, entry.sha1)
        }
        if (parse) {
            const pk = `${ext}:${entry.sha1}`
            if (!parses.has(pk)) {
                buf = buf || await fsp.readFile(abs)
                try {
                    const parsed = QCT[ext.slice(1)].parse(buf)
                    // lets the scan offer "remove double definitions" only where nothing at all differs
                    if (ext === '.ytyp') {
                        try {
                            const prints = QCT.experimental.prints(buf)
                            parsed.archetypes.forEach((a, i) => { a.print = prints[i] })
                        } catch {}
                    }
                    parses.set(pk, parsed)
                } catch (e) {
                    // textures are only checked for size: one we cannot read (gen9) is not a map error
                    if (ext !== '.ytd') throw e
                    parses.set(pk, null)
                }
            }
            entry.parsed = parses.get(pk)
        }
    } catch (e) {
        entry.error = String(e.message || e)
    }
    return entry
}

// the modifiers a resource's TIMECYCLEMOD_FILE files define: [{ name, body, rel }]
async function timecycles(r) {
    const out = []
    const paths = new Set()
    let xml
    for (const d of (r.manifest && r.manifest.dataFiles) || []) {
        if (d.type !== 'TIMECYCLEMOD_FILE') continue
        if (!d.path.includes('*')) { paths.add(d.path); continue }
        if (!xml) await walk(r.path, 0, xml = [], new Set(['.xml']))
        xml.map(f => path.relative(r.path, f).replace(/\\/g, '/')).filter(rel => QCT.globMatch(d.path, rel)).forEach(rel => paths.add(rel))
    }
    for (const rel of paths) {
        let text
        try {
            text = await fsp.readFile(QCT.inside(r.path, rel), 'utf8')
        } catch {
            continue
        }
        for (const m of text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<modifier\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/modifier>/g)) {
            // layout does not count, but "1 0" and "10" are different values
            out.push({ name: m[1].toLowerCase(), body: m[2].replace(/\s+/g, ' ').replace(/ ?([<>]) ?/g, '$1'), rel })
        }
    }
    return out
}

// resources: [{ name, path, order, manifest }]
QCT.scan = async function (resources, progress) {
    const lists = []
    const names = new Map()
    for (const r of resources) {
        r.escrowed = fs.existsSync(path.join(r.path, '.fxap'))
        r.timecycles = await timecycles(r)
        const found = []
        await walk(r.path, 0, found)
        lists.push(found)
        for (const abs of found) {
            const name = path.basename(abs).toLowerCase()
            names.set(name, (names.get(name) || 0) + 1)
        }
    }
    const files = []
    for (let n = 0; n < resources.length; n++) {
        const found = lists[n]
        const mapResource = found.some(f => /\.(ymap|ytyp|ybn)$/i.test(f))
        // a few at a time: a server with thousands of textures must keep ticking
        for (let i = 0; i < found.length; i += 8) {
            files.push(...await Promise.all(found.slice(i, i + 8).map(abs =>
                readEntry(resources[n], abs, names.get(path.basename(abs).toLowerCase()) > 1, mapResource))))
            await tick()
        }
        // FiveM natives must not be called straight from a file callback
        await tick()
        if (progress) progress(n + 1, resources.length, resources[n].name)
    }
    await tick()
    // every editor save makes a new version of a file: only the versions this scan found stay parsed
    const now = new Set(files.map(f => `.${f.ext}:${f.sha1}`))
    for (const key of parses.keys()) if (!now.has(key)) parses.delete(key)
    return { resources, files }
}

QCT.sha1 = sha1
QCT.scan.parses = parses // for the tests
})()
