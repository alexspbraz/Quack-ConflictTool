'use strict'
const $ = id => document.getElementById(id)
const state = { moves: {}, list: [], summary: {}, pending: [], tab: 'list', open: new Set(), texts: {}, busy: false, lit: null, ybns: null, checking: null, world: {}, ybnSearch: '', mapSearch: '', copiesOnly: false, maps: null, map: null, propSearch: '', keep: {}, moveWho: {}, mergeWay: {}, unfold: new Set(), limit: 150 }

const KINDS = {
  duplicate: 'Same file twice', 'double-prop': 'Doubled props', 'mlo-overlap': 'Overlapping interiors',
  'collision-overlap': 'Overlapping collision', occluder: 'Occluder over interior', 'occluder-overlap': 'Overlapping occluders', archetype: 'Object defined twice',
  manifest: 'Manifest', oversized: 'Oversized file', timecycle: 'Same timecycle name',
  'entities-extents': 'Props outside map limits', 'streaming-extents': 'Stale streaming limits', 'bad-value': 'Broken values',
  'duplicate-entity': 'Prop placed twice', 'far-collision': 'Collision out of place', 'mlo-no-collision': 'Interior without collision', texture: 'Texture problem'
}
const SEVERITY = { high: 'High', medium: 'Medium', low: 'Low' }
const PAGE = 150 // cards drawn at once, and added by 'Show more'
// fixes that rewrite map files, only offered when enabled in config.lua
// what the admin can do about each kind, in words. One entry a line, no closing brace inside a text
const WHAT = {
  'duplicate': 'Keep the copy you want the game to use and take out the others.',
  'double-prop': 'Hide the doubled props, or keep only one of the two maps.',
  'mlo-overlap': 'Keep only one of these maps.',
  'collision-overlap': 'Walk there. If you meet no invisible wall, ignore it.',
  'occluder': 'Go there and look. If walls or objects vanish, this occluder is the cause. Occluder: an invisible box that tells the game not to draw what is behind it.',
  'occluder-overlap': 'Go there and look. If walls or objects vanish, one of the two occluders has to be switched off. Occluder: an invisible box that tells the game not to draw what is behind it.',
  'archetype': 'If one map looks wrong from far away, its definitions are being replaced. Otherwise ignore it. ytyp: the file that defines the objects of a map. LOD: the simpler model drawn from far away.',
  'manifest': 'Correct the fxmanifest.lua (manifest: the file that tells the server what a resource holds).',
  'oversized': 'Ask the map maker for a smaller file, or split it in a modelling tool.',
  'timecycle': 'Rename one of the two in its timecycle file and in the ytyp. ytyp: the file that defines the objects of a map.',
  'entities-extents': 'Open the map in CodeWalker, recalculate its extents and save. Extents: the box the game uses to decide when to load a map.',
  'streaming-extents': 'Open the map in CodeWalker, recalculate its extents and save. Extents: the box the game uses to decide when to load a map.',
  'bad-value': 'Open the file in CodeWalker and correct the entries, or ask the map maker.',
  'duplicate-entity': 'Remove one of the two copies, in CodeWalker or with Edit in the world when this card has it.',
  'far-collision': 'Check that this collision file belongs to the resource. If it does not, take it out of the resource by hand.',
  'mlo-no-collision': 'Ask the map maker for the missing .ybn file, or check that it is in the stream folder.',
  'texture': 'This is optional: repair the texture dictionary in a modelling tool, or ignore it.',
}
// the switches of config.lua, as the admin would say them
const SWITCHES = {
  editProps: 'World editor, Maps and Collision tabs', buryProps: 'Bury doubled props', disableOccluders: 'Switch off occluders',
  mergeYmaps: 'Merge the props and LOD lights', dedupeArchetypes: 'Remove double definitions', renameModels: 'Rename a model',
  mergeCollision: 'Merge collision files', mergeModels: 'Merge model files', moveInteriors: 'Move an interior'
}
const EXPERIMENTAL = {
  bury: 'Bury doubled props', occluder: 'Switch off the occluders', occluderMesh: 'Switch off the occluder mesh', merge: 'Merge the props', lights: 'Merge the LOD lights', rename: 'Rename the other model', models: 'Merge the models', ybnBase: 'Merge the collision, loading copy exact', ybnAll: 'Merge the collision, keep all', archetypes: 'Remove double definitions'
}

// an empty list can arrive as {} after passing through Lua
const arr = v => Array.isArray(v) ? v : []
function tidy(object, lists) {
  for (const key of lists) object[key] = arr(object[key])
  if (object.items) object.items.forEach(i => { i.tags = arr(i.tags) })
  if (object.backups) object.backups.forEach(b => { b.files = arr(b.files) })
  return object
}

// '%s' and '%d' take the arguments in order, '%%' is a percent sign
function t(key, ...args) {
  const text = state.texts[key] || key
  return text.replace(/%([sd%])/g, (m, c) => c === '%' ? '%' : String(args.shift()))
}

function el(tag, props, ...children) {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children.filter(c => c !== null && c !== undefined && c !== false))
  return node
}

function send(name, data) {
  if (typeof GetParentResourceName !== 'function') return console.log(name, JSON.stringify(data || {})) // plain browser
  fetch(`https://${GetParentResourceName()}/${name}`, { method: 'POST', body: JSON.stringify(data || {}) }).catch(() => {})
}

// what went well fades, everything else stays until it is closed
const DONE = new Set(['Done: %s. Restart the server to apply.', 'Saved in %s. You will see it after a server restart.', 'Files restored: %d. Restart the server to apply.',
  'Props shown again.', 'Doubled props hidden: %d. No files were changed.', 'Draft: the last change is taken back.', 'Draft discarded. No file was changed.',
  'Draft ready: edit it, then write it or discard it. No file has changed.', 'Ignored, no longer listed. Ctrl+Z in the menu brings it back.',
  'Report saved: %s', 'Files for Blender are in exports/%s. Read STEPS.md there.', 'Copied to the clipboard.'])
function toast(message, done, lines) {
  const box = $('toast')
  for (const old of [...box.children]) if (old.dataset.text === message) old.remove()
  const msg = el('div', { className: done ? 'msg' : 'msg bad' }, el('span', { textContent: message }),
    el('button', { type: 'button', textContent: '\u00d7', ariaLabel: t('Close'), onclick: () => msg.remove() }))
  msg.dataset.text = message
  if (lines) msg.append(el('pre', { textContent: lines }), el('button', { type: 'button', textContent: t('Copy'), onclick: () => copyText(lines) }))
  box.append(msg)
  while (box.children.length > 4) box.firstChild.remove()
  if (done) setTimeout(() => msg.remove(), 7000)
}
// a message from the server: its arguments may be texts too (a refusal says why in the admin's language)
function notice([key, ...args]) {
  // 'Done' names the change as the Undo tab does
  const said = t(key, ...args.map(a => typeof a !== 'string' ? a : key.startsWith('Done:') ? summaryText(a) : state.texts[a] || a))
  if (key.startsWith('Report saved') || key.startsWith('Files for Blender')) {
    state.saved = args[args.length - 1]
    render()
  }
  if (state.moving) {
    if (key.startsWith('Done:')) delete state.moves[state.moving]
    state.moving = null
  }
  toast(said, DONE.has(key), key.startsWith('The server blocked the write') ? args[1] : null)
}

function setBusy(busy) {
  state.busy = busy
  for (const id of ['scan', 'export', 'copy', 'dedupeAll']) $(id).disabled = busy
  if (busy) document.querySelectorAll('#content button.act').forEach(b => { b.disabled = true })
}

function change(data) {
  setBusy(true)
  $('status').textContent = t('Applying...')
  $('bar').hidden = false
  $('bar').removeAttribute('value')
  send('change', data)
}

// a second click sooner than this is the same double click
const AGAIN = 500
// one undo per press: a double click on it must not take back two changes
let undoneAt = 0
function undoLast() {
  if (Date.now() - undoneAt < AGAIN) return
  undoneAt = Date.now()
  change({ action: 'undo' })
}

const undoNote = () => t('The old file is kept in the backups. Ctrl+Z undoes it.')

// buttons that change files need a second click. look: 'main' the one to press, 'danger' takes something away.
// note: said under the button while it asks
function action(label, run, confirm, look, note) {
  const b = el('button', { type: 'button', className: look ? `act ${look}` : 'act', textContent: label, disabled: state.busy })
  let timer, armedAt, under
  const disarm = () => { clearTimeout(timer); b.classList.remove('armed'); b.textContent = label; under?.remove() }
  b.onclick = () => {
    if (confirm && !b.classList.contains('armed')) {
      b.classList.add('armed')
      armedAt = Date.now()
      b.textContent = confirm
      if (note) b.after(under = el('small', { className: 'note', textContent: note }))
      timer = setTimeout(disarm, 3000)
      return
    }
    if (confirm && Date.now() - armedAt < AGAIN) return
    disarm()
    run()
  }
  return b
}

