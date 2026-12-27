// RSC7 container: a 16 byte header, then raw deflate of the system segment followed by the graphics segment.
// The two flag words give the size of each segment in pages; their top nibbles hold the resource version.
(() => {
const zlib = require('zlib')
globalThis.QCT = globalThis.QCT || {}

const MAGIC = 0x37435352
// far above any streamable asset: only there to stop a decompression bomb
const MAX_DATA = 256 * 1024 * 1024
// page count fields as [bit, width]; field n counts pages of 2^n base pages
const FIELDS = [[27, 1], [26, 1], [25, 1], [24, 1], [17, 7], [11, 6], [7, 4], [5, 2], [4, 1]]

function sizeFromFlags(flags) {
    let pages = 0
    FIELDS.forEach(([bit, width], n) => { pages += ((flags >>> bit) & ((1 << width) - 1)) << n })
    return pages * (0x200 << (flags & 15))
}

// flags for one page holding size bytes; nibble is this word's half of the version
function onePageFlags(size, nibble) {
    let flags = 0
    if (size > 0) {
        let e = 0
        while (0x200 * 2 ** e < size) e++
        const shift = Math.min(e, 15), field = e - shift
        if (field >= FIELDS.length) throw new RangeError(`resource too large: ${size} bytes`)
        flags = shift | (1 << FIELDS[field][0])
    }
    return (flags | ((nibble & 15) << 28)) >>> 0
}

function parse(buf) {
    if (buf.length < 16 || buf.readUInt32LE(0) !== MAGIC) throw new Error('not an RSC7 resource')
    return {
        version: buf.readUInt32LE(4),
        systemFlags: buf.readUInt32LE(8),
        graphicsFlags: buf.readUInt32LE(12),
        data: zlib.inflateRawSync(buf.subarray(16), { maxOutputLength: MAX_DATA })
    }
}

function file(version, systemFlags, graphicsFlags, data) {
    const head = Buffer.alloc(16)
    head.writeUInt32LE(MAGIC, 0)
    head.writeUInt32LE(version >>> 0, 4)
    head.writeUInt32LE(systemFlags >>> 0, 8)
    head.writeUInt32LE(graphicsFlags >>> 0, 12)
    return Buffer.concat([head, zlib.deflateRawSync(data, { level: 9 })])
}

// same layout, patched bytes
function write(parsed, data) {
    if (data.length !== parsed.data.length) throw new Error('the data changed length, use pack')
    return file(parsed.version, parsed.systemFlags, parsed.graphicsFlags, data)
}

// a new system segment; the graphics segment is the source's unless one is given
function pack(source, systemFlags, system, graphics) {
    const size = sizeFromFlags(systemFlags)
    const tail = graphics || (source.data ? source.data.subarray(sizeFromFlags(source.systemFlags)) : Buffer.alloc(0))
    let head = system
    // flags of size 0 leave the segments unmarked, so there is nothing to check or pad
    if (size) {
        if (system.length > size) throw new Error('the system data does not fit its flags')
        head = Buffer.alloc(size)
        system.copy(head)
    }
    return file(source.version, systemFlags, source.graphicsFlags, Buffer.concat([head, tail]))
}

// offset into data of a resource pointer (0x5....... system, 0x6....... graphics), -1 for anything else
function resolve(pointer, systemSize) {
    const segment = pointer >>> 28, offset = pointer & 0x0fffffff
    return segment === 5 ? offset : segment === 6 ? systemSize + offset : -1
}

QCT.rsc7 = { sizeFromFlags, onePageFlags, parse, write, pack, resolve }
})()
