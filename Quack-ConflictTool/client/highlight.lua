-- Wireframe boxes around the props and areas of the finding that is open in the menu.
local boxes, wanted, drawing = {}, nil, false
local previewing = false
local through -- the previewed move: its box is drawn through walls too, by the page
local MAX_PER_FRAME = 100

local COLOURS = {
    red = { 255, 60, 60 }, green = { 70, 230, 110 }, pink = { 255, 122, 200 },
    blue = { 80, 170, 255 }, yellow = { 255, 210, 60 },
}
-- corners are numbered by bits: x = 1, y = 2, z = 4
local EDGES = { { 0, 1 }, { 2, 3 }, { 4, 5 }, { 6, 7 }, { 0, 2 }, { 1, 3 }, { 4, 6 }, { 5, 7 }, { 0, 4 }, { 1, 5 }, { 2, 6 }, { 3, 7 } }

-- v turned by the quaternion q = { x, y, z, w }
local function turn(q, x, y, z)
    local qx, qy, qz, qw = q[1], q[2], q[3], q[4]
    local tx, ty, tz = 2 * (qy * z - qz * y), 2 * (qz * x - qx * z), 2 * (qx * y - qy * x)
    return x + qw * tx + qy * tz - qz * ty, y + qw * ty + qz * tx - qx * tz, z + qw * tz + qx * ty - qy * tx
end

local function build(shape)
    local min, max = shape.min, shape.max
    if shape.hash then
        local lo, hi = GetModelDimensions(shape.hash)
        -- a model the game does not know has no size: a small box still shows where it is
        if #(hi - lo) < 0.01 then lo, hi = vector3(-0.5, -0.5, -0.5), vector3(0.5, 0.5, 0.5) end
        -- the extra copy is drawn slightly bigger, so it shows when both sit on the same spot
        local grow = shape.c == 'red' and 0.05 or 0.0
        min, max = { lo.x - grow, lo.y - grow, lo.z - grow }, { hi.x + grow, hi.y + grow, hi.z + grow }
    end
    local q, p = shape.rot or { 0.0, 0.0, 0.0, 1.0 }, shape.pos or { 0.0, 0.0, 0.0 }
    local corners = {}
    local lx, ly, lz, hx, hy, hz = math.huge, math.huge, math.huge, -math.huge, -math.huge, -math.huge
    for i = 0, 7 do
        local x, y, z = turn(q, (i & 1 == 0 and min or max)[1], (i & 2 == 0 and min or max)[2], (i & 4 == 0 and min or max)[3])
        -- with a decimal added even when all is round: the draw natives read a whole number as garbage
        x, y, z = x + p[1] + 0.0, y + p[2] + 0.0, z + p[3] + 0.0
        corners[i] = { x, y, z }
        lx, ly, lz = math.min(lx, x), math.min(ly, y), math.min(lz, z)
        hx, hy, hz = math.max(hx, x), math.max(hy, y), math.max(hz, z)
    end
    return { corners = corners, colour = COLOURS[shape.c] or COLOURS.pink, lo = { lx, ly, lz }, hi = { hx, hy, hz } }
end

-- one collision face, its corners and the box around it
local function face(list, i, colour)
    local corners, lo, hi = {}, { math.huge, math.huge, math.huge }, { -math.huge, -math.huge, -math.huge }
    for k = 0, 2 do
        corners[k] = {}
        for a = 1, 3 do
            local v = list[i + k * 3 + a - 1] + 0.0
            corners[k][a], lo[a], hi[a] = v, math.min(lo[a], v), math.max(hi[a], v)
        end
    end
    return { face = true, corners = corners, colour = colour, lo = lo, hi = hi }
end

local function drawFace(f)
    local a, b, c, col = f.corners[0], f.corners[1], f.corners[2], f.colour
    -- both windings: a face is drawn from one side only
    DrawPoly(a[1], a[2], a[3], b[1], b[2], b[3], c[1], c[2], c[3], col[1], col[2], col[3], 80)
    DrawPoly(a[1], a[2], a[3], c[1], c[2], c[3], b[1], b[2], b[3], col[1], col[2], col[3], 80)
    DrawLine(a[1], a[2], a[3], b[1], b[2], b[3], col[1], col[2], col[3], 255)
    DrawLine(b[1], b[2], b[3], c[1], c[2], c[3], col[1], col[2], col[3], 255)
    DrawLine(c[1], c[2], c[3], a[1], a[2], a[3], col[1], col[2], col[3], 255)
end

-- distance to the box itself: a large area counts as near while you stand inside it
local function distance(me, box)
    local x = math.max(box.lo[1] - me.x, 0.0, me.x - box.hi[1])
    local y = math.max(box.lo[2] - me.y, 0.0, me.y - box.hi[2])
    local z = math.max(box.lo[3] - me.z, 0.0, me.z - box.hi[3])
    return math.sqrt(x * x + y * y + z * z)
end

local said = false -- the menu was told there is nothing near enough to draw