function visible() {
  const search = $('search').value.trim().toLowerCase()
  const sev = $('severity').value
  const kind = $('kind').value
  const resource = $('resource').value
  const type = $('type').value
  const model = search && joaat(search)
  const hidden = hiddenIds()
  return state.list.filter(c =>
    (!resource || c.items.some(i => i.resource === resource)) && (!type || c.items.some(i => i.rel.toLowerCase().endsWith(type))) &&
    ($('ignored').checked || !(c.ignored || hidden.has(c.id))) && (!sev || c.sev === sev) && (!kind || c.kind === kind) &&
    (!search || arr(c.models).includes(model) || [c.title, ...c.items.map(i => `${i.resource}/${i.rel}`)].join(' ').toLowerCase().includes(search)))
}

// the game's hash of a model name, so typing a name finds findings about that model
function joaat(text) {
  let h = 0
  for (const byte of new TextEncoder().encode(text.toLowerCase())) {
    h = (h + byte) >>> 0
    h = (h + (h << 10)) >>> 0
    h = (h ^ (h >>> 6)) >>> 0
  }
  h = (h + (h << 3)) >>> 0
  h = (h ^ (h >>> 11)) >>> 0
  return (h + (h << 15)) >>> 0
}

function fillResources() {
  const select = $('resource')
  const value = select.value
  const names = [...new Set(state.list.flatMap(c => c.items.map(i => i.resource)))].sort()
  select.replaceChildren(el('option', { value: '', textContent: t('Any resource') }), ...names.map(n => el('option', { value: n, textContent: n })))
  // a chosen resource stays chosen when its last finding goes: the list must not widen by itself
  if (value && !names.includes(value)) select.append(el('option', { value, textContent: value }))
  select.value = value
}

const hiddenIds = () => new Set(arr(state.summary.hides).map(h => h.id))

// remembered before a change: when this finding leaves the list, the one after it opens
function moveOn(id) {
  const ids = visible().map(c => c.id)
  state.after = { id, next: ids.slice(ids.indexOf(id) + 1) }
}

const radio = (name, checked, pick, ...label) => el('label', { className: 'choice' },
  el('input', { type: 'radio', name, checked, onchange: pick }), ...label)
// a part of a card that stays as the admin left it over redraws
function fold(key, title, ...nodes) {
  const box = el('details', { open: state.unfold.has(key) }, el('summary', { textContent: title }), ...nodes.filter(Boolean))
  box.ontoggle = () => box.open ? state.unfold.add(key) : state.unfold.delete(key)
  return box
}
const fileName = rel => rel.split('/').pop()

// overlapping interiors can be taken out or moved: moving needs the editor, so taking out stays in sight
const takesOutOrMoves = f => f.type === 'disable' || f.type === 'moveInterior'

function card(c) {
  const open = state.open.has(c.id)
  const names = [...new Set(c.items.map(i => i.resource))].join(', ')
  const hidden = hiddenIds().has(c.id)
  const head = el('button', { type: 'button', className: 'head', ariaExpanded: String(open) },
    el('span', { className: `sev ${c.sev}`, textContent: t(SEVERITY[c.sev]) }),
    el('b', { textContent: c.title }),
    el('small', { textContent: [hidden && t('Hidden'), t(KINDS[c.kind] || c.kind), names].filter(Boolean).join(' · ') }))
  head.onclick = () => {
    if (!state.open.delete(c.id)) state.open.add(c.id)
    else {
      // a closed card takes its preview with it
      clearTimeout(state.previewTimer)
      highlight(state.lit === c.id ? null : state.lit)
    }
    // the open finding is drawn in the world until it is closed or another one is opened
    if (c.area && state.open.has(c.id)) highlight(c.id)
    else if (state.lit === c.id) highlight(null)
    render()
  }
  const li = el('li', { className: c.ignored || hidden ? 'ignored' : '' }, head)
  li.dataset.id = c.id
  if (!open) return li

  const body = el('div', { className: 'body' }, ...c.text.map(([key, ...args]) => el('p', { textContent: t(key, ...args) })))
  if (WHAT[c.kind]) body.append(el('p', { className: 'todo', textContent: t('What to do: %s', t(WHAT[c.kind])) }))
  if (state.lit === c.id) {
    const metres = state.far >= 1000 ? `${(state.far / 1000).toFixed(1)} km` : `${Math.round(state.far)} m`
    body.append(el('p', {}, el('small', { textContent: state.far ? [t('Too far to see from here (%s).', metres), c.pos && t('Use Go there.')].filter(Boolean).join(' ')
      : t(LEGEND[c.kind === 'duplicate' ? `duplicate-${c.ext}` : c.kind] || 'Highlighted in the world in pink. Close this entry to stop.') })),
      el('p', {}, el('small', { textContent: t('Hold the right mouse button outside the menu to look around.') })))
  }
  const fix = type => c.fixes.filter(f => f.type === type)
  const run = data => { moveOn(c.id); change(data) }
  const button = (label, onclick) => el('button', { type: 'button', textContent: label, onclick })
  const main = el('div', { className: 'buttons' }), more = el('div', { className: 'buttons' })

  // two different files under one name: the admin says which one stays
  const free = c.items.filter(i => !i.escrowed)
  const choose = c.kind === 'duplicate' && c.items.length > 1 && !fix('dedupe').length && free.length > 0
  const idOf = i => `${i.resource}/${i.rel}`
  const kept = choose && (free.find(i => idOf(i) === state.keep[c.id]) || free.find(i => i.tags.includes('likely loads')) || free[0])
  for (const i of c.items) {
    const name = [el('b', { textContent: `${i.resource}/${i.rel}` }), el('small', { textContent: i.tags.map(tag => t(tag)).join(', ') })]
    const row = el('div', { className: 'file' }, choose && !i.escrowed
      ? radio(`keep-${c.id}`, i === kept, () => { state.keep[c.id] = idOf(i); render() }, el('span', {}, ...name))
      : el('span', {}, ...name))
    if (state.edit && i.rel.endsWith('.ybn') && !i.escrowed && !i.tags.includes('outside stream')) {
      row.append(button(t('Edit collision'), () => send('showYbn', { resource: i.resource, rel: i.rel, id: c.id })))
    }
    if ((c.kind === 'duplicate' && !i.escrowed) || fix('disable').some(f => f.resource === i.resource && f.rel === i.rel)) {
      // never between the file names: opening More must not move what is there
      const only = c.kind !== 'duplicate' && c.fixes.every(takesOutOrMoves)
      ;(only ? main : more).append(action(t('Take out %s', c.kind === 'duplicate' ? `${i.resource}/${fileName(i.rel)}` : fileName(i.rel)),
        () => run({ action: 'disable', id: c.id, resource: i.resource, rel: i.rel }),
        t('Take %s out of %s?', fileName(i.rel), i.resource), 'danger', t('The file is moved to the backups, not deleted. Ctrl+Z undoes it.')))
    }
    body.append(row)
  }

  if (state.pictures?.id === c.id) body.append(...arr(state.pictures.list).map(picture))

  if (kept && c.items.length > 1) {
    const others = free.filter(i => i !== kept)
    if (others.length) {
      main.append(action(others.length === 1 ? t('Keep %s, take out the other', kept.resource) : t('Keep %s, take out the others', kept.resource),
        () => run({ action: 'keep', id: c.id, resource: kept.resource, rel: kept.rel }),
        others.length === 1 ? t('Take %s out of %s?', fileName(others[0].rel), others[0].resource) : t('Take %d files out?', others.length), 'main', t('The file is moved to the backups, not deleted. Ctrl+Z undoes it.')))
    }
  }
  if (fix('dedupe').length) main.append(action(t('Take out spare copies'), () => run({ action: 'dedupe', id: c.id }), t('Take %d files out?', fix('dedupe')[0].targets.length), 'main', t('The file is moved to the backups, not deleted. Ctrl+Z undoes it.')))
  if (fix('hide').length) {
    main.append(hidden
      ? action(t('Show props again'), () => change({ action: 'unhide', id: c.id }), null, 'main')
      : action(t('Hide doubled props'), () => run({ action: 'hide', id: c.id }), null, 'main'))
  }
  if (fix('manifest').length) {
    body.append(el('p', {}, el('small', { textContent: t('Adds to the manifest: %s', fix('manifest').flatMap(f => f.lines).join('; ')) })))
    main.append(action(t('Fix manifest'), () => run({ action: 'manifest', id: c.id }), t('Change the manifest?'), 'main'))
  }
  if (state.edit && fix('moveInterior').length) body.append(mover(c, fix('moveInterior')))

  const draft = state.summary.draft
  const rewrite = (type, label) => {
    const file = fix(type)[0].rel || fix(type)[0].winner?.rel || c.title
    if (type === 'archetypes') body.append(el('p', {}, el('small', { textContent: t('The second map will then need the first resource to be running.') })))
    return action(t(label), () => run({ action: type, id: c.id }), t('Rewrite %s?', fileName(file)), undefined, undoNote())
  }
  // where nothing else solves the finding, the rewrite is the button to press
  for (const [type, label] of Object.entries(EXPERIMENTAL)) {
    if (!fix(type).length || type.startsWith('ybn')) continue
    const only = ['occluder', 'occluderMesh', 'archetypes'].includes(type)
    const b = rewrite(type, label)
    if (only) b.classList.add('main')
    ;(only ? main : more).append(b)
  }
  if (state.edit && draft?.id === c.id) {
    body.append(el('p', {}, el('small', { textContent: t('A merged collision draft is waiting: nothing is written until you write it.') })))
    main.append(button(t('Edit the draft'), () => send('showYbn', { resource: draft.resource, rel: draft.rel, id: c.id })))
    main.append(action(t('Write the draft'), () => run({ action: 'draftSave', id: c.id }), t('Rewrite %s?', fileName(draft.rel)), 'main', undoNote()))
    main.append(action(t('Discard the draft'), () => change({ action: 'draftDiscard', id: c.id }), t('Throw the draft away?'), 'danger'))
  }

  if (c.pos) {
    const go = action(t('Go there'), () => send('goto', { ...place(c), list: visible().filter(x => x.pos).slice(0, 300).map(place) }))
    go.className = ''
    main.append(go)
  }
  if (state.edit && c.editable) main.append(button(t('Edit in the world'), () => send('editConflict', { id: c.id, ids: visible().filter(x => x.editable).map(x => x.id) })))

  if (c.blender) more.append(button(t('Prepare for Blender'), () => send('blender', { id: c.id })))
  const ignore = action(c.ignored ? t('Stop ignoring') : t('Ignore'), () => run({ action: 'ignore', id: c.id }))
  ignore.title = t('Ctrl+Z brings it back.')

  // one question for two ways of merging, then whether to look first
  let merge = null
  if ((fix('ybnBase').length || fix('ybnAll').length) && !(state.edit && draft?.id === c.id)) {
    const ways = [['ybnBase', 'Loading copy exact, plus what the other adds'], ['ybnAll', 'Keep all of both']].filter(([type]) => fix(type).length)
    const way = ways.find(([type]) => type === state.mergeWay[c.id])?.[0] || ways[0][0]
    merge = fold(`merge ${c.id}`, t('Merge both...'),
      ...ways.map(([type, label]) => radio(`way-${c.id}`, type === way, () => { state.mergeWay[c.id] = type; render() }, el('span', { textContent: t(label) }))),
      el('div', { className: 'buttons' },
        state.edit && action(t('Try as a draft'), () => change({ action: way === 'ybnAll' ? 'ybnDraftAll' : 'ybnDraftBase', id: c.id })),
        action(t('Write now'), () => run({ action: way, id: c.id }), t('Rewrite %s?', fileName(fix(way)[0].winner.rel)), undefined, undoNote())))
  }

  if (c.off) body.append(el('p', {}, el('small', { textContent: t('The tool can also do this: set %s to true in config.lua, then restart Quack-ConflictTool.', c.off) })))
  else if (c.kind === 'occluder-overlap' && !state.edit) {
    body.append(el('p', {}, el('small', { textContent: t('The tool can also do this: set %s to true in config.lua, then restart Quack-ConflictTool.', 'editProps') })))
  } else if (c.kind === 'mlo-overlap' && !(state.edit && fix('moveInterior').length) && c.items.some(i => !i.escrowed)) {
    body.append(el('p', {}, el('small', { textContent: t('The tool can also move one: set moveInteriors and editProps to true in config.lua, then restart Quack-ConflictTool.') })))
  } else if (!c.fixes.length && !kept && !(state.edit && c.editable) && !more.children.length) {
    body.append(el('p', {}, el('small', { textContent: t('The menu has no fix for this one.') })))
  }
  if (main.querySelector('button.danger') && fix('disable').length && c.fixes.every(takesOutOrMoves)) {
    body.append(el('p', {}, el('small', { textContent: t('Taking out a map file removes everything in it.') })))
  }
  if (main.children.length) body.append(main)
  more.append(ignore)
  const rare = fold(`more ${c.id}`, t('More'), merge, more)
  rare.className = 'more'
  body.append(rare)
  li.append(body)
  return li
}

