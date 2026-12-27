-- Aim or click at a prop the maps place, then move, turn or remove it in its map file. The server does the
-- picking and the writing, and checks permission for both.
-- the change not yet saved: nudge moves the prop, turned is its new orientation (nil: as it is)
local editing, hits, at, nudge, turned = false, {}, 1, { 0.0, 0.0, 0.0 }, nil
local shaped = nil -- an occluder's unsaved box: { c, l, w, h, yaw }
local mouse, grid, bare = false, false, false -- bare: the editor's text is hidden
local hints = 1 -- 1: the keys that work now, 0: no text, 2: every key
local handle = 'Move' -- what the drag handles do
local finding = nil -- the id of the conflict the editor was opened on, for keep and next
local listed = nil -- the ids the menu listed: next goes through those only
local findingAt = nil -- its place in the list: where next goes on when the conflict is gone
local texts
local flash, flashUntil = nil, 0
local STEP, GRID, ANGLE = 0.1, 0.25, 15.0

local function say(key, ...)
    local text = texts[key] or key
    return select('#', ...) > 0 and text:format(...) or text
end

local function draw(text, x, y)
    SetTextFont(4)
    SetTextScale(0.34, 0.34)
    SetTextOutline()
    SetTextCentre(true)
    BeginTextCommandDisplayText(#text > 99 and 'CELL_EMAIL_BCON' or 'STRING')
    -- a component holds 99 bytes: longer lines go in pieces, never splitting an accented letter
    while #text > 0 do
        local piece = #text > 99 and text:sub(1, 99):gsub('[\194-\244][\128-\191]*$', '') or text
        AddTextComponentSubstringPlayerName(piece)
        text = text:sub(#piece + 1)
    end
    EndTextCommandDisplayText(x, y)
end


local function strip(text, y)
    DrawRect(0.5, y + 0.013, 0.62, 0.026, 0, 0, 0, 150)
    draw(text, 0.5, y)
end

local function turn(q, x, y, z)
    local qx, qy, qz, qw = q[1], q[2], q[3], q[4]
    local tx, ty, tz = 2 * (qy * z - qz * y), 2 * (qz * x - qx * z), 2 * (qx * y - qy * x)
    return x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx
end

-- the orientation q after turning it about the vertical
local function yawed(q, degrees)
    local half = math.rad(degrees) / 2
    local s, c = math.sin(half), math.cos(half)
    return { c * q[1] - s * q[2], c * q[2] + s * q[1], c * q[3] + s * q[4], c * q[4] - s * q[3] }
end

local function heading(q)
    return math.deg(math.atan(2 * (q[4] * q[3] + q[1] * q[2]), 1 - 2 * (q[2] * q[2] + q[3] * q[3])))
end

local function corner(hit, i)
    return (i & 1 == 0 and hit.min or hit.max)[1], (i & 2 == 0 and hit.min or hit.max)[2], (i & 4 == 0 and hit.min or hit.max)[3]
end

local function box(hit, offset, rot, r, g, b)
    local corners = {}
    for i = 0, 7 do
        local x, y, z = turn(rot, corner(hit, i))
        corners[i] = { x + hit.pos[1] + offset[1], y + hit.pos[2] + offset[2], z + hit.pos[3] + offset[3] }
    end
    for i = 0, 7 do
        for _, bit in ipairs({ 1, 2, 4 }) do
            if i & bit == 0 then
                local a, c = corners[i], corners[i | bit]
                DrawLine(a[1], a[2], a[3], c[1], c[2], c[3], r, g, b, 255)
            end
        end
    end
end

-- the quaternion of the turn that takes x, y and z to these three axes
local function quaternion(ax, ay, az, bx, by, bz, cx, cy, cz)
    -- the size handle stretches the axes: only where they point is a turn
    local a, b, c = math.sqrt(ax * ax + ay * ay + az * az), math.sqrt(bx * bx + by * by + bz * bz), math.sqrt(cx * cx + cy * cy + cz * cz)
    ax, ay, az, bx, by, bz, cx, cy, cz = ax / a, ay / a, az / a, bx / b, by / b, bz / b, cx / c, cy / c, cz / c
    local w = math.sqrt(math.max(0.0, 1.0 + ax + by + cz)) / 2.0
    local x = math.sqrt(math.max(0.0, 1.0 + ax - by - cz)) / 2.0
    local y = math.sqrt(math.max(0.0, 1.0 - ax + by - cz)) / 2.0
    local z = math.sqrt(math.max(0.0, 1.0 - ax - by + cz)) / 2.0
    if bz - cy < 0.0 then x = -x end
    if cx - az < 0.0 then y = -y end
    if ay - bx < 0.0 then z = -z end
    return { x, y, z, w }
end

-- the free camera, while it is on: { id, x, y, z, pitch, heading }
local fly
local FLY_RANGE = 250.0 -- from where the player stands

local function direction(pitch, heading)
    local x, z = math.rad(pitch), math.rad(heading)
    return { -math.sin(z) * math.cos(x), math.cos(z) * math.cos(x), math.sin(x) }
end

-- where the camera looks: from its rotation, in degrees
local function aim()
    if fly then return { fly.x, fly.y, fly.z }, direction(fly.pitch, fly.heading) end
    local p, rot = GetGameplayCamCoord(), GetGameplayCamRot(2)
    return { p.x, p.y, p.z }, direction(rot.x, rot.z)
end

-- a see-through copy of the prop where it would end up. It exists on this client only and never collides.
local ghost, ghostModel

local function vanish()
    if ghost then DeleteEntity(ghost) end
    if ghostModel then SetModelAsNoLongerNeeded(ghostModel) end
    ghost, ghostModel = nil, nil
    LocalPlayer.state:set('qctGhost', 0, false)
end

local function preview(hit, offset, q)
    if ghostModel ~= hit.hash then
        vanish()
        -- a model the game does not have is shown by its outline alone
        if not IsModelInCdimage(hit.hash) then return end
        ghostModel = hit.hash
        RequestModel(ghostModel)
    end
    if not ghost then
        if not HasModelLoaded(ghostModel) then return end
        ghost = CreateObjectNoOffset(ghostModel, hit.pos[1], hit.pos[2], hit.pos[3], false, false, false)
        SetEntityCollision(ghost, false, false)
        FreezeEntityPosition(ghost, true)
        SetEntityAlpha(ghost, 170, false)
        LocalPlayer.state:set('qctGhost', ghost, false)
    end
    SetEntityCoordsNoOffset(ghost, hit.pos[1] + offset[1], hit.pos[2] + offset[2], hit.pos[3] + offset[3], false, false, false)
    SetEntityQuaternion(ghost, q[1], q[2], q[3], q[4])
end

local function land()
    if not fly then return end
    RenderScriptCams(false, false, 0, true, true)
    DestroyCam(fly.id, false)
    ClearFocus()
    FreezeEntityPosition(PlayerPedId(), false)
    fly = nil
end

local function takeOff()
    local p, rot = GetGameplayCamCoord(), GetGameplayCamRot(2)
    fly = { id = CreateCam('DEFAULT_SCRIPTED_CAMERA', true), x = p.x, y = p.y, z = p.z, pitch = rot.x, heading = rot.z }
    FreezeEntityPosition(PlayerPedId(), true)
    RenderScriptCams(true, false, 0, true, true)
end

-- one frame of flying: the mouse looks, the movement keys move, Shift is faster
local function steer()
    DisableAllControlActions(0)
    fly.heading = fly.heading - GetDisabledControlNormal(0, 1) * 6.0
    fly.pitch = math.max(-89.0, math.min(89.0, fly.pitch - GetDisabledControlNormal(0, 2) * 6.0))
    local forward = direction(fly.pitch, fly.heading)
    local right = direction(0.0, fly.heading - 90.0)
    local speed = (IsDisabledControlPressed(0, 21) and 40.0 or 8.0) * GetFrameTime()
    local ahead = (IsDisabledControlPressed(0, 32) and 1.0 or 0.0) - (IsDisabledControlPressed(0, 33) and 1.0 or 0.0)
    local side = (IsDisabledControlPressed(0, 35) and 1.0 or 0.0) - (IsDisabledControlPressed(0, 34) and 1.0 or 0.0)
    local up = (IsDisabledControlPressed(0, 22) and 1.0 or 0.0) - (IsDisabledControlPressed(0, 36) and 1.0 or 0.0)
    local x = fly.x + (forward[1] * ahead + right[1] * side) * speed
    local y = fly.y + (forward[2] * ahead + right[2] * side) * speed
    local z = fly.z + (forward[3] * ahead + up) * speed
    if #(vector3(x, y, z) - GetEntityCoords(PlayerPedId())) < FLY_RANGE then fly.x, fly.y, fly.z = x, y, z end
    SetCamCoord(fly.id, fly.x, fly.y, fly.z)
    SetCamRot(fly.id, fly.pitch, 0.0, fly.heading, 2)
    -- the map streams around the camera, not the player left behind
    SetFocusPosAndVel(fly.x, fly.y, fly.z, 0.0, 0.0, 0.0)
end

local function moved() return shaped ~= nil or turned ~= nil or nudge[1] ~= 0.0 or nudge[2] ~= 0.0 or nudge[3] ~= 0.0 end

local function fresh() nudge, turned, shaped = { 0.0, 0.0, 0.0 }, nil, nil end

local function show(text, ms)
    flash, flashUntil = text, GetGameTimer() + (ms or 4000)
    LocalPlayer.state:set('qctNotice', flash, false)
end

-- the hit that can be moved: an occluder or a part of a LOD chain cannot
local function movable()
    local hit = hits[at]
    if hit and not hit.occluder and not hit.tied then return hit end
end

-- the occluder chosen, and the copy of its box the changes go into
local function occluder()
    local hit = hits[at]
    if not (hit and hit.occluder) then return end
    return hit, shaped or { c = { hit.box.c[1], hit.box.c[2], hit.box.c[3] }, l = hit.box.l, w = hit.box.w, h = hit.box.h, yaw = hit.box.yaw }
end

-- quarter metres, as the file stores them, and never thinner than that
local function quarter(v) return math.max(0.25, math.floor(v * 4 + 0.5) / 4) end

local function outline(shape, r, g, b)
    local half = { shape.l / 2, shape.w / 2, shape.h / 2 }
    box({ pos = shape.c, min = { -half[1], -half[2], -half[3] }, max = half }, { 0.0, 0.0, 0.0 },
        { 0.0, 0.0, math.sin(shape.yaw / 2), math.cos(shape.yaw / 2) }, r, g, b)
end

-- the server refuses a move of more than 100 m: stopped here, so a long drag is not lost on Enter
local function limit()
    local length = math.sqrt(nudge[1] ^ 2 + nudge[2] ^ 2 + nudge[3] ^ 2)
    if length <= 100.0 then return end
    for i = 1, 3 do nudge[i] = nudge[i] * 99.999 / length end
    show(say('A prop can move 100 m at most.'))
end

local function send(action)
    local hit = hits[at]
    if not hit then return end
    limit()
    if hit.bound then
        if action == 'move' then CollisionSave(hit, nudge, turned) end
        return
    end
    if hit.occluder then
        action = ({ remove = 'occluder', move = 'setOccluder', shrink = 'shrinkOccluder', merge = 'mergeOccluders' })[action]
        if not action then return end
    end
    TriggerServerEvent('qct:editProp', { action = action, resource = hit.resource, rel = hit.rel, hash = hit.hash,
        pos = hit.pos, by = nudge, rot = turned, occluder = hit.occluder, box = shaped })
    hits, at = {}, 1
    fresh()
end

local function onGrid()
    local hit = movable()
    if not hit or not grid then return end
    for i = 1, 3 do nudge[i] = math.floor((hit.pos[i] + nudge[i]) / GRID + 0.5) * GRID - hit.pos[i] end
end

local function step(axis, sign)
    local hit, shape = occluder()
    if hit then
        shape.c[axis] = shape.c[axis] + sign * 0.25
        shaped = shape
        return
    end
    if not movable() then return end
    nudge[axis] = nudge[axis] + sign * (IsDisabledControlPressed(0, 21) and 1.0 or grid and GRID or STEP)
    onGrid()
end

-- right and ahead as the camera sees them, along the nearest axis of the map
local function walk(right, ahead)
    local _, d = aim()
    local fx, fy = 0, 0
    if math.abs(d[1]) > math.abs(d[2]) then fx = d[1] > 0 and 1 or -1 else fy = d[2] > 0 and 1 or -1 end
    local x, y = fy * right + fx * ahead, -fx * right + fy * ahead
    if x ~= 0 then step(1, x) else step(2, y) end
end

local function rotate(sign)
    local occ, shape = occluder()
    if occ then
        shape.yaw = shape.yaw + math.rad(sign * (grid and ANGLE or 5.0))
        shaped = shape
        return
    end
    local hit = movable()
    if hit then turned = yawed(turned or hit.rot, sign * (grid and ANGLE or 5.0)) end
end

-- puts the lowest corner of the prop on the ground under it
local function toGround()
    local hit = movable()
    if not hit then return end
    local low, high = math.huge, -math.huge
    for i = 0, 7 do
        local _, _, z = turn(turned or hit.rot, corner(hit, i))
        low, high = math.min(low, z), math.max(high, z)
    end
    local found, ground = GetGroundZFor_3dCoord(hit.pos[1] + nudge[1], hit.pos[2] + nudge[2], hit.pos[3] + nudge[3] + high + 1.0, false)
    if not found then return show(say('No ground found under the prop.')) end
    nudge[3] = ground - hit.pos[3] - low
end

local function cursor()
    local x, y = GetNuiCursorPosition()
    local w, h = GetActiveScreenResolution()
    return x / w, y / h
end

-- true, and said, while a change is not saved: what would drop it waits
local function unsaved()
    if not moved() then return false end
    show(say('Save with %s, or press %s to undo, first.', KeyName('qct_save', 'Enter'), KeyName('qct_undo', 'Y')))
    return true
end

local function pickAtCursor()
    if unsaved() then return end
    local x, y = cursor()
    local from, way = GetWorldCoordFromScreenCoord(x, y)
    TriggerServerEvent('qct:pick', { from.x, from.y, from.z }, { way.x, way.y, way.z })
end

-- the game's own drag handles, on the see-through copy. True while they changed something this frame.
local matrix
local function handles(hit)
    preview(hit, nudge, turned or hit.rot)
    if not ghost then return false end
    matrix = matrix or string.blob(64)
    local f, r, u, p = GetEntityMatrix(ghost)
    string.blob_pack(matrix, 1, '<ffffffffffffffff', r.x, r.y, r.z, 0.0, f.x, f.y, f.z, 0.0, u.x, u.y, u.z, 0.0, p.x, p.y, p.z, 1.0)
    local changed = Citizen.InvokeNative(0xEB2EDCA2, matrix, 'qct', Citizen.ReturnResultAnyway())
    if not changed or changed == 0 then return false end
    local m = { string.blob_unpack(matrix, 1, '<ffffffffffffffff') }
    for i = 1, 16 do
        if m[i] ~= m[i] then return false end -- not a number: the handles had nothing sensible to say
    end
    SetEntityMatrix(ghost, m[5], m[6], m[7], m[1], m[2], m[3], m[9], m[10], m[11], m[13], m[14], m[15])
    for i = 1, 3 do nudge[i] = m[12 + i] - hit.pos[i] end
    local qx, qy, qz, qw = GetEntityQuaternion(ghost)
    local was = turned or hit.rot
    if math.abs(qx * was[1] + qy * was[2] + qz * was[3] + qw * was[4]) < 0.999999 then turned = { qx, qy, qz, qw } end
    return true
end

local function boxHandles()
    local hit, shape = occluder()
    matrix = matrix or string.blob(64)
    local cos, sin = math.cos(shape.yaw), math.sin(shape.yaw)
    string.blob_pack(matrix, 1, '<ffffffffffffffff', cos * shape.l, sin * shape.l, 0.0, 0.0, -sin * shape.w, cos * shape.w, 0.0, 0.0,
        0.0, 0.0, shape.h, 0.0, shape.c[1], shape.c[2], shape.c[3], 1.0)
    local changed = Citizen.InvokeNative(0xEB2EDCA2, matrix, 'qct', Citizen.ReturnResultAnyway())
    if not changed or changed == 0 then return false end
    local m = { string.blob_unpack(matrix, 1, '<ffffffffffffffff') }
    for i = 1, 16 do
        if m[i] ~= m[i] then return false end
    end
    shaped = { -- never thinner than the server takes, see quarter()
        c = { m[13], m[14], m[15] }, yaw = math.atan(m[2], m[1]),
        l = math.max(0.25, math.sqrt(m[1] * m[1] + m[2] * m[2])), w = math.max(0.25, math.sqrt(m[5] * m[5] + m[6] * m[6])),
        h = math.max(0.25, math.abs(m[11]))
    }
    return true
end

-- the handles for a bound, which has no model to stand in for it
local function boundHandles(hit)
    matrix = matrix or string.blob(64)
    local q = turned or hit.rot
    local ax, ay, az = turn(q, 1.0, 0.0, 0.0)
    local bx, by, bz = turn(q, 0.0, 1.0, 0.0)
    local cx, cy, cz = turn(q, 0.0, 0.0, 1.0)
    local p = hit.pos
    string.blob_pack(matrix, 1, '<ffffffffffffffff', ax, ay, az, 0.0, bx, by, bz, 0.0, cx, cy, cz, 0.0,
        p[1] + nudge[1], p[2] + nudge[2], p[3] + nudge[3], 1.0)
    local changed = Citizen.InvokeNative(0xEB2EDCA2, matrix, 'qct', Citizen.ReturnResultAnyway())
    if not changed or changed == 0 then return false end
    local m = { string.blob_unpack(matrix, 1, '<ffffffffffffffff') }
    for i = 1, 16 do
        if m[i] ~= m[i] then return false end
    end
    for i = 1, 3 do nudge[i] = m[12 + i] - p[i] end
    turned = quaternion(m[1], m[2], m[3], m[5], m[6], m[7], m[9], m[10], m[11])
    return true
end

-- the face of the box under the pointer: the axis (1 to 3) and which end (-1 or 1)
local function face()
    local hit, shape = occluder()
    if not hit then return end
    local x, y = cursor()
    local from, way = GetWorldCoordFromScreenCoord(x, y)
    local cos, sin = math.cos(shape.yaw), math.sin(shape.yaw)
    local dx, dy = from.x - shape.c[1], from.y - shape.c[2]
    local o = { dx * cos + dy * sin, dy * cos - dx * sin, from.z - shape.c[3] }
    local d = { way.x * cos + way.y * sin, way.y * cos - way.x * sin, way.z }
    local half = { shape.l / 2, shape.w / 2, shape.h / 2 }
    local near, far, axis, side = -math.huge, math.huge, nil, nil
    for i = 1, 3 do
        if d[i] == 0.0 then
            if math.abs(o[i]) > half[i] then return end
        else
            local a, b = (-half[i] - o[i]) / d[i], (half[i] - o[i]) / d[i]
            local first, last = math.min(a, b), math.max(a, b)
            if first > near then near, axis, side = first, i, d[i] > 0 and -1 or 1 end
            far = math.min(far, last)
        end
    end
    if near <= far and axis then return axis, side end
end

-- one face out or in: the box grows that way only
local function push(axis, side, by)
    local hit, shape = occluder()
    if not hit then return end
    local key = ({ 'l', 'w', 'h' })[axis]
    local was = shape[key]
    shape[key] = quarter(was + by)
    local shift = (shape[key] - was) / 2 * side
    local cos, sin = math.cos(shape.yaw), math.sin(shape.yaw)
    if axis == 1 then shape.c[1], shape.c[2] = shape.c[1] + shift * cos, shape.c[2] + shift * sin
    elseif axis == 2 then shape.c[1], shape.c[2] = shape.c[1] - shift * sin, shape.c[2] + shift * cos
    else shape.c[3] = shape.c[3] + shift end
    shaped = shape
    LocalPlayer.state:set('qctBox', shape, false)
end

local held, pressed -- the right button's press time, the cursor and drag state of the left button
local looking = false -- cursor mode is left while the right button is held

-- A key release can be lost when the window loses focus. While a binding is the key the game's own control has,
-- that control reads up then, and the hold is over. A rebound key is never seen there: nothing changes for it.
function LostRelease(hold, control, holding)
    if not holding then hold.first, hold.same, hold.up = nil, nil, nil return false end
    local now = GetGameTimer()
    hold.first = hold.first or now
    if IsDisabledControlPressed(0, control) then
        hold.up = nil
        if hold.same == nil then hold.same = now - hold.first < 100 end
        return false
    end
    hold.up = hold.up or now
    -- not at once: a release that does arrive can come a few frames later
    return hold.same == true and now - hold.up > 200
end
local rightHold, leftHold = {}, {}

-- the right button held: the pointer is away while the camera turns
local function look(on)
    looking = on
    if on then LeaveCursorMode() elseif mouse then EnterCursorMode() end
    LocalPlayer.state:set('qctLooking', on, false) -- for the in-game tests
end

local function setMouse(on)
    if on == mouse then return end
    mouse = on
    if on then EnterCursorMode() else LeaveCursorMode() end
    LocalPlayer.state:set('qctMouse', on, false)
end

-- a small window of the menu's page, over the game: it takes the mouse and the keys until answered
local asking = false
local function ask(action, data)
    asking = true
    -- the page takes the keys from here on: a button still held would never be seen to come up
    held, pressed = nil, nil
    if CollisionRelease then CollisionRelease() end
    -- the game's cursor mode stays on under it: switching it off and on again leaves the drag handles deaf
    SetNuiFocus(true, true)
    SendNUIMessage({ action = action, data = data })
end

local function answered()
    asking = false
    SetNuiFocus(false, false)
end

local function typeValues()
    local occ, shape = occluder()
    if occ then
        return ask('values', { x = shape.c[1], y = shape.c[2], z = shape.c[3], h = math.deg(shape.yaw) % 360.0, l = shape.l, w = shape.w,
            t = shape.h, labels = { say('Position'), say('Heading'), say('Apply'), say('Cancel'), say('Size') } })
    end
    local hit = movable()
    if not hit then return end
    ask('values', { x = hit.pos[1] + nudge[1], y = hit.pos[2] + nudge[2], z = hit.pos[3] + nudge[3], h = heading(turned or hit.rot) % 360.0,
        labels = { say('Position'), say('Heading'), say('Apply'), say('Cancel') } })
end

-- true while there is a conflict in front of the player to keep
local function keepable() return finding ~= nil and (hits[at] ~= nil or (CollisionView and CollisionView())) end

local function keep()
    if not keepable() then return show(say('Open a conflict from the menu to keep it.')) end
    if moved() then return show(say('Save with %s, or press %s to undo, first.', KeyName('qct_save', 'Enter'), KeyName('qct_undo', 'Y'))) end
    TriggerServerEvent('qct:change', { action = 'ignore', id = finding, on = true })
    hits, at = {}, 1
end

local function nextFinding()
    if not finding then return show(say('Open a conflict from the menu to go to the next one.')) end
    if moved() then return show(say('Save with %s, or press %s to undo, first.', KeyName('qct_save', 'Enter'), KeyName('qct_undo', 'Y'))) end
    TriggerServerEvent('qct:editConflict', { id = finding, next = true, at = findingAt, ids = listed })
end

local actions = {
    keep = keep,
    nextFinding = nextFinding,
    save = function() if moved() then send('move') end end,
    remove = function() send('remove') end,
    revert = function()
        if EditorBound and EditorBound() then hits = {} end
        fresh()
    end,
    ground = toGround,
    values = typeValues,
    all = function()
        local hit = movable()
        if not (hit and moved()) then return end
        -- the whole map is asked twice, with how many props that is
        local x, y = cursor()
        ask('menu', { x = x, y = y, items = { { id = 'allSure', danger = true, label = say('Move all %d props of this map? (saves now)', hit.props or 0) } } })
    end,
    allSure = function() if movable() and moved() then send('moveAll') end end,
    shrink = function() if not shaped then send('shrink') end end,
    merge = function() if not shaped then send('merge') end end,
    next = function() if #hits > 0 and not unsaved() then at = at % #hits + 1 fresh() end end,
}

-- an unsaved change first, else the last thing this editor wrote
local function undo()
    -- a part of a collision file in hand is only put down: the last saved file is not touched
    if moved() or EditorBound() then return actions.revert() end
    TriggerServerEvent('qct:change', { action = 'undo', editor = true })
end

local leaveAsked = 0
local function leave()
    if moved() and GetGameTimer() > leaveAsked then
        leaveAsked = GetGameTimer() + 4000
        return show(say('Not saved. %s again to leave without saving.', KeyName('qct_close', 'Backspace')))
    end
    editing = false
end

local function menu()
    local hit, items = hits[at], {}
    local keys = { save = { 'qct_save', 'Enter' }, revert = { 'qct_undo', 'Y' }, ground = { 'qct_ground', 'B' }, values = { 'qct_values', 'U' },
        remove = { 'qct_remove', 'Delete' }, drop = { 'qct_remove', 'Delete' }, next = { 'qct_next', 'Q' }, keep = { 'qct_keep', 'K' }, nextFinding = { 'qct_nextconflict', 'J' } }
    -- these write the file at the click, without Enter
    local now = { remove = true, shrink = true, merge = true }
    local function item(id, label)
        items[#items + 1] = { id = id, label = say(label) .. (now[id] and ' ' .. say('(saves now)') or ''),
            key = keys[id] and KeyName(keys[id][1], keys[id][2]), danger = id == 'remove' or id == 'drop' }
    end
    if CollisionView() then
        -- without a draft these write the collision file at once
        local _, _, draft = CollisionAbout()
        now.drop, now.again = not draft, not draft
    end
    if CollisionView() and not (hit and hit.bound) then return CollisionMenu(item, actions, items, ask, cursor) end
    if hit and hit.bound and not moved() then item('revert', 'Back to the faces') end
    if hit and movable() then
        item('ground', 'Snap to ground')
        item('values', 'Type values')
        if moved() then
            item('save', 'Save')
            if not turned and not hit.bound then item('all', 'Move the whole map the same way') end
            item('revert', 'Undo changes')
        end
    end
    local axis, side = face()
    if hit and hit.occluder then
        if axis then
            actions.out = function() push(axis, side, grid and 1.0 or 0.25) end
            actions.inward = function() push(axis, side, grid and -1.0 or -0.25) end
            item('out', 'Push this side out')
            item('inward', 'Pull this side in')
        end
        item('values', 'Type values')
        if moved() then
            item('save', 'Save')
            item('revert', 'Undo changes')
        else
            item('shrink', 'Shrink until clear')
            item('merge', 'Merge with the overlapping ones')
        end
    end
    if #hits > 1 then item('next', 'Next copy here') end
    if hit and keepable() and not moved() then
        item('keep', 'Ignore')
        item('nextFinding', 'Next conflict')
    end
    -- what takes something away comes last, under its line
    if hit and not hit.bound then item('remove', hit.occluder and 'Switch off' or 'Remove') end
    if #items == 0 then return end
    local x, y = cursor()
    ask('menu', { x = x, y = y, items = items })
end

RegisterNUICallback('menu', function(data, cb)
    cb({})
    if not asking then return MarkerChoice(data.id) end
    answered()
    local act = actions[data.id]
    if act and editing then act() end
end)

RegisterNUICallback('values', function(data, cb)
    cb({})
    if not asking then return end
    answered()
    local occ, shape = occluder()
    local hit = occ or movable()
    if CollisionValues(data) then return end
    local x, y, z, h = tonumber(data.x), tonumber(data.y), tonumber(data.z), tonumber(data.h)
    if not (hit and x and y and z and h) then return end
    x, y, z = x + 0.0, y + 0.0, z + 0.0
    if occ then
        local l, w, t = tonumber(data.l), tonumber(data.w), tonumber(data.t)
        if not (l and w and t) then return end
        shaped = { c = { x, y, z }, l = quarter(l), w = quarter(w), h = quarter(t), yaw = math.rad(h) }
        return
    end
    -- the server refuses a move of more than 100 m
    if #(vector3(x, y, z) - vector3(hit.pos[1], hit.pos[2], hit.pos[3])) > 100.0 then return show(say('A prop can move 100 m at most.')) end
    nudge = { x - hit.pos[1], y - hit.pos[2], z - hit.pos[3] }
    local turnBy = (h - heading(turned or hit.rot) + 180.0) % 360.0 - 180.0
    if math.abs(turnBy) > 0.05 then turned = yawed(turned or hit.rot, turnBy) end
end)

-- every key is a key binding, so each player can change it under Settings > Key Bindings > FiveM
local function bind(name, key, label, act, mapper)
    RegisterCommand(name, function() if editing and not asking then act() end end, false)
    RegisterKeyMapping(name, Translate(Texts(), { 'ConflictTool editor: %s', label }), mapper or 'keyboard', key)
end

if Config.Experimental and Config.Experimental.editProps then
    bind('qct_pick', 'E', 'pick at the crosshair', function()
        if CollisionView() then return CollisionPick() end
        -- with the pointer out, E picks under it: there is no crosshair then
        if mouse then return pickAtCursor() end
        if unsaved() then return end
        local o, d = aim()
        TriggerServerEvent('qct:pick', o, d)
    end)
    bind('qct_heights', 'G', 'check heights', function()
        if unsaved() then return end
        local o = aim()
        TriggerServerEvent('qct:around', o)
    end)
    bind('qct_next', 'Q', 'next prop', actions.next)
    bind('qct_left', 'LEFT', 'move left', function() walk(-1, 0) end)
    bind('qct_right', 'RIGHT', 'move right', function() walk(1, 0) end)
    bind('qct_north', 'UP', 'move away', function() walk(0, 1) end)
    bind('qct_south', 'DOWN', 'move closer', function() walk(0, -1) end)
    bind('qct_up', 'PAGEUP', 'move up', function() step(3, 1) end)
    bind('qct_down', 'PAGEDOWN', 'move down', function() step(3, -1) end)
    bind('qct_turnleft', 'Z', 'turn left', function() rotate(1) end)
    bind('qct_turnright', 'X', 'turn right', function() rotate(-1) end)
    bind('qct_save', 'RETURN', 'save', actions.save)
    bind('qct_remove', 'DELETE', 'remove', function()
        if CollisionView() then return CollisionRemove() end
        actions.remove()
    end)
    bind('qct_fly', 'F', 'free camera', function() if fly then land() else takeOff() end end)
    bind('qct_mouse', 'M', 'mouse mode', function()
        setMouse(not mouse)
        SetResourceKvp('qct_mouse', mouse and 'on' or 'off')
    end)
    bind('qct_grid', 'H', 'grid snap', function() grid = not grid onGrid() show(say(grid and 'Grid snap on' or 'Grid snap off'), 2000) end)
    bind('qct_ground', 'B', 'snap to ground', toGround)
    bind('qct_values', 'U', 'type values', typeValues)
    bind('qct_keep', 'K', 'ignore the conflict', keep)
    bind('qct_nextconflict', 'J', 'next conflict', nextFinding)
    bind('qct_hideui', 'I', 'hide or show the text', function()
        hints = hints == 1 and 2 or hints == 2 and 0 or 1
        bare = hints == 0
    end)
    bind('qct_close', 'BACK', 'close', leave)
    bind('qct_undo', 'Y', 'undo', undo)
    bind('+qct_click', 'MOUSE_LEFT', 'click', function()
        CollisionSweep(true)
        if mouse then local x, y = cursor() pressed = { x, y, dragged = false } end
    end, 'mouse_button')
    RegisterCommand('-qct_click', function()
        local was = pressed
        pressed = nil
        CollisionSweep(false)
        if CollisionView() or not (editing and mouse and was) or asking then return end
        if was.dragged then return onGrid() end
        local x, y = cursor()
        if math.abs(x - was[1]) < 0.004 and math.abs(y - was[2]) < 0.004 then pickAtCursor() end
    end, false)
    bind('+qct_context', 'MOUSE_RIGHT', 'menu, hold to look around', function() if mouse then held = GetGameTimer() end end, 'mouse_button')
    RegisterCommand('-qct_context', function()
        local since = held
        held = nil
        if not (editing and mouse and since) then return end
        -- also after a release that was lost (window switched): the next one takes the pointer back
        if looking then look(false) end
        if GetGameTimer() - since < 250 then menu() end
    end, false)
    -- the drag handles read these names themselves
    RegisterKeyMapping('+gizmoSelect', Translate(Texts(), { 'ConflictTool editor: %s', 'drag a handle' }), 'mouse_button', 'MOUSE_LEFT')
    RegisterKeyMapping('+gizmoTranslation', Translate(Texts(), { 'ConflictTool editor: %s', 'move handles' }), 'keyboard', '1')
    RegisterKeyMapping('+gizmoScale', Translate(Texts(), { 'ConflictTool editor: %s', 'size handles' }), 'keyboard', '4')
    RegisterKeyMapping('+gizmoRotation', Translate(Texts(), { 'ConflictTool editor: %s', 'rotate handles' }), 'keyboard', '2')
    -- the handles read these themselves: listened to only to say which is on
    -- shortcut: a second binding on the default keys, so rebinding the handles leaves this label behind
    bind('qct_sayMove', '1', 'name the move handles', function() handle = 'Move' end)
    bind('qct_saySize', '4', 'name the size handles', function() handle = 'Size' end)
    bind('qct_sayRotate', '2', 'name the rotate handles', function() handle = 'Rotate' end)
    RegisterKeyMapping('+gizmoLocal', Translate(Texts(), { 'ConflictTool editor: %s', 'handles along the prop or the world' }), 'keyboard', '3')
end

-- the short strip and "all keys" are the same lines (client/strips.lua), drawn from the bottom up.
-- Gives back the height of the top one, for what goes above.
local function keyStrip()
    local hit = hits[at]
    local s = { collision = CollisionView(), mouse = mouse, fly = fly ~= nil, moved = moved(), grid = grid, handle = handle,
        finding = finding ~= nil, keepable = keepable(), many = #hits > 1, all = hints == 2,
        picked = hit and (hit.occluder and 'occluder' or movable() and 'prop') or nil }
    if s.collision then
        local rel, resource, draft, chosen, brush, wholeNames = CollisionAbout()
        s.file, s.resource, s.draft, s.chosen, s.brush, s.wholeNames = rel:match('[^/]+$'), resource, draft, chosen, brush, wholeNames
        s.moving = EditorBound()
    end
    s.waiting = table.concat(RestartWaiting(), ', ')
    local lines = EditorStrips(s, KeyName, say)
    for i, line in ipairs(lines) do strip(line, 0.94 - (#lines - i) * 0.028) end
    return 0.94 - (#lines - 1) * 0.028
end

local function start()
    if editing then return end
    ClearTrail()
    editing, hits, at, finding, findingAt = true, {}, 1, nil, nil
    fresh()
    texts = Texts()
    handle, hints, bare = 'Move', 1, false
    -- with the mouse, however it was opened, unless the player last chose without (the state is the game tests')
    if LocalPlayer.state.qctStartMouse ~= false and GetResourceKvpString('qct_mouse') ~= 'off' then setMouse(true) end
    CreateThread(function()
        while editing do
            -- the editor's keys must not punch, open the weapon wheel or the phone, or get into a car
            for _, control in ipairs({ 20, 23, 24, 25, 29, 37, 44, 47, 73, 74, 140, 141, 142, 157, 158, 160, 164, 172, 173, 174, 175, 244, 303, 311, 0, 14, 15, 16, 17, 36, 241, 242, 246 }) do
                DisableControlAction(0, control, true)
            end
            if LostRelease(rightHold, 25, held ~= nil) then
                held = nil
                if looking then look(false) end
            end
            if LostRelease(leftHold, 24, pressed ~= nil) then pressed = nil end
            -- the right button held: give the mouse back to the camera until it is released
            if held and GetGameTimer() - held >= 250 and not looking then look(true) end
            if not held and looking then look(false) end
            if fly then steer() end
            if not mouse and not bare then draw('+', 0.5, 0.487) end
            limit()
            local top = 0.968
            if hints == 0 then
                draw(say('[%s] show help', KeyName('qct_hideui', 'I')), 0.93, 0.965)
            else
                top = keyStrip()
            end
            if flash and GetGameTimer() < flashUntil then
                -- one text component holds 99 characters: wrap at spaces, growing upwards
                local lines, line = {}, ''
                for word in flash:gmatch('%S+') do
                    if #line + #word > 90 then lines[#lines + 1], line = line, word else line = line == '' and word or line .. ' ' .. word end
                end
                lines[#lines + 1] = line
                for i, text in ipairs(lines) do strip(text, top - 0.09 - (#lines - i) * 0.028) end
            end
            local hit = hits[at]
            local shown = false
            if hit then
                local r, g, b = 255, 122, 200
                if hit.occluder then g, b = 210, 60
                elseif hit.extra == true then r, g, b = 255, 60, 60
                elseif hit.extra == false then r, g, b = 70, 230, 110 end
                box(hit, { 0.0, 0.0, 0.0 }, hit.rot, r, g, b)
                if hit.occluder then
                    if mouse and not asking and not looking and boxHandles() then
                        if pressed then pressed.dragged = true end
                    end
                    if shaped then outline(shaped, 70, 230, 110) end
                    LocalPlayer.state:set('qctBox', shaped or false, false)
                end
                -- only while the game has the pointer: without it the handles answer with nonsense
                if mouse and not asking and not looking and movable() then
                    local dragged
                    if hit.bound then
                        dragged = boundHandles(hit)
                    else
                        shown = true
                        dragged = handles(hit)
                    end
                    if dragged and pressed then pressed.dragged = true end
                end
                if moved() and not hit.occluder then
                    box(hit, nudge, turned or hit.rot, 255, 255, 255)
                    if not hit.bound then
                        preview(hit, nudge, turned or hit.rot)
                        shown = true
                    end
                end
                if not bare and not CollisionView() then
                    local about = { say('%d of %d: %s in %s', at, #hits, texts[hit.name] or hit.name, hit.resource) }
                    if hit.extra ~= nil then about[#about + 1] = hit.extra and say('extra') or say('stays') end
                    if moved() then about[#about + 1] = say('NOT SAVED') end
                    strip(table.concat(about, ' · '), top - 0.032)
                end
                if hit.tied and not bare then strip(say('Part of a LOD chain: it cannot be moved or removed here.'), top - 0.06) end
            end
            if not shown and (ghost or ghostModel) then vanish() end
            Wait(0)
        end
        if asking then
            SendNUIMessage({ action = 'dismiss' })
            answered()
        end
        setMouse(false)
        held, pressed, looking = nil, nil, false
        vanish()
        land()
        -- opened from the menu: closing the editor goes back to it
        if BackToMenu then
            BackToMenu = false
            TriggerServerEvent('qct:open')
        end
    end)
end

-- distance along the ray to the hit's box, turned and placed like the prop, or nil
local function enter(hit, o, d)
    local back = { -hit.rot[1], -hit.rot[2], -hit.rot[3], hit.rot[4] }
    local from = { turn(back, o[1] - hit.pos[1], o[2] - hit.pos[2], o[3] - hit.pos[3]) }
    local way = { turn(back, d[1], d[2], d[3]) }
    local near, far = 0.0, math.huge
    for i = 1, 3 do
        if way[i] == 0.0 then
            if from[i] < hit.min[i] or from[i] > hit.max[i] then return end
        else
            local a, b = (hit.min[i] - from[i]) / way[i], (hit.max[i] - from[i]) / way[i]
            near, far = math.max(near, math.min(a, b)), math.min(far, math.max(a, b))
        end
    end
    if near <= far then return near end
end

-- Natives read a whole number passed for a decimal as garbage, and JSON hands whole numbers over as such.
local function decimals(list)
    for i, v in ipairs(list or {}) do list[i] = v + 0.0 end
end

-- the size the game knows, for a model no scanned ytyp describes
local function measure(hit)
    if hit.box then
        decimals(hit.box.c)
        for _, k in ipairs({ 'l', 'w', 'h', 'yaw' }) do hit.box[k] = hit.box[k] + 0.0 end
    end
    decimals(hit.pos) decimals(hit.rot) decimals(hit.min) decimals(hit.max) decimals(hit.scale)
    if not hit.guessed then return end
    local lo, hi = GetModelDimensions(hit.hash)
    -- a model the game does not know either has no size: a small box stands in for it
    if #(hi - lo) < 0.01 then lo, hi = vector3(-0.5, -0.5, -0.5), vector3(0.5, 0.5, 1.0) end
    hit.min = { lo.x * hit.scale[1], lo.y * hit.scale[2], lo.z * hit.scale[3] }
    hit.max = { hi.x * hit.scale[1], hi.y * hit.scale[2], hi.z * hit.scale[3] }
end

local OFF = 0.5 -- metres a prop may stand clear of the ground, or sink into it, before it is listed

-- how far a prop floats (positive) or is buried (negative); nil when it sits right or the ground is not known
local function offGround(hit)
    local x, y = hit.pos[1] + 0.0, hit.pos[2] + 0.0
    local bottom, top = hit.pos[3] + hit.min[3], hit.pos[3] + hit.max[3]
    if bottom < -100.0 then return end -- put far below the map on purpose
    local found, ground = GetGroundZFor_3dCoord(x, y, bottom + OFF, false)
    if found then
        if bottom - ground > OFF then return bottom - ground end
        return
    end
    -- nothing underneath: the ground may be over it
    found, ground = GetGroundZFor_3dCoord(x, y, top + 30.0, false)
    if found and ground - top > 0.0 then return bottom - ground end
end

RegisterNetEvent('qct:around', function(found)
    local odd = {}
    for _, hit in ipairs(found or {}) do
        measure(hit)
        local off = offGround(hit)
        if off then
            hit.name = say(off > 0 and '%s, %.1f m above the ground' or '%s, %.1f m under the ground', hit.name, math.abs(off))
            odd[#odd + 1] = hit
        end
    end
    hits, at = odd, 1
    fresh()
    LocalPlayer.state:set('qctHits', #odd, false)
    if #odd == 0 then show(say('Nothing floating or sunk within 60 m.')) end
end)

RegisterNetEvent('qct:picked', function(found, o, d)
    local kept = {}
    for _, hit in ipairs(found or {}) do
        measure(hit)
        if hit.guessed then hit.t = enter(hit, o, d) end
        if hit.t then kept[#kept + 1] = hit end
    end
    table.sort(kept, function(a, b) return a.t < b.t end)
    LocalPlayer.state:set('qctHits', #kept, false)
    hits, at = kept, 1
    fresh()
    if #kept == 0 then
        show(say('Nothing to pick here. Only props placed by your maps work.') .. ' '
            .. say('A prop you already changed is at its new place after a restart.'), 6000)
    end
end)
-- the panel is closed while editing, so the server's answers show here. False when the editor is not on.
-- fresh: it takes the place of what is up, instead of following it
function EditorNotice(message, fresh)
    if not editing then return false end
    -- the server does not know what the player bound undo to
    if message[1] == 'Removed. %s: undo' or message[1] == '%s: undo' then message = { message[1], KeyName('qct_undo', 'Y') } end
    local text = Translate(texts, message)
    flash = not fresh and GetGameTimer() < flashUntil and flash .. ' ' .. text or text
    flashUntil = GetGameTimer() + 6000
    LocalPlayer.state:set('qctNotice', flash, false)
    return true
end

-- a prop chosen in the map list, or the props of a conflict: go to the first and edit
RegisterNetEvent('qct:selected', function(found, id, place)
    CloseMenu()
    if EditorUnsaved() then return show(say('Save with %s, or press %s to undo, first.', KeyName('qct_save', 'Enter'), KeyName('qct_undo', 'Y'))) end
    if CollisionView and CollisionView() then CollisionStop() end
    for _, hit in ipairs(found) do measure(hit) end
    local first = found[1]
    if #(GetEntityCoords(PlayerPedId()) - vector3(first.pos[1], first.pos[2], first.pos[3])) > 30.0 then
        land()
        RememberPlace()
        GoTo({ first.pos[1], first.pos[2] - 4.0, first.pos[3] })
    end
    start()
    hits, at, finding, findingAt = found, 1, id, place
    fresh()
    LocalPlayer.state:set('qctHits', #found, false)
end)

RegisterNetEvent('qct:edit', start)
function EditorStart() start() end
function EditorFinding(id) finding = id end
function EditorList(ids) listed = ids end
function EditorOn() return editing == true end
function EditorUnsaved() return editing == true and moved() end
-- the collision view aims and hands a bound to the editor's keys through these
function EditorAim()
    if not mouse then return aim() end
    local x, y = cursor()
    local from, way = GetWorldCoordFromScreenCoord(x, y)
    return { from.x, from.y, from.z }, { way.x, way.y, way.z }
end
function EditorSelect(hit)
    hits, at = hit and { hit } or {}, 1
    fresh()
end
function EditorBound()
    local hit = hits[at]
    return hit ~= nil and hit.bound == true
end
function EditorMove()
    local hit = hits[at]
    if hit and hit.bound and moved() then return hit, nudge, turned end
end
AddEventHandler('onResourceStop', function(resource)
    if resource == GetCurrentResourceName() then
        setMouse(false)
        if asking then SetNuiFocus(false, false) end
        vanish()
        land()
    end
end)
RegisterNUICallback('edit', function(_, cb)
    CloseMenu()
    BackToMenu = true
    start()
    cb({})
end)