local function draw()
    if drawing then return end
    drawing = true
    CreateThread(function()
        local near, nextSort = {}, 0
        local list
        while #boxes > 0 do
            -- which boxes are close is worked out twice a second, the lines are drawn every frame
            if list ~= boxes or GetGameTimer() >= nextSort then
                list, nextSort, near = boxes, GetGameTimer() + 500, {}
                local me = GetEntityCoords(PlayerPedId())
                local nearest = math.huge
                for _, box in ipairs(boxes) do
                    local d = distance(me, box)
                    nearest = math.min(nearest, d)
                    if d < Config.MarkerDistance then near[#near + 1] = { d, box } end
                end
                if (#near == 0) ~= said then
                    said = #near == 0
                    SendNUIMessage({ action = 'far', data = said and nearest })
                end
                table.sort(near, function(a, b) return a[1] < b[1] end)
            end
            local drawn = 0
            -- faces wholly behind the camera are skipped, as in the collision view
            local eye, rot = GetFinalRenderedCamCoord(), GetFinalRenderedCamRot(2)
            local pitch, head = math.rad(rot.x), math.rad(rot.z)
            local fx, fy, fz = -math.sin(head) * math.cos(pitch), math.cos(head) * math.cos(pitch), math.sin(pitch)
            local function ahead(p) return (p[1] - eye.x) * fx + (p[2] - eye.y) * fy + (p[3] - eye.z) * fz > 0.0 end
            for n = 1, #near do
                local box = near[n][2]
                if box.face then
                    local c = box.corners
                    if ahead(c[0]) or ahead(c[1]) or ahead(c[2]) then drawFace(box) end
                elseif drawn < MAX_PER_FRAME then
                    drawn = drawn + 1
                    local c, col = box.corners, box.colour
                    for _, e in ipairs(EDGES) do
                        local a, b = c[e[1]], c[e[2]]
                        DrawLine(a[1], a[2], a[3], b[1], b[2], b[3], col[1], col[2], col[3], 255)
                    end
                end
            end
            Wait(#near > 0 and 0 or 500)
        end
        drawing = false
    end)
end

function StopThrough()
    if through == nil then return end
    through = nil
    SendNUIMessage({ action = 'xray', data = false })
end

-- the twelve faces of a box from its corners, as the page takes collision faces
local SIDES = { { 0, 1, 3 }, { 0, 3, 2 }, { 4, 5, 7 }, { 4, 7, 6 }, { 0, 1, 5 }, { 0, 5, 4 }, { 2, 3, 7 }, { 2, 7, 6 }, { 0, 2, 6 }, { 0, 6, 4 }, { 1, 3, 7 }, { 1, 7, 5 } }
local function showThrough(box)
    local list = {}
    for _, side in ipairs(SIDES) do
        for _, i in ipairs(side) do
            local c = box.corners[i]
            list[#list + 1], list[#list + 2], list[#list + 3] = c[1], c[2], c[3]
        end
        for _ = 1, 4 do list[#list + 1] = 0 end
    end
    local running = through == true
    through = true
    SendNUIMessage({ action = 'xray', data = { faces = list, colours = { ['0'] = COLOURS.yellow }, marks = {} } })
    if running then return end
    CreateThread(function()
        while through do
            local at, rot = GetFinalRenderedCamCoord(), GetFinalRenderedCamRot(2)
            SendNUIMessage({ action = 'camera', data = { p = { at.x, at.y, at.z }, r = { rot.x, rot.z }, fov = GetFinalRenderedCamFov() } })
            Wait(0)
        end
    end)
end

RegisterNUICallback('highlight', function(data, cb)
    StopThrough()
    previewing = false
    wanted = data.id
    boxes = {}
    if wanted then TriggerServerEvent('qct:highlight', wanted) end
    cb({})
end)

RegisterNUICallback('interiorPreview', function(data, cb)
    wanted, previewing = data.id, true
    TriggerServerEvent('qct:interiorPreview', data)
    cb({})
end)

local REDS = { { 255, 40, 40 }, { 255, 140, 140 } }
RegisterNetEvent('qct:pictures', function(id, list)
    if id == wanted then SendNUIMessage({ action = 'pictures', data = { id = id, list = list } }) end
end)
RegisterNetEvent('qct:highlight', function(id, shapes, meshes, here)
    -- an answer for a finding that was closed meanwhile is dropped
    if id ~= wanted then return end
    local made = {}
    for _, shape in ipairs(shapes or {}) do made[#made + 1] = build(shape) end
    -- the moved place is the last shape of a preview
    if previewing and #made > 0 then showThrough(made[#made]) end
    -- each list is one file: the last (the copy that loads, of two with one name) in the paler red
    -- a model no map places comes around the origin: it is shown a few metres in front of the player
    local at = here and GetOffsetFromEntityInWorldCoords(PlayerPedId(), 0.0, 4.0, 0.0)
    for n, list in ipairs(meshes or {}) do
        if at then
            for i = 1, #list, 13 do
                for k = 0, 2 do
                    list[i + k * 3], list[i + k * 3 + 1], list[i + k * 3 + 2] = list[i + k * 3] + at.x, list[i + k * 3 + 1] + at.y, list[i + k * 3 + 2] + at.z
                end
            end
        end
        for i = 1, #list, 13 do made[#made + 1] = face(list, i, REDS[n == #meshes and n > 1 and 2 or 1]) end
    end
    boxes, said = made, false
    if #boxes > 0 then draw() end
end)
