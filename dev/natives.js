// Every global function the Lua calls must be a native of its side, a runtime function or defined here.
// Usage: node dev/natives.js <folder with natives.json and natives_cfx.json from https://runtime.fivem.net/doc/>
const fs = require('fs')
const path = require('path')
const luaparse = require('luaparse')

const RES = path.join(__dirname, '..', 'Quack-ConflictTool')
const dir = process.argv[2] || path.join(__dirname, '..', '..', 'Quack-CCTVEditor', 'dev', 'natives')
const pascal = n => n.toLowerCase().split('_').filter(Boolean).map((w, i) => (i && /^\d/.test(w) ? '_' : '') + w[0].toUpperCase() + w.slice(1)).join('')

const natives = new Map()
for (const [file, cfx] of [['natives.json', false], ['natives_cfx.json', true]]) {
    for (const group of Object.values(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))) {
        for (const n of Object.values(group)) {
            for (const name of [n.name, ...(n.aliases || [])].filter(x => x && !x.startsWith('0x'))) {
                const sides = natives.get(pascal(name)) || new Set()
                sides.add(cfx ? n.apiset || 'client' : 'client')
                natives.set(pascal(name), sides)
            }
        }
    }
}
const runtime = ['assert', 'error', 'ipairs', 'pairs', 'pcall', 'print', 'tostring', 'type', 'load', 'exports', 'vector3', 'Wait', 'CreateThread', 'PerformHttpRequest', 'AddEventHandler', 'RegisterNetEvent', 'RegisterNUICallback', 'TriggerServerEvent', 'SendNUIMessage', 'RegisterCommand', 'cb', 'tonumber', 'select', 'act', 'next', 'ask', 'cursor', 'item']

const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
const files = walk(RES).filter(f => f.endsWith('.lua') && !f.endsWith('fxmanifest.lua') && !f.includes('locales'))
const defined = new Set(), calls = []
for (const f of files) {
    const rel = path.relative(RES, f).replace(/\\/g, '/')
    const side = rel.startsWith('client/') ? 'client' : rel.startsWith('server/') ? 'server' : 'shared'
    const visit = node => {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node)) return node.forEach(visit)
        if (node.type === 'FunctionDeclaration' && node.identifier && node.identifier.name) defined.add(node.identifier.name)
        if (node.type === 'CallExpression' && node.base.type === 'Identifier') calls.push({ name: node.base.name, side, rel })
        Object.values(node).forEach(visit)
    }
    visit(luaparse.parse(fs.readFileSync(f, 'utf8'), { luaVersion: '5.3' }))
}
const bad = calls.filter(c => {
    if (runtime.includes(c.name) || defined.has(c.name)) return false
    const sides = natives.get(c.name)
    if (!sides) return true
    return c.side !== 'shared' && !sides.has(c.side) && !sides.has('shared')
})
for (const c of bad) console.log(`${c.rel}: ${c.name} (${natives.has(c.name) ? 'wrong side' : 'unknown'})`)
console.log(`${calls.length} calls checked, ${bad.length} problems`)
process.exit(bad.length ? 1 : 0)
