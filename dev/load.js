// Loads the resource's server scripts in manifest order, outside FiveM.
const path = require('path')
const RES = path.join(__dirname, '..', 'Quack-ConflictTool')
for (const f of ['lib/joaat', 'lib/rsc7', 'lib/meta', 'lib/metawrite', 'lib/ymap', 'lib/ytyp', 'lib/ybn', 'lib/ytd', 'scan', 'detect', 'maperrors', 'textures', 'fix', 'experimental', 'pick', 'occluders', 'collision', 'ybnedit', 'ybnmerge', 'drawable', 'blender']) {
    require(path.join(RES, 'server', f + '.js'))
}
module.exports = { QCT: globalThis.QCT, RES, DEFAULTS: { doubleDistance: 0.5, mloDistance: 15, maxPerKind: 200 } }