// one texture name, each copy's picture side by side
function picture({ name, sides }) {
  return el('div', { className: 'textures' }, el('small', { textContent: name }), ...arr(sides).map(s => {
    const box = el('figure', {}, el('figcaption', { textContent: `${s.resource}: ${s.size || t('missing')}` }))
    if (!s.rgba) return box
    const canvas = el('canvas', { width: s.width, height: s.height })
    const bytes = Uint8ClampedArray.from(atob(s.rgba), c => c.charCodeAt(0))
    canvas.getContext('2d').putImageData(new ImageData(bytes, s.width, s.height), 0, 0)
    box.prepend(canvas)
    return box
  }))
}

// how far to move one of the two interiors, previewed in the world before it is written
function mover(c, fixes) {
  const f = fixes[state.moveWho[c.id]] || fixes[0]
  const key = `${c.id}|${f.resource}/${f.rel}`
  const value = state.moves[key] || (state.moves[key] = { x: 0, y: 0, z: 0, turn: 0 })
  // what the server accepts: up to 200 m, up to 180 degrees, and not nothing
  const valid = () => Math.hypot(value.x, value.y, value.z) <= 200 && Math.abs(value.turn) <= 180 && Object.values(value).some(Boolean)
  const request = () => ({ id: c.id, resource: f.resource, rel: f.rel, by: [value.x, value.y, value.z], yaw: value.turn })
  const preview = el('button', { type: 'button', textContent: t('Preview'), onclick: () => send('interiorPreview', request()) })
  // the numbers stay until the server says the file was written
  const move = action(t('Move interior'), () => { state.moving = key; moveOn(c.id); change({ action: 'moveInterior', ...request() }) }, t('Rewrite %s?', fileName(f.rel)), 'main', undoNote())
  const check = () => { preview.disabled = move.disabled = state.busy || !valid() }
  // every change is previewed, shortly after the typing stops
  const later = () => { clearTimeout(state.previewTimer); state.previewTimer = setTimeout(() => { if (valid()) send('interiorPreview', request()) }, 400) }
  const axis = { x: t('East + / West - (m)'), y: t('North + / South - (m)'), z: t('Up + / Down - (m)'), turn: t('Turn (degrees)') }
  const fields = Object.keys(value).map(name => el('label', {}, axis[name],
    el('input', { type: 'number', step: name === 'turn' ? 1 : 0.5, value: value[name], oninput: e => { value[name] = Number(e.target.value) || 0; check(); later() } })))
  check()
  const who = fixes.length > 1 && el('div', { className: 'who' }, el('span', { textContent: t('Move:') }),
    ...fixes.map((x, n) => radio(`who-${c.id}`, x === f, () => { state.moveWho[c.id] = n; render() }, el('span', { textContent: x.resource }))))
  return el('div', { className: 'mover' },
    ...[who].filter(Boolean),
    el('small', { textContent: t('Move the interior of %s. Props, occluders and scripts around it stay where they are.', f.resource) }),
    ...fields, preview, move,
    el('small', { textContent: t('Up to 200 m, and 180 degrees of turn.') }))
}

const LEGEND = {
  'duplicate-ydr': 'Highlighted in the world: the faces that differ, in red (paler for the copy that loads). Close this entry to stop.',
  'duplicate-ydd': 'Highlighted in the world: the faces that differ, in red (paler for the copy that loads). Close this entry to stop.',
  'duplicate-yft': 'Highlighted in the world: the faces that differ, in red (paler for the copy that loads). Close this entry to stop.',
  'duplicate-ytd': 'The textures that differ are shown below.',
  'double-prop': 'Highlighted in the world: green is the copy that stays, red the extra one. Close this entry to stop.',
  'mlo-overlap': 'Highlighted in the world: one box per map, pink and blue. Close this entry to stop.',
  'collision-overlap': 'Highlighted in the world: one box per map, pink and blue, with its collision in red. Close this entry to stop.',
  'duplicate-ymap': 'Highlighted in the world: props that differ, green in the copy that loads, red in the other. Close this entry to stop.',
  'duplicate-ybn': 'Highlighted in the world: collision that differs, in red (paler for the copy that loads). Close this entry to stop.',
  'occluder-overlap': 'Highlighted in the world: the occluders in yellow. Close this entry to stop.',
  occluder: 'Highlighted in the world: the interior in blue, the occluder in yellow. Close this entry to stop.'
}
function highlight(id) {
  state.lit = id
  state.far = null
  send('highlight', id ? { id } : {})
}

// a finding as a marker: the words say what the colour cannot
const place = c => ({ pos: c.pos, label: c.title, id: c.id, what: `${t(SEVERITY[c.sev])} · ${t(KINDS[c.kind] || c.kind)}` })
// the card a marker asked for, whatever the filters were
function reveal(id) {
  const c = state.list.find(x => x.id === id)
  if (!c) return
  FILTERS.forEach(f => { $(f).value = '' })
  if (c.ignored || hiddenIds().has(id)) $('ignored').checked = true
  document.querySelector('nav button[data-tab=list]').click()
  state.open.add(id)
  state.limit = Math.max(state.limit, visible().findIndex(x => x.id === id) + 1)
  if (c.area) highlight(id)
  render()
  const head = [...$('content').querySelectorAll('li[data-id]')].find(li => li.dataset.id === id)?.querySelector('.head')
  head?.focus()
  head?.scrollIntoView({ block: 'start' })
}

function sendMarkers() {
  const on = $('markers').checked
  const list = on ? visible().filter(c => c.pos).slice(0, 300).map(place) : []
  send('markers', { on, list })
}

// the two resources a finding is between, or nothing when it is about one or more than two
const pairOf = c => { const n = [...new Set(c.items.map(i => i.resource))].sort(); return n.length === 2 ? n : null }

