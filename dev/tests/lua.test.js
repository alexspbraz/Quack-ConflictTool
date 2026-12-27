// The Lua files parse, the manifest lists what exists, and every text has a translation with the same markers.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const luaparse = require('luaparse')
const strings = require('../strings')
const { RES } = require('../load')

const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])

test('every Lua file parses', () => {
    for (const f of walk(RES).filter(f => f.endsWith('.lua') && !f.endsWith('fxmanifest.lua'))) {
        assert.doesNotThrow(() => luaparse.parse(fs.readFileSync(f, 'utf8'), { luaVersion: '5.3' }), f)
    }
})

test('every file the manifest names exists, and every script is named', () => {
    const manifest = fs.readFileSync(path.join(RES, 'fxmanifest.lua'), 'utf8')
    const named = [...manifest.matchAll(/'([\w./-]+\.(?:lua|js|html|css))'/g)].map(m => m[1])
    for (const f of named) assert.ok(fs.existsSync(path.join(RES, f)), f)
    const scripts = ['client', 'server', 'shared'].flatMap(d => walk(path.join(RES, d))).map(f => path.relative(RES, f).replace(/\\/g, '/'))
    for (const f of scripts) assert.ok(named.includes(f), `${f} is not in fxmanifest.lua`)
})

test('the client can read the locale files', () => {
    assert.match(fs.readFileSync(path.join(RES, 'fxmanifest.lua'), 'utf8'), /files \{[^}]*'locales\/\*\.lua'/)
})

const markers = s => (s.match(/%[sd%]/g) || []).join('')
for (const name of fs.readdirSync(path.join(RES, 'locales'))) {
    test(`${name} has every text with the same markers`, () => {
        const text = fs.readFileSync(path.join(RES, 'locales', name), 'utf8')
        const have = new Map([...text.matchAll(/^\s*\['((?:\\.|[^'])*)'\]\s*=\s*'((?:\\.|[^'])*)',/gm)].map(m => [m[1], m[2]]))
        assert.deepStrictEqual(strings().filter(s => !have.has(s)), [], 'missing')
        for (const [en, other] of have) assert.strictEqual(markers(other), markers(en), en)
    })
}

// the client's own texts: translated, and a line drawn in the game fits one text component (99 bytes)
test('what the Lua shows is translated and fits', () => {
    const text = fs.readFileSync(path.join(RES, 'locales', 'pt-pt.lua'), 'utf8')
    const have = new Map([...text.matchAll(/^\s*\['((?:\\.|[^'])*)'\]\s*=\s*'((?:\\.|[^'])*)',/gm)].map(m => [m[1], m[2]]))
    for (const f of walk(path.join(RES, 'client'))) {
        const lua = fs.readFileSync(f, 'utf8')
        const used = [...lua.matchAll(/(?:\bsay\(|\bitem\('\w+', |EditorNotice\(\{ )'([^'\n]+)'/g)].map(m => m[1])
        assert.deepStrictEqual(used.filter(s => !have.has(s)), [], f)
        for (const m of lua.matchAll(/draw\(say\('([^'\n]+)'\), /g)) {
            for (const s of [m[1], have.get(m[1])]) assert.ok(Buffer.byteLength(s) <= 99, `${s}: ${Buffer.byteLength(s)}`)
        }
    }
})

// a refusal is shown to the admin, so it has a translation like any other text (parser errors stay as they are)
test('every refusal is translated', () => {
    const locale = fs.readFileSync(path.join(RES, 'locales', 'pt-pt.lua'), 'utf8')
    for (const name of ['main', 'fix', 'experimental', 'occluders', 'ybnedit', 'blender']) {
        const js = fs.readFileSync(path.join(RES, 'server', `${name}.js`), 'utf8')
        for (const [, said] of js.matchAll(/(?:throw new Error|need)\('([^'\n$]+)'\)/g)) assert.ok(locale.includes(`['${said}'] = `), `${name}: ${said}`)
    }
})

// a new kind of finding needs its advice
test('every kind of finding says what to do', () => {
    const app = fs.readFileSync(path.join(RES, 'html', 'app.js'), 'utf8')
    const block = name => app.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\}`))?.[1] || ''
    const keys = (text, re) => [...text.matchAll(re)].map(m => m[1])
    const kinds = keys(block('KINDS'), /(?:^|,)\s*'?([\w-]+)'?:/gm)
    assert.ok(kinds.length > 10)
    assert.deepStrictEqual(kinds.filter(k => !keys(block('WHAT'), /^\s*'?([\w-]+)'?:/gm).includes(k)), [])
})
