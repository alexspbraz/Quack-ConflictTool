// Screenshots the menu with a real scan of the fixtures: node dev/preview.js  (headless Edge)
// Writes docs/menu-list.png, docs/menu-pt.png and docs/backups.png.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { RES } = require('./load')
const { scanFolder } = require('./scan-folder')

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const docs = path.join(__dirname, '..', 'docs')

function ptTexts() {
    const text = fs.readFileSync(path.join(RES, 'locales', 'pt-pt.lua'), 'utf8')
    return Object.fromEntries([...text.matchAll(/^\s*\['((?:\\.|[^'])*)'\]\s*=\s*'((?:\\.|[^'])*)',/gm)].map(m => [m[1], m[2]]))
}

const send = (action, data) => `dispatchEvent(new MessageEvent('message',{data:${JSON.stringify({ action, data })}}));`

async function main() {
    const { scan, conflicts } = await scanFolder(path.join(__dirname, 'fixtures', 'resources'))
    const list = conflicts.map(({ spots, hashes, areas, props, ...c }) => ({ ...c, blender: !!globalThis.QCT.blenderable?.(c), area: globalThis.QCT.highlight({ spots, areas, props }).length > 0 }))
    const summary = { at: new Date().toISOString(), resources: scan.resources.length, files: scan.files.length, escrowed: [], errors: [], errorCount: 0, hidden: {}, hides: [], restart: ['map_a'],
        backups: [{ id: 'b1', createdAt: new Date().toISOString(), summary: 'dedupe: shared.ytd', restored: false, files: ['map_a/stream/shared.ytd', 'some_very_long_map_resource_name_from_a_creator/stream/interiors/police_station_downtown_reworked_final_v2_milo_.ymap'] }] }
    const shot = (name, texts, after) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-ui-'))
        fs.cpSync(path.join(RES, 'html'), tmp, { recursive: true })
        const script = `${send('show', { texts })}${send('results', { list, summary, done: true })}${after || ''}`
        // the menu fills the window, so the picture holds nothing else
        const page = fs.readFileSync(path.join(tmp, 'index.html'), 'utf8')
            .replace('</body>', `<style>#panel,#panel.left{top:0;right:0;left:0;width:auto;height:100vh}</style><script>${script}</script></body>`)
        fs.writeFileSync(path.join(tmp, 'shot.html'), page)
        execFileSync(EDGE, ['--headless=new', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'profile')}`, '--window-size=500,810', '--hide-scrollbars',
            '--force-device-scale-factor=2', `--screenshot=${path.join(docs, name)}`, `file:///${tmp.replace(/\\/g, '/')}/shot.html`], { stdio: 'ignore' })
        try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} // Edge can still hold the profile
    }
    fs.mkdirSync(docs, { recursive: true })
    const click = text => `[...document.querySelectorAll('.head')].find(h=>h.textContent.includes(${JSON.stringify(text)})).click();`
    shot('menu-list.png', {}, click('shared_city.ymap') + click('map_a.ymap + map_b.ymap'))
    shot('menu-pt.png', ptTexts(), click('b_types.ytyp') + click('map_b'))
    shot('first.png', {}, send('results', { list: [], summary: {}, done: true }))
    shot('grouped.png', {}, `document.getElementById('grouped').click();`)
    shot('collision.png', {}, send('show', { texts: {}, edit: true }) + `document.getElementById('ybnsTab').click();` + send('ybns', [
        { resource: 'map_a', rel: 'stream/quack_floor.ybn', name: 'quack_floor.ybn', copies: 2, faces: 4 }, { resource: 'map_b', rel: 'stream/quack_floor.ybn', name: 'quack_floor.ybn', copies: 2, faces: 4 },
        { resource: 'map_a', rel: 'stream/empty.ybn', name: 'empty.ybn', copies: 1, faces: 0 }]) + send('world', [{ resource: 'map_a', rel: 'stream/quack_floor.ybn', found: 2, of: 4 }, { resource: 'map_b', rel: 'stream/quack_floor.ybn', found: 4, of: 4 }]))
    shot('paint.png', {}, send('paint', { surfaces: ['DEFAULT', 'CONCRETE', 'CONCRETE_POTHOLE', 'TARMAC', 'WOOD_SOLID_SMALL'], type: 1, flags: 32, count: 2, file: 'quack_floor.ybn', resource: 'map_b' }))
    shot('context.png', {}, send('menu', { x: 0.2, y: 0.4, items: [{ id: 'ground', label: 'Snap to ground', key: 'B' }, { id: 'save', label: 'Save', key: 'Enter' }, { id: 'remove', label: 'Remove', key: 'Delete', danger: true }, { id: 'next', label: 'Next copy here', key: 'Q' }] }))
    shot('settings.png', {}, send('show', { texts: ptTexts(), locale: 'pt-pt', distance: 150, ace: false, switches: { editProps: true, buryProps: false } }) + `document.querySelector('[data-tab=settings]').click();`)
    shot('backups.png', {}, `document.querySelector('[data-tab=backups]').click();`)
    shot('messages.png', ptTexts(), send('notice', ['Props shown again.']) + send('notice', ['The server blocked the write to %s. Add these lines to server.cfg, then restart the server.', 'map_a', 'add_filesystem_permission Quack-ConflictTool write map_a']) + send('notice', ['Something went wrong: %s', 'that move is not possible']))
    shot('details.png', {}, `document.querySelector('[data-tab=info]').click();`)
}
main()
