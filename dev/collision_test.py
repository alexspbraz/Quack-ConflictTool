"""client/collision.lua with the game stood in: what writes a collision file, and when."""
import os
from lupa.lua54 import LuaRuntime

GAME = r'''
now, events, nui, sent, notices, threads = 10000, {}, {}, {}, {}, {}
Config = { Experimental = { editProps = true } }
local mt = {}
mt.__sub = function(a, b) return vector3(a.x - b.x, a.y - b.y, a.z - b.z) end
mt.__len = function(a) return math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z) end
function vector3(x, y, z) return setmetatable({ x = x, y = y, z = z }, mt) end
-- any native not named here does nothing
setmetatable(_G, { __index = function(_, k) if k:match('^%u') then return function() end end end })
function Texts() return {} end
function Translate(_, m) return (m[1]:format(table.unpack(m, 2))) end
function GetGameTimer() return now end
function GetHashKey() return 1 end
function KeyName(command, fallback) return command == 'qct_remove' and 'P' or fallback end
function EditorUnsaved() return false end
function EditorBound() return false end
function EditorMove() end
-- straight down on the one triangle
function EditorAim() return { 0.2, 0.2, 5.0 }, { 0.0, 0.0, -1.0 } end
function EditorNotice(m) notices[#notices + 1] = Translate({}, m) return true end
function GetFinalRenderedCamCoord() return vector3(0, 0, 5) end
function GetFinalRenderedCamRot() return vector3(0, 0, 0) end
function GetEntityCoords() return vector3(0, 0, 0) end
function TriggerServerEvent(name, data) sent[#sent + 1] = { name, data } end
function RegisterNetEvent(n, f) events[n] = f end
function RegisterNUICallback(n, f) nui[n] = f end
LocalPlayer = { state = { set = function() end } }
function CreateThread(f) threads[#threads + 1] = f end
function writes() local n = 0 for _, s in ipairs(sent) do if s[1] == 'qct:ybnEdit' then n = n + 1 end end return n end
'''

lua = LuaRuntime(unpack_returned_tuples=True)
lua.execute(GAME)
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'Quack-ConflictTool', 'client', 'collision.lua'), encoding='utf-8') as f:
    lua.execute(f.read())
run, get = lua.execute, lua.eval


def check(condition, step):
    assert condition, step
    print('ok', step)


run('''
nui.showYbn({ resource = 'map_a', rel = 'stream/a.ybn' }, function() end)
events['qct:ybnMesh']({ resource = 'map_a', rel = 'stream/a.ybn', total = 1,
    faces = { 0, 0, 0, 1, 0, 0, 0, 1, 0, 3, 0, 0, 0 } })
CollisionPick()
CollisionRemove()
''')
check('P again.' in get('notices[#notices]'), 'a whole surface is asked about, naming the bound key')
run('now = now + 100 CollisionRemove()')
check(get('writes()') == 0, 'a double tap does not remove it')
run('now = now + 700 CollisionRemove()')
check(get('writes()') == 1, 'a second press later does')
