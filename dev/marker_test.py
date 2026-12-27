"""client/main.lua with the game stood in: what the markers and the way back show."""
import os
from lupa.lua54 import LuaRuntime

GAME = r'''
now, me, armed, texts, events, nui, commands, threads, sentNui, state = 0, nil, false, {}, {}, {}, {}, {}, {}, {}
local mt = {}
mt.__sub = function(a, b) return vector3(a.x - b.x, a.y - b.y, a.z - b.z) end
mt.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return setmetatable({ x = x, y = y, z = z }, mt) end
Config = { MarkerDistance = 150.0, Command = 'conflicttool', Key = '', Experimental = { editProps = true }, ExportColumns = {} }
-- any native not named here does nothing
setmetatable(_G, { __index = function(_, k) if k:match('^%u') then return function() end end end })
function Texts() return {} end
function Translate(_, m) return (m[1]:format(table.unpack(m, 2))) end
function GetGameTimer() return now end
function GetHashKey() return 1 end
function GetResourceKvpInt() return 0 end
function PlayerPedId() return 1 end
function GetEntityCoords() return me end
function GetVehiclePedIsIn() return 0 end
function HasCollisionLoadedAroundEntity() return true end
function SetPedCoordsKeepVehicle(_, x, y, z) me = vector3(x, y, z) end
function IsPedArmed() return armed end
function IsNuiFocused() return false end
function IsPauseMenuActive() return false end
function EditorOn() return false end
-- the marker at x = 0 is in the middle of the screen
function GetScreenCoordFromWorldCoord(x) return true, x == 0 and 0.5 or 0.9, 0.5 end
function AddTextComponentSubstringPlayerName(t) texts[#texts + 1] = t end
function SendNUIMessage(m) sentNui[#sentNui + 1] = m end
function RegisterNetEvent(n, f) events[n] = f end
function RegisterNUICallback(n, f) nui[n] = f end
function RegisterCommand(n, f) commands[n] = f end
LocalPlayer = { state = { set = function(_, k, v) state[k] = v end } }
function Wait(ms) if coroutine.isyieldable() then coroutine.yield(ms) end end
function CreateThread(f) threads[#threads + 1] = coroutine.create(f) end
function frame()
    texts = {}
    now = now + 600
    for _, co in ipairs(threads) do
        if coroutine.status(co) ~= 'dead' then
            local ok, err = coroutine.resume(co)
            assert(ok, err)
        end
    end
    return table.concat(texts, '\n')
end
'''

lua = LuaRuntime(unpack_returned_tuples=True)
lua.execute(GAME)
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'Quack-ConflictTool', 'client', 'main.lua'), encoding='utf-8') as f:
    lua.execute(f.read())
run = lua.execute
get = lua.eval


def check(condition, step):
    assert condition, step
    print('ok', step)


run('''
me = vector3(0, -5, 0)
events['qct:results']({ { id = 'a', sev = 'high', fixes = {} }, { id = 'b', sev = 'low', fixes = {} } }, {}, true)
nui.markers({ on = true, list = { { pos = { 0, 0, 0 }, id = 'a', label = 'x.ymap → y.ymap', what = 'High · Doubled' },
    { pos = { 20, 0, 0 }, id = 'b', label = 'far.ybn', what = 'Low · Overlap' } } }, function() end)
''')
shown = get('frame()')
check('x.ymap > y.ymap' in shown, 'the arrow the game font lacks is written as >')
check('far.ybn' not in shown and 'Low' in shown, 'only the marker looked at shows its file names')
check('Right click: menu' in shown, 'the menu hint')
# two findings at one place: one label there, not two printed over each other
run("""nui.markers({ on = true, list = { { pos = { 0, 0, 0 }, id = 'a', label = 'x.ymap' }, { pos = { 20, 0, 0 }, id = 'b', label = 'far.ybn' },
    { pos = { 21, 0, 0 }, id = 'c', label = 'also.ybn' } } }, function() end)""")
two = get('frame()')
check(two.count('Low') + two.count('Medium') == 1, f'labels do not print over each other: {two!r}')
# a ball only from afar: close by it would cover what it marks
run("balls = 0 function DrawMarker() balls = balls + 1 end nui.markers({ on = true, list = { { pos = { 0, 0, 0 }, id = 'a', label = 'x' } } }, function() end)")
run('me = vector3(0, -5, 0) frame()')
check(get('balls') == 0, 'no ball within 10 m')
run('me = vector3(0, -40, 0) frame()')
check(get('balls') == 1, 'a ball from afar')
run('me = vector3(0, -5, 0)')
run('armed = true')
check('Put your weapon away for the menu' in get('frame()'), 'with a weapon out it says why there is no menu')
run('armed = false')
run("commands['+qct_marker']() commands['-qct_marker']()")
items = [i['label'] for i in get('sentNui[#sentNui].data.items').values()]
check(items[-1] == 'Hide markers', f'the marker menu can hide them: {items}')
run("MarkerChoice('unmark')")
frame = get('frame()')
check('far.ybn' not in frame and 'x.ymap' not in frame and get('state.qctMarkers') is None, 'hidden')

# the way back stays until the admin leaves, not for a minute
run("me = vector3(500, 500, 0) nui['goto']({ pos = { 0, 0, 0 }, id = 'a', label = 'a', list = {} }, function() end)")
run('frame()')
run('now = now + 120000')
check('back to the list' in get('frame()'), 'the way back is still there after two minutes')
run('me = vector3(0, 400, 0)')
run('frame()')
check('back to the list' not in get('frame()'), 'and gone once the admin is far from the spot')

run('sentNui = {} RememberPlace() me = vector3(9, 9, 9) RememberPlace()')
check(get('sentNui[1].action') == 'back', 'the menu hears there is a way back')

# the codes the game gave for these bindings, read in a real run
run("function GetControlInstructionalButton() return 'b_1003' end")
check(get("KeyName('qct_save', 'x')") == 'Enter', 'a special key is named, not left at the default')
run("function GetControlInstructionalButton() return 'b_999999' end")
check(get("KeyName('qct_save', 'x')") == 'x', 'an unknown one falls back')
