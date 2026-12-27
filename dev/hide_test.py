# Runs client/hide.lua with stand-ins for the game: python dev/hide_test.py  (needs: pip install lupa)
# Checks that originals are hidden only while their copy exists, and no hide is made or removed twice.
import os
from lupa import LuaRuntime

GAME = r'''
now, me, load_ok = 0, nil, true
hides, entities, handlers, threads, next_id = {}, {}, {}, {}, 0
local mt = {}
mt.__sub = function(a, b) return vector3(a.x - b.x, a.y - b.y, a.z - b.z) end
mt.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return setmetatable({ x = x, y = y, z = z }, mt) end
local function sphere(x, y, z, r, h) return ('%.2f %.2f %.2f %.2f %d'):format(x, y, z, r, h) end
function CreateModelHideExcludingScriptObjects(x, y, z, r, h)
    local k = sphere(x, y, z, r, h)
    assert(not hides[k], 'hide made twice')
    hides[k] = true
end
function RemoveModelHide(x, y, z, r, h)
    local k = sphere(x, y, z, r, h)
    assert(hides[k], 'removed a hide that was not there')
    hides[k] = nil
end
function CreateObjectNoOffset() next_id = next_id + 1 entities[next_id] = true return next_id end
function DoesEntityExist(e) return entities[e] == true end
function DeleteEntity(e) entities[e] = nil end
function SetEntityQuaternion() end
function FreezeEntityPosition() end
function SetModelAsNoLongerNeeded() end
function RequestModel() end
function HasModelLoaded() return load_ok end
function IsModelInCdimage() return true end
function GetGameTimer() return now end
function GetEntityCoords() return me end
function PlayerPedId() return 1 end
function NetworkIsSessionStarted() return true end
function TriggerServerEvent() end
function GetCurrentResourceName() return 'r' end
function RegisterNetEvent(n, f) handlers[n] = f end
function AddEventHandler(n, f) handlers[n] = f end
function Wait(ms) coroutine.yield(ms) end
function CreateThread(f) threads[#threads + 1] = { co = coroutine.create(f), at = 0 } end

function run(ms)
    local stop = now + ms
    while now < stop do
        now = now + 100
        for _, t in ipairs(threads) do
            if coroutine.status(t.co) ~= 'dead' and t.at <= now then
                local ok, wait = coroutine.resume(t.co)
                assert(ok, wait)
                t.at = now + (wait or 0)
            end
        end
    end
end
function count(t) local n = 0 for _ in pairs(t) do n = n + 1 end return n end
'''

lua = LuaRuntime()
lua.execute(GAME)
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, '..', 'Quack-ConflictTool', 'client', 'hide.lua'), encoding='utf-8') as f:
    lua.execute(f.read())
g = lua.globals()


def go(x, ms=3000):
    lua.execute(f'me = vector3({x}, 0, 0) run({ms})')


def check(hidden, copies, step):
    got = (lua.eval('count(hides)'), lua.eval('count(entities)'))
    assert got == (hidden, copies), f'{step}: hides, copies = {got}, expected {(hidden, copies)}'
    print('ok', step)


# three copies of one prop: two spots, both covering the kept one
LIST = '''handlers['qct:hides']({ { spots = {
    { hash = 5, pos = { 0.1, 0, 0 }, keep = { 0, 0, 0 }, keepRot = { 0, 0, 0, 1 } },
    { hash = 5, pos = { 0.2, 0, 0 }, keep = { 0, 0, 0 }, keepRot = { 0, 0, 0, 1 } } } } })'''

go(1000)
lua.execute(LIST)
check(0, 0, 'far away nothing is hidden')
go(10)
check(2, 1, 'near: originals hidden, one copy')
go(220)
check(2, 1, 'between 200 and 250 m the copy stays')
go(1000)
check(0, 0, 'far again: originals back')
go(10)
check(2, 1, 'near again')
lua.execute('entities = {}')
go(10)
check(2, 1, 'copy deleted by the game: made again, no second hide')
go(1000)
check(0, 0, 'and given back once')
go(10)
go(220)
lua.execute('entities = {}')
go(220)
check(0, 0, 'copy deleted while between 200 and 250 m: originals back')
go(1000)

go(10)
lua.execute('entities = {} load_ok = false')
go(10, 6000)
check(0, 0, 'model will not load: originals shown')
go(1000)
check(0, 0, 'walking away after a failed load')
lua.execute('load_ok = true')
go(10, 40000)
check(2, 1, 'retry succeeds')

lua.execute('entities = {} load_ok = false')
go(10, 500)  # the thread is now waiting for the model
lua.execute(LIST)
lua.execute('load_ok = true')
go(10, 6000)
check(2, 1, 'new list arrives while a model loads')

lua.execute("handlers['onResourceStop']('r')")
check(0, 0, 'stopping the resource gives everything back')
print('all passed')
