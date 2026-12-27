"""The editor's help strips (client/strips.lua) with the game stood in: what each mode shows, in both languages."""
import os
import re
from lupa.lua54 import LuaRuntime

res = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'Quack-ConflictTool')
read = lambda *p: open(os.path.join(res, *p), encoding='utf-8').read()
PT = dict((a.replace("\\'", "'"), b.replace("\\'", "'")) for a, b in
          re.findall(r"^\s*\['((?:\\.|[^'])*)'\]\s*=\s*'((?:\\.|[^'])*)',", read('locales', 'pt-pt.lua'), re.M))

lua = LuaRuntime(unpack_returned_tuples=True)
lua.execute(read('client', 'strips.lua'))
lua.execute('''
missing = {}
function strips(s, texts, keys)
    s.wholeNames = s.wholeNames or {}
    local function say(k, ...)
        if texts and not texts[k] then missing[k] = true end
        local t = texts and texts[k] or k
        return select('#', ...) > 0 and t:format(...) or t
    end
    local lines = EditorStrips(s, function(c, d) return keys and keys[c] or d end, say)
    return table.concat(lines, '\\n')
end''')

BASE = {'brush': 1.0, 'chosen': 0, 'grid': False, 'handle': 'Move', 'file': 'a.ybn', 'resource': 'map_a'}


def shown(state, texts=None, keys=None):
    s = dict(BASE, **state)
    if 'wholeNames' in s:
        s['wholeNames'] = lua.table_from(s['wholeNames'])
    return lua.globals().strips(lua.table_from(s), texts and lua.table_from(texts), keys and lua.table_from(keys))


def has(state, *wanted, missing=(), **kw):
    text = shown(state, **kw)
    for w in wanted:
        assert w in text, f'{state}: no {w!r} in\n{text}'
    for w in missing:
        assert w not in text, f'{state}: {w!r} in\n{text}'
    print('ok', state, wanted)


has({'mouse': True}, '[Click] pick a prop', '[Hold right] look around', '[Backspace] close')
assert shown({'mouse': True}).startswith('[Click]')
has({'mouse': False}, '[E] pick a prop', missing=('[Click]',))
has({'mouse': True, 'picked': 'prop'}, '[Drag arrows] move', '[2] rotate', '[Right click] menu', '[Delete] remove')
has({'mouse': False, 'picked': 'prop'}, '[Arrows] [PgUp/PgDn] move', '[Z/X] turn')
has({'mouse': True, 'picked': 'occluder'}, '[Delete] switch off', '[4] size', '[U] type a position')
has({'collision': True, 'mouse': True}, '[Hold left] choose', '[Hold Ctrl] unchoose', '[Num +/-] brush 1.0 m',
    '[Right click] paint, move', 'a.ybn in map_a', '0 faces chosen', missing=('Grid',))
has({'collision': True, 'mouse': False}, '[Wheel] brush 1.0 m')
has({'collision': True, 'mouse': True, 'wholeNames': ['metal'], 'chosen': 1}, 'Whole surface: metal + 1 faces')
has({'collision': True, 'moving': True, 'moved': True, 'mouse': True, 'picked': 'prop'},
    'NOT SAVED', '[Enter] save', '[Y] undo', 'Grid off')
has({'collision': True, 'mouse': True, 'draft': True}, 'DRAFT: not in the file yet')
has({'mouse': True, 'fly': True}, 'FREE CAMERA', '[WASD] fly', '[F] stop')
has({'mouse': True, 'waiting': 'map_b'}, 'Waiting for a server restart: map_b')
has({'mouse': True, 'waiting': ''}, missing=('Waiting',))
has({'mouse': True, 'finding': True, 'keepable': True}, '[K] ignore', '[J] next conflict')
has({'mouse': True}, missing=('[K]', '[J]', 'Grid'))
has({'mouse': True, 'moved': True, 'picked': 'prop'}, '[P] save', keys={'qct_save': 'P'})
has({'mouse': True, 'all': True}, '[G] find floating props', '[H] grid', '[B] put on the ground', '[I] hide text')
every = shown({'mouse': False, 'picked': 'prop', 'all': True})
for key in ('[Delete]', '[B]', '[U]', '[Z/X]', '[G]'):
    assert every.count(key) == 1, f'{key} listed {every.count(key)} times in\n{every}'
assert '[Enter] save' in every and '[2] rotate' in every
print('ok all keys lists each key once')

# every line of every state fits one text component, in both languages, and never uses the | that looks like I
states = [dict(collision=c, mouse=m, moving=v, moved=v, picked=p, fly=f, draft=c, finding=True, many=True, all=a, waiting='map_a, map_b',
               wholeNames=['metal solid small'] if c else [])
          for c in (False, True) for m in (False, True) for v in (False, True) for p in (None, 'prop', 'occluder')
          for f in (False, True) for a in (False, True)]
for state in states:
    state = {k: v for k, v in state.items() if v is not None}
    for texts in (None, PT):
        for line in shown(state, texts=texts).split('\n'):
            assert len(line.encode()) <= 99, f'{len(line.encode())}: {line}'
            assert '|' not in line, line
assert not list(lua.globals().missing), f'not in pt-pt.lua: {sorted(lua.globals().missing)}'
print('ok', len(states), 'states translated and fit in both languages')

# a rebound key is named as bound, also the arrows, the brush and the draft's way out
has({'mouse': False, 'picked': 'prop'}, '[I/K/J/L] [PgUp/PgDn] move', keys={'qct_north': 'I', 'qct_south': 'K', 'qct_left': 'J', 'qct_right': 'L'})
has({'mouse': False, 'picked': 'prop'}, '[Arrows] [N/P] move', keys={'qct_up': 'N', 'qct_down': 'P'})
has({'collision': True, 'mouse': True}, '[P/O] brush', keys={'qct_grow': 'P', 'qct_shrink': 'O'})
has({'collision': True, 'mouse': True, 'draft': True}, '([X])', keys={'qct_close': 'X'})
# nothing shown that cannot work, nothing missing that can
has({'mouse': True, 'fly': True}, '[F] stop', missing=('[F] fly',))
has({'mouse': True, 'finding': True, 'keepable': False}, '[J] next conflict', missing=('[K]',))
has({'mouse': True, 'finding': True, 'keepable': True}, '[K] ignore')
has({'mouse': True, 'many': True}, '[Q] next')
has({'mouse': True, 'waiting': 'a, b, c, d, e'}, 'Waiting for a server restart: 5 resources')