// one decision for every finding between two maps
function pairBar(pair, list) {
  const same = list.filter(c => c.kind === 'duplicate' && !c.ignored)
  const keep = resource => {
    const other = pair.find(r => r !== resource)
    return action(t('Keep %s’s', resource),
      () => change({ action: 'keepPair', resource, ids: same.map(c => c.id) }), t('Take %d files out of %s?', same.length, other), 'danger', t('The file is moved to the backups, not deleted. Ctrl+Z undoes it.'))
  }
  return el('li', { className: 'pair' }, el('b', { textContent: pair.join(' + ') }),
    el('div', { className: 'buttons' }, ...(same.length ? [el('span', { textContent: t('Same file twice: %d', same.length) }), ...pair.map(keep)] : []),
      action(t('Ignore all %d', list.length), () => change({ action: 'ignoreMany', ids: list.map(c => c.id) }), t('Ignore %d findings?', list.length))))
}

// every pair in the list, each with its findings, most first
function pairs(list) {
  const found = new Map()
  for (const c of list) {
    const pair = pairOf(c)
    if (!pair) continue
    const key = pair.join('\n')
    if (!found.has(key)) found.set(key, { pair, list: [] })
    found.get(key).list.push(c)
  }
  return [...found.values()].sort((a, b) => b.list.length - a.list.length)
}

function renderList() {
  if (!state.summary.at) {
    // 14: the first thing to do is the only thing on screen
    return [el('div', { className: 'first' }, el('button', { type: 'button', className: 'main', textContent: t('Scan'), disabled: state.busy, onclick: () => $('scan').click() }),
      el('small', { textContent: t('Reads only, changes nothing.') }))]
  }
  const list = visible()
  if (!list.length) {
    return [el('p', { className: 'empty', textContent: state.list.length ? t('Nothing matches these filters.') : t('No conflicts found.') })]
  }
  const more = list.length > state.limit && el('div', { className: 'buttons' }, el('button', { type: 'button',
    textContent: t('Show %d more', Math.min(PAGE, list.length - state.limit)), onclick: () => { state.limit += PAGE; render() } }))
  const shown = list.slice(0, state.limit)
  if ($('grouped').checked) {
    const groups = pairs(list), inGroup = new Set(groups.flatMap(g => g.list.map(c => c.id)))
    const rest = list.filter(c => !inGroup.has(c.id))
    const rows = [...groups.flatMap(g => [{ head: g }, ...g.list]), ...rest.length ? [{ head: null }, ...rest] : []]
    return [el('ul', {}, ...rows.slice(0, state.limit + groups.length + 1).map(r => 'head' in r
      ? r.head ? pairBar(r.head.pair, r.head.list) : el('li', { className: 'pair' }, el('b', { textContent: t('Everything else') }))
      : card(r))), more]
  }
  // filtered to one resource: what can be decided for it and each other map at once
  const one = $('resource').value
  const bars = one ? pairs(list).filter(g => g.pair.includes(one) && g.list.length > 1).map(g => pairBar(g.pair, g.list)) : []
  return [el('ul', {}, ...bars, ...shown.map(card)), more]
}

// the server names a backup 'action: target'; the list says it in words
const DID = {
  keep: 'Kept one copy', disable: 'Taken out', dedupe: 'Spare copies taken out', dedupeAll: 'Applied safe fixes', keepPair: 'Kept the copies of one map', manifest: 'Fixed the manifest',
  restore: 'Restored', moveInterior: 'Moved the interior', occluderMesh: 'Switched off the occluder mesh', bury: 'Buried doubled props',
  occluder: 'Switched off an occluder', merge: 'Merged the props', lights: 'Merged the LOD lights', rename: 'Renamed a model', models: 'Merged the models',
  ybnBase: 'Merged the collision', ybnAll: 'Merged the collision', 'merged collision': 'Merged the collision', archetypes: 'Removed double definitions',
  remove: 'Removed in the editor', move: 'Moved in the editor', moveAll: 'Moved the whole map', setOccluder: 'Changed an occluder',
  shrinkOccluder: 'Shrank an occluder', mergeOccluders: 'Merged occluders', paint: 'Painted collision'
}
function summaryText(summary) {
  const [, action, editor, target] = /^(.*?)( in editor)?: (.*)$/s.exec(summary) || []
  if (!DID[action]) return summary
  const done = editor && action === 'remove' ? 'Removed in the editor' : editor && action === 'move' ? 'Moved in the editor' : DID[action]
  return `${t(done)}: ${target.replace(/^(\d+) files$/, (m, n) => t('%d files', n))}`
}

// what Ctrl+Z takes back, said on a button
function undoButton(undo) {
  const what = undo.action === 'restore' ? summaryText(undo.title || '')
    : `${t({ ignore: 'Ignored', unhide: 'Doubled props hidden' }[undo.action] || 'Changed')}: ${undo.title || ''}`
  return el('div', { className: 'buttons' }, action(t('Undo last: %s (Ctrl+Z)', what), undoLast))
}

function renderBackups() {
  const backups = arr(state.summary.backups)
  const hides = arr(state.summary.hides)
  // hidden props are listed here too: their conflict may be gone from the list
  const hidden = hides.length && el('ul', {}, ...hides.map(h => el('li', {},
    el('b', { textContent: h.title }),
    el('small', { textContent: t('Hidden props: %d', h.count) }),
    el('div', { className: 'buttons' }, action(t('Show props again'), () => change({ action: 'unhide', id: h.id }))))))
  const ignored = state.list.filter(c => c.ignored)
  const ignoredList = ignored.length && fold('ignored', t('Ignored findings: %d', ignored.length), el('ul', {}, ...ignored.map(c => el('li', {},
    el('b', { textContent: c.title }),
    el('small', { textContent: t(KINDS[c.kind] || c.kind) }),
    el('div', { className: 'buttons' }, action(t('Stop ignoring'), () => change({ action: 'ignore', id: c.id })))))))
  const top = [state.summary.undo && undoButton(state.summary.undo), hidden, ignoredList]
  if (!backups.length) return [...top, el('p', { className: 'empty', textContent: t('No backups yet. Every change to a file makes one.') })]
  const when = b => new Date(b.createdAt).toLocaleString(state.locale === 'pt-pt' ? 'pt-PT' : 'en-GB')
  const first = id => backups.find(b => b.id === id)
  const entry = b => {
    const restore = !b.restored && action(t('Restore'), () => change({ action: 'restore', id: b.id }), t('Put these files back?'))
    if (restore && b.blocked) restore.disabled = true
    return el('li', {},
      el('b', { textContent: summaryText(b.summary) }),
      el('small', { textContent: `${when(b)}${b.restored ? ` · ${t('restored')}` : ''}` }),
      ...b.files.slice(0, 20).map(f => el('small', { textContent: f })),
      restore && el('div', { className: 'buttons' }, restore),
      restore && b.blocked && first(b.blockedBy) && el('small', { className: 'warn', textContent: t('First restore: %s', `${summaryText(first(b.blockedBy).summary)}, ${when(first(b.blockedBy))}`) }))
  }
  const restored = backups.filter(b => b.restored)
  return [...top, el('ul', {}, ...backups.filter(b => !b.restored).map(entry)),
    restored.length && fold('restored', t('Restored: %d', restored.length), el('ul', {}, ...restored.map(entry)))]
}

// a resource named in the scan details leads to its findings
function showResource(name) {
  $('resource').value = name
  if ($('resource').value !== name) return toast(t('Nothing was found in %s.', name), true)
  document.querySelector('nav button[data-tab=list]').click()
}
const resourceButton = (name, text) => el('button', { type: 'button', className: 'link', textContent: text || name, onclick: () => showResource(name) })

const SIDE = 'quackconflict.side'
const side = () => { try { return localStorage.getItem(SIDE) || state.serverSide || 'right' } catch { return state.serverSide || 'right' } }
const placePanel = () => $('panel').classList.toggle('left', side() === 'left')
function renderSettings() {
  const pick = (label, value, options, change) => {
    const select = el('select', { onchange: e => change(e.target.value) }, ...options.map(([v, text]) => el('option', { value: v, textContent: text })))
    select.value = value
    return el('label', { className: 'setting' }, el('span', { textContent: t(label) }), select)
  }
  const distance = el('input', { type: 'number', min: 10, max: 2000, step: 10, value: state.distance,
    onchange: e => {
      // the game ignores a value outside the limits, so the field must not keep showing one
      state.distance = e.target.value = Math.min(2000, Math.max(10, Math.round(Number(e.target.value)) || 10))
      send('setting', { name: 'distance', value: state.distance })
    } })
  return [
    pick('Menu side', side(), [['right', t('Right')], ['left', t('Left')]], v => { try { localStorage.setItem(SIDE, v) } catch {} placePanel() }),
    pick('Language', state.locale, [['en', 'English'], ['pt-pt', 'Português']], v => send('setting', { name: 'locale', value: v })),
    el('label', { className: 'setting' }, el('span', { textContent: t('Markers are drawn up to (m)') }), distance),
    el('small', { textContent: t('%d to %d', 10, 2000) }),
    el('p', { textContent: state.key ? t('Key that opens the menu: %s', state.key) : t('Set a key in Settings > Key Bindings > FiveM.') }),
    el('p', { textContent: t('Set on the server, in config.lua:') }),
    !state.ace && el('p', { className: 'warn', textContent: t('RequireAce is off: every player can use this tool.') }),
    ...Object.entries(state.switches || {}).sort().map(([name, on]) => el('small', { textContent: `${t(SWITCHES[name] || name)}: ${on === true ? t('on') : t('off')} (${name})` })),
    el('p', {}, el('small', { textContent: t('Change them in config.lua and restart Quack-ConflictTool.') }))
  ].filter(Boolean)
}

