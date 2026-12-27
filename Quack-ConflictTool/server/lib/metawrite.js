// Edits the META resources of .ymap and .ytyp files. A file is read into a tree of nodes
// { hash, key, data, refs }: `data` is the struct's bytes with its pointers blanked, `refs` maps a byte
// offset in the struct to what the pointer there leads to. write() lays the whole tree out again.
// Anything not understood throws: a wrong guess would damage someone's only copy of a map.
(() => {
globalThis.QCT = globalThis.QCT || {}

const BASE = 0x50000000, HEADER = 0x70, BLOCK_LIMIT = 0x4000
const POINTERS = 0x07, CHARS = 0x10, ARRAY_INFO = 0x100

// data types: size in bytes, and how get/set reach the value
const num = (size, kind) => ({ size, get: (b, o) => b[`read${kind}`](o), set: (b, o, v) => b[`write${kind}`](v, o) })
const vec = n => ({
    size: 16,
    get: (b, o) => Array.from({ length: n }, (_, i) => b.readFloatLE(o + 4 * i)),
    set: (b, o, v) => v.forEach((x, i) => b.writeFloatLE(x, o + 4 * i)),
})
const i8 = num(1, 'Int8'), u8 = num(1, 'UInt8'), u16 = num(2, 'UInt16LE'), i32 = num(4, 'Int32LE'), u32 = num(4, 'UInt32LE')
const TYPES = {
    0x01: u8, 0x10: i8, 0x11: u8, 0x12: num(2, 'Int16LE'), 0x13: u16, 0x14: i32, 0x15: u32, 0x21: num(4, 'FloatLE'),
    0x33: vec(3), 0x34: vec(4), 0x4a: u32, 0x60: i8, 0x62: i32, 0x63: u32, 0x64: u16, 0x65: u32,
}

const need = (ok, what) => { if (!ok) throw new Error(`cannot rewrite this file safely: ${what}`) }
const align = n => Math.ceil(n / 16) * 16

function entriesOf(struct) {
    const out = []
    for (let o = 0; o < struct.entries.length; o += 16) {
        const e = struct.entries
        out.push({ name: e.readUInt32LE(o), offset: e.readInt32LE(o + 4), type: e[o + 8], info: e.readInt16LE(o + 10), key: e.readUInt32LE(o + 12) })
    }
    return out
}

function read(data) {
    // a resource pointer: 0x50000000 + offset in the low word, nothing in the high word
    const at = (o, length) => {
        const p = data.readUInt32LE(o) - BASE
        need(data.readUInt32LE(o + 4) === 0 && p >= 0 && p + length <= data.length, 'a header pointer is out of range')
        return p
    }
    const table = (ptr, count, size) => {
        if (!count) return []
        const p = at(ptr, count * size)
        return Array.from({ length: count }, (_, i) => data.subarray(p + i * size, p + (i + 1) * size))
    }
    need(data.length >= HEADER && data.readUInt32LE(0x10) === 0x50524430 && data.readUInt16LE(0x14) === 0x79, 'not a META resource')
    // copied to the output as they are, so none of them may be a pointer
    need([0x0c, 0x18, 0x24, 0x2c, 0x34, 0x3c, 0x44].every(o => data.readUInt32LE(o) === 0) &&
        data.readUInt16LE(0x4e) === 0 && data.subarray(0x50, HEADER).every(v => !v), 'an unknown header field is set')
    need(data.readBigUInt64LE(0x38) === 0n, 'it has a name block')

    // struct infos are 32 bytes with the entries pointer at 16, enum infos 24 bytes with it at 8
    const infos = (ptr, count, size, ptrAt, countAt, entrySize) => new Map(table(ptr, count, size).map(raw => {
        const n = raw.readUInt16LE(countAt)
        const p = n ? at(raw.byteOffset - data.byteOffset + ptrAt, n * entrySize) : 0
        const head = Buffer.from(raw)
        head.fill(0, ptrAt, ptrAt + 8)
        return [head.readUInt32LE(0), { head, ptrAt, entries: Buffer.from(data.subarray(p, p + n * entrySize)) }]
    }))
    const tree = {
        header: Buffer.from(data.subarray(0, HEADER)),
        structs: infos(0x20, data.readUInt16LE(0x48), 32, 16, 30, 16),
        enums: infos(0x28, data.readUInt16LE(0x4a), 24, 8, 16, 8),
    }
    // the game's own files point at an encrypted blob here; CodeWalker drops it on saving, and so does this
    tree.header.fill(0, 0x40, 0x48)

    const blocks = table(0x30, data.readUInt16LE(0x4c), 16).map(raw => {
        const length = raw.readInt32LE(4)
        need(length >= 0, 'a data block has a negative size')
        const p = at(raw.byteOffset - data.byteOffset + 8, length)
        return { type: raw.readUInt32LE(0), bytes: data.subarray(p, p + length), used: new Uint8Array(length) }
    })

    // every byte may be reached once only
    const claim = (block, offset, length) => {
        need(offset + length <= block.bytes.length, 'data runs past its block')
        for (let i = offset; i < offset + length; i++) {
            need(!block.used[i], 'two pointers share the same data')
            block.used[i] = 1
        }
        return block.bytes.subarray(offset, offset + length)
    }
    // reads the pointer at buf[o] and blanks it
    const follow = (buf, o) => {
        const p = buf.readUInt32LE(o)
        need(buf.readUInt32LE(o + 4) === 0, 'a data pointer has its high word set')
        buf.fill(0, o, o + 4)
        if (!p) return null
        const block = blocks[(p & 0xfff) - 1]
        need(block, 'a pointer names a block that does not exist')
        return { block, offset: p >>> 12 }
    }

    const node = (hash, block, offset) => {
        const struct = tree.structs.get(hash)
        need(struct && block.type === hash, 'a struct is not where its type says')
        const size = struct.head.readUInt32LE(24)
        need(size > 0, 'an empty struct')
        const out = { hash, key: struct.head.readUInt32LE(4), data: Buffer.from(claim(block, offset, size)), refs: new Map() }
        walk(out, hash, 0)
        return out
    }
    const pointee = p => p && node(p.block.type, p.block, p.offset)

    function walk(out, hash, start) {
        const struct = tree.structs.get(hash)
        need(struct, 'a struct definition is missing')
        const entries = entriesOf(struct)
        for (const e of entries) {
            if (e.name === ARRAY_INFO) continue
            const o = start + e.offset
            const fits = n => need(e.offset >= 0 && o + n <= out.data.length, 'a field lies outside its struct')
            if (TYPES[e.type]) fits(TYPES[e.type].size === 16 ? 12 : TYPES[e.type].size)
            else if (e.type === 0x05) walk(out, e.key, o)
            else if (e.type === 0x40) fits(e.key)
            else if (e.type === 0x50) {
                const item = entries[e.info]
                need(item && TYPES[item.type], 'an inline array of an unknown type')
                fits(e.key * TYPES[item.type].size)
            } else if (e.type === 0x07) {
                fits(8)
                const p = follow(out.data, o)
                if (p) out.refs.set(o, { kind: 'node', node: pointee(p) })
            } else if (e.type === 0x59) {
                fits(8)
                const p = follow(out.data, o)
                // the pointer has no length of its own: the struct's dataSize (occluder meshes) holds it
                if (p) {
                    const size = entries.find(x => x.name === QCT.joaatCase('dataSize'))
                    need(size && size.type === 0x15 && TYPES[p.block.type], 'a data block of unknown length')
                    need(p.offset === 0 && p.block.bytes.length === out.data.readUInt32LE(start + size.offset), 'a data block of an unexpected size')
                    out.refs.set(o, { kind: 'data', type: p.block.type, raw: Buffer.from(claim(p.block, 0, p.block.bytes.length)) })
                }
            } else if (e.type === 0x44 || e.type === 0x52) {
                fits(16)
                const count = out.data.readUInt16LE(o + 8)
                need(out.data.readUInt16LE(o + 10) >= count, 'an array is longer than its capacity')
                const p = follow(out.data, o)
                if (!p) {
                    need(!count, 'an array has a length but no data')
                } else if (e.type === 0x44) {
                    need(p.block.type === CHARS, 'a string is not in a text block')
                    out.refs.set(o, { kind: 'chars', raw: Buffer.from(claim(p.block, p.offset, count)) })
                } else {
                    need(count, 'an empty array with a pointer')
                    const item = entries[e.info]
                    need(item, 'an array without an element type')
                    out.refs.set(o, array(item, p, count))
                }
            } else need(false, `unknown field type 0x${e.type.toString(16)}`)
        }
    }

    function array(item, { block, offset }, count) {
        if (item.type === 0x05) {
            const struct = tree.structs.get(item.key)
            need(struct && block.type === item.key, 'an array of an unknown struct')
            const size = struct.head.readUInt32LE(24)
            return { kind: 'structs', items: Array.from({ length: count }, (_, i) => node(item.key, block, offset + i * size)) }
        }
        if (item.type === 0x07) {
            need(block.type === POINTERS, 'a pointer array is not in a pointer block')
            const slots = Buffer.from(claim(block, offset, count * 8))
            return { kind: 'ptrs', items: Array.from({ length: count }, (_, i) => pointee(follow(slots, i * 8))) }
        }
        const type = TYPES[item.type], stored = TYPES[block.type]
        need(type && stored && stored.size === type.size, 'an array of an unknown type')
        return { kind: 'prim', type: block.type, raw: Buffer.from(claim(block, offset, count * type.size)) }
    }

    const rootBlock = blocks[data.readInt32LE(0x1c) - 1]
    need(rootBlock, 'there is no root block')
    tree.root = node(rootBlock.type, rootBlock, 0)
    // whatever was not reached would be lost on writing: only padding may be left over
    need(blocks.every(b => b.bytes.every((v, i) => !v || b.used[i])), 'it holds data this tool does not understand')
    return tree
}

// Packs the chunks into resource pages, none straddling a page. All pages are 16 units of `base`
// except the last, which may be 1, 2, 4 or 8. The first chunk (the header) lands at offset 0.
function paginate(chunks) {
    let full = 0x2000
    // at most 127 pages fit in the flags, and first-fit needs under two per `full` bytes
    const total = chunks.reduce((sum, c) => sum + align(c.length), 0)
    while (full < Math.max(...chunks.map(c => c.length)) || total > full * 63) full *= 2
    const pages = []
    for (const chunk of chunks) {
        let page = pages.find(p => p.used + chunk.length <= full)
        if (!page) pages.push(page = { used: 0, chunks: [] })
        page.chunks.push({ chunk, at: page.used })
        page.used += align(chunk.length)
    }
    // the emptiest page goes last and shrinks, but the first one stays first
    if (pages.length > 1) {
        const least = pages.slice(1).reduce((a, b) => (b.used < a.used ? b : a))
        pages.push(...pages.splice(pages.indexOf(least), 1))
    }
    const base = full / 16, last = pages[pages.length - 1]
    let units = 1
    while (units * base < last.used) units *= 2
    const fulls = pages.length - (units < 16 ? 1 : 0)
    const shift = Math.log2(base / 0x200)
    need(fulls <= 127 && shift <= 15, 'the file is too large')
    const bit = { 8: 24, 4: 25, 2: 26, 1: 27 }[units]
    const systemFlags = (shift | (fulls << 17) | (bit ? 1 << bit : 0)) >>> 0
    let size = 0
    for (const page of pages) {
        for (const c of page.chunks) c.chunk.address = size + c.at
        size += page === last ? units * base : full
    }
    return { systemFlags, size, count: pages.length }
}

function write(tree) {
    const blocks = [], open = new Map(), links = []
    // room for `length` bytes in a block of this type; returns where and the pointer to it.
    // `own` gives it a block to itself: a data block is read whole.
    const place = (type, length, own) => {
        let b = own ? null : open.get(type)
        if (!b || align(b.length) + length > BLOCK_LIMIT) {
            blocks.push(b = { type, exact: own, length: 0, parts: [], id: blocks.length + 1 })
            if (!own) open.set(type, b)
        }
        const offset = align(b.length)
        need(blocks.length <= 0xfff && offset <= 0xfffff, 'the file is too large')
        const buf = Buffer.alloc(length)
        b.parts.push({ offset, buf })
        b.length = offset + length
        return { buf, pointer: (b.id | (offset << 12)) >>> 0 }
    }

    const fill = (node, into) => {
        node.data.copy(into)
        for (const [o, ref] of [...node.refs].sort((a, b) => a[0] - b[0])) {
            let pointer = 0, count
            if (ref.kind === 'node') {
                pointer = one(ref.node)
            } else if (ref.kind === 'data') {
                const room = place(ref.type, ref.raw.length, true)
                ref.raw.copy(room.buf)
                pointer = room.pointer
            } else if (ref.kind === 'chars') {
                const room = place(CHARS, ref.raw.length + 1)
                ref.raw.copy(room.buf)
                pointer = room.pointer
            } else if (ref.kind === 'prim') {
                need(TYPES[ref.type] && ref.raw.length % TYPES[ref.type].size === 0, 'a bad array')
                count = ref.raw.length / TYPES[ref.type].size
                if (count) {
                    const room = place(ref.type, ref.raw.length)
                    ref.raw.copy(room.buf)
                    pointer = room.pointer
                }
            } else if (ref.kind === 'ptrs') {
                count = ref.items.length
                if (count) {
                    const room = place(POINTERS, count * 8)
                    ref.items.forEach((n, i) => room.buf.writeUInt32LE(one(n), i * 8))
                    pointer = room.pointer
                }
            } else {
                need(ref.kind === 'structs', 'an unknown reference')
                count = ref.items.length
                if (count) {
                    const { hash, data } = ref.items[0]
                    need(tree.structs.has(hash) && ref.items.every(n => n.hash === hash && n.data.length === data.length), 'mixed structs in one array')
                    const room = place(hash, count * data.length)
                    ref.items.forEach((n, i) => fill(n, room.buf.subarray(i * data.length, (i + 1) * data.length)))
                    pointer = room.pointer
                }
            }
            into.writeUInt32LE(pointer, o)
            if (count !== undefined && into.readUInt16LE(o + 8) !== count) {
                need(count <= 0xffff, 'an array is too long')
                into.writeUInt16LE(count, o + 8)
                into.writeUInt16LE(count, o + 10)
            }
        }
    }
    function one(node) {
        if (!node) return 0
        need(tree.structs.has(node.hash), 'a struct definition is missing')
        const room = place(node.hash, node.data.length)
        fill(node, room.buf)
        return room.pointer
    }
    const rootBlock = one(tree.root) & 0xfff

    const header = Buffer.from(tree.header)
    const chunks = [header]
    const chunk = buf => { if (buf.length) chunks.push(buf); return buf }
    // `links` are pointers to fill in once every chunk has its address
    const link = (from, o, to) => { if (to.length) links.push([from, o, to]); else from.writeUInt32LE(0, o) }

    const infoTable = (map, ptr, size) => {
        const all = [...map.values()]
        const out = chunk(Buffer.concat(all.map(i => i.head), all.length * size))
        all.forEach((info, i) => link(out.subarray(i * size), info.ptrAt, chunk(Buffer.from(info.entries))))
        link(header, ptr, out)
    }
    infoTable(tree.structs, 0x20, 32)
    infoTable(tree.enums, 0x28, 24)

    const index = chunk(Buffer.alloc(blocks.length * 16))
    link(header, 0x30, index)
    blocks.forEach((b, i) => {
        const bytes = chunk(Buffer.alloc(align(b.length)))
        for (const p of b.parts) p.buf.copy(bytes, p.offset)
        index.writeUInt32LE(b.type, i * 16)
        index.writeInt32LE(b.exact ? b.length : bytes.length, i * 16 + 4)
        link(index.subarray(i * 16), 8, bytes)
    })
    header.writeInt32LE(rootBlock, 0x1c)
    header.writeUInt16LE(tree.structs.size, 0x48)
    header.writeUInt16LE(tree.enums.size, 0x4a)
    header.writeUInt16LE(blocks.length, 0x4c)

    // the page list has one slot per page, so its size depends on the result
    let pages, info, slots = 0
    do {
        info = Buffer.alloc(16 + 8 * ++slots)
        pages = paginate([header, info, ...chunks.slice(1)])
    } while (pages.count > slots)
    info[8] = pages.count
    link(header, 0x08, info)

    for (const [from, o, to] of links) {
        from.writeUInt32LE(BASE + to.address, o)
        from.writeUInt32LE(0, o + 4)
    }
    const data = Buffer.alloc(pages.size)
    for (const c of [header, info, ...chunks.slice(1)]) c.copy(data, c.address)
    return { data, systemFlags: pages.systemFlags }
}

function field(tree, structHash, name) {
    const struct = tree.structs.get(structHash)
    const hash = QCT.joaatCase(name)
    return struct && entriesOf(struct).find(e => e.name === hash)
}

function access(tree, node, name) {
    const f = field(tree, node.hash, name)
    need(f && TYPES[f.type], `no plain field called ${name}`)
    return { f, type: TYPES[f.type] }
}
const get = (tree, node, name) => {
    const { f, type } = access(tree, node, name)
    return type.get(node.data, f.offset)
}
const set = (tree, node, name, value) => {
    const { f, type } = access(tree, node, name)
    type.set(node.data, f.offset, value)
}

const prims = (type, raw) => ({ kind: 'prim', type, raw })

function values(ref) {
    need(ref.kind === 'prim' && TYPES[ref.type].size === 4, 'not a list of hashes')
    return Array.from({ length: ref.raw.length / 4 }, (_, i) => ref.raw.readUInt32LE(i * 4))
}

const clone = node => node && {
    hash: node.hash,
    key: node.key,
    data: Buffer.from(node.data),
    refs: new Map([...node.refs].map(([o, r]) => [o, {
        ...r,
        ...(r.items && { items: r.items.map(clone) }),
        ...(r.node && { node: clone(r.node) }),
        ...(r.raw && { raw: Buffer.from(r.raw) }),
    }])),
}

// equal for two nodes only when everything under them is equal, wherever it sits in its file
function digest(node) {
    const plain = n => n && [n.hash, n.key, n.data.toString('base64'), [...n.refs].sort((a, b) => a[0] - b[0]).map(([o, r]) =>
        [o, r.kind, r.type, r.items ? r.items.map(plain) : r.node ? plain(r.node) : r.raw.toString('base64')])]
    return JSON.stringify(plain(node))
}

// Struct field names are left out: files from different tools name one LOD light field differently.
function layout(info, kind) {
    const entries = Buffer.from(info.entries)
    if (kind === 'structs') for (let o = 0; o < entries.length; o += 16) entries.writeUInt32LE(0, o)
    return Buffer.concat([info.head, entries])
}

// brings the definitions of `other` along, so its nodes can be moved into `tree`
function adoptInfos(tree, other) {
    for (const kind of ['structs', 'enums']) {
        for (const [hash, theirs] of other[kind]) {
            const mine = tree[kind].get(hash)
            if (!mine) tree[kind].set(hash, theirs)
            else need(layout(mine, kind).equals(layout(theirs, kind)), 'the two files define a struct differently')
        }
    }
}

QCT.metawrite = { read, write, field, get, set, prims, values, clone, digest, adoptInfos }
})()
