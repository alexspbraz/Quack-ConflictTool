-- Menu, markers and teleport. All decisions are taken on the server, which checks permission.
local open, markers, showMarkers = false, {}, false
local texts
local known = {} -- id of a finding -> its marker colour, model names, whether it can be edited
local hiddenNow = {} -- id of a finding whose doubled props are hidden
local reveal -- the finding the menu is to open on
local looking = false -- the world is being looked around in while the menu is up
local target -- the marker Go there went to
local trail -- after Go there: the listed places, for the next one and the way back to the menu
local cameFrom -- where the player stood before the first Go there
local waiting = {} -- the resources changed since the server loaded them
function RestartWaiting() return waiting end
-- where Back to where I was goes: kept before anything moves the player
function RememberPlace()
    cameFrom = cameFrom or GetEntityCoords(PlayerPedId())
    -- the menu can be open while the game moves the admin: its button shows at once
    SendNUIMessage({ action = 'back' })
end
-- the key a binding has now, as the player set it. Letters come as t_X, other keys as a number, read in game.
local NAMED = { b_194 = 'Up', b_195 = 'Down', b_196 = 'Left', b_197 = 'Right', b_198 = 'Delete', b_200 = 'Insert', b_201 = 'End',
    b_1000 = 'Shift', b_1002 = 'Tab', b_1003 = 'Enter', b_1004 = 'Backspace', b_1008 = 'Home', b_1009 = 'Page Up',
    b_1010 = 'Page Down', b_1012 = 'Caps Lock', b_1013 = 'Ctrl', b_2000 = 'Space' }
function KeyName(command, fallback)
    local shown = GetControlInstructionalButton(2, GetHashKey(command) | 0x80000000, true)
    return shown and (shown:match('^t_(.+)$') or NAMED[shown]) or fallback
end

local AMBER, RED = { 255, 170, 0 }, { 255, 60, 60 }
local SEVERITY = { high = { 180, 90, 255 }, medium = { 255, 122, 200 }, low = { 80, 170, 255 } }

local function colourOf(c)
    if c.kind == 'occluder' or c.kind == 'occluder-overlap' then return AMBER end
    if c.kind == 'collision-overlap' or c.ext == 'ybn' then return RED end
    return SEVERITY[c.sev]
end

-- the menu sends a marker as position, title and id: the rest comes from the results it was given
local function marker(pos, label, id, what)
    local k = known[id] or {}
    -- the game's font has no arrow: it draws an empty box
    return { x = pos[1] + 0.0, y = pos[2] + 0.0, z = pos[3] + 0.0, label = (tostring(label):gsub('→', '>')), id = id, what = what,
        colour = k.colour or SEVERITY.medium, names = k.names, kind = k.kind, sev = k.sev, ext = k.ext,
        editable = k.editable or false, ignored = k.ignored or false }
end

local function markerDistance()
    local own = GetResourceKvpInt('qct_distance')
    return own > 0 and own + 0.0 or Config.MarkerDistance
end

local function ui(action, data)
    SendNUIMessage({ action = action, data = data })
end

function CloseMenu()
    open, looking = false, false
    SetNuiFocus(false, false)
    ui('close')
end

RegisterCommand(Config.Command, function() TriggerServerEvent('qct:open') end, false)
RegisterKeyMapping(Config.Command, Translate(Texts(), { 'Open Quack ConflictTool' }), 'keyboard', Config.Key)

local function show()
    ui('show', { back = cameFrom ~= nil, locale = GetResourceKvpString('qct_locale') or Config.Locale, distance = markerDistance(), columns = Config.ExportColumns,
        key = KeyName(Config.Command), switches = Config.Experimental, ace = Config.RequireAce ~= false, texts = texts, side = Config.Side, accent = Config.UiAccent, accentText = Config.UiAccentText, markers = showMarkers, edit = Config.Experimental.editProps == true })
end

RegisterNetEvent('qct:show', function()
    open, BackToMenu, trail = true, false, nil
    texts = texts or Texts()
    SetNuiFocus(true, true)
    show()
end)

-- opened before the page had loaded: what was sent then is lost, ask the server for all of it again
RegisterNUICallback('ready', function(_, cb)
    cb({})
    if open then TriggerServerEvent('qct:open') end
end)