function renderInfo() {
  const s = state.summary
  if (!s.at) return [el('p', { className: 'empty', textContent: t('Press Scan to check every started resource.') })]
  const out = [el('p', { textContent: t('Resources checked: %d. Map files: %d.', s.resources, s.files) })]
  if (arr(s.weights).length) {
    out.push(fold('weights', t('Memory the streamed files take, heaviest first:'),
      ...arr(s.weights).map(w => resourceButton(w.resource, `${(w.bytes / 1048576).toFixed(1)} MB · ${w.resource} (${w.files})`))))
  }
  for (const [kind, n] of Object.entries(s.hidden || {})) {
    out.push(el('p', { className: 'warn', textContent: t('Not listed, over Config.MaxPerKind: %d of kind "%s".', n, t(KINDS[kind] || kind)) }))
  }
  if (arr(s.replaced).length) {
    out.push(fold('replaced', t('Game files replaced by these resources:'),
      ...arr(s.replaced).map(r => resourceButton(r.resource, `${r.resource} (${r.count}): ${arr(r.names).join(', ')}${r.count > arr(r.names).length ? ', ...' : ''}`))))
  }
  if (s.escrowed.length) {
    out.push(fold('escrowed', t('Escrowed resources, their files cannot be read: %s', s.escrowed.length), ...s.escrowed.map(n => resourceButton(n))))
  }
  if (s.errorCount) {
    out.push(fold('errors', t('Files that could not be read: %d', s.errorCount),
      ...s.errors.map(e => el('small', { textContent: `${e.resource}/${e.rel}: ${e.msg}` }))))
  }
  return out
}

// the map editor: a list of files, then the props of the opened one
function askProps() {
  send('mapProps', { resource: state.map.resource, rel: state.map.rel, search: state.propSearch })
}

let typing
const loading = () => [el('p', { className: 'empty', textContent: t('Loading...') })]
const searchBox = (id, value, placeholder, typed) => el('input', { type: 'search', id, value, placeholder: t(placeholder), oninput: e => typed(e.target.value) })
// shortcut: the first 200 matches, narrow the search for the rest
const rest = list => list.length > 200 && el('p', { className: 'empty', textContent: t('Not shown: %d. Narrow the search.', list.length - 200) })
function renderMaps() {
  if (!state.summary.at) return [el('p', { className: 'empty', textContent: t('Press Scan to check every started resource.') })]
  if (!state.maps) return loading()
  if (!state.map) {
    if (!state.maps.length) return [el('p', { className: 'empty', textContent: t('No map file with props.') })]
    const wanted = state.mapSearch.toLowerCase()
    const list = state.maps.filter(m => !wanted || `${m.resource}/${m.rel}`.toLowerCase().includes(wanted))
    return [el('div', { className: 'row' }, searchBox('mapSearch', state.mapSearch, 'Search by file or resource', v => { state.mapSearch = v; render() })),
      el('ul', {}, ...list.slice(0, 200).map(m => el('li', {}, el('button', {
        type: 'button', className: 'head map', onclick: () => { state.map = { ...m, list: null, total: 0 }; state.propSearch = ''; askProps(); render() }
      }, el('b', { textContent: m.rel.split('/').pop() }), el('small', { textContent: `${m.resource} · ${t('Props: %d', m.props)}` }))))),
      rest(list)]
  }
  const search = searchBox('propSearch', state.propSearch, 'Search by model', v => { state.propSearch = v; clearTimeout(typing); typing = setTimeout(askProps, 250) })
  const back = el('button', { type: 'button', textContent: t('All maps'), onclick: () => { state.map = null; render() } })
  return [
    el('div', { className: 'row' }, back, el('b', { textContent: `${state.map.resource}/${state.map.rel}` }), search),
    ...state.map.list ? [] : loading(),
    el('ul', {}, ...arr(state.map.list).map(p => el('li', { className: 'file' },
      el('span', {}, p.model, el('small', { textContent: `${p.pos.map(v => v.toFixed(1)).join(', ')}${p.tied ? ` · ${t('LOD chain')}` : ''}` })),
      el('button', { type: 'button', textContent: t('Edit'), onclick: () => send('selectProp', { resource: state.map.resource, rel: state.map.rel, index: p.index, hash: p.hash }) })))),
    state.map.total > arr(state.map.list).length && el('p', { className: 'empty', textContent: t('Not shown: %d. Narrow the search.', state.map.total - arr(state.map.list).length) })
  ]
}

// which copy the game has, from how many points of each are where its rays hit
function verdict(copies) {
  const scored = copies.map(f => ({ resource: f.resource, score: state.world[`${f.resource}/${f.rel}`] })).filter(x => x.score?.of)
  if (!scored.length) return null
  scored.sort((a, b) => b.score.found / b.score.of - a.score.found / a.score.of)
  const [best, second] = scored.map(x => x.score.found / x.score.of)
  // close to each other, or hardly any point found: not an answer
  const sure = best >= 0.5 && (second === undefined || best - second >= 0.2)
  const said = el('div', {}, el('b', { textContent: sure ? t('The game uses the copy of %s', scored[0].resource) : t('Cannot tell which copy the game uses') }),
    el('small', { textContent: scored.map(x => t('%s: %d of %d points are where the game has them', x.resource, x.score.found, x.score.of)).join('. ') }))
  said.dataset.verdict = `${copies[0].resource}/${copies[0].rel}`
  return said
}

// the game moves the admin and takes a moment: the button says so until the answer is in
function check({ resource, rel }) {
  const key = `${resource}/${rel}`, busy = state.checking === key
  return el('button', { type: 'button', textContent: busy ? t('Checking...') : t('Check in game (takes you there)'), disabled: busy,
    onclick: () => {
      state.checking = key
      setTimeout(() => { if (state.checking === key) { state.checking = null; render() } }, 10000)
      render()
      send('checkYbn', { resource, rel })
    } })
}

function renderYbns() {
  if (!state.summary.at) return [el('p', { className: 'empty', textContent: t('Press Scan to check every started resource.') })]
  if (!state.ybns) return loading()
  if (!state.ybns.length) return [el('p', { className: 'empty', textContent: t('No collision file.') })]
  const wanted = state.ybnSearch.toLowerCase()
  // one entry per file name, its copies under it
  const names = new Map()
  for (const f of state.ybns) names.set(f.name, [...names.get(f.name) || [], f])
  const list = [...names].filter(([, copies]) => (!state.copiesOnly || copies.length > 1) &&
    (!wanted || copies.some(f => `${f.resource}/${f.rel}`.toLowerCase().includes(wanted))))
  const search = searchBox('ybnSearch', state.ybnSearch, 'Search by file or resource', v => { state.ybnSearch = v; render() })
  const only = el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: state.copiesOnly, onchange: e => { state.copiesOnly = e.target.checked; render() } }),
    el('span', { textContent: t('Only files with copies') }))
  const entry = ([name, copies]) => el('li', {}, el('b', { textContent: name }),
    copies.length > 1 && el('small', { textContent: t('Copies: %d', copies.length) }),
    ...copies.map(f => el('div', { className: 'file' },
      el('span', {}, f.resource, el('small', { textContent: f.faces ? t('Faces: %d', f.faces) : t('nothing to show') })),
      f.faces > 0 && el('button', { type: 'button', textContent: t('Edit collision'), onclick: () => send('showYbn', { resource: f.resource, rel: f.rel }) }))),
    verdict(copies),
    copies.some(f => f.faces > 0) && el('div', { className: 'buttons' }, check(copies[0])))
  return [el('div', { className: 'row' }, search, only), el('ul', {}, ...list.slice(0, 200).map(entry)), rest(list)]
}

// The faces through walls: the camera comes every frame, the faces are projected here.
const xray = { data: null }
function project(cam, width, height) {
  const [pitch, yaw] = cam.r.map(v => v * Math.PI / 180)
  const forward = [-Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)]
  const right = [Math.cos(yaw), Math.sin(yaw), 0]
  const up = [right[1] * forward[2] - right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1] - right[1] * forward[0]]
  const scale = height / 2 / Math.tan(cam.fov * Math.PI / 360)
  return (x, y, z) => {
    const d = [x - cam.p[0], y - cam.p[1], z - cam.p[2]]
    const dot = a => a[0] * d[0] + a[1] * d[1] + a[2] * d[2]
    const depth = dot(forward)
    return depth < 0.2 ? null : [width / 2 + dot(right) / depth * scale, height / 2 - dot(up) / depth * scale]
  }
}
function drawXray(cam) {
  const canvas = $('xray')
  if (!xray.data) return
  if (canvas.width !== innerWidth || canvas.height !== innerHeight) Object.assign(canvas, { width: innerWidth, height: innerHeight })
  const ctx = canvas.getContext('2d'), at = project(cam, canvas.width, canvas.height)
  const { faces, colours } = xray.data
  const marked = new Set(Array.isArray(xray.data.marks) ? xray.data.marks : [])
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  // farthest first, so the near ones end up on top
  for (let i = faces.length - 13; i >= 0; i -= 13) {
    const a = at(faces[i], faces[i + 1], faces[i + 2]), b = at(faces[i + 3], faces[i + 4], faces[i + 5]), c = at(faces[i + 6], faces[i + 7], faces[i + 8])
    if (!a || !b || !c) continue
    // the game hands the colours over as a list counted from 1 or as an object, depending on their numbers
    const colour = marked.has(i / 13) ? [255, 240, 60] : colours[faces[i + 9]] || colours[String(faces[i + 9])] || [255, 122, 200]
    ctx.beginPath()
    ctx.moveTo(...a)
    ctx.lineTo(...b)
    ctx.lineTo(...c)
    ctx.closePath()
    ctx.fillStyle = `rgba(${colour}, 0.22)`
    ctx.strokeStyle = `rgba(${colour}, 0.8)`
    ctx.fill()
    ctx.stroke()
  }
}

