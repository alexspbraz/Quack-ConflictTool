// The checks of dev/ui_test.js. Each function's source runs inside the menu page.
/* global btn, ok, sleep, post, sent, fixtures */

module.exports = {
    'a double click does not confirm a change': async () => {
        [...document.querySelectorAll('.head')].find(h => h.textContent.includes('shared_city.ymap')).click()
        const keep = [...document.querySelectorAll('.buttons button')].find(b => b.textContent.startsWith('Keep map_'))
        const changes = () => sent.filter(s => s[0] === 'change').length
        keep.click()
        keep.click()
        ok(changes() === 0, `a double click sent ${changes()} change`)
        ok(document.getElementById('panel').textContent.includes('The file is moved to the backups, not deleted. Ctrl+Z undoes it.'), 'an armed button says it can be undone')
        const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true })
        keep.dispatchEvent(held)
        ok(held.defaultPrevented, 'a held Enter is not a second press')
        await sleep(600)
        keep.click()
        ok(changes() === 1, `a second click later sends one change, sent ${changes()}`)
    },
    'apply safe fixes needs two separate clicks': async () => {
        const b = document.getElementById('dedupeAll')
        b.click()
        b.click()
        ok(!sent.some(s => s[0] === 'change'), 'a double click applied the safe fixes')
        await sleep(600)
        b.click()
        ok(sent.filter(s => s[0] === 'change').length === 1, 'the second click applies them')
    },
    'check in game says it is working': async () => {
        document.getElementById('ybnsTab').click()
        post('ybns', [{ resource: 'map_a', rel: 'stream/quack_floor.ybn', name: 'quack_floor.ybn', copies: 1, faces: 4 }])
        const b = btn('Check in game (takes you there)')
        b.click()
        const busy = btn('Checking...')
        ok(busy && busy.disabled, 'the button reads Checking... and waits')
        post('world', [{ resource: 'map_a', rel: 'stream/quack_floor.ybn', found: 4, of: 4 }])
        ok(btn('Check in game (takes you there)') && !btn('Checking...'), 'it comes back with the answer')
    },
    'the paint form says what it paints': async () => {
        post('paint', { surfaces: ['DEFAULT', 'CONCRETE'], type: 1, flags: 0, count: 2, file: 'quack_floor.ybn', resource: 'map_b' })
        const form = document.getElementById('paint')
        ok(form.textContent.includes('Paint 2 faces in quack_floor.ybn (map_b)'), 'title')
        ok(btn('Paint and save', form), 'the button says it saves')
        post('paint', { surfaces: ['DEFAULT'], type: 0, flags: 0, count: 0, file: 'a.ybn', resource: 'map_a', draft: true })
        ok(btn('Paint the draft', form), 'a draft is not saved by painting')
    },
    'every card says what to do': async () => {
        const panel = () => document.getElementById('content')
        for (const c of fixtures.list) {
            const li = () => panel().querySelector(`li[data-id="${CSS.escape(c.id)}"]`)
            li().querySelector('.head').click()
            ok(li().textContent.includes('What to do:'), `no "What to do" on ${c.kind}`)
            if (c.kind === 'mlo-overlap') {
                const buttons = [...li().querySelector('.body > .buttons').children].map(b => b.textContent)
                ok(buttons.some(t => t.startsWith('Take out ')), `overlapping interiors: Take out is in sight, not ${buttons}`)
                ok(li().textContent.includes('Taking out a map file removes everything in it.'), 'and says what goes with it')
            }
            ok(![...li().querySelectorAll('button')].some(b => b.textContent === 'Disable'), 'one word: Take out')
            if (li().querySelector('.file')) ok(!li().querySelector('.file button.danger'), `${c.kind}: nothing destructive appears between the file names`)
            li().querySelector('.head').click()
        }
    },
    'apply safe fixes says what it does': async () => {
        ok(/Removes identical copies and hides doubled props\. \d+ found\./.test(document.querySelector('footer').textContent), 'what and how many')
        post('results', { list: [], summary: fixtures.summary, done: true })
        ok(document.querySelector('footer').textContent.includes('Nothing safe to fix in this list.'), 'why it is grey')
    },
    'a pair bar counts what it keeps': async () => {
        const resource = document.getElementById('resource')
        const name = [...resource.options].map(o => o.value).find(v => v === 'map_a')
        resource.value = name
        resource.dispatchEvent(new Event('input'))
        const bar = document.querySelector('li.pair')
        ok(bar && /Same file twice: \d+/.test(bar.textContent), 'says which findings the Keep buttons are about')
        ok(bar && btn('Keep map_a’s', bar), 'Keep map_a’s')
    },
    'the header and filters read as what they are': async () => {
        const $id = id => document.getElementById(id)
        ok($id('scan').textContent === 'Scan again' && !$id('scan').classList.contains('main'), `after a scan: ${$id('scan').textContent}`)
        ok($id('edit').textContent === 'Edit in the world', 'the same name as on the cards')
        ok(!/,/.test($id('status').firstChild.textContent + $id('status').childNodes[1].textContent), 'no loose commas between the totals')
        const total = document.querySelector('.total.low')
        ok(getComputedStyle(total).borderTopColor !== 'rgba(0, 0, 0, 0)', 'a total has an edge')
        const width = id => $id(id).getBoundingClientRect().width
        ok(width('kind') > width('filters') * 0.8, `the kind filter has its own row (${width('kind')} of ${width('filters')})`)
        ok($id('type').options[0].textContent === 'File type', 'File type')
        $id('search').value = 'map'
        $id('search').dispatchEvent(new Event('input'))
        ok(getComputedStyle(btn('Clear filters')).color === getComputedStyle($id('panel')).color, 'Clear filters does not look switched off')
    },
    'the draft is one line and the way back is on every tab': async () => {
        post('show', { texts: {}, edit: true, back: true })
        post('results', { list: fixtures.list, summary: { ...fixtures.summary, draft: { rel: 'stream/a.ybn', resource: 'map_a', id: 'x' } }, done: true })
        ok(document.getElementById('draft').offsetHeight < 50, `draft notice is ${document.getElementById('draft').offsetHeight} px`)
        document.querySelector('[data-tab=backups]').click()
        const back = document.getElementById('return')
        ok(back.closest('nav') && back.offsetParent, 'Back to where I was is in the tab row')
        ok([...document.querySelectorAll('nav button')].every(b => b.getClientRects()[0].height === back.parentElement.firstElementChild.getClientRects()[0].height) && back.parentElement.firstElementChild.offsetHeight < 45, `no tab wraps: ${back.parentElement.offsetHeight} px`)
    },
    'a card says when the drawing is too far away': async () => {
        const c = fixtures.list.find(c => c.area)
        const li = () => document.querySelector(`li[data-id="${CSS.escape(c.id)}"]`)
        li().querySelector('.head').click()
        ok(li().textContent.includes('Hold the right mouse button outside the menu to look around.'), 'how to look around')
        post('far', 1234)
        ok(li().textContent.includes('Too far to see from here (1.2 km). Use Go there.'), 'says it is too far')
        ok(!li().textContent.includes('Highlighted in the world'), 'and does not claim a highlight')
        post('far', false)
        ok(li().textContent.includes('Highlighted in the world'), 'near again')
    },
    'settings say what they mean': async () => {
        post('show', { texts: {}, distance: 150, switches: { editProps: false, buryProps: true } })
        document.querySelector('[data-tab=settings]').click()
        const field = document.querySelector('#content input[type=number]')
        field.value = '5000'
        field.dispatchEvent(new Event('change'))
        const content = () => document.getElementById('content').textContent
        ok(document.querySelector('#content input[type=number]').value === '2000', 'held to the limit')
        ok(content().includes('10 to 2000'), 'the limit is shown')
        ok(content().includes('World editor, Maps and Collision tabs: off (editProps)'), 'a switch in words')
        ok(content().includes('Bury doubled props: on (buryProps)'), 'another')
        ok(content().includes('Change them in config.lua and restart Quack-ConflictTool.'), 'how to change them')
    },
    'a blocked restore names the one to restore first': async () => {
        const at = new Date().toISOString()
        post('results', { list: fixtures.list, done: true, summary: { ...fixtures.summary, backups: [
            { id: 'b2', createdAt: at, summary: 'disable: a.ymap', files: ['map_a/stream/a.ymap'] },
            { id: 'b1', createdAt: at, summary: 'move in editor: map_a/stream/a.ymap', files: ['map_a/stream/a.ymap'], blocked: true, blockedBy: 'b2' }] } })
        document.querySelector('[data-tab=backups]').click()
        ok(document.getElementById('content').textContent.includes('First restore: Taken out: a.ymap, '), document.getElementById('content').textContent.slice(0, 300))
    },
    'one undo at a time': async () => {
        const at = () => sent.filter(s => s[0] === 'change').length
        post('results', { list: fixtures.list, done: true, summary: { ...fixtures.summary, undo: { action: 'ignore', title: 'x' } } })
        document.querySelector('[data-tab=backups]').click()
        const press = () => [...document.querySelectorAll('#content button')].find(b => b.textContent.startsWith('Undo last')).click()
        press()
        post('idle')
        press()
        ok(at() === 1, `a double click on Undo sent ${at()}`)
        post('idle')
        await sleep(600)
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, repeat: true, bubbles: true }))
        ok(at() === 1, `a held Ctrl+Z sent ${at() - 1} more`)
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))
        ok(at() === 2, 'a new press later undoes')
    },
    'the way back appears when the game moves the admin': async () => {
        ok(document.getElementById('return').hidden, 'not before')
        post('back')
        ok(!document.getElementById('return').hidden, 'at once, with the menu open')
    },
    'no card names a button it does not have': async () => {
        const item = (resource, rel, escrowed) => ({ resource, rel, tags: [], escrowed })
        const cards = [
            { id: 'm', kind: 'manifest', sev: 'high', title: 'level', text: [], items: [], fixes: [] },
            { id: 'i', kind: 'mlo-overlap', sev: 'high', title: 'two', text: [], items: [item('a', 'x.ymap'), item('b', 'y.ymap')], fixes: [{ type: 'disable', resource: 'a', rel: 'x.ymap' }, { type: 'moveInterior', resource: 'a', rel: 'x.ymap' }] },
            { id: 'e', kind: 'mlo-overlap', sev: 'high', title: 'locked', text: [], items: [item('a', 'x.ymap', true), item('b', 'y.ymap', true)], fixes: [] },
            { id: 'o', kind: 'occluder-overlap', sev: 'low', title: 'occ', text: [], items: [item('a', 'x.ymap')], fixes: [] },
            { id: 'd', kind: 'duplicate', ext: 'ydr', sev: 'low', title: 'm.ydr', area: true, text: [], items: [item('a', 'm.ydr'), item('b', 'm.ydr')], fixes: [] }]
        post('show', { texts: {}, edit: false })
        post('results', { list: cards, summary: fixtures.summary, done: true })
        const card = id => document.querySelector(`li[data-id="${id}"]`)
        const openCard = id => { card(id).querySelector('.head').click(); return card(id) }
        ok(!openCard('m').textContent.includes('Fix manifest button'), 'manifest without a fix')
        const two = openCard('i')
        ok([...two.querySelector('.body > .buttons').children].some(b => b.textContent.startsWith('Take out ')), 'moveInteriors on, editProps off: Take out stays in sight')
        ok(two.textContent.includes('set moveInteriors and editProps'), 'and says what moving needs')
        ok(!openCard('e').textContent.includes('set moveInteriors'), 'locked maps cannot be moved by a switch')
        ok(openCard('o').textContent.includes('set editProps to true'), 'occluders need the editor, and it says how')
        openCard('d')
        post('far', 500)
        ok(card('d').textContent.includes('Too far to see from here (500 m).') && !card('d').textContent.includes('Use Go there'), 'no Go there to send to')
    },
}

