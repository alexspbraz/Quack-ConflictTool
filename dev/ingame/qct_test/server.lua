-- qx <lua>: run it on every client, the answer is printed here. Server console and rcon only.
RegisterCommand('qx', function(source, _, raw)
    if source ~= 0 then return end
    if GetConvar('sv_lan', 'false') ~= 'true' and GetConvar('sv_lan', '0') ~= '1' then return print('qx: refused, not a LAN test server') end
    TriggerClientEvent('qct_test:run', -1, raw:sub(4))
end, true)

RegisterNetEvent('qct_test:result', function(text)
    print(('qx[%d] %s'):format(source, tostring(text)))
end)