local function drawText(x, y, text)
    -- a text component holds 99: cut there, without leaving half of an accented letter
    if #text > 99 then text = text:sub(1, 99):gsub('[\194-\244][\128-\191]*$', '') end
    SetTextScale(0.30, 0.30)
    SetTextFont(4)
    SetTextCentre(true)
    SetTextOutline()
    BeginTextCommandDisplayText('STRING')
    AddTextComponentSubstringPlayerName(text)
    EndTextCommandDisplayText(x, y)
end

-- text on a dark plate: thin letters alone are lost against the sky and pale walls
local function plate(x, y, text)
    DrawRect(x, y + 0.012, 0.012 + 0.0047 * #text, 0.023, 0, 0, 0, 150)
    drawText(x, y, text)
end

local function drawLabel(x, y, z, text, under)
    SetDrawOrigin(x, y, z, 0)
    plate(0.0, 0.0, text)
    if under then plate(0.0, 0.024, under) end
    ClearDrawOrigin()
end

local function say(key)
    texts = texts or Texts()
    return texts[key] or key
end

-- the ball floats above the spot, so it does not cover what it points at
local LIFT = 1.0
local WORD = { high = 'High', medium = 'Medium', low = 'Low' }
local drawing, looked, lookedId = false, nil, nil -- looked: the marker in the middle of the screen
local pressedAt, chosen -- the right button's press, and the marker whose menu is up
local function drawMarkers()
    if drawing then return end
    drawing = true
    CreateThread(function()
        while showMarkers do
            local reach = markerDistance()
            local me = GetEntityCoords(PlayerPedId())
            local near, shown = false, {}
            -- the marker closest to the middle of the screen is the one looked at
            local best = 0.05 * 0.05
            looked = nil
            for _, m in ipairs(markers) do
                local far = #(me - vector3(m.x, m.y, m.z))
                if far < reach then
                    near = true
                    local r, g, b = m.colour[1], m.colour[2], m.colour[3]
                    local size = m.id == target and 0.6 or 0.35
                    local up = m.z + LIFT
                    -- close by, the ball would cover what it marks: the line and the label are enough there
                    if far >= 10.0 then
                        DrawMarker(28, m.x, m.y, up, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, size, size, size, r, g, b, 180, false, false, 2, false, nil, nil, false)
                    end
                    DrawLine(m.x, m.y, m.z, m.x, m.y, m.z + 8.0, r, g, b, 200)
                    local seen, sx, sy = GetScreenCoordFromWorldCoord(m.x, m.y, up)
                    local off = seen and (sx - 0.5) ^ 2 + (sy - 0.5) ^ 2
                    if off and off < best then looked, best = m, off end
                    shown[#shown + 1] = m
                end
            end
            -- the one looked at says its files, the others only how bad they are
            -- a label that would print over one already there is left out: its ball and line still show the spot
            local taken = {}
            local function free(m, text)
                local seen, x, y = GetScreenCoordFromWorldCoord(m.x, m.y, m.z + LIFT + 0.8)
                if not seen then return false end
                local half = 0.006 + 0.00235 * #text
                for _, t in ipairs(taken) do
                    if math.abs(x - t[1]) < half + t[3] and math.abs(y - t[2]) < 0.026 then return false end
                end
                taken[#taken + 1] = { x, y, half }
                return true
            end
            if looked then
                free(looked, looked.label)
                drawLabel(looked.x, looked.y, looked.z + LIFT + 0.8, looked.label, looked.what)
            end
            -- the game has 32 draw origins a frame, further labels would land in the wrong place
            local origins = looked and 1 or 0
            for _, m in ipairs(shown) do
                local word = say(WORD[m.sev] or 'Medium')
                if origins < 32 and m ~= looked and free(m, word) then
                    origins = origins + 1
                    drawLabel(m.x, m.y, m.z + LIFT + 0.8, word)
                end
            end
            if looked then
                if looked.names then plate(0.5, 0.54, looked.names) end
                if not (open or chosen or EditorOn()) then
                    plate(0.5, 0.566, say(IsPedArmed(PlayerPedId(), 7) and 'Put your weapon away for the menu' or 'Right click: menu'))
                end
            end
            -- exposed only on change: the loop runs at 0 ms while a marker is near
            if (looked and looked.id or nil) ~= lookedId then
                lookedId = looked and looked.id or nil
                LocalPlayer.state:set('qctLooked', looked and { id = looked.id, label = looked.label, names = looked.names,
                    colour = looked.colour, x = looked.x, y = looked.y, z = looked.z, editable = looked.editable } or false, false)
            end
            Wait(near and 0 or 500)
        end
        drawing, looked, lookedId = false, nil, nil
        LocalPlayer.state:set('qctLooked', false, false)
    end)
end

-- A right click on the marker looked at, outside the editor (it has its own right click). With a weapon in
-- hand the button aims, so nothing opens. It opens on release: opened on the press, the release would close it.
RegisterCommand('+qct_marker', function() pressedAt = GetGameTimer() end, false)
RegisterCommand('-qct_marker', function()
    local since = pressedAt
    pressedAt = nil
    if not (since and GetGameTimer() - since < 250 and showMarkers and looked) then return end
    if open or EditorOn() or IsNuiFocused() or IsPauseMenuActive() or IsPedArmed(PlayerPedId(), 7) then return end
    chosen = looked
    local items = {}
    local function item(id, label) items[#items + 1] = { id = id, label = say(label) } end
    local k = known[chosen.id]
    if #(GetEntityCoords(PlayerPedId()) - vector3(chosen.x, chosen.y, chosen.z)) > 10.0 then item('go', 'Go there') end
    if k and k.editable and Config.Experimental.editProps == true then item('edit', 'Edit in the world') end
    if k then item('open', 'Open in the menu') end
    if k and k.hide and not hiddenNow[chosen.id] then item('hide', 'Hide doubled props') end
    if k and not k.ignored then item('ignore', 'Ignore') end
    item('unmark', 'Hide markers')
    SetNuiFocus(true, true)
    ui('menu', { x = 0.5, y = 0.5, items = items })
end, false)
RegisterKeyMapping('+qct_marker', Translate(Texts(), { 'ConflictTool: %s', 'menu on the marker looked at' }), 'mouse_button', 'MOUSE_RIGHT')

-- the answer of that menu, handed on by the editor's callback. No choice: it was closed.
function MarkerChoice(choice)
    local m = chosen
    if not m then return end
    chosen = nil
    SetNuiFocus(false, false)
    if choice == 'unmark' then
        showMarkers = false
        LocalPlayer.state:set('qctMarkers', nil, false)
        ui('unmark') -- or the next scan's results would bring them back
    elseif choice == 'go' then
        target = m.id
        GoToFacing({ m.x, m.y, m.z })
    elseif choice == 'open' then
        reveal = m.id
        TriggerServerEvent('qct:open')
    elseif choice == 'hide' then
        TriggerServerEvent('qct:change', { action = 'hide', id = m.id })
    elseif choice == 'edit' then
        BackToMenu = false
        EditorList(nil)
        TriggerServerEvent('qct:editConflict', { id = m.id })
    elseif choice == 'ignore' then
        -- 'on': never takes an ignore back
        TriggerServerEvent('qct:change', { action = 'ignore', id = m.id, on = true })
    end
end

RegisterNetEvent('qct:results', function(list, summary, done)
    -- the list comes in parts, the first one carries the summary
    if summary then
        known, hiddenNow = {}, {}
        waiting = summary.restart or {}
        for _, h in ipairs(summary.hides or {}) do hiddenNow[h.id] = true end
    end
    for _, c in ipairs(list or {}) do
        local hide = false
        for _, fix in ipairs(c.fixes or {}) do hide = hide or fix.type == 'hide' end
        known[c.id] = { colour = colourOf(c), editable = c.editable, ignored = c.ignored, hide = hide,
            names = c.names and c.names[1] and table.concat(c.names, ', ') or nil,
            kind = c.kind, sev = c.sev, ext = c.ext }
        -- an ignored finding loses its marker at once; the page sends it again when it shows ignored ones
        if c.ignored then
            for i = #markers, 1, -1 do
                if markers[i].id == c.id then table.remove(markers, i) end
            end
        end
    end
    ui('results', { list = list, summary = summary, done = done })
    if done and reveal then
        ui('reveal', reveal)
        reveal = nil
    end
end)
RegisterNetEvent('qct:progress', function(done, total, resource) ui('progress', { done = done, total = total, resource = resource }) end)
RegisterNetEvent('qct:notice', function(message)
    if EditorNotice and EditorNotice(message) then return end
    if open then return ui('notice', message) end
    texts = texts or Texts()
    local text = Translate(texts, message)
    print('[Quack-ConflictTool] ' .. text)
    -- with menu and editor closed the admin looks at the game: a notification there, 99 bytes a piece
    BeginTextCommandThefeedPost('CELL_EMAIL_BCON')
    while #text > 0 do
        local piece = #text > 99 and text:sub(1, 99):gsub('[\194-\244][\128-\191]*$', '') or text
        AddTextComponentSubstringPlayerName(piece)
        text = text:sub(#piece + 1)
    end
    EndTextCommandThefeedPostTicker(false, false)
end)
RegisterNetEvent('qct:idle', function() ui('idle') end)

RegisterNUICallback('setting', function(data, cb)
    cb({})
    if data.name == 'locale' then
        if data.value == 'en' or data.value == 'pt-pt' then SetResourceKvp('qct_locale', data.value) end
        texts = Texts()
        if open then show() end
    elseif data.name == 'distance' then
        local metres = math.floor(tonumber(data.value) or 0)
        if metres >= 10 and metres <= 2000 then SetResourceKvpInt('qct_distance', metres) end
    end
end)

RegisterNUICallback('close', function(_, cb) CloseMenu() cb({}) end)
RegisterNUICallback('scan', function(_, cb) TriggerServerEvent('qct:scan') cb({}) end)
RegisterNUICallback('change', function(data, cb) TriggerServerEvent('qct:change', data) cb({}) end)
RegisterNUICallback('export', function(data, cb) TriggerServerEvent('qct:export', data) cb({}) end)
RegisterNUICallback('blender', function(data, cb) TriggerServerEvent('qct:blender', data.id) cb({}) end)
RegisterNetEvent('qct:copy', function(text) ui('copy', text) end)

RegisterNUICallback('markers', function(data, cb)
    markers = {}
    for _, m in ipairs(data.list or {}) do
        markers[#markers + 1] = marker(m.pos, m.label, m.id, m.what)
    end
    showMarkers = data.on == true
    if showMarkers then drawMarkers() end
    -- expose the marker list for the in-game tests
    LocalPlayer.state:set('qctMarkers', showMarkers and markers or nil, false)
    cb({})
end)

-- moves the player there, holding still until the ground is there
function GoTo(pos)
    local x, y, z = pos[1] + 0.0, pos[2] + 0.0, pos[3] + 1.0
    local ped = PlayerPedId()
    local vehicle = GetVehiclePedIsIn(ped, false)
    local body = vehicle ~= 0 and vehicle or ped
    FreezeEntityPosition(body, true)
    SetPedCoordsKeepVehicle(ped, x, y, z)
    local deadline = GetGameTimer() + 3000
    repeat
        RequestCollisionAtCoord(x, y, z)
        Wait(50)
    until HasCollisionLoadedAroundEntity(body) or GetGameTimer() > deadline
    FreezeEntityPosition(body, false)
end

-- lands 4 m short of the spot and faces it, so it is seen instead of stood on
function GoToFacing(pos)
    RememberPlace()
    GoTo({ pos[1], pos[2] - 4.0, pos[3] })
    SetEntityHeading(PlayerPedId(), 0.0)
    SetGameplayCamRelativeHeading(0.0)
end

function ClearTrail() trail = nil end

-- the hint after Go there: it and its two keys last until the menu is opened or the admin walks away
local LEFT = 100.0
local function drawTrail()
    local mine = trail
    CreateThread(function()
        while trail == mine do
            local at = mine.pos
            local far = #(GetEntityCoords(PlayerPedId()) - vector3(at[1], at[2], at[3]))
            -- the way there takes a moment: leaving counts only after arriving
            if far < LEFT then mine.there = true elseif mine.there then break end
            if not (open or EditorOn()) then
                plate(0.5, 0.94, say('[%s] back to the list   [%s] next conflict'):format(KeyName('qct_back', 'Backspace'), KeyName('qct_after', 'J')))
            end
            Wait(0)
        end
        if trail == mine then trail = nil end
    end)
end

local function onTrail() return trail and not (open or EditorOn() or IsNuiFocused() or IsPauseMenuActive()) end
RegisterCommand('qct_back', function()
    if not onTrail() then return end
    trail = nil
    TriggerServerEvent('qct:open')
end, false)
RegisterKeyMapping('qct_back', Translate(Texts(), { 'ConflictTool: %s', 'back to the list' }), 'keyboard', 'BACK')
RegisterCommand('qct_after', function()
    if not onTrail() or #trail.list == 0 then return end
    trail.at = trail.at % #trail.list + 1
    local next = trail.list[trail.at]
    trail.pos, trail.there = next.pos, false
    local there = false
    for _, m in ipairs(markers) do there = there or m.id == next.id end
    if not there then markers[#markers + 1] = marker(next.pos, next.label, next.id, next.what) end
    target = next.id
    GoToFacing(next.pos)
end, false)
RegisterKeyMapping('qct_after', Translate(Texts(), { 'ConflictTool: %s', 'next conflict' }), 'keyboard', 'J')

RegisterNUICallback('goto', function(data, cb)
    local pos = data.pos
    CloseMenu()
    -- the markers already up stay; this one stands out
    local there = false
    for _, m in ipairs(markers) do there = there or m.id == data.id end
    if not showMarkers then markers, there = {}, false end
    if not there then markers[#markers + 1] = marker(pos, data.label, data.id, data.what) end
    showMarkers, target = true, data.id
    drawMarkers()
    cb({})
    local at = 0
    for i, place in ipairs(data.list or {}) do
        if place.id == data.id then at = i end
    end
    trail = { list = data.list or {}, at = at, pos = pos }
    drawTrail()
    GoToFacing(pos)
end)

RegisterNUICallback('goback', function(_, cb)
    CloseMenu()
    cb({})
    if not cameFrom then return end
    local back = cameFrom
    cameFrom = nil
    GoTo({ back.x, back.y, back.z - 1.0 })
end)

-- 22: the right button held outside the panel turns the camera, the menu stays up
RegisterNUICallback('look', function(data, cb)
    cb({})
    if not data.on then
        looking = false
        return
    end
    if not open or looking then return end
    looking = true
    LocalPlayer.state:set('qctLooking', true, false) -- for the in-game tests
    SetNuiFocusKeepInput(true)
    SetNuiFocus(true, false)
    CreateThread(function()
        local since = GetGameTimer()
        while looking and GetGameTimer() - since < 30000 do
            DisableAllControlActions(0)
            EnableControlAction(0, 1, true)
            EnableControlAction(0, 2, true)
            if GetGameTimer() - since > 300 and not IsDisabledControlPressed(0, 25) then break end
            Wait(0)
        end
        looking = false
        LocalPlayer.state:set('qctLooking', false, false)
        SetNuiFocusKeepInput(false)
        if open then SetNuiFocus(true, true) end
    end)
end)

-- the map editor's lists
RegisterNUICallback('maps', function(_, cb) TriggerServerEvent('qct:maps') cb({}) end)
RegisterNUICallback('mapProps', function(data, cb) TriggerServerEvent('qct:mapProps', data) cb({}) end)
RegisterNUICallback('selectProp', function(data, cb) BackToMenu = true TriggerServerEvent('qct:selectProp', data) cb({}) end)
RegisterNUICallback('editConflict', function(data, cb) BackToMenu = true EditorList(data.ids) TriggerServerEvent('qct:editConflict', data) cb({}) end)
RegisterNetEvent('qct:maps', function(list) ui('maps', list) end)
RegisterNetEvent('qct:mapProps', function(data) ui('mapProps', data) end)

AddEventHandler('onResourceStop', function(resource)
    if resource == GetCurrentResourceName() and (open or chosen) then SetNuiFocus(false, false) end
end)
