"""server/bridge.lua: the update check says a newer version once, and nothing otherwise."""
import os
from lupa.lua54 import LuaRuntime

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'Quack-ConflictTool', 'server', 'bridge.lua'), encoding='utf-8') as f:
    BRIDGE = f.read()


def said(status, body, url='https://example.test/fxmanifest.lua'):
    lua = LuaRuntime(unpack_returned_tuples=True)
    lua.execute('''out = {} asked = false
        function exports() end
        function GetCurrentResourceName() return 'x' end
        function GetResourceMetadata() return '1.4.0' end
        function print(t) out[#out + 1] = t end''')
    lua.execute(f"Config = {{ UpdateUrl = '{url}' }}")
    lua.globals().PerformHttpRequest = lambda _, answer: (lua.execute('asked = true'), answer(status, body))
    lua.execute(BRIDGE)
    return list(lua.globals().out.values()), lua.globals().asked


def manifest(version):
    return f"fx_version 'cerulean'\nversion '{version}'\n"


assert 'version 1.10.0 is out' in said(200, manifest('1.10.0'))[0][0]
print('ok newer is said')
for status, body in ((200, manifest('1.4.0')), (200, manifest('1.3.9')), (404, manifest('9.0.0')), (200, '<html>'), (0, None)):
    assert said(status, body)[0] == [], (status, body)
print('ok same, older, missing and unreadable stay silent')
assert said(200, manifest('9.0.0'), url='') == ([], False)
print('ok an empty address asks nothing')
