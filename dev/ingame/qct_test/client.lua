-- the spawn moves the player, so a test must not start before it has happened
QctSpawned = false
AddEventHandler('playerSpawned', function() QctSpawned = true end)

-- the only spawning this server does: no gamemode or map resources
CreateThread(function()
    while not NetworkIsSessionStarted() do Wait(100) end
    exports.spawnmanager:spawnPlayer({ x = -1336.0, y = -3054.0, z = 14.0, heading = 0.0, model = `a_m_y_hipster_01` })
end)

-- a still, quiet world: clear sky stopped at noon, nobody about, as little sound as the game allows
CreateThread(function()
    while not NetworkIsSessionStarted() do Wait(100) end
    for _, scene in ipairs({ 'CHARACTER_CHANGE_IN_SKY_SCENE', 'FBI_HEIST_H5_MUTE_AMBIENCE_SCENE' }) do StartAudioScene(scene) end
    for _, flag in ipairs({ 'PoliceScannerDisabled', 'DisableFlightMusic' }) do SetAudioFlag(flag, true) end
    -- the airfield's own planes and trucks come from generators and scenarios, which the densities do not reach
    SetCreateRandomCops(false)
    SetRandomTrains(false)
    SetRandomBoats(false)
    SetGarbageTrucks(false)
    for i = 1, 15 do EnableDispatchService(i, false) end
    CreateThread(function()
        while true do
            local at = GetEntityCoords(PlayerPedId())
            SetAllVehicleGeneratorsActiveInArea(at.x - 500.0, at.y - 500.0, at.z - 100.0, at.x + 500.0, at.y + 500.0, at.z + 100.0, false, false)
            RemoveVehiclesFromGeneratorsInArea(at.x - 500.0, at.y - 500.0, at.z - 100.0, at.x + 500.0, at.y + 500.0, at.z + 100.0, false)
            ClearAreaOfPeds(at.x, at.y, at.z, 500.0, 1)
            ClearAreaOfVehicles(at.x, at.y, at.z, 500.0, false, false, false, false, false)
            Wait(2000)
        end
    end)
    while true do
        SetWeatherTypeNowPersist('EXTRASUNNY')
        SetRainLevel(0.0)
        SetWind(0.0)
        NetworkOverrideClockTime(QctHour or 12, 0, 0)  -- a check that needs the night sets QctHour
        CancelMusicEvent('MP_MC_PLAYING')
        SetUserRadioControlEnabled(false)
        for _ = 1, 100 do
            SetPedDensityMultiplierThisFrame(0.0)
            SetScenarioPedDensityMultiplierThisFrame(0.0, 0.0)
            SetVehicleDensityMultiplierThisFrame(0.0)
            SetRandomVehicleDensityMultiplierThisFrame(0.0)
            SetParkedVehicleDensityMultiplierThisFrame(0.0)
            Wait(0)
        end
    end
end)

RegisterNetEvent('qct_test:run', function(code)
    CreateThread(function()
        local fn, err = load('return ' .. code)
        if not fn then fn, err = load(code) end
        local answer = fn and { pcall(fn) } or { false, err }
        local ok, text = pcall(json.encode, answer)
        TriggerServerEvent('qct_test:result', ok and text or tostring(answer[2]))
    end)
end)
