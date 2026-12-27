// Every English text the menu, the client and the server can show.
const fs = require('fs')
const path = require('path')
const RES = path.join(__dirname, '..', 'Quack-ConflictTool')
const read = f => fs.readFileSync(path.join(RES, f), 'utf8')

const unquote = s => s.replace(/\\(['"\\])/g, '$1')
const grab = (text, re) => [...text.matchAll(re)].map(m => unquote(m[2]))
const Q = `(['"])((?:\\\\.|(?!\\1).)*)\\1`

module.exports = function strings() {
    const app = read('html/app.js')
    const html = read('html/index.html')
    const detect = read('server/detect.js')
    const main = read('server/main.js')
    const block = (name) => app.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\}`))[1]
    const out = [
        ...grab(app, new RegExp(`\\bt\\(\\s*${Q}`, 'g')),
        ...grab(block('KINDS'), new RegExp(`:\\s*${Q}`, 'g')),
        ...grab(block('SEVERITY'), new RegExp(`:\\s*${Q}`, 'g')),
        ...grab(block('EXPERIMENTAL'), new RegExp(`:\\s*${Q}`, 'g')),
        ...grab(block('LEGEND'), new RegExp(`:\\s*${Q}`, 'g')),
        ...grab(block('WHAT'), new RegExp(`:\\s*${Q}`, 'g')),
        ...grab(block('SWITCHES'), new RegExp(`:\\s*${Q}`, 'g')),
        ...[...html.matchAll(/data-t(?:p)?="([^"]*)"/g)].map(m => m[1]),
        // ['text', args] rows of a conflict
        ...grab(detect, new RegExp(`\\[\\[?\\s*${Q},`, 'g')).filter(s => s.includes(' ')),
        ...grab(detect, new RegExp(`\\[\\[${Q}\\]`, 'g')),
        ...grab(main, new RegExp(`notice\\(\\s*(?:global\\.)?\\w+,\\s*${Q}`, 'g')),
        ...grab(main, new RegExp(`report\\(src, out, ${Q}`, 'g')),
        ...grab(read('server/maperrors.js').match(/const DETAIL = \{([\s\S]*?)\n\}/)[1], new RegExp(`:\\s*${Q}`, 'g')),
        // the texture texts are the ones with a %s
        ...grab(read('server/textures.js'), /(')([^'\n]*%s[^'\n]*)'/g),
        // status words under each file
        'escrowed', 'likely loads', 'outside stream', 'identical copy', 'overridden', 'unreadable', 'keeps', 'second copy', 'occluder', 'interior'
    ]
    return [...new Set(out)]
}

if (require.main === module) console.log(module.exports().join('\n'))
