// Optimisation problems in texture dictionaries. Pure: takes what QCT.ytd.parse returned.
(() => {
globalThis.QCT = globalThis.QCT || {}

const UNCOMPRESSED = new Set(['A8R8G8B8', 'X8R8G8B8', 'A8B8G8R8', 'A1R5G5B5', 'A8', 'L8'])
const HEAVY = 16 * 1024 * 1024
const TOP = 5
const mb = n => (n / 1048576).toFixed(1) + ' MB'
const side = t => Math.max(t.width, t.height)
// render targets are drawn by the game at run time: uncompressed and without mips by design
const target = t => /^script_rt_/i.test(t.name)
const size = t => `${t.name} ${t.width}x${t.height} ${t.format}`
// this text is sent to the menu: a long list says how many more there are
const some = list => list.slice(0, 10).join(', ') + (list.length > 10 ? `, +${list.length - 10}` : '')

// files: [{ resource, rel, name, textures }]
QCT.textureProblems = files => {
    const out = []
    const add = (type, f, list, detail, rels) => {
        if (list.length) out.push({ type, resource: f.resource, rel: f.rel, rels: rels || [f.rel], textures: list.map(t => t.name), detail })
    }
    const copies = new Map()
    for (const f of files) {
        const each = (type, test, what) => {
            const hit = f.textures.filter(test)
            add(type, f, hit, [what, some(hit.map(size))])
        }
        each('huge', t => side(t) >= 4096, 'Textures 4096 px or larger: %s')
        each('nomips', t => t.levels <= 1 && side(t) > 512 && !target(t), 'Textures over 512 px without mipmaps: %s')
        each('uncompressed', t => UNCOMPRESSED.has(t.format) && side(t) > 1024 && !target(t), 'Uncompressed textures over 1024 px: %s')

        const total = f.textures.reduce((n, t) => n + t.bytes, 0)
        if (total > HEAVY) {
            const top = [...f.textures].sort((a, b) => b.bytes - a.bytes).slice(0, TOP)
            add('heavy', f, top, ['%s of textures in one dictionary, largest: %s', mb(total), top.map(t => `${size(t)} ${mb(t.bytes)}`).join(', ')])
        }

        for (const t of f.textures) {
            const key = JSON.stringify([f.resource, t.name.toLowerCase(), t.width, t.height, t.format, t.hash])
            if (!copies.has(key)) copies.set(key, { texture: t, files: new Map() })
            copies.get(key).files.set(f.rel, f)
        }
    }
    // a shared name is not enough: liveries and badges reuse names with other pixels, hence the hash
    // one problem per set of dictionaries that share textures
    const shared = new Map()
    for (const { texture, files: where } of copies.values()) {
        if (where.size < 2) continue
        const key = JSON.stringify([[...where.values()][0].resource, ...[...where.keys()].sort()])
        if (!shared.has(key)) shared.set(key, { where, list: [] })
        shared.get(key).list.push(texture)
    }
    for (const { where, list } of shared.values()) {
        const extra = list.reduce((n, t) => n + t.bytes, 0) * (where.size - 1)
        if (extra >= 1024 * 1024) add('duplicate', [...where.values()][0], list, ['The same textures are stored in %s (%s extra): %s', some([...where.keys()].sort()), mb(extra), some(list.map(size))], [...where.keys()].sort())
    }
    return out
}
})()
