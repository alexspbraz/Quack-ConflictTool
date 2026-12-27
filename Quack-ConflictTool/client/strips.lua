-- The editor's on-screen help: what can be pressed now, the main action first. Pure, so dev/strip_test.py runs it.
-- s: collision, mouse, fly, moving (a collision part in hand), moved, picked ('prop', 'occluder'), many, finding,
-- draft, chosen, brush, wholeNames, grid, handle, all, file, resource, waiting (resources not restarted yet)
function EditorStrips(s, key, say)
    local lines = {}
    -- one text component holds 99 bytes: a longer row breaks between two keys
    local function row(parts)
        local line
        for _, part in ipairs(parts) do
            local joined = line and line .. '  ' .. part or part
            if line and #joined > 99 then
                lines[#lines + 1], line = line, part
            else
                line = joined
            end
        end
        lines[#lines + 1] = line
    end
    local function k(command, fallback, word, ...) return '[' .. key(command, fallback) .. '] ' .. say(word, ...) end
    local function fixed(name, word, ...) return '[' .. say(name) .. '] ' .. say(word, ...) end
    -- the two bindings of a pair as bound; `both` while neither has a letter of its own
    local function pair(a, b, plainA, plainB, both)
        local x, y = key(a, ''), key(b, '')
        if x == '' and y == '' then return both end
        return (x == '' and plainA or x) .. '/' .. (y == '' and plainB or y)
    end
    local function arrows()
        local n, so, w, e = key('qct_north', ''), key('qct_south', ''), key('qct_left', ''), key('qct_right', '')
        local four = (n == '' or so == '' or w == '' or e == '') and say('Arrows') or n .. '/' .. so .. '/' .. w .. '/' .. e
        return '[' .. four .. '] [' .. pair('qct_up', 'qct_down', 'PgUp', 'PgDn', 'PgUp/PgDn') .. '] ' .. say('move')
    end
    local function turning()
        return '[' .. key('qct_turnleft', 'Z') .. '/' .. key('qct_turnright', 'X') .. '] ' .. say('turn')
    end
    local part = s.collision and s.moving
    local all = s.all
    local faces = s.collision and not part
    local prop = s.picked == 'prop' and not faces
    local occluder = s.picked == 'occluder' and not faces

    if s.waiting and s.waiting ~= '' then
        local _, commas = s.waiting:gsub(',', '')
        row({ commas > 2 and say('Waiting for a server restart: %d resources', commas + 1) or say('Waiting for a server restart: %s', s.waiting) })
    end
    if s.moved then
        row({ say('NOT SAVED'), k('qct_save', 'Enter', 'save'), k('qct_undo', 'Y', 'undo') })
    end
    if s.fly then
        row({ say('FREE CAMERA'), fixed('WASD', 'fly'), '[' .. say('Space') .. '/Ctrl] ' .. say('up, down'),
            fixed('Shift', 'faster'), k('qct_fly', 'F', 'stop') })
    end

    if faces then
        row({ fixed('Hold left', 'choose'), fixed('Hold Ctrl', 'unchoose'),
            s.mouse and '[' .. pair('qct_grow', 'qct_shrink', 'Num +', 'Num -', 'Num +/-') .. '] ' .. say('brush %.1f m', s.brush) or fixed('Wheel', 'brush %.1f m', s.brush),
            s.mouse and fixed('Right click', 'paint, move') or k('qct_mouse', 'M', 'mouse: paint, move') })
        row({ k('qct_pick', 'E', 'whole surface'), k('qct_remove', 'Delete', 'remove'), k('qct_xray', 'V', 'through walls') })
    end
    if part then
        local moves = { arrows(), turning() }
        if s.mouse then table.insert(moves, 1, fixed('Drag arrows', 'move')) end
        if not s.moved then moves[#moves + 1] = k('qct_undo', 'Y', 'back to the faces') end
        row(moves)
    elseif prop and s.mouse then
        local parts = { fixed('Drag arrows', 'move'), k('+gizmoRotation', '2', 'rotate'), fixed('Right click', 'menu'),
            k('qct_ground', 'B', 'put on the ground'), k('qct_values', 'U', 'type a position') }
        if not s.moved then parts[#parts + 1] = k('qct_remove', 'Delete', 'remove') end
        row(parts)
    elseif prop then
        local parts = { arrows(), turning(), k('qct_values', 'U', 'type a position'), k('qct_ground', 'B', 'put on the ground') }
        if not s.moved then parts[#parts + 1] = k('qct_remove', 'Delete', 'remove') end
        row(parts)
    elseif occluder then
        local parts = { arrows(), turning() }
        if s.mouse then parts[#parts + 1] = k('+gizmoScale', '4', 'size') end
        parts[#parts + 1] = k('qct_values', 'U', 'type a position')
        if not s.moved then parts[#parts + 1] = k('qct_remove', 'Delete', 'switch off') end
        row(parts)
    elseif not faces then
        if s.mouse then
            local parts = { fixed('Click', 'pick a prop'), fixed('Hold right', 'look around') }
            if not s.fly then parts[#parts + 1] = k('qct_fly', 'F', 'fly') end
            parts[#parts + 1] = k('qct_heights', 'G', 'find floating props')
            row(parts)
        else
            local parts = { k('qct_pick', 'E', 'pick a prop') }
            if not s.fly then parts[#parts + 1] = k('qct_fly', 'F', 'fly') end
            parts[#parts + 1] = k('qct_heights', 'G', 'find floating props')
            row(parts)
        end
    end

    -- the full list adds only what the rows above have not said
    local function rest(parts)
        local said, fresh = table.concat(lines, '  '), {}
        for _, part in ipairs(parts) do
            if not said:find(part:match('^%b[]'), 1, true) then fresh[#fresh + 1] = part end
        end
        row(fresh)
    end
    if all then
        rest({ k('qct_pick', 'E', 'pick'), k('qct_next', 'Q', 'next'), k('qct_heights', 'G', 'find floating props'),
            k('qct_fly', 'F', 'free camera') })
        rest({ arrows(), turning(), k('qct_save', 'Enter', 'save'), k('qct_undo', 'Y', 'undo'),
            k('qct_remove', 'Delete', 'remove') })
        rest({ k('+gizmoTranslation', '1', 'move'), k('+gizmoRotation', '2', 'rotate'), k('+gizmoLocal', '3', 'axes'),
            k('+gizmoScale', '4', 'size'), k('qct_ground', 'B', 'put on the ground'), k('qct_values', 'U', 'type a position') })
    elseif s.many and not s.moved then
        row({ k('qct_next', 'Q', 'next') })
    end

    if s.collision then
        -- many surfaces are counted: their names would not fit the strip
        local whole = #s.wholeNames > 2 and say('%d surfaces', #s.wholeNames) or table.concat(s.wholeNames, ', ')
        row({ say('%s in %s', s.file, s.resource), #s.wholeNames > 0
            and say('Whole surface: %s + %d faces', whole, s.chosen)
            or say('%d faces chosen', s.chosen) })
        if s.draft then row({ say('DRAFT: not in the file yet. Write it from the menu ([%s])', key('qct_close', 'Backspace')) }) end
    end
    -- grid and handle mean something only while something is moved
    if s.moved or s.moving or all then
        local mode = { s.grid and say('Grid %.2f m', 0.25) or say('Grid off') }
        if s.mouse then mode[#mode + 1] = say(s.handle) end
        row(mode)
    end

    local last = {}
    if all then last[#last + 1] = k('qct_grid', 'H', 'grid') end
    if s.finding then
        if s.keepable then last[#last + 1] = k('qct_keep', 'K', 'ignore') end
        last[#last + 1] = k('qct_nextconflict', 'J', 'next conflict')
    end
    last[#last + 1] = k('qct_mouse', 'M', 'mouse on/off')
    last[#last + 1] = k('qct_hideui', 'I', all and 'hide text' or 'all keys')
    last[#last + 1] = k('qct_close', 'Backspace', 'close')
    row(last)
    return lines
end
