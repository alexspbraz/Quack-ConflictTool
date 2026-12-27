-- Fills in any option missing from config.lua and loads the menu texts.
local function default(key, value)
    if type(Config[key]) ~= type(value) then Config[key] = value end
end

default('Locale', 'en')
default('Command', 'conflicttool')
default('RequireAce', true)
default('Side', 'right')
default('UpdateUrl', 'https://raw.githubusercontent.com/alexspbraz/Quack-ConflictTool/main/Quack-ConflictTool/fxmanifest.lua')
default('DoubleDistance', 0.5)
default('MloDistance', 15.0)
default('MaxPerKind', 200)
default('IgnoreResources', {})
default('MarkerDistance', 150.0)
default('BuryDepth', 0)
default('Experimental', {})
default('Key', '')
default('ExportColumns', {})

-- English is built in. Another file returns a table from the English text to its own.
-- a server message { key, ... } in the menu language; an argument that is itself a text is translated too
function Translate(texts, message)
    local out = {}
    for i, v in ipairs(message) do out[i] = type(v) == 'string' and texts[v] or v end
    return #out > 1 and out[1]:format(table.unpack(out, 2)) or out[1]
end

function Texts()
    -- a player can pick another language in the menu's settings
    local own = not IsDuplicityVersion() and GetResourceKvpString('qct_locale')
    local name = own or Config.Locale
    if name == 'en' then return {} end
    local file = name:match('^[%w_%-]+$') and LoadResourceFile(GetCurrentResourceName(), 'locales/' .. name .. '.lua')
    local chunk = file and load(file, 'locales/' .. name .. '.lua', 't', {})
    local ok, list = pcall(chunk or error)
    if ok and type(list) == 'table' then return list end
    print(('^3[Quack-ConflictTool] locales/%s.lua not found or not readable, English is used^7'):format(name))
    return {}
end