// what 'Apply safe fixes' would do to the findings listed now
function safe() {
  const hidden = hiddenIds()
  const list = visible().filter(c => !c.ignored && c.fixes.some(f => f.type === 'dedupe' || (f.type === 'hide' && !hidden.has(c.id))))
  const copies = new Set(list.flatMap(c => c.fixes.filter(f => f.type === 'dedupe').flatMap(f => arr(f.targets).map(x => `${x.resource}/${x.rel}`))))
  const props = list.filter(c => c.fixes.some(f => f.type === 'hide')).reduce((n, c) => n + (c.count || 0), 0)
  return { list, copies: copies.size, props }
}

const FILTERS = ['search', 'severity', 'kind', 'resource', 'type']

function renderStatus(counts) {
  const s = state.summary
  if (!s.at) return $('status').replaceChildren(t('Not scanned yet'))
  // the three totals are the severity filter
  const sev = $('severity').value
  const total = (key, label) => el('button', { type: 'button', className: `total ${key}`, ariaPressed: String(sev === key), textContent: t(label, counts[key]),
    onclick: () => { $('severity').value = sev === key ? '' : key; $('severity').dispatchEvent(new Event('input')) } })
  const listed = visible().length, unlisted = Object.values(s.hidden || {}).reduce((a, b) => a + b, 0)
  const age = Math.max(0, Math.round((Date.now() - Date.parse(s.at)) / 60000))
  const about = [t('Showing %d of %d', listed, state.list.length), unlisted && t('%d more not listed', unlisted),
    age < 1 ? t('Scanned just now') : age < 120 ? t('Scanned %d min ago', age) : t('Scanned %d h ago', Math.round(age / 60))]
  $('status').replaceChildren(total('high', '%d high'), total('medium', '%d medium'), total('low', '%d low'),
    el('small', { textContent: about.filter(Boolean).join(' · ') }),
    ...FILTERS.some(id => $(id).value) ? [el('button', { type: 'button', textContent: t('Clear filters'),
      onclick: () => { FILTERS.forEach(id => { $(id).value = '' }); $('search').dispatchEvent(new Event('input')) } })] : [])
}

function render() {
  const s = state.summary
  const counts = { high: 0, medium: 0, low: 0 }
  const hidden = hiddenIds()
  state.list.filter(c => !c.ignored && !hidden.has(c.id)).forEach(c => counts[c.sev]++)
  if (!state.busy) renderStatus(counts)
  // once there is a result, the card's own button is the one to press
  $('scan').textContent = s.at ? t('Scan again') : t('Scan')
  $('scan').classList.toggle('main', !s.at)
  $('bar').hidden = !state.busy
  const spare = safe().list.length
  $('safeWhy').textContent = spare ? t('Removes identical copies and hides doubled props. %d found.', spare) : t('Nothing safe to fix in this list.')
  $('dedupeAll').disabled = state.busy || !spare
  if (!$('dedupeAll').classList.contains('armed')) {
    $('dedupeAll').textContent = spare ? `${t('Apply safe fixes')} (${spare})` : t('Apply safe fixes')
  }
  const restart = s.restart || []
  $('restart').hidden = !restart.length
  $('restart').textContent = restart.length ? t('Restart the server to apply the changes to: %s', restart.join(', ')) : ''
  const waiting = state.edit && s.draft
  $('draft').hidden = !waiting
  if (waiting) {
    $('draft').replaceChildren(el('span', { textContent: t('Draft %s (lost on restart)', s.draft.rel.split('/').pop()) }),
      el('button', { type: 'button', textContent: t('Edit'), onclick: () => send('showYbn', { resource: s.draft.resource, rel: s.draft.rel, id: s.draft.id }) }),
      action(t('Write'), () => change({ action: 'draftSave', id: s.draft.id }), t('Rewrite the file?'), undefined, undoNote()),
      action(t('Discard'), () => change({ action: 'draftDiscard', id: s.draft.id }), t('Sure?')))
  }
  $('saved').hidden = !state.saved
  if (state.saved) {
    $('saved').replaceChildren(el('span', { textContent: state.saved }),
      el('button', { type: 'button', textContent: t('Copy path'), onclick: () => copyText(state.saved) }),
      el('button', { type: 'button', textContent: '×', ariaLabel: t('Close'), onclick: () => { state.saved = null; render() } }))
  }
  // filters, markers and the report buttons act on the conflict list only
  $('filters').hidden = document.querySelector('footer').hidden = state.tab !== 'list' || !s.at
  const content = $('content')
  const scroll = content.scrollTop
  const nodes = state.tab === 'list' ? renderList() : state.tab === 'backups' ? renderBackups() : state.tab === 'maps' ? renderMaps() : state.tab === 'ybns' ? renderYbns() : state.tab === 'settings' ? renderSettings() : renderInfo()
  // a redraw must not take the cursor out of the model search
  const typed = document.activeElement && ['propSearch', 'ybnSearch', 'mapSearch'].includes(document.activeElement.id) && document.activeElement.id
  const card = content.contains(document.activeElement) && document.activeElement.closest('li[data-id]')
  const spot = card && { id: card.dataset.id, at: [...card.querySelectorAll('button, input')].indexOf(document.activeElement) }
  content.replaceChildren(...nodes.filter(Boolean))
  if (typed && $(typed)) {
    $(typed).focus()
    $(typed).setSelectionRange($(typed).value.length, $(typed).value.length)
  } else if (spot) {
    const same = [...content.querySelectorAll('li[data-id]')].find(li => li.dataset.id === spot.id)
    if (same) {
      const items = same.querySelectorAll('button, input')
      // a button that is off while the server works cannot hold the focus: the card's head does
      const to = items[spot.at] && !items[spot.at].disabled ? items[spot.at] : items[0]
      to.focus({ preventScroll: true })
    }
  }
  content.scrollTop = scroll
}

// only the kinds and file types this scan found
function fillFound() {
  const fill = (id, any, entries) => {
    const select = $(id), value = select.value
    select.replaceChildren(el('option', { value: '', textContent: t(any) }), ...entries.map(([v, label]) => el('option', { value: v, textContent: label })))
    if (value && !entries.some(([v]) => v === value)) select.append(el('option', { value, textContent: value }))
    select.value = value
  }
  const hidden = hiddenIds()
  const open = state.list.filter(c => !c.ignored && !hidden.has(c.id))
  fill('kind', 'Any kind', Object.entries(KINDS).map(([k, label]) => [k, open.filter(c => c.kind === k).length, t(label)])
    .filter(([, n]) => n).map(([k, n, label]) => [k, `${label} (${n})`]))
  const types = new Set(state.list.flatMap(c => c.items.map(i => (/\.[a-z0-9]+$/.exec(i.rel.toLowerCase()) || [''])[0])))
  fill('type', 'File type', [...types].filter(x => x && x !== '.lua').sort().map(x => [x, x]))
}

function translate() {
  document.querySelectorAll('[data-t]').forEach(n => { n.textContent = t(n.dataset.t) })
  document.querySelectorAll('[data-tp]').forEach(n => { n.placeholder = t(n.dataset.tp) })
  document.querySelectorAll('[data-tl]').forEach(n => { n.setAttribute('aria-label', t(n.dataset.tl)); if (n.title) n.title = t(n.dataset.tl) })
  fillFound()
  fillColumns()
}

// the editor's right-click menu and value fields: each answers once and closes
function answer(name, data) {
  if ($(name === 'menu' ? 'context' : 'values').hidden && (name === 'menu' || $('paint').hidden)) return
  $('context').hidden = $('values').hidden = $('paint').hidden = true
  send(name, data)
}

// the sixteen collision flags, in the order of their bits
const FLAGS = ['Stairs', 'Not climbable', 'See through', 'Shoot through', 'No cover', 'Walkable path', 'No camera collision', 'Shoot-through effects',
  'No decals', 'No navmesh', 'No ragdoll', 'Vehicle wheel', 'No particles', 'Too steep for player', 'No network spawn', 'Camera may clip']
const ABOUT = ['walked up like stairs', 'cannot be climbed', 'the camera and eyes pass', 'bullets pass', 'gives no cover', 'peds may path over it', 'the camera passes', 'shots leave effects',
  'no bullet holes or marks', 'peds are not routed here', 'bodies ignore it', 'only wheels touch it', 'no dust or splashes', 'the player slides off', 'nothing appears here over the network', 'the camera may go through']
