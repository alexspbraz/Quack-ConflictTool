-- The collision view: the faces of one .ybn near the camera, in the colour of their surface. V draws them
-- through walls (the menu page does that: it is the only thing that draws over everything).
if not (Config.Experimental and Config.Experimental.editProps) then return end

local view, faces, asked, xray, sent -- the file shown, its faces, where they were asked from

local STRIDE = 13 -- nine coordinates, surface, flags, part, polygon
local picked, surfaces, count = {}, {}, 0 -- faces chosen one by one, whole surfaces chosen, how many of the first
local sweeping, erasing, brush = false, false, 1.0
local names = {} -- the game's surface names, from number 0

-- one steady colour per surface: hues far apart for neighbouring numbers
local colours = {}
local function colour(surface)
    if not colours[surface] then
        local h = (surface * 0.6180339887) % 1.0
        local function part(n)
            local k = (n + h * 6.0) % 6.0
            return math.floor(255 - 190 * math.max(0, math.min(k, 4 - k, 1)))
        end
        colours[surface] = { part(5), part(3), part(1) }
    end
    return colours[surface]
end

local function ask(pos)
    asked = pos
    TriggerServerEvent('qct:ybnMesh', { resource = view.resource, rel = view.rel, pos = { pos.x + 0.0, pos.y + 0.0, pos.z + 0.0 } })
end

local function key(i) return faces[i + 11] * 65536 + faces[i + 12] end
local function chosen(i) return picked[key(i)] ~= nil or surfaces[faces[i + 9]] ~= nil end

local function clear()
    picked, surfaces, count = {}, {}, 0
    LocalPlayer.state:set('qctFaces', 0, false)
end

-- the faces as they are shown: those of a bound being moved, where it would go
local function shown()
    local hit, nudge, turned = EditorMove()
    if not hit then return faces end
    local out = {}
    for i = 1, #faces, STRIDE do
        local mine = hit.part < 0 or faces[i + 11] == hit.part
        if hit.chosen then mine = hit.keys[faces[i + 11] * 65536 + faces[i + 12]] or hit.types[faces[i + 9]] or false end
        for k = 0, 6, 3 do
            local x, y, z = faces[i + k], faces[i + k + 1], faces[i + k + 2]
            if mine then
                if turned then
                    local q = turned
                    x, y, z = x - hit.pos[1], y - hit.pos[2], z - hit.pos[3]
                    local cx, cy, cz = q[2] * z - q[3] * y + q[4] * x, q[3] * x - q[1] * z + q[4] * y, q[1] * y - q[2] * x + q[4] * z
                    x, y, z = x + 2.0 * (q[2] * cz - q[3] * cy) + hit.pos[1], y + 2.0 * (q[3] * cx - q[1] * cz) + hit.pos[2],
                        z + 2.0 * (q[1] * cy - q[2] * cx) + hit.pos[3]
                end
                x, y, z = x + nudge[1], y + nudge[2], z + nudge[3]
            end
            out[i + k], out[i + k + 1], out[i + k + 2] = x, y, z
        end
        for k = 9, 12 do out[i + k] = faces[i + k] end
    end
    return out
end

