// Scan a resources folder without FiveM: node dev/scan-folder.js <folder> [--json]
// Resources are the folders with a manifest, at any depth ([category] folders included).
const fs = require('fs')
const path = require('path')
const { QCT, DEFAULTS } = require('./load')

const MANIFESTS = ['fxmanifest.lua', '__resource.lua']

function findResources(dir, out = []) {
    const manifest = MANIFESTS.find(m => fs.existsSync(path.join(dir, m)))
    if (manifest) {
        out.push({ name: path.basename(dir), path: dir, manifest: parseManifest(fs.readFileSync(path.join(dir, manifest), 'utf8')) })
        return out
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') findResources(path.join(dir, e.name), out)
    }
    return out
}

// enough of the manifest syntax for the CLI; in game FiveM reads it
function parseManifest(text) {
    const code = text.replace(/--\[\[[\s\S]*?\]\]/g, '').replace(/--.*$/gm, '')
    const one = key => (code.match(new RegExp(`(?:^|\\n)\\s*${key}\\s*\\(?\\s*['"]([^'"]*)['"]`)) || [])[1]
    const dataFiles = [...code.matchAll(/data_file\s*\(?\s*['"]([^'"]+)['"]\s*\)?\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => ({ type: m[1], path: m[2] }))
    const map = one('this_is_a_map')
    return { thisIsAMap: !!map && map !== 'no', replaceLevelMeta: one('replace_level_meta') || null, dataFiles }
}

async function scanFolder(folder, opts = DEFAULTS) {
    const resources = findResources(path.resolve(folder)).sort((a, b) => a.name.localeCompare(b.name)).map((r, order) => ({ ...r, order }))
    const scan = await QCT.scan(resources)
    return { scan, ...QCT.detect(scan, opts) }
}

module.exports = { scanFolder, parseManifest, findResources }

if (require.main === module) {
    const folder = process.argv[2]
    if (!folder) {
        console.log('usage: node dev/scan-folder.js <resources folder> [--json]')
        process.exit(1)
    }
    scanFolder(folder).then(({ scan, conflicts, hidden }) => {
        if (process.argv.includes('--json')) return console.log(JSON.stringify(conflicts, null, 2))
        console.log(QCT.markdown(conflicts, new Date().toISOString()))
        const errors = scan.files.filter(f => f.error)
        console.log(`${scan.resources.length} resources, ${scan.files.length} files, ${errors.length} unreadable`)
        for (const f of errors) console.log(`  ${f.resource}/${f.rel}: ${f.error}`)
        if (Object.keys(hidden).length) console.log('not listed:', hidden)
    })
}