const RECENT = 'quackconflict.surfaces'
function recent() { try { return arr(JSON.parse(localStorage.getItem(RECENT))) } catch { return [] } }
function showPaint({ surfaces, type, flags, count, file, resource, draft, whole }) {
  const form = $('paint')
  // what was not touched is left as each face has it
  form.dataset.type = type
  form.dataset.flags = flags
  const all = arr(surfaces).map((name, i) => [i, name.toLowerCase().replace(/_/g, ' ')])
  // the five used last come first, typing narrows the rest, the chosen one stays listed
  const fill = () => {
    const wanted = $('surfaceSearch').value.trim().toLowerCase(), now = form.elements.surface.value || String(type)
    const list = [...recent().map(i => all[i]).filter(Boolean), ...all.filter(([i]) => !recent().includes(i))]
      .filter(([i, name]) => !wanted || name.includes(wanted) || String(i) === now)
    form.elements.surface.replaceChildren(...list.map(([i, name]) => el('option', { value: i, textContent: name })))
    form.elements.surface.value = list.some(([i]) => String(i) === now) ? now : list[0]?.[0]
  }
  $('surfaceSearch').value = ''
  $('surfaceSearch').placeholder = t('Type to find a surface')
  $('surfaceSearch').oninput = () => {
    fill()
    const wanted = $('surfaceSearch').value.trim().toLowerCase()
    const first = all.find(([, name]) => wanted && name.includes(wanted))
    if (first) form.elements.surface.value = first[0]
  }
  form.elements.surface.value = ''
  fill()
  $('flags').replaceChildren(...FLAGS.map((name, bit) => el('label', {},
    el('input', { type: 'checkbox', value: 1 << bit, checked: Boolean(flags >> bit & 1) }), el('span', {}, t(name), el('small', { textContent: t(ABOUT[bit]) })))))
  form.querySelector('legend').textContent = t('Flags')
  let title = form.querySelector('.title')
  if (!title) form.prepend(title = el('b', { className: 'title' }))
  title.textContent = arr(whole).length ? t('Paint %s + %d faces in %s (%s)', arr(whole).join(', '), count, file, resource)
    : t('Paint %d faces in %s (%s)', count, file, resource)
  form.querySelector('.surface span').textContent = t('Surface')
  const [ok, no] = form.querySelectorAll('button')
  ok.textContent = draft ? t('Paint the draft') : t('Paint and save')
  no.textContent = t('Cancel')
  form.hidden = false
  form.elements.surface.focus()
}

function showContext({ x, y, items }) {
  const box = $('context')
  box.replaceChildren(...arr(items).map(i => {
    const b = el('button', { type: 'button', role: 'menuitem', className: i.danger ? 'remove' : '', textContent: i.label, onclick: () => answer('menu', { id: i.id }) })
    // shown by the stylesheet, so the entry's text stays its name
    if (i.key) b.dataset.key = i.key
    return b
  }))
  box.hidden = false
  // kept inside the screen
  box.style.left = `${Math.min(x * innerWidth, innerWidth - box.offsetWidth - 8)}px`
  box.style.top = `${Math.min(y * innerHeight, innerHeight - box.offsetHeight - 8)}px`
}

function showValues(data) {
  const form = $('values')
  const [position, heading, apply, cancel, size] = data.labels
  form.querySelector('legend').textContent = position
  // an occluder has a size as well
  const sizes = form.elements.size
  sizes.hidden = sizes.disabled = data.l === undefined
  if (data.l !== undefined) {
    sizes.querySelector('legend').textContent = size
    for (const k of ['l', 'w', 't']) form.elements[k].value = data[k].toFixed(2)
  }
  form.querySelector('span').textContent = heading
  const [ok, no] = form.querySelectorAll('button')
  ok.textContent = apply
  no.textContent = cancel
  for (const k of ['x', 'y', 'z']) form.elements[k].value = data[k].toFixed(2)
  form.elements.h.value = data.h.toFixed(1)
  form.hidden = false
  form.elements.x.focus()
}

$('values').onsubmit = e => {
  e.preventDefault()
  const f = e.target.elements
  answer('values', { x: f.x.value, y: f.y.value, z: f.z.value, h: f.h.value, l: f.l.value, w: f.w.value, t: f.t.value })
}
$('values').querySelector('button[type=button]').onclick = () => answer('values', {})
addEventListener('mousedown', e => { if (!e.target.closest('.pop')) answer('menu', {}) })
// no closing here: mousedown above does it, and the release that opened a marker's menu can arrive as this event
addEventListener('contextmenu', e => e.preventDefault())

