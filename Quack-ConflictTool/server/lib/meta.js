// Resource META (ymap, ytyp): the file carries a table of its structures (field name hashes, offsets, types),
// so fields are read by name. Data lives in typed blocks; a pointer is a block number and an offset in it.
(() => {
globalThis.QCT = globalThis.QCT || {}

const T = {
    bool: 0x01, structure: 0x05, structPointer: 0x07, int8: 0x10, uint8: 0x11, int16: 0x12, uint16: 0x13,
    int32: 0x14, uint32: 0x15, float: 0x21, vec3: 0x33, vec4: 0x34, hash: 0x4a, array: 0x52,
    byteEnum: 0x60, intEnum: 0x62, shortFlags: 0x63, intFlags: 0x64, intFlags2: 0x65
}
// type code -> [bytes, reader]
const READ = {
    [T.bool]: [1, (d, o) => d.readUInt8(o) !== 0],
    [T.int8]: [1, (d, o) => d.readInt8(o)],
    [T.uint8]: [1, (d, o) => d.readUInt8(o)],
    [T.byteEnum]: [1, (d, o) => d.readUInt8(o)],
    [T.int16]: [2, (d, o) => d.readInt16LE(o)],
    [T.uint16]: [2, (d, o) => d.readUInt16LE(o)],
    [T.shortFlags]: [2, (d, o) => d.readUInt16LE(o)],
    [T.int32]: [4, (d, o) => d.readInt32LE(o)],
    [T.intEnum]: [4, (d, o) => d.readInt32LE(o)],
    [T.uint32]: [4, (d, o) => d.readUInt32LE(o)],
    [T.intFlags]: [4, (d, o) => d.readUInt32LE(o)],
    [T.intFlags2]: [4, (d, o) => d.readUInt32LE(o)],
    [T.hash]: [4, (d, o) => d.readUInt32LE(o)],
    [T.float]: [4, (d, o) => d.readFloatLE(o)],
    [T.vec3]: [12, (d, o) => [d.readFloatLE(o), d.readFloatLE(o + 4), d.readFloatLE(o + 8)]],
    [T.vec4]: [16, (d, o) => [d.readFloatLE(o), d.readFloatLE(o + 4), d.readFloatLE(o + 8), d.readFloatLE(o + 12)]]
}

const bad = what => new Error(`bad resource meta: ${what}`)

// returns the root structure. A structure has name (hash of its type) and get(field name), which gives
// a number, boolean, vector, structure, list, or undefined for a field the file does not have.
function parse(data) {
    // a system pointer to count entries of size bytes, as an offset that is known to fit
    const table = (at, count, size) => {
        const off = QCT.rsc7.resolve(data.readUInt32LE(at), 0)
        if (count && (off < 0 || off + count * size > data.length)) throw bad('table outside the file')
        return off
    }
    const rows = (at, count, size, fn) => Array.from({ length: count }, (_, i) => fn(at + i * size))

    const root = data.readInt32LE(0x1c)
    const infoCount = data.readUInt16LE(0x48), blockCount = data.readUInt16LE(0x4c)

    // structures of a hostile file can all point at one big field table
    let fieldsLeft = data.length >> 4
    const infos = new Map()
    for (const [name, info] of rows(table(0x20, infoCount, 32), infoCount, 32, o => {
        const count = data.readUInt16LE(o + 30)
        if ((fieldsLeft -= count) < 0) throw bad('too many fields')
        const fields = new Map()
        const list = rows(table(o + 16, count, 16), count, 16, e => ({
            name: data.readUInt32LE(e), offset: data.readUInt32LE(e + 4), type: data.readUInt8(e + 8),
            ref: data.readUInt16LE(e + 10), key: data.readUInt32LE(e + 12)
        }))
        for (const f of list) fields.set(f.name, f)
        return [data.readUInt32LE(o), { size: data.readInt32LE(o + 24), list, fields }]
    })) infos.set(name, info)

    const blocks = rows(table(0x30, blockCount, 16), blockCount, 16, o => {
        const length = data.readUInt32LE(o + 4)
        return { name: data.readUInt32LE(o), length, at: table(o + 8, length, 1) }
    })

    // meta pointer: low 12 bits block number (from 1), next 20 the offset in that block
    const follow = (at, bytes) => {
        const v = data.readUInt32LE(at)
        const block = blocks[(v & 0xfff) - 1], offset = v >>> 12
        if (!block || offset + bytes > block.length) throw bad('pointer outside its block')
        return { block, at: block.at + offset }
    }

    function struct(name, at) {
        const info = infos.get(name)
        if (!info) throw bad('unknown structure')
        return {
            name,
            at,
            data,
            // where a field sits in the data, for changing its value in place
            where(field) {
                const f = info.fields.get(QCT.joaatCase(field))
                return f && at + f.offset
            },
            // where the raw bytes a pointer field names sit in the data, known to hold `bytes` of them
            target(field, bytes) {
                const f = info.fields.get(QCT.joaatCase(field))
                return f && follow(at + f.offset, bytes).at
            },
            get(field) {
                const f = info.fields.get(QCT.joaatCase(field))
                return f && value(info, f, at + f.offset)
            }
        }
    }

    function value(info, f, at) {
        if (READ[f.type]) return READ[f.type][1](data, at)
        if (f.type === T.structure) return struct(f.key, at)
        if (f.type === T.structPointer) {
            if (!(data.readUInt32LE(at) & 0xfff)) return null
            const hit = follow(at, 0)
            const target = infos.get(hit.block.name)
            if (!target || hit.at + target.size > hit.block.at + hit.block.length) throw bad('structure outside its block')
            return struct(hit.block.name, hit.at)
        }
        if (f.type !== T.array) return undefined
        // pointer (8), count (2), capacity (2)
        const count = data.readUInt16LE(at + 8)
        if (!count) return []
        const item = info.list[f.ref]
        if (!item || item.type === T.array) throw bad('array without an item type')
        const size = item.type === T.structure ? (infos.get(item.key) || {}).size
            : item.type === T.structPointer ? 8 : (READ[item.type] || [])[0]
        if (!(size > 0)) throw bad('array of an unknown type')
        const start = follow(at, count * size).at
        return rows(start, count, size, o => value(info, item, o))
    }

    const block = blocks[root - 1]
    const info = block && infos.get(block.name)
    if (!info || info.size > block.length) throw bad('no root structure')
    return struct(block.name, block.at)
}

// the root of a .ymap or .ytyp, checked to be the expected type
function open(buf, type) {
    const root = parse(QCT.rsc7.parse(buf).data)
    if (root.name !== QCT.joaatCase(type)) throw new Error(`not a ${type} file`)
    return root
}

QCT.meta = { parse, T, open }
})()
