-- the JavaScript side reads the Lua config through this
exports('getConfig', function() return Config end)

-- a newer version at Config.UpdateUrl is said once in the console. The answer is read as text, never run.
local function number(version)
    local a, b, c = (version or ''):match('^(%d+)%.(%d+)%.(%d+)$')
    return a and a * 1000000 + b * 1000 + c
end
if Config.UpdateUrl and Config.UpdateUrl ~= '' then
    PerformHttpRequest(Config.UpdateUrl, function(status, body)
        local latest = status == 200 and body and body:match("\nversion '([%d%.]+)'")
        local mine = GetResourceMetadata(GetCurrentResourceName(), 'version', 0)
        if (number(latest) or 0) > (number(mine) or math.huge) then
            print(('[Quack-ConflictTool] version %s is out, this server has %s'):format(latest, mine))
        end
    end)
end