// accent colour: the player's own pick, else the server's (config.lua)
const hex = c => /^#[0-9a-f]{6}$/i.test(c || '')
const ACCENT = 'quackconflict.accent', SWATCHES = ['#ff7ac8', '#ff6b6b', '#ff9f43', '#f5c542', '#5fd17a', '#3fd0c9', '#5aa9ff', '#a98bff']
const readable = c => { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? '#14080f' : '#ffffff' }
let serverLook = {}
const picked = () => { try { const c = localStorage.getItem(ACCENT); return hex(c) ? c : null } catch { return null } }
function paint(preview) {
  const root = document.documentElement.style, own = preview || picked(), accent = own || serverLook.accent
  for (const v of ['--pink', '--pink-hover', '--ink']) root.removeProperty(v)
  // the shipped pink keeps the stylesheet's lighter hover
  if (hex(accent) && accent.toLowerCase() !== '#ff7ac8') for (const v of ['--pink', '--pink-hover']) root.setProperty(v, accent)
  const ink = own ? readable(own) : serverLook.accentText
  if (hex(ink)) root.setProperty('--ink', ink)
  if (hex(accent) && document.activeElement !== $('hex')) $('hex').value = accent.toLowerCase()
  if (hex(accent) && document.activeElement !== $('hue')) $('hue').value = toHue(accent)
  for (const b of $('swatches').children) { const on = b.dataset.c === String(accent || SWATCHES[0]).toLowerCase(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on) }
}
function pick(c) {
  try { c ? localStorage.setItem(ACCENT, c.toLowerCase()) : localStorage.removeItem(ACCENT) } catch {}
  paint()
}
for (const c of SWATCHES) {
  const b = Object.assign(document.createElement('button'), { title: c, onclick: () => pick(c) })
  b.dataset.c = c; b.style.background = b.style.color = c; b.setAttribute('aria-label', c)
  // pointing at a colour shows it on the whole menu; only a click keeps it
  b.onpointerenter = () => paint(c)
  b.onpointerleave = () => paint()
  $('swatches').append(b)
}
// the rainbow strip: one lightness, so any pick stays readable on the dark menu
const fromHue = h => '#' + [0, 8, 4].map(n => { const k = (n + h / 30) % 12; return Math.round(255 * (0.68 - 0.272 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0') }).join('')
function toHue(c) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b)
  if (!d) return 0
  const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return Math.round(h * 60 + 360) % 360
}
$('hue').oninput = e => paint(fromHue(Number(e.target.value)))
$('hue').onchange = e => pick(fromHue(Number(e.target.value)))
const showColours = show => {
  const box = $('colours'), button = $('colour')
  box.hidden = !show
  button.setAttribute('aria-expanded', show)
  if (!show) { paint(); return }
  paint()
  // centred under the button, kept inside the menu
  const menu = box.offsetParent, m = menu.getBoundingClientRect(), b = button.getBoundingClientRect()
  const x = b.left + b.width / 2 - m.left - menu.clientLeft
  const left = Math.max(8, Math.min(x - box.offsetWidth / 2, menu.clientWidth - box.offsetWidth - 8))
  box.style.left = left + 'px'
  box.style.top = b.bottom - m.top - menu.clientTop - 1 + 'px'
  box.style.setProperty('--tip', x - left + 'px')
}
$('colour').onclick = () => showColours($('colours').hidden)
// a click anywhere else closes the popup
window.addEventListener('pointerdown', e => { if (!e.target.closest('#colours, #colour')) showColours(false) })
$('hex').oninput = e => { if (hex(e.target.value)) pick(e.target.value) }
$('colourReset').onclick = () => pick(null)
paint()

window.addEventListener('message', ({ data: message }) => {
  const { action: name, data } = message || {}
  if (name === 'show') {
    state.texts = data.texts || {}
    state.edit = !!data.edit
    serverLook = { accent: data.accent, accentText: data.accentText }
    paint()
    state.serverSide = data.side
    placePanel()
    Object.assign(state, { locale: data.locale || 'en', distance: data.distance, key: data.key, switches: data.switches, ace: data.ace !== false })
    if (!ticked && Array.isArray(data.columns) && data.columns.length) {
      unticked.clear()
      Object.keys(COLUMNS).filter(k => !data.columns.includes(k)).forEach(k => unticked.add(k))
    }
    $('markers').checked = !!data.markers
    $('edit').hidden = $('mapsTab').hidden = $('ybnsTab').hidden = !data.edit
    $('panel').hidden = false
    $('return').hidden = !data.back
    translate()
    fillResources()
    render()
  } else if (name === 'unmark') {
    $('markers').checked = false
  } else if (name === 'reveal') {
    reveal(data)
  } else if (name === 'pictures') {
    state.pictures = data
    render()
  } else if (name === 'close') {
    showColours(false)
    $('panel').hidden = true
  } else if (name === 'results') {
    // long lists arrive in parts; the first carries the summary
    if (data.summary) { state.summary = tidy(data.summary, ['escrowed', 'errors', 'restart', 'hides', 'backups']); state.pending = [] }
    state.pending.push(...arr(data.list).map(c => tidy(c, ['items', 'fixes', 'text'])))
    if (data.done) {
      state.list = state.pending
      state.pending = []
      fillResources()
      fillFound()
      // a finding that is gone must not stay drawn
      if (state.lit) highlight(state.list.some(c => c.id === state.lit && c.area) ? state.lit : null)
      // the fixed finding is gone: the next one opens, and takes the keyboard
      const after = state.after, left = after && new Map(visible().map(c => [c.id, c]))
      const next = after && !left.has(after.id) && after.next.find(id => left.has(id))
      if (after) state.after = null
      if (next) {
        state.open.delete(after.id)
        state.open.add(next)
        if (left.get(next).area) highlight(next)
      }
      render()
      if (next) {
        const head = [...$('content').querySelectorAll('li[data-id]')].find(li => li.dataset.id === next)?.querySelector('.head')
        head?.focus()
        head?.scrollIntoView({ block: 'nearest' })
      }
      if ($('markers').checked) sendMarkers()
    }
  } else if (name === 'progress') {
    setBusy(true)
    $('status').textContent = t('Scanning %d of %d: %s', data.done, data.total, data.resource)
    $('bar').hidden = false
    Object.assign($('bar'), { max: data.total, value: data.done })
  } else if (name === 'maps') {
    state.maps = arr(data)
    // a map that is gone must not stay open
    if (state.map && !state.maps.some(m => m.resource === state.map.resource && m.rel === state.map.rel)) state.map = null
    render()
  } else if (name === 'mapProps') {
    if (state.map && state.map.resource === data.resource && state.map.rel === data.rel) {
      state.map.list = arr(data.list)
      state.map.total = data.total
      render()
    }
  } else if (name === 'ybns') {
    // an empty list arrives as an object
    state.ybns = arr(data)
    render()
  } else if (name === 'back') {
    $('return').hidden = false
  } else if (name === 'far') {
    state.far = data || null
    render()
  } else if (name === 'world') {
    for (const r of arr(data)) state.world[`${r.resource}/${r.rel}`] = r
    const asked = state.checking
    state.checking = null
    render()
    // the answer can be below the fold
    if (asked) $('content').querySelector(`[data-verdict="${CSS.escape(asked)}"]`)?.scrollIntoView({ block: 'nearest' })
  } else if (name === 'xray') {
    xray.data = data || null
    $('xray').hidden = !data
  } else if (name === 'camera') {
    drawXray(data)
  } else if (name === 'menu') {
    showContext(data)
  } else if (name === 'values') {
    showValues(data)
  } else if (name === 'paint') {
    showPaint(data)
  } else if (name === 'dismiss') {
    $('context').hidden = $('values').hidden = $('paint').hidden = true
  } else if (name === 'copy') {
    copyText(data)
  } else if (name === 'notice') {
    notice(data)
  } else if (name === 'idle') {
    setBusy(false)
    render()
  }
})

$('scan').onclick = () => { setBusy(true); $('status').textContent = t('Scanning...'); $('bar').hidden = false; $('bar').removeAttribute('value'); send('scan') }
$('close').onclick = () => send('close')
$('return').onclick = () => send('goback')
// the right button outside the menu turns the camera while it is held
addEventListener('mousedown', e => { if (e.button === 2 && !e.target.closest('#panel, .pop')) send('look', { on: true }) })
addEventListener('mouseup', e => { if (e.button === 2) send('look', { on: false }) })
const COLUMNS = { severity: 'Severity', kind: 'Kind', title: 'Title', resources: 'Resources', files: 'Files', details: 'Details', position: 'Position' }
const COLUMNS_KEY = 'quackconflict.columns'
const unticked = new Set()
// the admin's own ticks, else what config.lua exports
let ticked = false
try {
  const own = JSON.parse(localStorage.getItem(COLUMNS_KEY))
  if (Array.isArray(own)) { own.forEach(k => unticked.add(k)); ticked = true }
} catch {}
function fillColumns() {
  $('columns').replaceChildren(el('small', { textContent: t('Columns in the .csv, .txt and copied list:') }), ...Object.entries(COLUMNS).map(([key, label]) => el('label', { className: 'check' },
    el('input', { type: 'checkbox', checked: !unticked.has(key), onchange: e => {
      e.target.checked ? unticked.delete(key) : unticked.add(key)
      ticked = true
      try { localStorage.setItem(COLUMNS_KEY, JSON.stringify([...unticked])) } catch {}
    } }),
    el('span', { textContent: t(label) }))))
}

// what to export: the list as filtered on screen, and the ticked columns
function report(copy) {
  const list = visible()
  if (state.list.length && !list.length) return toast(t('Nothing matches these filters.'))
  setBusy(true)
  send('export', {
    copy,
    ids: list.length < state.list.length ? list.map(c => c.id) : null,
    columns: unticked.size ? Object.keys(COLUMNS).filter(k => !unticked.has(k)) : null
  })
}
$('export').onclick = () => report(false)
$('copy').onclick = () => report(true)

// the clipboard API is not available to game menus, a selected text box is
function copyText(text) {
  const box = el('textarea', { value: text })
  document.body.append(box)
  box.select()
  const done = document.execCommand('copy')
  box.remove()
  toast(t(done ? 'Copied to the clipboard.' : 'Could not copy.'), done)
}
// a held Enter repeats: it must not be the second press of a question
addEventListener('keydown', e => { if (e.repeat && e.key === 'Enter') e.preventDefault() }, true)
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!$('colours').hidden) return showColours(false)
    if (!$('context').hidden) return answer('menu', {})
    if (!$('values').hidden || !$('paint').hidden) return answer('values', {})
    send('close')
  }
  const writing = e.target.matches && e.target.matches('input:not([type=checkbox]):not([type=range]), textarea, select')
  if (e.key === '/' && !writing && !$('filters').hidden) {
    e.preventDefault()
    $('search').focus()
  }
  // up and down walk the findings
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !writing && state.tab === 'list') {
    const heads = [...$('content').querySelectorAll('.head')]
    if (heads.length) {
      e.preventDefault()
      const card = e.target.closest && e.target.closest('li[data-id]')
      const at = card ? heads.indexOf(card.querySelector('.head')) + (e.key === 'ArrowDown' ? 1 : -1) : 0
      heads[Math.max(0, Math.min(heads.length - 1, at))].focus()
    }
  }
  // not while typing: there it undoes the typing
  if (e.ctrlKey && e.key.toLowerCase() === 'z' && !(writing && e.target.tagName !== 'SELECT') && !(e.target.closest && e.target.closest('.pop')) && !state.busy) {
    e.preventDefault()
    if (!e.repeat) undoLast()
  }
})
document.querySelectorAll('nav button[data-tab]').forEach(b => {
  b.onclick = () => {
    state.tab = b.dataset.tab
    if (state.tab === 'maps' || state.tab === 'ybns') send(state.tab)
    document.querySelectorAll('nav button[data-tab]').forEach(n => { n.classList.toggle('active', n === b); n.setAttribute('aria-current', n === b) })
    $('content').scrollTop = 0
    render()
  }
})
for (const id of ['search', 'severity', 'kind', 'resource', 'type', 'ignored', 'grouped']) $(id).addEventListener('input', () => { state.limit = PAGE; render(); if ($('markers').checked) sendMarkers() })
$('markers').onchange = sendMarkers
$('edit').onclick = () => send('edit', {})
{
  const b = $('dedupeAll')
  let timer, confirmed, armedAt
  // a changed filter takes the question back: the answer would be about another list
  for (const id of ['search', 'severity', 'kind', 'resource', 'type', 'ignored']) $(id).addEventListener('input', () => { clearTimeout(timer); b.classList.remove('armed'); render() })
  b.onclick = () => {
    if (!b.classList.contains('armed')) {
      b.classList.add('armed')
      armedAt = Date.now()
      const { copies, props, list } = safe()
      confirmed = list.map(c => c.id)
      b.textContent = t('Take out %d copies, hide %d props?', copies, props)
      timer = setTimeout(() => { b.classList.remove('armed'); render() }, 3000)
      return
    }
    if (Date.now() - armedAt < AGAIN) return
    clearTimeout(timer)
    b.classList.remove('armed')
    change({ action: 'dedupeAll', ids: confirmed })
  }
}
fillFound()
$('paint').onsubmit = e => {
  e.preventDefault()
  const form = $('paint')
  const type = Number(form.elements.surface.value)
  if (type !== Number(form.dataset.type)) try { localStorage.setItem(RECENT, JSON.stringify([type, ...recent().filter(i => i !== type)].slice(0, 5))) } catch {}
  const flags = [...$('flags').querySelectorAll('input:checked')].reduce((n, b) => n | Number(b.value), 0)
  // only what was ticked or unticked here: the chosen faces keep their other flags
  const changed = flags ^ Number(form.dataset.flags)
  answer('values', { type: type === Number(form.dataset.type) ? undefined : type, set: flags & changed, clear: ~flags & changed })
}
$('paint').querySelector('button[type=button]').onclick = () => answer('values', {})
send('ready')
