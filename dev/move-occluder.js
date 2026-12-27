// Test fixture: a game map with a two-triangle occluder mesh, its four corners moved to stand as a wall that faces
// south. CodeWalker cannot write such a mesh, and one built into a larger mesh's room hid nothing in the game.
// Usage: node move-occluder.js <in.ymap> <out.ymap> <x> <y> <z>, the middle of the wall's foot; 30 m wide, 20 m high
const fs = require('fs')
const path = require('path')
const { QCT } = require('./load')
const [from, to, ...at] = process.argv.slice(2)
const [x, y, z] = at.map(Number)
const res = QCT.rsc7.parse(fs.readFileSync(from)), data = Buffer.from(res.data)
const root = QCT.meta.parse(data)
const floats = (where, v) => v.forEach((n, i) => data.writeFloatLE(n, where + i * 4))
const min = [x - 15, y - 0.5, z], max = [x + 15, y + 0.5, z + 20]
const [wall, ...rest] = root.get('occludeModels')
if (wall.get('dataSize') !== 54 || wall.get('numVertsInBytes') !== 48) throw new Error('the first mesh is not one quad')
// the file's indices are 0 1 2, 2 3 0: in this order the face is seen from the south only
floats(wall.target('verts', 54), [x - 15, y, z, x + 15, y, z, x + 15, y, z + 20, x - 15, y, z + 20])
floats(wall.where('bmin'), min)
floats(wall.where('bmax'), max)
for (const end of ['streamingExtents', 'entitiesExtents']) {
    floats(root.where(`${end}Min`), min.map(v => v - 500))
    floats(root.where(`${end}Max`), max.map(v => v + 500))
}
data.writeUInt32LE(QCT.joaat(path.basename(to, '.ymap')) >>> 0, root.where('name'))
let out = QCT.rsc7.write(res, data)
const boxes = (root.get('boxOccluders') || []).map((_, i) => i)
if (boxes.length) out = QCT.experimental.zeroOccluders(out, boxes)
if (rest.length) out = QCT.experimental.zeroOccluderMeshes(out, rest.map((_, i) => i + 1))
fs.writeFileSync(to, out)
