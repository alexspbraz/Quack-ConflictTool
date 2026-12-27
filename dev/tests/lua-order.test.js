// A `local` used above its declaration is a nil global: it only fails when that line runs in the game.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const luaparse = require('luaparse')

const RES = path.join(__dirname, '..', '..', 'Quack-ConflictTool')

function early(source) {
    // the game's `name` hashes are not Lua
    const ast = luaparse.parse(source.replace(/`[a-z0-9_]+`/gi, '0'), { luaVersion: '5.3', scope: true, locations: true })
    const declared = new Map()
    for (const s of ast.body) {
        const names = s.type === 'LocalStatement' ? s.variables : s.type === 'FunctionDeclaration' && s.isLocal ? [s.identifier] : []
        for (const n of names) if (!declared.has(n.name)) declared.set(n.name, n.loc.start.line)
    }
    const found = []
    const walk = n => {
        if (!n || typeof n !== 'object') return
        if (n.type === 'Identifier' && n.isLocal === false && n.loc.start.line < declared.get(n.name)) found.push(`${n.name} on line ${n.loc.start.line}`)
        Object.values(n).forEach(walk)
    }
    walk(ast.body)
    return found
}

test('finds a local function called above it', () => {
    assert.deepStrictEqual(early('local function a() b() end\nlocal function b() end'), ['b on line 1'])
})

test('no Lua file uses a local above its declaration', () => {
    for (const dir of ['client', 'shared', 'server', '.']) {
        for (const f of fs.readdirSync(path.join(RES, dir)).filter(f => f.endsWith('.lua'))) {
            assert.deepStrictEqual(early(fs.readFileSync(path.join(RES, dir, f), 'utf8')), [], `${dir}/${f}`)
        }
    }
})
