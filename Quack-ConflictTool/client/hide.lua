-- Doubled props: hide the model at that spot and put one local copy back where the first map placed it.
-- Nothing on disk changes, and stopping the resource brings both back.
local spots = {}
local worldReady = false
local pending
local generation = 0 -- a new list arriving while a model loads makes the old spot obsolete
local hidden = {} -- which copies have their originals hidden, so no hide is ever made twice

local function removeCopy(spot)
    if spot.copy and DoesEntityExist(spot.copy) then DeleteEntity(spot.copy) end
    spot.copy = nil
end

-- every hide around one kept copy: with three or more, the others cover the same spot
local function setHidden(key, on)
    if (hidden[key] == true) == on then return end
    hidden[key] = on
    for _, o in ipairs(spots) do
        if o.key == key then
            if on then
                CreateModelHideExcludingScriptObjects(o.x, o.y, o.z, o.r, o.hash, true)
            else
                RemoveModelHide(o.x, o.y, o.z, o.r, o.hash, false)
            end
        end
    end
end

local function clear()
    generation = generation + 1
    for _, s in ipairs(spots) do
        setHidden(s.key, false)
        removeCopy(s)
    end
    spots, hidden = {}, {}
end

local function apply(list)
    clear()
    local kept = {} -- three copies of a prop still need only one replacement
    for _, hide in ipairs(list) do
        for _, sp in ipairs(hide.spots or {}) do
            local pos, keep = vector3(sp.pos[1] + 0.0, sp.pos[2] + 0.0, sp.pos[3] + 0.0), vector3(sp.keep[1] + 0.0, sp.keep[2] + 0.0, sp.keep[3] + 0.0)
            local r = math.max(0.1, #(pos - keep) + 0.1)
            -- never hide what cannot be put back
            if IsModelInCdimage(sp.hash) then
                local key = ('%d %.2f %.2f %.2f'):format(sp.hash, keep.x, keep.y, keep.z)
                spots[#spots + 1] = { x = pos.x, y = pos.y, z = pos.z, r = r, hash = sp.hash, key = key, keep = keep, rot = sp.keepRot, extra = kept[key] }
                kept[key] = true
            end
        end
    end
end

local function spawnCopy(s)
    local mine = generation
    RequestModel(s.hash)
    local deadline = GetGameTimer() + 3000
    while not HasModelLoaded(s.hash) and GetGameTimer() < deadline do Wait(0) end
    if mine ~= generation then return end
    if not HasModelLoaded(s.hash) then
        -- never leave a spot empty: keep the originals shown and try later
        setHidden(s.key, false)
        s.retryAt = GetGameTimer() + 30000
        return
    end
    s.retryAt = nil
    local obj = CreateObjectNoOffset(s.hash, s.keep.x, s.keep.y, s.keep.z, false, false, false)
    if obj ~= 0 then
        SetEntityQuaternion(obj, s.rot[1] + 0.0, s.rot[2] + 0.0, s.rot[3] + 0.0, s.rot[4] + 0.0)
        FreezeEntityPosition(obj, true)
        s.copy = obj
        setHidden(s.key, true)
    else
        -- the game will not make this one as an object: show the originals again
        setHidden(s.key, false)
        s.extra = true
    end
    SetModelAsNoLongerNeeded(s.hash)
end

-- copies exist only near the player, so a long list costs nothing far away
CreateThread(function()
    while not NetworkIsSessionStarted() do Wait(500) end
    worldReady = true
    if pending then apply(pending) else TriggerServerEvent('qct:requestHides') end
    while true do
        local me = GetEntityCoords(PlayerPedId())
        local mine = generation
        for _, s in ipairs(spots) do
            -- spawning waits for the model, and a new list can arrive meanwhile: this one is then dead
            if mine ~= generation then break end
            local d = #(me - s.keep)
            if s.extra or (s.retryAt and GetGameTimer() < s.retryAt) then
                -- nothing to spawn, or not yet
            elseif d < 200.0 then
                if not (s.copy and DoesEntityExist(s.copy)) then spawnCopy(s) end
            elseif hidden[s.key] and (d > 250.0 or not DoesEntityExist(s.copy)) then
                -- a large prop is drawn from further than the copy lives: give the originals back
                setHidden(s.key, false)
                removeCopy(s)
            end
        end
        Wait(1000)
    end
end)

RegisterNetEvent('qct:hides', function(list)
    pending = list
    if worldReady then apply(list) end
end)

AddEventHandler('onResourceStop', function(resource)
    if resource == GetCurrentResourceName() then clear() end
end)
