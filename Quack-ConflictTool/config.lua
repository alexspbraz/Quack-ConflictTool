Config = {}

-- Menu language: locales/<name>.lua. [default: 'en'] 'pt-pt' is included.
Config.Locale = 'en'

-- Chat command that opens the menu. [default: 'conflicttool']
Config.Command = 'conflicttool'

-- Only players with the ace 'quackconflict' can use the tool. [default: true]
-- false lets EVERY player on the server open it and disable or rewrite your map files. Use it on a private
-- test server only.
Config.RequireAce = true

-- Side of the screen the menu sits on: 'right' or 'left'. [default: 'right']
Config.Side = 'right'

-- Accent colour of the menu, #rrggbb. Each player can pick another in the menu. [default: '#ff7ac8']
Config.UiAccent = '#ff7ac8'
-- Text on top of the accent colour, change the two together so it stays readable. [default: '#2b0a1c']
Config.UiAccentText = '#2b0a1c'

-- Two copies of a prop closer than this, in metres, count as placed twice. [default: 0.5] Keep it small:
-- above 1.0, fences and kerbs that only touch get reported.
Config.DoubleDistance = 0.5

-- Size, in metres, assumed for an interior when neither its ytyp nor its ymap gives bounds. [default: 15.0]
Config.MloDistance = 15.0

-- Most conflicts listed per kind, so a large server does not flood the menu. [default: 200]
Config.MaxPerKind = 200

-- Resources never scanned, by name. [default: {}] Example: { 'my_base_map' }
Config.IgnoreResources = {}

-- EXPERIMENTAL features rewrite map files. All [default: false]. Every change is backed up and can be undone,
-- but try one on a test server first: a file the tool wrote has not been proven in every map.
Config.Experimental = {
    buryProps = false, -- move doubled props far below the map in the second file
    disableOccluders = false, -- give occluder boxes that cover another map's interior no size
    mergeYmaps = false, -- add the props and LOD lights only the losing copy has to the copy that loads
    dedupeArchetypes = false, -- remove object definitions from the second ytyp that the first has
    editProps = false, -- world editor (props, occluders), Maps and Collision tabs: rewrites .ymap and .ybn
    renameModels = false, -- give a different model under a taken name a new one, in its own resource's maps
    mergeCollision = false, -- join two different .ybn of one name; walls one creator cut away can come back
    mergeModels = false, -- join two different .ydd/.ydr/.yft of one name into one file holding both
    moveInteriors = false, -- move one of two overlapping interiors; also needs editProps
}

-- How far down, in metres, a buried prop goes. [default: 0] 0 works it out per prop: 100 m past its own draw
-- distance (1000 m when no scanned file says it). Set a number only if a buried prop still shows from somewhere.
-- A buried prop always ends at least 200 m under height zero.
Config.BuryDepth = 0

-- Key that opens the menu. [default: ''] Empty: no key, each admin can set one in Settings > Key Bindings >
-- FiveM. Example: 'F7'
Config.Key = ''

-- Columns of the .csv, .txt and copied reports, in order. [default: all] Any of: severity, kind, title, resources,
-- files, details, position
Config.ExportColumns = { 'severity', 'kind', 'title', 'resources', 'files', 'details', 'position' }

-- Markers and highlight boxes are drawn when closer than this, in metres. [default: 150.0]
Config.MarkerDistance = 150.0

-- At start the server reads this file and says in its console when it names a newer version. [default: below]
-- '' turns the check off. It stays silent when the address cannot be read.
Config.UpdateUrl = 'https://raw.githubusercontent.com/alexspbraz/Quack-ConflictTool/main/Quack-ConflictTool/fxmanifest.lua'
