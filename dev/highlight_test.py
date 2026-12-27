# Runs client/highlight.lua with stand-ins for the game: python dev/highlight_test.py  (needs: pip install lupa)
import os
from lupa import LuaRuntime

GAME = r'''
now, me, lines, sent = 0, nil, {}, {}
local mt = {}
mt.__sub = function(a, b) return vector3(a.x - b.x, a.y - b.y, a.z - b.z) end
mt.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return setmetatable({ x = x, y = y, z = z }, mt) end
Config = { MarkerDistance = 150.0 }
far = {}
function SendNUIMessage(m) if m.action == 'far' then far[#far + 1] = m.data end end
local handlers, nui, threads = {}, {}, {}
function GetModelDimensions(h)
    if h == 9 then return vector3(0, 0, 0), vector3(0, 0, 0) end
    return vector3(-1, -2, 0), vector3(1, 2, 3)
end
function DrawLine(x1, y1, z1, x2, y2, z2, r, g, b) lines[#lines + 1] = { x1, y1, z1, x2, y2, z2, r, g, b } end
function GetGameTimer() return now end
function GetEntityCoords() return me end
function GetFinalRenderedCamCoord() return vector3(0, 0, 0) end
function GetFinalRenderedCamRot() return vector3(0, 0, 0) end
function PlayerPedId() return 1 end
function TriggerServerEvent(name, id) sent[#sent + 1] = id end
function RegisterNetEvent(n, f) handlers[n] = f end
function RegisterNUICallback(n, f) nui[n] = f end
function Wait(ms) coroutine.yield(ms) end
function CreateThread(f) threads[#threads + 1] = { co = coroutine.create(f), at = 0 } end
function open(id) nui.highlight({ id = id }, function() end) end
function answer(id, shapes) handlers['qct:highlight'](id, shapes) end
-- one frame, 600 ms after the last so the nearby list is worked out again
function frame()
    lines = {}
    now = now + 600
    for _, t in ipairs(threads) do
        if coroutine.status(t.co) ~= 'dead' then
            local ok, err = coroutine.resume(t.co)
            assert(ok, err)
        end
    end
    return #lines
end
function alive() local n = 0 for _, t in ipairs(threads) do if coroutine.status(t.co) ~= 'dead' then n = n + 1 end end return n end
function extent(axis)
    local lo, hi = math.huge, -math.huge
    for _, l in ipairs(lines) do
        lo, hi = math.min(lo, l[axis], l[axis + 3]), math.max(hi, l[axis], l[axis + 3])
    end
    return lo, hi
end
'''

lua = LuaRuntime(unpack_returned_tuples=True)
lua.execute(GAME)
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, '..', 'Quack-ConflictTool', 'client', 'highlight.lua'), encoding='utf-8') as f:
    lua.execute(f.read())


def frame(x=0):
    lua.execute(f'me = vector3({x}, 0, 0)')
    return lua.eval('frame()')


def near(got, want, step):
    assert all(abs(a - b) < 0.01 for a, b in zip(got, want)), f'{step}: {got}, expected {want}'
    print('ok', step)


# a prop at 10,0,0 turned a quarter turn: its 2 x 4 footprint swaps to 4 x 2
lua.execute("open('a') answer('a', { { hash = 1, pos = { 10, 0, 0 }, rot = { 0, 0, 0.70710678, 0.70710678 }, c = 'green' } })")
assert frame() == 12
near(lua.eval('extent(1)'), (8, 12), 'turned prop: x')
near(lua.eval('extent(2)'), (-1, 1), 'turned prop: y')
assert frame(1000) == 0
print('ok nothing drawn far away')

# an area you stand inside counts as near, however large
lua.execute("open('b') answer('b', { { pos = { 0, 0, 0 }, rot = { 0, 0, 0, 1 }, min = { -900, -900, -5 }, max = { 900, 900, 5 }, c = 'blue' } })")
assert frame(100) == 12
print('ok large area drawn from inside')

lua.execute("open('c') answer('b', { { hash = 1, pos = { 0, 0, 0 } } })")
assert frame() == 0
print('ok a late answer for a closed finding is dropped')

lua.execute("answer('c', { { hash = 9, pos = { 0, 0, 0 } } })")
assert frame() == 12
near(lua.eval('extent(1)'), (-0.5, 0.5), 'unknown model gets a small box')

lua.execute("local many = {} for i = 1, 300 do many[i] = { hash = 1, pos = { i / 10, 0, 0 } } end open('d') answer('d', many)")
assert frame() == 1200 and lua.eval('alive()') == 1
print('ok at most 100 boxes, one drawing thread')

lua.execute('open(nil)')
frame()
assert frame() == 0 and lua.eval('alive()') == 0
print('ok closing stops the drawing')
print('all passed')

# far from everything drawn, the menu is told how far, once; back near, told once
lua.execute("far = {} open('e') answer('e', { { hash = 1, pos = { 10, 0, 0 } } })")
frame(1000)
frame(1000)
assert lua.eval('#far') == 1 and 980 < lua.eval('far[1]') < 1000, lua.eval('far[1]')
frame(0)
frame(0)
assert lua.eval('#far') == 2 and lua.eval('far[2]') is False
print('ok the menu hears when it is too far to see')
