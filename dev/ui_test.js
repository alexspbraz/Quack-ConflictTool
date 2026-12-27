// The menu page driven in headless Edge, with a real scan of the fixtures:  node dev/ui_test.js [name]
// Each case runs in the page with: sent (what the page sent to the game), sleep, $, btn(text), post(action, data),
// ok(condition, message).
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert')
const { execFileSync } = require('child_process')
const { RES } = require('./load')
const { scanFolder } = require('./scan-folder')

const EDGE = process.env.EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const cases = require('./ui_cases')

async function main() {
    const { scan, conflicts } = await scanFolder(path.join(__dirname, 'fixtures', 'resources'))
    const list = conflicts.map(({ spots, hashes, areas, props, ...c }) => ({ ...c, editable: true, area: globalThis.QCT.highlight({ spots, areas, props }).length > 0 }))
    const summary = { at: new Date().toISOString(), resources: scan.resources.length, files: scan.files.length, escrowed: [], errors: [], errorCount: 0, hidden: {}, hides: [], restart: [], backups: [] }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qct-ui-'))
    fs.cpSync(path.join(RES, 'html'), tmp, { recursive: true })
    const only = process.argv[2]
    let failed = 0
    for (const [name, run] of Object.entries(cases)) {
        if (only && !name.includes(only)) continue
        const script = `
window.sent = []
window.GetParentResourceName = () => 'qct'
window.fetch = (url, o) => { sent.push([url.split('/').pop(), JSON.parse(o.body)]); return Promise.resolve() }
`
        const after = `
{
// a block: the page's own names (send and so on) stay as they are
const sleep = ms => new Promise(r => setTimeout(r, ms))
const post = (action, data) => dispatchEvent(new MessageEvent('message', { data: { action, data } }))
const btn = (text, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent === text)
const results = []
const ok = (condition, message) => results.push([!!condition, message])
const fixtures = ${JSON.stringify({ list, summary })}
;(async () => {
  post('show', { texts: {}, edit: true })
  post('results', { list: fixtures.list, summary: fixtures.summary, done: true })
  try { await (${run.toString()})() } catch (e) { results.push([false, String(e.stack || e)]) }
  document.body.append(Object.assign(document.createElement('pre'), { id: 'result', textContent: btoa(unescape(encodeURIComponent(JSON.stringify(results)))) }))
})()
}
`
        const page = fs.readFileSync(path.join(RES, 'html', 'index.html'), 'utf8')
            .replace('<script src="app.js">', `<script>${script}</script><script src="app.js">`)
            .replace('</body>', () => `<script>${after}</script></body>`)
        fs.writeFileSync(path.join(tmp, 'case.html'), page)
        const dom = execFileSync(EDGE, ['--headless=new', '--disable-gpu', `--user-data-dir=${path.join(tmp, 'profile')}`, '--window-size=1920,1080',
            '--virtual-time-budget=20000', '--dump-dom', `file:///${tmp.replace(/\\/g, '/')}/case.html`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 })
        const found = dom.match(/<pre id="result">([^<]*)<\/pre>/)
        const results = found ? JSON.parse(Buffer.from(found[1], 'base64').toString('utf8')) : [[false, 'the case did not finish']]
        const bad = results.filter(r => !r[0])
        console.log(`${bad.length || !results.length ? 'FAIL' : 'ok'} ${name} (${results.length} checks)`)
        for (const [, message] of bad) console.log('   ' + message)
        failed += bad.length || !results.length ? 1 : 0
    }
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} // Edge can still hold the profile
    assert.strictEqual(failed, 0, `${failed} case(s) failed`)
}
main()