local overlaid -- what the page was last given
local function overlay(on)
    local list, marks = on and shown() or nil, {}
    if on then
        for i = 1, #faces, STRIDE do
            if chosen(i) then marks[#marks + 1] = (i - 1) // STRIDE end
        end
    end
    SendNUIMessage({ action = 'xray', data = on and { faces = list, colours = colours, marks = marks } or false })
    sent, overlaid = on, GetGameTimer()
end

local CHOSEN = { 255, 240, 60 }
local function draw()
    local list = shown()
    local eye, rot = GetFinalRenderedCamCoord(), GetFinalRenderedCamRot(2)
    local pitch, head = math.rad(rot.x), math.rad(rot.z)
    local fx, fy, fz = -math.sin(head) * math.cos(pitch), math.cos(head) * math.cos(pitch), math.sin(pitch)
    local function ahead(k) return (list[k] - eye.x) * fx + (list[k + 1] - eye.y) * fy + (list[k + 2] - eye.z) * fz > 0.0 end
    for i = 1, #list, STRIDE do
        if ahead(i) or ahead(i + 3) or ahead(i + 6) then
        local marked = chosen(i)
        local c = marked and CHOSEN or colour(list[i + 9])
        local ax, ay, az, bx, by, bz = list[i], list[i + 1], list[i + 2], list[i + 3], list[i + 4], list[i + 5]
        local cx, cy, cz = list[i + 6], list[i + 7], list[i + 8]
        -- both windings: a face is drawn from one side only
        DrawPoly(ax, ay, az, bx, by, bz, cx, cy, cz, c[1], c[2], c[3], marked and 180 or 90)
        DrawPoly(ax, ay, az, cx, cy, cz, bx, by, bz, c[1], c[2], c[3], marked and 180 or 90)
        DrawLine(ax, ay, az, bx, by, bz, c[1], c[2], c[3], 200)
        DrawLine(bx, by, bz, cx, cy, cz, c[1], c[2], c[3], 200)
        end
    end
end

-- the nearest face the aim ray hits: its place in the list, and how far along the ray
local function aimed()
    if not faces then return end
    local o, d = EditorAim()
    local best, far = nil, math.huge
    for i = 1, #faces, STRIDE do
        local ax, ay, az = faces[i], faces[i + 1], faces[i + 2]
        local ux, uy, uz = faces[i + 3] - ax, faces[i + 4] - ay, faces[i + 5] - az
        local vx, vy, vz = faces[i + 6] - ax, faces[i + 7] - ay, faces[i + 8] - az
        local px, py, pz = d[2] * vz - d[3] * vy, d[3] * vx - d[1] * vz, d[1] * vy - d[2] * vx
        local det = ux * px + uy * py + uz * pz
        if det > 1e-7 or det < -1e-7 then
            local tx, ty, tz = o[1] - ax, o[2] - ay, o[3] - az
            local u = (tx * px + ty * py + tz * pz) / det
            local qx, qy, qz = ty * uz - tz * uy, tz * ux - tx * uz, tx * uy - ty * ux
            local v = (d[1] * qx + d[2] * qy + d[3] * qz) / det
            local t = (vx * qx + vy * qy + vz * qz) / det
            if u >= 0.0 and v >= 0.0 and u + v <= 1.0 and t > 0.0 and t < far then best, far = i, t end
        end
    end
    if best then return best, { o[1] + d[1] * far, o[2] + d[2] * far, o[3] + d[3] * far } end
end

local function mark(i, on)
    local k = key(i)
    if (picked[k] ~= nil) == on then return false end
    picked[k] = on and { faces[i + 11], faces[i + 12] } or nil
    count = count + (on and 1 or -1)
    return true
end

-- the left button held: the face aimed at, and with a brush every face with a corner or its middle within it
local function sweep()
    local i, at = aimed()
    if not i then return end
    local changed = mark(i, not erasing)
    if brush > 0.0 then
        for j = 1, #faces, STRIDE do
            local x, y, z = faces[j], faces[j + 1], faces[j + 2]
            local bx, by, bz, cx, cy, cz = faces[j + 3], faces[j + 4], faces[j + 5], faces[j + 6], faces[j + 7], faces[j + 8]
            local function near(px, py, pz) return (px - at[1]) ^ 2 + (py - at[2]) ^ 2 + (pz - at[3]) ^ 2 <= brush * brush end
            if near(x, y, z) or near(bx, by, bz) or near(cx, cy, cz) or near((x + bx + cx) / 3, (y + by + cy) / 3, (z + bz + cz) / 3) then
                changed = mark(j, not erasing) or changed
            end
        end
        DrawMarker(28, at[1], at[2], at[3], 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, brush, brush, brush, 255, 240, 60, 50)
    end
    if changed then
        LocalPlayer.state:set('qctFaces', count, false)
        if xray then overlay(true) end
    end
end

-- the faces and surfaces chosen, as the server takes them
local function selection()
    local list, types = {}, {}
    for _, face in pairs(picked) do
        list[#list + 1] = face[1]
        list[#list + 1] = face[2]
    end
    for surface in pairs(surfaces) do types[#types + 1] = surface end
    return list, types
end

local function change(request)
    request.resource, request.rel = view.resource, view.rel
    request.faces, request.surfaces = selection()
    TriggerServerEvent('qct:ybnEdit', request)
end

function CollisionView() return view ~= nil end
-- what is being edited, for the editor's strip
function CollisionAbout()
    local whole = {}
    for surface in pairs(surfaces) do whole[#whole + 1] = names[surface + 1] or surface end
    return view.rel, view.resource, view.draft, count, brush, whole
end

function CollisionRelease() sweeping, erasing = false, false end
local sweepHold, eraseHold = {}, {}

function CollisionSweep(on)
    sweeping = view ~= nil and on and not EditorBound()
    -- at once: a tap can be shorter than a frame
    if sweeping then sweep() end
end

local sureUntil = 0

-- every face with the surface aimed at, in the whole file
function CollisionPick()
    sureUntil = 0
    local i = aimed()
    if not i then return end
    local surface = faces[i + 9]
    surfaces[surface] = not surfaces[surface] and true or nil
    if xray then overlay(true) end
    EditorNotice(surfaces[surface] and { 'Every face of %s is chosen.', names[surface + 1] or surface } or { '%s is no longer chosen.', names[surface + 1] or surface })
    LocalPlayer.state:set('qctSurface', surfaces[surface] and surface or false, false)
end

function CollisionRemove()
    if count == 0 and not next(surfaces) then return EditorNotice({ 'Choose faces first: hold the left button over them.' }) end
    -- a whole surface reaches faces that are not on screen: asked once
    if next(surfaces) and GetGameTimer() > sureUntil then
        sureUntil = GetGameTimer() + 5000
        return EditorNotice({ 'This removes every face of the surface, in the whole file. %s again.', KeyName('qct_remove', 'Delete') })
    end
    -- a double tap is not the second press
    if next(surfaces) and GetGameTimer() < sureUntil - 4500 then return end
    sureUntil = 0
    change({ action = 'remove' })
end

-- the part being moved (-1: the whole file, or the chosen faces) is handed to the editor as something its
-- keys and handles move
local function grab(part, only)
    local wanted, types, keys, whole = nil, nil, {}, {}
    if only then
        wanted, types = selection()
        for _, surface in ipairs(types) do whole[surface] = true end
        for i = 1, #faces, STRIDE do
            if chosen(i) then keys[faces[i + 11] * 65536 + faces[i + 12]] = true end
        end
    end
    local lo, hi = { math.huge, math.huge, math.huge }, { -math.huge, -math.huge, -math.huge }
    for i = 1, #faces, STRIDE do
        if (only and chosen(i)) or (not only and (part < 0 or faces[i + 11] == part)) then
            for k = 0, 6, 3 do
                for a = 1, 3 do
                    lo[a] = math.min(lo[a], faces[i + k + a - 1])
                    hi[a] = math.max(hi[a], faces[i + k + a - 1])
                end
            end
        end
    end
    if lo[1] == math.huge then return end
    local pos = { (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, (lo[3] + hi[3]) / 2 }
    clear()
    EditorSelect({
        bound = true, part = part, pos = pos, rot = { 0.0, 0.0, 0.0, 1.0 }, hash = 0, resource = view.resource, rel = view.rel,
        name = only and Translate(Texts(), { 'chosen faces' }) or part < 0 and Translate(Texts(), { 'file' }) or Translate(Texts(), { 'bound %d', part }),
        chosen = only, faces = wanted, surfaces = types, keys = keys, types = whole,
        min = { lo[1] - pos[1], lo[2] - pos[2], lo[3] - pos[3] }, max = { hi[1] - pos[1], hi[2] - pos[2], hi[3] - pos[3] }
    })
end

function CollisionSave(hit, nudge, turned)
    if turned then
        -- the handles can leave it a hair off length one, which the server refuses
        local n = math.sqrt(turned[1] ^ 2 + turned[2] ^ 2 + turned[3] ^ 2 + turned[4] ^ 2)
        turned = { turned[1] / n, turned[2] / n, turned[3] / n, turned[4] / n }
    end
    TriggerServerEvent('qct:ybnEdit', { resource = hit.resource, rel = hit.rel, action = 'move', part = hit.part, pivot = hit.pos,
        by = nudge, rot = turned, chosen = hit.chosen, faces = hit.faces, surfaces = hit.surfaces })
    EditorSelect(nil)
end

local painting -- the paint form is open
local lastPaint
function CollisionMenu(item, actions, items, ask, cursor)
    if not view or not faces then return end
    local i = aimed()
    if count > 0 or next(surfaces) then
        actions.paint = function()
            painting = true
            local at = i
            if not at then
                for j = 1, #faces, STRIDE do
                    if chosen(j) then at = j break end
                end
            end
            local rel, resource, draft, many, _, whole = CollisionAbout()
            ask('paint', { surfaces = names, type = at and faces[at + 9] or 0, flags = at and faces[at + 10] or 0,
                count = many, whole = whole, file = rel:match('[^/]+$'), resource = resource, draft = draft and true or false })
        end
        if lastPaint then
            actions.again = function() change({ action = 'paint', type = lastPaint[1], set = lastPaint[2], clear = lastPaint[3] }) end
            item('again', 'Paint again with the same')
        end
        actions.drop = CollisionRemove
        actions.none = function() clear() if xray then overlay(true) end end
        item('paint', 'Paint the chosen faces')
        item('drop', 'Remove the chosen faces')
        actions.shift = function() grab(-1, true) end
        item('shift', 'Move the chosen faces')
        item('none', 'Choose nothing')
    end
    if i then
        local part = faces[i + 11]
        -- the faces of it that are shown, for paint, remove and move
        actions.choose = function()
            for j = 1, #faces, STRIDE do
                if faces[j + 11] == part then mark(j, true) end
            end
            LocalPlayer.state:set('qctFaces', count, false)
            if xray then overlay(true) end
            EditorNotice({ 'Faces chosen: %d.', count })
        end
        item('choose', 'Choose this part')
        actions.bound = function() grab(part) end
        item('bound', 'Move this part')
    end
    actions.file = function() grab(-1) end
    item('file', 'Move the whole file')
    local x, y = cursor()
    ask('menu', { x = x, y = y, items = items })
end

-- the paint form's answer. False when the values came from another form.
function CollisionValues(data)
    if not painting then return false end
    painting = false
    local type, set, unset = tonumber(data.type), tonumber(data.set) or 0, tonumber(data.clear) or 0
    if view and (type or set ~= 0 or unset ~= 0) then lastPaint = { type, set, unset } end
    if view and (type or set ~= 0 or unset ~= 0) then change({ action = 'paint', type = type, set = set, clear = unset }) end
    return true
end

local function stop()
    if sent then overlay(false) end
    if EditorBound() then EditorSelect(nil) end
    view, faces, painting, sweeping, erasing = nil, nil, nil, false, false
    clear()
    LocalPlayer.state:set('qctMesh', false, false)
end

function CollisionStop() stop() end

local function resize(by)
    if not (view and EditorOn()) then return end
    brush = math.max(0.0, math.min(10.0, brush + by))
    EditorNotice({ 'Brush: %.1f m', brush }, true)
    LocalPlayer.state:set('qctBrush', brush, false)
end

local round = 0 -- which Show the drawing thread belongs to
local function watch()
    round = round + 1
    local mine = round
    CreateThread(function()
        while mine == round and view and EditorOn() do
            local at = GetFinalRenderedCamCoord()
            if asked and #(at - asked) > 15.0 then ask(at) end
            DisableControlAction(0, 0, true) -- V changes the game's camera otherwise
            -- the wheel (the editor keeps these controls disabled)
            if IsDisabledControlJustPressed(0, 241) then resize(0.5) end
            if IsDisabledControlJustPressed(0, 242) then resize(-0.5) end
            if LostRelease(sweepHold, 24, sweeping) then sweeping = false end -- left button
            if LostRelease(eraseHold, 36, erasing) then erasing = false end -- Ctrl
            if faces then
                if sweeping and not EditorMove() then sweep() end
                -- a bound on the move: the page follows it
                if xray and EditorMove() and GetGameTimer() - overlaid > 50 then overlay(true) end
                if xray then
                    local rot = GetFinalRenderedCamRot(2)
                    SendNUIMessage({ action = 'camera', data = { p = { at.x, at.y, at.z }, r = { rot.x, rot.z }, fov = GetFinalRenderedCamFov() } })
                else
                    draw()
                end
            end
            Wait(0)
        end
        if mine == round then stop() end
    end)
end

RegisterCommand('qct_xray', function()
    if not (view and faces and EditorOn()) then return end
    xray = not xray
    overlay(xray)
    LocalPlayer.state:set('qctXray', xray, false)
end, false)
RegisterKeyMapping('qct_xray', Translate(Texts(), { 'ConflictTool editor: %s', 'collision through walls' }), 'keyboard', 'V')

RegisterCommand('+qct_erase', function() erasing = true end, false)
RegisterCommand('-qct_erase', function() erasing = false end, false)
RegisterKeyMapping('+qct_erase', Translate(Texts(), { 'ConflictTool editor: %s', 'unchoose faces while held' }), 'keyboard', 'LCONTROL')
-- the numpad too: the wheel is read as a game control, which cannot be rebound and reads nothing while the pointer is out
RegisterCommand('qct_grow', function() resize(0.5) end, false)
RegisterCommand('qct_shrink', function() resize(-0.5) end, false)
RegisterKeyMapping('qct_grow', Translate(Texts(), { 'ConflictTool editor: %s', 'wider brush' }), 'keyboard', 'ADD')
RegisterKeyMapping('qct_shrink', Translate(Texts(), { 'ConflictTool editor: %s', 'narrower brush' }), 'keyboard', 'SUBTRACT')

RegisterNetEvent('qct:ybnSurfaces', function(list) names = list end)
-- the file was written again: its faces anew
RegisterNetEvent('qct:ybnChanged', function()
    if not view then return end
    -- a part held over the rewrite has old face numbers
    if EditorBound() then EditorSelect(nil) end
    clear()
    ask(GetFinalRenderedCamCoord())
end)

RegisterNUICallback('showYbn', function(data, cb)
    CloseMenu()
    if EditorUnsaved() then
        EditorNotice({ 'Save with %s, or press %s to undo, first.', KeyName('qct_save', 'Enter'), KeyName('qct_undo', 'Y') })
        return cb({})
    end
    EditorList(nil)
    StopThrough()
    BackToMenu = true
    stop()
    view, xray = { resource = data.resource, rel = data.rel, first = true }, false
    brush = 1.0
    LocalPlayer.state:set('qctBrush', brush, false)
    EditorStart()
    EditorFinding(data.id)
    TriggerServerEvent('qct:ybnSurfaces')
    ask(GetFinalRenderedCamCoord())
    watch()
    cb({})
end)

RegisterNetEvent('qct:ybnMesh', function(data)
    if not view or data.resource ~= view.resource or data.rel ~= view.rel then return end
    -- natives read a whole number passed for a decimal as garbage
    for i, v in ipairs(data.faces) do
        local k = (i - 1) % STRIDE
        data.faces[i] = k < 9 and v + 0.0 or v
    end
    for i = 10, #data.faces, STRIDE do colour(data.faces[i]) end
    -- nothing near the first time: go to the file
    if view.first and data.total == 0 and data.centre then
        view.first = false
        local c = data.centre
        RememberPlace()
        GoTo({ c[1] + 0.0, c[2] + 0.0, c[3] + 2.0 })
        return ask(vector3(c[1] + 0.0, c[2] + 0.0, c[3] + 2.0))
    end
    view.first = false
    view.draft = data.draft
    faces = data.faces
    if xray then overlay(true) end
    LocalPlayer.state:set('qctMesh', { shown = #faces // STRIDE, total = data.total }, false)
    EditorNotice(data.total > #faces // STRIDE and { 'Showing the nearest %d of %d faces. %s: through walls.', #faces // STRIDE, data.total, KeyName('qct_xray', 'V') }
        or { '%d faces near. %s: through walls.', data.total, KeyName('qct_xray', 'V') })
end)

-- which copy of the file the game loaded: its faces are where a ray hits, the others' are not
RegisterNUICallback('checkYbn', function(data, cb)
    TriggerServerEvent('qct:ybnProbes', data)
    cb({})
end)

local function matches(probes)
    local found = 0
    for _, probe in ipairs(probes) do
        local p, n = probe.p, probe.n
        local from = vector3(p[1] + n[1] * 0.3, p[2] + n[2] * 0.3, p[3] + n[3] * 0.3)
        local to = vector3(p[1] - n[1] * 0.3, p[2] - n[2] * 0.3, p[3] - n[3] * 0.3)
        local ray = StartExpensiveSynchronousShapeTestLosProbe(from.x, from.y, from.z, to.x, to.y, to.z, 1, PlayerPedId(), 4)
        local _, hit, at = GetShapeTestResult(ray)
        if hit == 1 and #(at - vector3(p[1] + 0.0, p[2] + 0.0, p[3] + 0.0)) < 0.06 then found = found + 1 end
    end
    return found
end

RegisterNetEvent('qct:ybnProbes', function(copies)
    local first = copies[1] and copies[1].probes[1]
    if not first then return end
    -- collision is only there near the player
    local p = vector3(first.p[1] + 0.0, first.p[2] + 0.0, first.p[3] + 0.0)
    if #(GetEntityCoords(PlayerPedId()) - p) > 80.0 then
        RememberPlace()
        GoTo({ p.x, p.y, p.z + 2.0 })
        Wait(1500)
    end
    RequestCollisionAtCoord(p.x, p.y, p.z)
    Wait(500)
    local results = {}
    for _, copy in ipairs(copies) do
        results[#results + 1] = { resource = copy.resource, rel = copy.rel, found = matches(copy.probes), of = #copy.probes }
    end
    LocalPlayer.state:set('qctWorld', results, false)
    SendNUIMessage({ action = 'world', data = results })
end)

RegisterNUICallback('ybns', function(_, cb) TriggerServerEvent('qct:ybns') cb({}) end)
RegisterNetEvent('qct:ybns', function(list) SendNUIMessage({ action = 'ybns', data = list }) end)
