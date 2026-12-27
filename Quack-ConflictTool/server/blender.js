// "Prepare for Blender": copies of every file a finding involves, what to do with them, and a script that opens
// them with Sollumz. For fixes the game cannot do. The originals are only read.
(() => {
const fs = require('fs')
const path = require('path')
const QCT = globalThis.QCT

const INTERIOR = new Set(['mlo-overlap', 'occluder'])
const EXTS = new Set(['ytd', 'ytyp', 'ydr', 'ydd', 'yft', 'ybn', 'ymap'])

QCT.blenderable = c => (c.kind === 'collision-overlap' || INTERIOR.has(c.kind) ||
    (c.kind === 'duplicate' && ['ybn', 'ydr', 'ydd', 'yft'].includes(c.ext))) && c.items.some(i => !i.escrowed)

// the finding's own files, and what they need beside them: all of a resource's map files for an interior,
// otherwise the textures and collision of the same name and the resource's type files
function wanted(scan, conflict) {
    const found = new Map()
    const add = f => found.set(`${f.resource}\n${f.rel}`, f)
    // the copy that loads goes first
    const items = [...conflict.items].sort((a, b) => a.tags.includes('overridden') - b.tags.includes('overridden'))
    for (const item of items) {
        const own = scan.files.filter(f => f.resource === item.resource && EXTS.has(f.name.split('.').pop().toLowerCase()))
        const file = own.find(f => f.rel === item.rel)
        if (!file) continue
        add(file)
        const base = file.name.slice(0, file.name.lastIndexOf('.')).toLowerCase()
        // a model may take textures from any dictionary of its resource, and a fragment has a _hi twin
        const model = conflict.kind === 'duplicate' && conflict.ext !== 'ybn'
        const stem = f => f.name.slice(0, f.name.lastIndexOf('.')).toLowerCase()
        own.filter(f => f.inStream && (INTERIOR.has(conflict.kind) || f.name.toLowerCase().endsWith('.ytyp') ||
            (model && (f.name.toLowerCase().endsWith('.ytd') || stem(f) === `${base}_hi`)) ||
            (conflict.kind === 'duplicate' && stem(f) === base))).forEach(add)
    }
    return [...found.values()]
}

function steps(conflict, copied, locked, merges) {
    const what = conflict.text.map(([key, ...args]) => args.reduce((s, a) => s.replace(/%[sd]/, () => a), key))
    return [`# ${conflict.title}`, '', ...what, '',
        '## Files', '', 'Copies. The originals on the server are untouched.', '',
        ...copied.map(f => `- \`${f.copy}\` from resource \`${f.resource}\`, \`${f.rel}\`${f.tags.length ? ` (${f.tags.join(', ')})` : ''}`),
        ...(locked.length ? ['', 'Locked (escrowed) files, not copied, only their author can change them:', '',
            ...locked.map(f => `- \`${f.resource}/${f.rel}\``)] : []),
        ...(merges ? ['', '## Merged for you', '',
            'Double-click `fix.cmd` (or run `blender --background --python fix.py`). Blender merges the copies into',
            '`fixed/`. Put your `original.ybn` (the game file, saved with CodeWalker) here first and what a map cut',
            'out stays cut out. Then go to step 4 with that file.'] : []),
        '', '## Steps', '',
        '1. On a PC with Blender and the Sollumz extension, double-click `open.cmd`, or run `blender --python open.py`.',
        '   Each resource gets its own collection, the copy that loads first.',
        '   A file Blender cannot open is named in the console (Window > Toggle System Console): use CodeWalker for it.',
        '2. Fix it there. Check that textures are on the models, a shared texture file may need to be added by hand.',
        '3. Export with Sollumz (native, Gen8) into a new folder, so these copies stay as your backup.',
        '   Blender may add `.001` to the second copy of a name: rename the exported file back.',
        ...(conflict.kind === 'duplicate'
            ? ['4. Put the result at the path listed above in one resource, and remove the other copy (Disable in the menu).']
            : ['4. These are different maps: put each file you changed back at its own path, and remove nothing.',
                '   An interior is moved by its position in the `.ymap`.']),
        '5. Restart the server and scan again.', '',
        '## With CodeWalker instead', '',
        '1. Open the RPF Explorer, turn on Edit mode and browse to this folder. Work on a second copy of it.',
        '2. `.ymap` and `.ytyp`: open, change the XML, save.',
        '3. `.ybn`, `.ydr`, `.ydd`, `.yft`, `.ytd`: right click, Export XML, change it, then Import XML in place of the file.',
        '4. To move an interior by eye: in the world view, open the `.ymap` in the Project window, select the interior,',
        '   move it and save.',
        '5. Put the files back as in step 4 above, restart the server and scan again.', ''].join('\n')
}

const cmd = (args, after) => ['@echo off', 'if not defined BLENDER set "BLENDER=C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe"',
    `"%BLENDER%" ${args}`, after, ''].join('\r\n')

// fix.py and what it needs, for two or more copies of one collision file: the copy that loads first
function mergeScript(conflict, copied, dir, scripts) {
    if (conflict.kind !== 'duplicate' || conflict.ext !== 'ybn') return false
    const parsed = copied.filter(f => f.copy.toLowerCase().endsWith('.ybn') && conflict.items.some(i => i.resource === f.resource && i.rel === f.rel))
        .map(f => [f, QCT.ybn.parse(fs.readFileSync(path.join(dir, f.copy)))])
    // interior collision sits around 0,0,0: merged into world collision it makes no sense
    if (parsed.length < 2 || new Set(parsed.map(([, b]) => QCT.ybn.local(b))).size > 1) return false
    fs.writeFileSync(path.join(dir, 'fix.json'), JSON.stringify({ copies: parsed.map(([f, b]) => ({ resource: f.resource, copy: f.copy, shapes: b.tris })) }, null, 2))
    for (const name of ['fix.py', 'merge_collision.py', 'sollumz_setup.py']) fs.copyFileSync(path.join(scripts, name), path.join(dir, name))
    fs.writeFileSync(path.join(dir, 'fix.cmd'), cmd('--background --python-exit-code 1 --python "%~dp0fix.py"', 'pause'))
    return true
}

// writes the package into `dir` and says how many files went in
QCT.blenderPack = (scan, conflict, rootOf, dir, scripts) => {
    const copied = [], locked = [], taken = new Set()
    for (const f of wanted(scan, conflict)) {
        const data = fs.readFileSync(QCT.inside(rootOf(f.resource), f.rel))
        if (data.toString('latin1', 0, 4) !== 'RSC7') { locked.push(f); continue }
        // no 'stream' folder in the copy: nothing here must ever look like a resource to the server
        let copy = `${f.resource}/${f.rel.replace(/(^|\/)stream\//gi, '$1')}`
        while (taken.has(copy.toLowerCase())) copy = copy.replace(/\/([^/]*)$/, '/_$1')
        taken.add(copy.toLowerCase())
        fs.mkdirSync(path.dirname(path.join(dir, copy)), { recursive: true })
        fs.writeFileSync(path.join(dir, copy), data)
        const item = conflict.items.find(i => i.resource === f.resource && i.rel === f.rel)
        copied.push({ resource: f.resource, rel: f.rel, copy, tags: item ? item.tags : [] })
    }
    if (!copied.length) throw new Error('every file of this is locked (escrowed), nothing to open')
    fs.writeFileSync(path.join(dir, 'files.json'), JSON.stringify(copied, null, 2))
    const merges = mergeScript(conflict, copied, dir, scripts)
    fs.writeFileSync(path.join(dir, 'STEPS.md'), steps(conflict, copied, locked, merges))
    for (const name of ['open.py', 'keep_both_sides.py']) fs.copyFileSync(path.join(scripts, name), path.join(dir, name))
    fs.writeFileSync(path.join(dir, 'open.cmd'), cmd('--python "%~dp0open.py"', 'if errorlevel 1 pause'))
    return { copied: copied.length, locked: locked.length }
}
})()
