// Texture list of a GTA V gen8 .ytd (name, size, format, mips, hash of the top level's pixels).
(() => {
const crypto = require('crypto')
globalThis.QCT = globalThis.QCT || {}

// D3D format codes; anything else is reported as its number
const FORMATS = { 0x31545844: 'DXT1', 0x33545844: 'DXT3', 0x35545844: 'DXT5', 0x31495441: 'ATI1', 0x32495441: 'ATI2', 0x20374342: 'BC7', 21: 'A8R8G8B8', 22: 'X8R8G8B8', 25: 'A1R5G5B5', 28: 'A8', 32: 'A8B8G8R8', 50: 'L8' }

// one 4x4 block of DXT1, DXT3 or DXT5 into rgba at (x, y)
function block(src, at, format, out, width, height, x, y) {
    const colours = format === 'DXT1' ? at : at + 8
    const a = src.readUInt16LE(colours), b = src.readUInt16LE(colours + 2)
    const rgb = c => [(c >> 11) * 255 / 31, ((c >> 5) & 63) * 255 / 63, (c & 31) * 255 / 31]
    const p = [rgb(a), rgb(b)], four = format !== 'DXT1' || a > b
    p.push(p[0].map((v, i) => four ? (2 * v + p[1][i]) / 3 : (v + p[1][i]) / 2))
    p.push(four ? p[0].map((v, i) => (v + 2 * p[1][i]) / 3) : [0, 0, 0])
    const bits = src.readUInt32LE(colours + 4)
    let alpha = () => 255
    if (format === 'DXT3') alpha = i => ((src.readUInt8(at + (i >> 1)) >> ((i & 1) * 4)) & 15) * 17
    if (format === 'DXT5') {
        const a0 = src.readUInt8(at), a1 = src.readUInt8(at + 1), ramp = [a0, a1]
        if (a0 > a1) for (let i = 1; i < 7; i++) ramp.push(((7 - i) * a0 + i * a1) / 7)
        else { for (let i = 1; i < 5; i++) ramp.push(((5 - i) * a0 + i * a1) / 5); ramp.push(0, 255) }
        const codes = src.readUIntLE(at + 2, 6)
        alpha = i => ramp[Math.floor(codes / 8 ** i) % 8]
    }
    for (let i = 0; i < 16; i++) {
        const px = x + (i & 3), py = y + (i >> 2)
        if (px >= width || py >= height) continue
        const index = (bits >>> (i * 2)) & 3
        const o = (py * width + px) * 4
        for (let k = 0; k < 3; k++) out[o + k] = p[index][k]
        out[o + 3] = format === 'DXT1' && !four && index === 3 ? 0 : alpha(i)
    }
}

QCT.ytd = {
    // the textures of a file unpacked once: its list, and small pictures of them
    open(buf) {
        const res = QCT.rsc7.parse(buf), list = read(res)
        return { list, picture: (name, max) => picture(res, list, name, max) }
    },
    picture(buf, name, max) { return this.open(buf).picture(name, max) },
    parse(buf) { return read(QCT.rsc7.parse(buf)) }
}

// a small rgba picture of one texture, from the first mip no wider than `max`. null for a format not decoded here.
function picture({ systemFlags, data }, list, name, max = 128) {
        const i = list.findIndex(t => t.name === name)
        if (i < 0) return null
        const system = QCT.rsc7.sizeFromFlags(systemFlags)
        const ptr = off => QCT.rsc7.resolve(data.readUInt32LE(off), system)
        const t = ptr(ptr(0x30) + i * 8)
        const format = FORMATS[data.readUInt32LE(t + 0x58)]
        const bgra = format === 'A8R8G8B8' || format === 'X8R8G8B8'
        const size = { DXT1: 8, DXT3: 16, DXT5: 16 }[format]
        if (!size && !bgra) return null
        let width = data.readUInt16LE(t + 0x50), height = data.readUInt16LE(t + 0x52), at = ptr(t + 0x70)
        let bytes = data.readUInt16LE(t + 0x56) * height
        for (let l = data.readUInt8(t + 0x5d); l > 1 && Math.max(width, height) > max; l--) {
            at += bytes
            bytes = Math.floor(bytes / 4)
            width = Math.max(width >> 1, 1)
            height = Math.max(height >> 1, 1)
        }
        // a texture without mips is too large to send: no picture
        if (Math.max(width, height) > max) return null
        if (at + (bgra ? width * height * 4 : Math.ceil(width / 4) * Math.ceil(height / 4) * size) > data.length) throw new Error('bad pixel data in texture dictionary')
        const rgba = Buffer.alloc(width * height * 4)
        if (bgra) {
            for (let o = 0; o < rgba.length; o += 4) {
                rgba[o] = data[at + o + 2]
                rgba[o + 1] = data[at + o + 1]
                rgba[o + 2] = data[at + o]
                rgba[o + 3] = format === 'X8R8G8B8' ? 255 : data[at + o + 3]
            }
        } else {
            for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4, at += size) block(data, at, format, rgba, width, height, x, y)
        }
        return { width, height, rgba }
}

function read({ version, systemFlags, data }) {
        if (version !== 13) throw new Error(`not a gen8 texture dictionary (version ${version})`)
        const system = QCT.rsc7.sizeFromFlags(systemFlags) // pixels sit in the graphics segment, after it
        const ptr = off => {
            const at = QCT.rsc7.resolve(data.readUInt32LE(off), system)
            if (at < 0 || at >= data.length) throw new Error('bad pointer in texture dictionary')
            return at
        }
        const count = data.readUInt16LE(0x38)
        const list = count ? ptr(0x30) : 0
        const out = []
        let hashed = 0
        for (let i = 0; i < count; i++) {
            const t = ptr(list + i * 8)
            const at = ptr(t + 0x28)
            // names are capped so a hostile file cannot make 65535 huge strings
            const name = data.subarray(at, at + 256)
            const end = name.indexOf(0)
            const code = data.readUInt32LE(t + 0x58)
            const levels = data.readUInt8(t + 0x5d)
            // stored size: stride * height for the top level, a quarter for each mip after it
            const top = data.readUInt16LE(t + 0x56) * data.readUInt16LE(t + 0x52)
            let level = top
            let bytes = 0
            for (let l = 0; l < levels; l++, level = Math.floor(level / 4)) bytes += level
            const pixels = ptr(t + 0x70)
            // entries of a hostile file can all point at the same big block
            hashed += top
            if (pixels + top > data.length || hashed > 2 * data.length) throw new Error('bad pixel data in texture dictionary')
            out.push({
                name: name.toString('utf8', 0, end < 0 ? name.length : end),
                width: data.readUInt16LE(t + 0x50),
                height: data.readUInt16LE(t + 0x52),
                format: FORMATS[code] || String(code),
                levels,
                bytes,
                hash: crypto.createHash('md5').update(data.subarray(pixels, pixels + top)).digest('hex')
            })
        }
        return out
}
})()
