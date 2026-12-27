fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'Quack-ConflictTool'
description 'Finds map conflicts between resources and fixes the safe ones, with backups'
version '1.0.0'

shared_scripts {
    'config.lua',
    'shared/framework.lua',
}

client_scripts { 'client/main.lua', 'client/hide.lua', 'client/highlight.lua', 'client/strips.lua', 'client/editor.lua', 'client/collision.lua' }

server_scripts {
    'server/bridge.lua',
    'server/lib/joaat.js',
    'server/lib/rsc7.js',
    'server/lib/meta.js',
    'server/lib/metawrite.js',
    'server/lib/ymap.js',
    'server/lib/ytyp.js',
    'server/lib/ybn.js',
    'server/lib/ytd.js',
    'server/scan.js',
    'server/detect.js',
    'server/maperrors.js',
    'server/textures.js',
    'server/fix.js',
    'server/experimental.js',
    'server/pick.js',
    'server/occluders.js',
    'server/collision.js',
    'server/ybnedit.js',
    'server/ybnmerge.js',
    'server/drawable.js',
    'server/blender.js',
    'server/main.js',
}

ui_page 'html/index.html'
files { 'html/index.html', 'html/style.css', 'html/app.js', 'locales/*.lua' }
