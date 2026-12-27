// Test fixture: a copy of a .yft whose drawn model stands dx metres further east, everything else byte for byte, so
// the game test can tell it apart after a merge. Usage: node shift-yft.js <in.yft> <out.yft> <dx>
const fs = require('fs')
const { QCT } = require('./load')
const [from, to, dx] = process.argv.slice(2)
const res = QCT.rsc7.parse(fs.readFileSync(from))
const data = Buffer.from(res.data), system = QCT.rsc7.sizeFromFlags(res.systemFlags)
const at = o => QCT.rsc7.resolve(data.readUInt32LE(o), system)
const shift = o => data.writeFloatLE(data.readFloatLE(o) + Number(dx), o)
const d = at(0x30), done = new Set()
for (const lod of [0x50, 0x58, 0x60, 0x68]) {
    if (!data.readUInt32LE(d + lod)) continue
    const list = at(d + lod)
    for (let m = 0; m < data.readUInt16LE(list + 8); m++) {
        const model = at(at(list) + m * 8), n = data.readUInt16LE(model + 0x10)
        for (let b = 0; b < (n > 1 ? n + 1 : n); b++) for (const o of [0, 16]) shift(at(model + 0x18) + b * 32 + o)
        for (let g = 0; g < n; g++) {
            const buffer = at(at(at(model + 8) + g * 8) + 0x18), vertices = at(buffer + 0x10)
            if (done.has(vertices)) continue
            done.add(vertices)
            const stride = data.readUInt16LE(buffer + 0x08)
            for (let v = 0; v < data.readUInt32LE(buffer + 0x18); v++) shift(vertices + v * stride)
        }
    }
}
for (const o of [d + 0x20, d + 0x30, d + 0x40, 0x20]) shift(o) // the drawable's sphere and box, the fragment's sphere
fs.writeFileSync(to, QCT.rsc7.pack(res, res.systemFlags, data.subarray(0, system), data.subarray(system)))
