// The readers against broken input, and the RSC7 writers.
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { QCT } = require('../load')

const { rsc7, meta, ymap, ytyp, ybn } = QCT
const file = rel => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'resources', 'map_a', 'stream', rel))
const SAMPLES = [['map_a.ymap', ymap.parse], ['a_types.ytyp', ytyp.parse], ['area.ybn', ybn.parse]]

let seed = 1
const next = () => (seed = (seed * 48271) % 2147483647)
const random = n => Buffer.from({ length: n }, () => next() & 0xff)
// a parser may return or throw an Error, nothing else
const safe = (parse, buf) => {
    try {
        parse(buf)
    } catch (e) {
        assert.ok(e instanceof Error || typeof e.message === 'string', String(e))
    }
}

test('truncated, random and bent files are refused cleanly', { timeout: 30000 }, () => {
    for (const [name, parse] of SAMPLES) {
        const whole = file(name), source = rsc7.parse(whole), { data } = source
        const repack = d => rsc7.pack({ version: source.version, graphicsFlags: 0 }, 0, d)
        for (let n = 0; n < whole.length; n++) assert.throws(() => parse(whole.subarray(0, n)), Error, `${name} cut at ${n}`)
        for (let n = 0; n < 0x400; n += 3) safe(parse, repack(data.subarray(0, n)))
        for (let i = 0; i < 300; i++) {
            safe(parse, random(i))
            safe(parse, Buffer.concat([whole.subarray(0, 16), random(i)]))
            safe(parse, repack(random(i * 8)))
            const bent = Buffer.from(data)
            for (let k = 0; k < 4; k++) bent.writeUInt16LE(next() & 0xffff, next() % (i % 2 ? 0x80 : bent.length - 1))
            safe(parse, repack(bent))
        }
    }
})

test('a meta whose structures share one huge field table is refused', () => {
    const d = Buffer.alloc(0x400000)
    d.writeUInt32LE(0x50000100, 0x20)
    d.writeUInt16LE(0xffff, 0x48)
    for (let i = 0; i < 0xffff; i++) {
        d.writeUInt32LE(0x50000000, 0x100 + i * 32 + 16)
        d.writeUInt16LE(0xffff, 0x100 + i * 32 + 30)
    }
    assert.throws(() => meta.parse(d), /too many fields/)
})

test('write keeps the header, and only takes data of the same length', () => {
    const whole = file('map_a.ymap'), parsed = rsc7.parse(whole)
    const out = rsc7.write(parsed, parsed.data)
    assert.deepStrictEqual(out.subarray(0, 16), whole.subarray(0, 16))
    assert.deepStrictEqual(rsc7.parse(out), parsed)
    assert.throws(() => rsc7.write(parsed, parsed.data.subarray(1)), /length/)
})

test('pack replaces the system segment and keeps the graphics one', () => {
    const flags = rsc7.onePageFlags(0x1000, 2), graphicsFlags = rsc7.onePageFlags(0x200, 11)
    const source = { version: 43, systemFlags: flags, graphicsFlags, data: Buffer.concat([random(0x1000), random(0x200)]) }
    const bigger = rsc7.onePageFlags(0x3000, 2), system = random(0x2100)
    const out = rsc7.parse(rsc7.pack(source, bigger, system))
    assert.deepStrictEqual([out.version, out.systemFlags, out.graphicsFlags], [43, bigger, graphicsFlags])
    assert.strictEqual(out.data.length, 0x4000 + 0x200)
    assert.ok(out.data.subarray(0, 0x2100).equals(system))
    assert.ok(out.data.subarray(0x4000).equals(source.data.subarray(0x1000)))
    assert.throws(() => rsc7.pack(source, flags, system), /fit/)
})

test('one page flags hold the size and the version nibble', () => {
    for (const size of [0, 1, 0x200, 0x201, 0x2000, 1000000, 0x200 * 2 ** 23]) {
        const flags = rsc7.onePageFlags(size, 11)
        assert.strictEqual(flags >>> 28, 11)
        assert.ok(rsc7.sizeFromFlags(flags) >= size && rsc7.sizeFromFlags(flags) <= Math.max(2 * size, size && 0x200), `${size}`)
    }
    assert.throws(() => rsc7.onePageFlags(0x200 * 2 ** 23 + 1, 0), RangeError)
    assert.strictEqual(rsc7.resolve(0x50000010, 0x2000), 0x10)
    assert.strictEqual(rsc7.resolve(0x60000010, 0x2000), 0x2010)
    assert.strictEqual(rsc7.resolve(0, 0x2000), -1)
})

test('collision counts as local when it comes within 20 m of its own origin', () => {
    require('../load')
    const at = (x, y, z, h = 1) => globalThis.QCT.ybn.local({ bmin: [x - h, y - h, z - h], bmax: [x + h, y + h, z + h] })
    assert.ok(at(0, 0, 0) && at(21, 0, 0) && at(0, 0, -21) && at(50, 0, 0, 40))
    assert.ok(!at(22, 0, 0) && !at(17, 17, 0) && !at(0, 0, 60))
})

test('the menu style uses only colours it defines', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'Quack-ConflictTool', 'html', 'style.css'), 'utf8')
    const missing = [...css.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]).filter(name => !css.includes(`${name}:`))
    assert.deepStrictEqual(missing, [])
})
