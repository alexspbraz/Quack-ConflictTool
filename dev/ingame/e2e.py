"""Full automated test in a real game: builds conflicting test maps, starts the local server, joins with the
FiveM client, drives the real menu and checks the results on disk and in the world.

    ..\\_testserver\\venv\\Scripts\\python -I dev\\ingame\\e2e.py

First time only: run setup.ps1 next to this file, then put a key in _testserver\\data\\license.cfg.
Needs GTA V, FiveM (signed in), CodeWalker. The game window comes to the front: leave the PC alone meanwhile.
"""
import base64, hashlib, json, math, os, re, shutil, socket, subprocess, sys, threading, time, traceback, urllib.request
from pathlib import Path

import websocket

REPO = Path(__file__).resolve().parents[2]
TS = Path(os.environ.get('QCT_TESTSERVER', REPO.parent / '_testserver'))
DATA, RES, LOG = TS / 'data', TS / 'data' / 'resources', TS / 'server.log'
SHOTS = TS / 'shots'
MAPS = ('map_a', 'map_b', 'map_c')
SITE = (-1336.0, -3044.0, 13.0)  # where make-fixtures.ps1 -InGame puts the maps
BENCH = (SITE[0] + 10, SITE[1] + 10, SITE[2])  # a prop's base, on the ground
# map_b's bench stands 0.05 m east of map_a's, so the two do not coincide; the mouse test picks it
BENCH_B = (BENCH[0] + 0.05, BENCH[1], BENCH[2])

results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok), str(detail)))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail else ''), flush=True)
    return ok


def wait_for(fn, timeout=30, every=0.5):
    end = time.time() + timeout
    while True:
        value = fn()
        if value or time.time() > end:
            return value
        time.sleep(every)


# ---------------------------------------------------------------- server
def rcon(command):
    """Sends a console command and makes sure it arrived: the server drops commands that come too fast,
    without a word. It logs each one it gets, so send again until that line shows up."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        for _ in range(15):
            offset = LOG.stat().st_size
            s.sendto(b'\xff\xff\xff\xffrcon local-test ' + command.encode(), ('127.0.0.1', 30120))
            if wait_for(lambda: f'rcon]  {command}' in log_text(offset), 1.5, 0.1):
                return True
            time.sleep(1)
        raise RuntimeError(f'the server never took the command: {command[:60]}')
    finally:
        s.close()


def log_text(offset=0):
    with open(LOG, 'rb') as f:
        f.seek(offset)
        return re.sub(r'\x1b\[[0-9;]*m', '', f.read().decode('utf-8', 'replace'))


def qx(code, timeout=8):
    """Runs Lua on the client; returns the list of its answers, or None."""
    offset = LOG.stat().st_size
    rcon('qx ' + code)

    def answer():
        found = re.search(r'qx\[\d+\] (\[.*\])\s*$', log_text(offset), re.M)
        return json.loads(found.group(1)) if found else None
    got = wait_for(answer, timeout, 0.25)
    if got and got[0] is not True:
        print('  lua error:', got[1:])
        return None
    return got[1:] if got else None


def stop_server():
    """Only ever the server inside the test folder."""
    subprocess.run(['powershell', '-NoProfile', '-Command',
                    f"Get-Process FXServer -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -like '{TS}\\*' }} | Stop-Process -Force"],
                   check=False)
    time.sleep(2)


# ---------------------------------------------------------------- the client
CLIENT_LOGS = Path(os.environ['LOCALAPPDATA']) / 'FiveM' / 'FiveM.app' / 'logs'


def client_title():
    """The game window's title, '' when there is none. It carries the name of the server joined."""
    r = subprocess.run(['pwsh', '-NoProfile', '-Command',
                        "(Get-Process 'FiveM*GTAProcess' -ErrorAction SilentlyContinue | Where-Object MainWindowTitle).MainWindowTitle"],
                       capture_output=True, text=True)
    return r.stdout.strip()


def close_client():
    subprocess.run(['pwsh', '-NoProfile', '-Command', "Get-Process 'FiveM*' -ErrorAction SilentlyContinue | Stop-Process -Force"], check=False)
    time.sleep(5)


def client_errors(since):
    """Connection failures the client has logged since `since`: the dialog it shows ignores new connect links."""
    logs = [p for p in CLIENT_LOGS.glob('*.log') if p.stat().st_mtime > since] if CLIENT_LOGS.exists() else []
    return [m.strip() for p in logs for m in re.findall(r'Killing network: (.*(?:\n.*?MainThrd/.*)?)', p.read_text('utf-8', 'replace'))]


def map_files():
    """A map resource is never restarted under a running game: that can crash it, and it keeps old collision.
    These say when the game has to be started again."""
    return {str(f.relative_to(RES)): hashlib.sha1(f.read_bytes()).hexdigest() for name in MAPS for f in (RES / name).rglob('*') if f.is_file()}


def reload_maps(*names):
    """The changed maps into a new game: close it, restart them on the server with nobody on, join again. The
    server keeps running, so the tool keeps its last scan and its undo list."""
    close_client()
    rcon('refresh')
    for name in names:
        rcon(f'restart {name}')
        time.sleep(2)
    check(f'the game starts again with the changed {", ".join(names)}', join())
    (TS / 'loaded.json').write_text(json.dumps(map_files()))


# What a suite wrote is checked in a game started again, which takes about a minute: the checks wait until every
# suite has run, and one restart serves all of a group. Groups are for edits that cannot be loaded together.
baseline, pending = {}, {}


def map_state():
    return {f: f.read_bytes() for name in MAPS for f in (RES / name).rglob('*') if f.is_file()}


def put(files):
    """Writes {path: bytes} into the maps; None takes the file away."""
    for path, content in files.items():
        if content is None:
            path.unlink(missing_ok=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)


def later(group, what, run):
    """Keeps the maps' changes as they are now, and `run` to check them in the game."""
    now = map_state()
    files, checks = pending.setdefault(group, ({}, []))
    files.update({p: now.get(p) for p in {*baseline, *now} if now.get(p) != baseline.get(p)})
    checks.append((what, run))


def guarded(what, run):
    """A step that breaks fails by name, and the rest of the run goes on."""
    start = time.time()
    print(f'--- {what}', flush=True)
    try:
        run()
    except Exception as e:
        with open(SHOTS / 'crash.txt', 'a', encoding='utf-8') as out:
            out.write(f'--- {what}\n{traceback.format_exc()}\n')
        traceback.print_exc(file=sys.stdout)
        check(f'{what} ran to the end', False, f'{type(e).__name__}: {e}')
        try:
            win('key', '-Keys', 'BACK')  # out of the editor
            win('key', '-Keys', 'BACK')  # a second press leaves when a change was not saved
        except RuntimeError as again:
            print('  could not leave the editor:', again)
        try:
            qx("(function() FreezeEntityPosition(PlayerPedId(), false) SetFollowPedCamViewMode(1) return true end)()")
        except Exception as again:
            print('  could not reset the player:', again)
        try:  # and out of the menu; not Escape, which opens the game's pause menu when ours is shut
            Nui().js("document.getElementById('close').click()")
        except Exception as again:
            print('  could not close the menu:', again)
    print(f'    {what}: {int(time.time() - start)} s', flush=True)


def verify():
    for group, (files, checks) in pending.items():
        put({p: baseline.get(p) for p in {*baseline, *map_state()}})  # as built, then this group's changes
        put(files)
        print(f'--- restarting the game to check: {", ".join(what for what, _ in checks)}', flush=True)
        reload_maps(*MAPS)
        for what, run in checks:
            guarded(f'{what}, in the game', run)


def reusable():
    """The server of an earlier run still up with the game in it: only the resources need restarting."""
    if 'Quack local test' not in client_title() or not LOG.exists():
        return False
    try:
        got = qx('QctSpawned == true', 3)
    except (RuntimeError, OSError):
        return False
    return bool(got and got[0])


def prepare(reuse):
    title = client_title()
    if ' - ' in title and 'Quack local test' not in title:
        raise RuntimeError(f'FiveM is connected to another server ({title}): close it first')
    if reuse:
        rcon('stop Quack-ConflictTool')
        time.sleep(2)
    else:
        if 'Quack local test' in title:
            close_client()  # stopping the server under it would leave it on a "timed out" dialog
        stop_server()
    for name in ('Quack-ConflictTool', *MAPS):  # qct_test stays: it holds that the player has spawned
        shutil.rmtree(RES / name, ignore_errors=True)
    shutil.copytree(REPO / 'Quack-ConflictTool', RES / 'Quack-ConflictTool', ignore=shutil.ignore_patterns('cache.json', 'backups', 'exports'))
    for stale in ('cache.json', 'hides.json', 'ignores.json', 'histories.json'):
        (RES / 'Quack-ConflictTool' / 'data' / stale).unlink(missing_ok=True)
    shutil.copytree(REPO / 'dev' / 'ingame' / 'qct_test', RES / 'qct_test', dirs_exist_ok=True)
    config = RES / 'Quack-ConflictTool' / 'config.lua'
    text = config.read_text('utf-8').replace("Config.Key = ''", "Config.Key = 'F7'")
    # on the experimental branch every file-rewriting fix is switched on
    text = re.sub(r'(buryProps|disableOccluders|mergeYmaps|dedupeArchetypes|renameModels|editProps|mergeCollision|mergeModels|moveInteriors) = false', r'\1 = true', text)
    # proof of what runs: a restart can leave the old script in place, so both sides say which copy they loaded
    global stamp
    stamp = str(int(time.time()))
    text += (f"\nif IsDuplicityVersion() then print('qct-stamp {stamp}') "
             f"else LocalPlayer.state:set('qctStamp', '{stamp}', false) end\n")
    config.write_text(text, 'utf-8')
    built = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(REPO / 'dev' / 'make-fixtures.ps1'),
                            '-InGame', '-Out', str(RES)], capture_output=True, text=True)
    check('test maps built', built.returncode == 0 and (RES / 'map_b' / 'stream' / 'map_b.ymap').exists(), built.stderr[-300:])
    lines = ['# written by e2e.py', 'endpoint_add_tcp "127.0.0.1:30120"', 'endpoint_add_udp "127.0.0.1:30120"', 'sv_master1 ""', 'sv_lan 1',
             'sv_maxclients 4', 'sv_hostname "Quack local test"', 'set rcon_password "local-test"', 'exec license.cfg',
             'set sv_enforceGameBuild 3258', 'set onesync_population false',  # no peds or traffic at all
             # every check is a console command: the default limit makes the test wait and send again
             'set rateLimiter_rcon_rate 100', 'set rateLimiter_rcon_burst 200',
             'ensure spawnmanager',
             'add_ace builtin.everyone quackconflict allow']
    lines += [f'add_filesystem_permission Quack-ConflictTool write {n}' for n in ('Quack-ConflictTool', *MAPS)]
    lines += [f'ensure {n}' for n in ('Quack-ConflictTool', 'qct_test', *MAPS)]
    (DATA / 'server.cfg').write_text('\n'.join(lines) + '\n', encoding='ascii')
    if reuse:
        rcon('refresh')
        rcon('ensure Quack-ConflictTool')
        time.sleep(8)  # the client fetches the new files


def took(offset):
    """Whether server and game both run the copy just written."""
    def both():
        got = qx('LocalPlayer.state.qctStamp', 3)
        return f'qct-stamp {stamp}' in log_text(offset) and bool(got) and got[0] == stamp
    return wait_for(both, 30, 1)


_server = [None, None]  # the Popen and its stdin pipe: the server's REPL reads stdin, and a DEVNULL stdin
                        # reads EOF, which replxx turns into two Ctrl-Cs and a quit; holding the pipe open keeps it alive


def start_server():
    _server[0] = None
    with open(LOG, 'wb') as out:
        _server[0] = subprocess.Popen([str(TS / 'server' / 'FXServer.exe'), '+set', 'citizen_dir', str(TS / 'server' / 'citizen') + '\\',
                                       '+set', 'onesync', 'on', '+exec', 'server.cfg'],
                                      cwd=DATA, stdin=subprocess.PIPE, stdout=out, stderr=subprocess.STDOUT,
                                      creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW)
        _server[1] = out
    ok = wait_for(lambda: 'Started resource map_c' in log_text(), 90, 1)
    return check('server starts with the resource and the test maps', ok, '' if ok else log_text()[-600:])


def join():
    end = time.time() + 600
    seen, tries, mark = 0, 0, time.time()
    while time.time() < end and tries < 3:
        tries += 1
        os.startfile('fivem://connect/127.0.0.1:30120')
        linked = time.time()
        while time.time() < min(end, linked + 240):
            got = qx('NetworkIsPlayerActive(PlayerId()), IsScreenFadedOut(), QctSpawned == true', 3)
            if got and got[0] and not got[1] and got[2]:
                time.sleep(5)
                return check('client joins and spawns', True)
            errors = client_errors(mark)
            title = client_title()
            print(f'  client: {title or "no window"}, {int(time.time() - linked)} s', flush=True)
            if len(errors) > seen:
                print('  client failed:', errors[-1][:200])
                seen = len(errors)
                break
            time.sleep(10)
        close_client()  # a fresh client is the one reliable way off an error dialog or a hang
    return check('client joins and spawns', False, f'not in the world after {tries} tries')


# ---------------------------------------------------------------- the menu, through the game's debugging port
class Nui:
    def __init__(self):
        page = json.load(urllib.request.urlopen('http://127.0.0.1:13172/json', timeout=5))[0]
        self.ws = websocket.create_connection(page['webSocketDebuggerUrl'], timeout=20, suppress_origin=True)
        self.n = 0
        self.call('Page.enable')
        self.context = None

    def call(self, method, **params):
        self.n += 1
        self.ws.send(json.dumps({'id': self.n, 'method': method, 'params': params}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get('id') == self.n:
                if 'error' in m:
                    raise RuntimeError(m['error'])
                return m['result']

    def attach(self):
        def find(tree):
            if 'quack-conflicttool' in tree['frame']['url'].lower():
                return tree['frame']['id']
            return next(filter(None, map(find, tree.get('childFrames', []))), None)
        frame = find(self.call('Page.getFrameTree')['frameTree'])
        if not frame:
            raise RuntimeError('the menu frame is not loaded')
        self.context = self.call('Page.createIsolatedWorld', frameId=frame)['executionContextId']

    def js(self, expression):
        try:
            return self.evaluate(expression)
        except (ConnectionError, websocket.WebSocketException):  # dropped while the menu page reloaded
            time.sleep(2)
            self.__init__()
            return self.evaluate(expression)

    def evaluate(self, expression):
        if self.context is None:
            self.attach()
        try:
            r = self.call('Runtime.evaluate', expression=expression, contextId=self.context, returnByValue=True)
        except RuntimeError:  # the resource restarted: the frame is new
            self.attach()
            r = self.call('Runtime.evaluate', expression=expression, contextId=self.context, returnByValue=True)
        if 'exceptionDetails' in r:
            why = r['exceptionDetails'].get('exception', {}).get('description', r['exceptionDetails'].get('text', ''))
            raise RuntimeError(why[:200] + ' in ' + expression[:80])
        return r['result'].get('value')

    def shot(self, name):
        data = self.call('Page.captureScreenshot', format='png')['data']
        (SHOTS / f'{name}.png').write_bytes(base64.b64decode(data))

    def page(self, code):
        """Runs code as the page's own script: the test's world shares its markup, not its functions."""
        self.js("(() => { const s = document.createElement('script'); s.textContent = %s; document.body.append(s); s.remove() })()" % json.dumps(code))

    # helpers over the menu's own markup
    def titles(self):
        return self.js("[...document.querySelectorAll('#content .head b')].map(b => b.textContent)")

    def open_card(self, title):
        return self.js("(() => { const h = [...document.querySelectorAll('#content .head')].find(h => h.querySelector('b').textContent === %s);"
                       " if (!h) return false; if (h.ariaExpanded !== 'true') h.click(); return true })()" % json.dumps(title))

    def click(self, label, row='', card=''):
        """Clicks a button by its text, inside the file row containing `row` if given; confirms if it asks."""
        said = self.js("""(() => { const card = %s ? [...document.querySelectorAll('#content li')].find(li => li.querySelector('.head b') && li.querySelector('.head b').textContent === %s) : document.querySelector('#content');
            const scope = card && (%s ? [...card.querySelectorAll('.file')].find(f => f.textContent.includes(%s)) : card);
            const b = scope && [...scope.querySelectorAll('button')].find(b => b.textContent === %s);
            if (!b || b.disabled) return false; b.click(); window.qctAsked = b; return true })()"""
                       % (json.dumps(card), json.dumps(card), json.dumps(row), json.dumps(row), json.dumps(label)))
        time.sleep(0.6)  # a second click sooner than half a second counts as a double click
        self.js("window.qctAsked && window.qctAsked.classList.contains('armed') && window.qctAsked.click()")
        return said

    def show_all(self, on):
        """The tick that lists ignored and hidden findings."""
        self.js("(() => { const b = document.getElementById('ignored'); b.checked = %s; b.dispatchEvent(new Event('input')) })()" % json.dumps(on))

    def merge_way(self, label, card):
        """Answers the one question of 'Merge both...' before its buttons are pressed."""
        self.js("(() => { const li = [...document.querySelectorAll('#content li')].find(li => li.querySelector('.head b')?.textContent === %s);"
                " [...(li?.querySelectorAll('.choice') || [])].find(c => c.textContent === %s)?.querySelector('input').click() })()"
                % (json.dumps(card), json.dumps(label)))

    def pick(self, selector, value):
        self.js("(() => { const e = document.querySelector(%s); e.value = %s; e.dispatchEvent(new Event('input')) })()"
                % (json.dumps(selector), json.dumps(value)))

    def tab(self, name):
        self.js(f"document.querySelector('nav button[data-tab={name}]').click()")

    def idle(self, timeout=60):
        time.sleep(1)
        return wait_for(lambda: self.js("!document.getElementById('scan').disabled"), timeout)


# ---------------------------------------------------------------- the real keyboard, mouse and screen
PANEL = []  # the menu page, once there is one
MENU_BACK = []  # after each Backspace: was the menu up


def win(*args):
    """Only ever inside the game window: win.ps1 refuses when something else has the focus."""
    for attempt in (1, 2, 3):
        r = subprocess.run(['pwsh', '-NoProfile', '-File', str(REPO / 'dev' / 'ingame' / 'win.ps1'), *map(str, args)], capture_output=True, text=True)
        if not r.returncode:
            # an editor opened from the menu reopens it on leaving: the checks want the game again
            if PANEL and args[:3] == ('key', '-Keys', 'BACK'):
                time.sleep(1.5)
                MENU_BACK.append(PANEL[0].js("!document.getElementById('panel').hidden"))
                PANEL[0].js("document.getElementById('panel').hidden || document.getElementById('close').click()")
            return True
        why = re.sub(r'\x1b\[[0-9;]*m', '', r.stderr).strip()[-300:]
        print(f'  window, attempt {attempt}:', why, args, flush=True)
        # only the refusal to take the focus is safe to repeat: nothing was pressed yet
        if 'is not in front' not in why:
            break
        time.sleep(3)
    if args != ('back',):  # handing the focus back at the end may fail
        raise RuntimeError(f'the game did not get the input {args}')
    return False


def game_shot(name):
    win('shot', '-Out', SHOTS / f'{name}.png')


def real_click(nui, selector):
    at = nui.js("(() => { const r = document.querySelector(%s).getBoundingClientRect();"
                " return [(r.x + r.width / 2) / innerWidth, (r.y + r.height / 2) / innerHeight] })()" % json.dumps(selector))
    return win('click', '-X', round(at[0], 4), '-Y', round(at[1], 4))


def visible_benches():
    """[visible, existing] bench objects at the doubled spot."""
    got = qx("(function() local n, all = 0, 0 for _, o in ipairs(GetGamePool('CObject')) do if GetEntityModel(o) == joaat('prop_bench_01a') "
             f"and #(GetEntityCoords(o) - vector3({BENCH[0]}, {BENCH[1]}, {BENCH[2]})) < 2.0 then all = all + 1 "
             "if IsEntityVisible(o) then n = n + 1 end end end return { n, all } end)()")
    return got[0] if got else None


def look_north(pitch=-20.0):
    """Turns player and camera to the props, so the pictures show what the checks talk about."""
    qx(f"(function() SetEntityHeading(PlayerPedId(), 0.0) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch({pitch}, 1.0) return true end)()")
    time.sleep(1.5)


def panel_open(nui):
    return nui.js("!document.getElementById('panel').hidden")


def open_menu(nui):
    qx("LocalPlayer.state:set('qctStartMouse', false, false)")  # the checks press M themselves
    qx("ExecuteCommand('conflicttool')")
    return wait_for(lambda: panel_open(nui), 10)


def forget_way_back(nui, start):
    """Drops an earlier way back and stands at `start`, so that a check of the next one can fail."""
    assert open_menu(nui), 'the menu did not open'
    if nui.js("!document.getElementById('return').hidden"):
        nui.js("document.getElementById('return').click()")
        time.sleep(5)
    else:
        nui.js("document.getElementById('close').click()")
    goto(*start)
    time.sleep(3)
    assert open_menu(nui), 'the menu did not open'
    check('no way back is offered before the tool moves the player', nui.js("document.getElementById('return').hidden"))
    nui.js("document.getElementById('close').click()")


# ---------------------------------------------------------------- keys of the 1.2.0 menu and editor
def keys(nui):
    """Backspace and J after Go there, look around, Y, the start in mouse mode and the key strip."""
    state = lambda name: (qx(f'LocalPlayer.state.{name} or false') or [None])[0]
    pos = lambda: (qx('(function() local c = GetEntityCoords(PlayerPedId()) return { c.x, c.y, c.z } end)()') or [None])[0]
    far = lambda a, b: sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5
    card = 'map_a.ymap + map_b.ymap'

    def go_there():
        assert open_menu(nui), 'the menu did not open'
        nui.tab('list')
        nui.open_card(card)
        assert nui.click('Go there', card=card), 'no Go there button'
        time.sleep(5)

    def trail():
        go_there()
        game_shot('game-35-trail')  # to be looked at: the hint with the two keys
        MENU_BACK.clear()  # win() notes whether the menu is up after Backspace, then shuts it
        win('key', '-Keys', 'BACK')
        check('Backspace after Go there opens the list again', MENU_BACK == [True], MENU_BACK)
        go_there()
        was = pos()
        for _ in range(3):  # two findings can share a spot
            win('key', '-Keys', 'J')
            time.sleep(5)
            if far(was, pos()) > 3:
                break
        check('J after Go there goes to the next finding', far(was, pos()) > 3, (was, pos()))

    def look_around():
        assert open_menu(nui), 'the menu did not open'
        beside = 0.85 if nui.js("document.getElementById('panel').classList.contains('left')") else 0.15
        holding = threading.Thread(target=lambda: win('click', '-X', beside, '-Y', 0.5, '-Right', '-Hold', 8000))
        holding.start()
        check('holding the right button beside the menu looks around', wait_for(lambda: state('qctLooking') is True, 15, 0.3))
        holding.join()
        check('releasing it ends the look', wait_for(lambda: state('qctLooking') is False, 10))
        check('the menu is still up afterwards', panel_open(nui))
        nui.js("document.getElementById('close').click()")

    def editor_keys():
        maps = [TS / f'data/resources/{m}/stream/{m}.ymap' for m in ('map_a', 'map_b')]
        before = [f.read_bytes() for f in maps]

        def edit(start_mouse=False):
            assert open_menu(nui), 'the menu did not open'
            if start_mouse:  # open_menu turns it off for the other suites
                qx("LocalPlayer.state:set('qctStartMouse', true, false)")
            nui.js("document.getElementById('edit').click()")
            time.sleep(1.5)

        goto(SITE[0] + 10, SITE[1] + 6, SITE[2] + 1)
        time.sleep(5)
        face_bench()
        edit()
        win('key', '-Keys', 'E')
        time.sleep(1.5)
        win('key', '-Keys', 'UP')
        time.sleep(1)
        check('a nudge shows the see-through copy', state('qctGhost') not in (0, False, None), state('qctGhost'))
        win('key', '-Keys', 'Y')
        time.sleep(1.5)
        check('Y takes the unsaved move back', state('qctGhost') == 0, state('qctGhost'))
        check('and writes no file', [f.read_bytes() for f in maps] == before)
        qx("(function() SetGameplayCamRelativePitch(60.0, 1.0) return true end)()")  # at the sky: nothing to pick
        time.sleep(0.5)
        win('key', '-Keys', 'E')
        time.sleep(1.5)
        check('a pick that finds nothing says so', 'Nothing to pick here' in str(state('qctNotice')), state('qctNotice'))
        face_bench()
        game_shot('game-36-strip')  # to be looked at: the key strip
        win('key', '-Keys', 'M')  # mouse on: the saved choice an earlier run left does not matter
        time.sleep(1)
        win('key', '-Keys', 'BACK')
        time.sleep(1.5)

        edit(start_mouse=True)
        check('an editor opened from the menu starts with the mouse', state('qctMouse') is True, state('qctMouse'))
        game_shot('game-37-strip-mouse')  # to be looked at: the strip in mouse mode
        win('key', '-Keys', 'M')
        time.sleep(1)
        win('key', '-Keys', 'BACK')
        time.sleep(1.5)
        edit(start_mouse=True)
        check('and without it once the player turned it off', state('qctMouse') is False, state('qctMouse'))
        win('key', '-Keys', 'M')  # on again, as the game had it
        time.sleep(1)
        win('key', '-Keys', 'BACK')
        time.sleep(1.5)

    def portuguese_strip():
        language = lambda code: nui.js("fetch('https://Quack-ConflictTool/setting', { method: 'POST', body: JSON.stringify({ name: 'locale', value: '%s' }) }).then(() => true)" % code)
        try:
            language('pt-pt')
            time.sleep(1)
            face_bench()
            assert open_menu(nui), 'the menu did not open'
            nui.js("document.getElementById('edit').click()")
            time.sleep(1.5)
            win('key', '-Keys', 'E')
            time.sleep(1.5)
            game_shot('game-38-strip-pt')  # to be looked at: the strip fits in Portuguese
            win('key', '-Keys', 'BACK')
            time.sleep(1.5)
        finally:
            language('en')

    for what, run in (('keys after Go there', trail), ('look around from the menu', look_around), ('editor keys of 1.2.0', editor_keys),
                      ('the strip in Portuguese', portuguese_strip)):
        guarded(what, run)


# ---------------------------------------------------------------- markers
def markers(nui):
    """Rows 53, 54, 56: colour by kind, what is looked at, the right-click menu."""
    def colour_of(m):
        if m.get('kind') in ('occluder', 'occluder-overlap'):
            return [255, 170, 0]
        if m.get('kind') == 'collision-overlap' or m.get('ext') == 'ybn':
            return [255, 60, 60]
        return {'high': [180, 90, 255], 'medium': [255, 122, 200], 'low': [80, 170, 255]}[m['sev']]

    state = lambda name: (qx(f'LocalPlayer.state.{name} or false') or [None])[0]
    check('the menu opens for the markers', open_menu(nui))
    nui.tab('list')
    nui.js("(() => { const c = document.getElementById('markers'); c.checked = true; c.dispatchEvent(new Event('change')) })()")
    listed = wait_for(lambda: state('qctMarkers'), 10, 0.5)
    nui.js("document.getElementById('close').click()")  # a right click only reaches the game with the menu closed
    check('the client has a marker for each finding with a place', bool(listed), listed)
    by_kind = {}
    for m in listed or []:
        by_kind.setdefault(m['kind'], m)

    show = lambda on, m=None: nui.page("send('markers', %s)" % json.dumps(
        {'on': on, 'list': [{'pos': [m['x'], m['y'], m['z']], 'label': m['label'], 'id': m['id']}] if m else []}))
    qx("(function() SetFollowPedCamViewMode(4) return true end)()")
    freeze = lambda on: qx(f"FreezeEntityPosition(PlayerPedId(), {'true' if on else 'false'})")

    def look(m):
        show(True, m)  # one at a time: findings on one spot would hide each other
        freeze(True)  # some markers are in the air or inside a solid box
        goto(m['x'], m['y'] - 6.0, m['z'] + 0.5)
        time.sleep(3)
        face_at((m['x'], m['y'], m['z'] + 1.0))  # the ball floats 1 m up
        return wait_for(lambda: (state('qctLooked') or {}).get('id') == m['id'] and state('qctLooked'), 15, 0.5)

    seen = []  # for a failed check: what the page got of the click, and what the client refuses on

    def why():
        return {'page': seen and seen[-1], 'looked': (state('qctLooked') or {}).get('id'),
                'armed, focus': qx('{ IsPedArmed(PlayerPedId(), 7), IsNuiFocused() }')}

    def right_click():
        nui.js("(() => { if (!window.qctSeen) { const note = e => window.qctSeen.push([e.type === 'message' ? e.data.action : e.type, Math.round(performance.now())]); "
               "for (const n of ['mousedown', 'mouseup', 'contextmenu', 'message']) addEventListener(n, note, true) } window.qctSeen = [] })()")
        win('click', '-X', 0.5, '-Y', 0.5, '-Right')
        time.sleep(1.5)
        seen.append(nui.js('window.qctSeen'))

    def take(label):
        found = nui.js("(() => { const b = [...document.querySelectorAll('#context button')].find(b => b.textContent.replace(' (saves now)', '') === %s); "
                       "if (b) b.click(); return !!b })()" % json.dumps(label))
        time.sleep(3)
        return found

    for kind, m in sorted(by_kind.items()):
        looked = look(m)
        check(f'{kind}: the marker is looked at', looked, state('qctLooked'))
        if not looked:
            continue
        check(f'{kind}: marker colour', looked['colour'] == colour_of(m), f"{looked['colour']} for {m.get('sev')}")
        check(f'{kind}: model names', looked.get('names') == m.get('names'), looked.get('names'))
        game_shot(f'game-30-marker-{kind}')
        right_click()
        items = nui.js("document.getElementById('context').hidden ? [] : [...document.querySelectorAll('#context button')].map(b => b.textContent)")
        far = qx(f"#(GetEntityCoords(PlayerPedId()) - vector3({m['x']}, {m['y']}, {m['z']}))")[0] > 10
        want = ((['Go there'] if far else []) + (['Edit in the world'] if m['editable'] else []) + ['Open in the menu']
                + (['Hide doubled props'] if m.get('kind') == 'double-prop' else []) + ([] if m['ignored'] else ['Ignore']) + ['Hide markers'])
        check(f'{kind}: right click menu', items == want, f'{items}, wanted {want}' + ('' if items == want else f', {why()}'))
        win('key', '-Keys', 'ESC')
        time.sleep(1)

    m = next((m for m in listed or [] if m['editable'] and not m['ignored'] and m.get('kind') == 'double-prop'), None)
    check('a marker whose finding can be edited', m)
    if m:
        away = lambda: qx(f"#(GetEntityCoords(PlayerPedId()) - vector3({m['x']}, {m['y']}, {m['z']}))")[0]
        # far enough that Go there is offered; it lands 4 m short of the marker
        show(True, m)
        goto(m['x'], m['y'] - 30.0, m['z'] + 0.5)
        time.sleep(3)
        face_at((m['x'], m['y'], m['z'] + 1.0))  # the ball floats 1 m up
        check('menu item Go there: the marker is looked at', wait_for(lambda: (state('qctLooked') or {}).get('id') == m['id'], 10, 0.5), state('qctLooked'))
        right_click()
        freeze(False)
        was = away()
        check('menu item Go there moves the player to the marker', take('Go there') and away() < min(was, 6.0), f'{was} -> {away()} m')
        check('menu item Edit: the marker is looked at', look(m))
        right_click()
        qx("LocalPlayer.state:set('qctHits', false, false)")  # it outlives a restart of the tool
        qx("LocalPlayer.state:set('qctStartMouse', true, false)")
        check('menu item Edit in the world opens the editor', take('Edit in the world') and wait_for(lambda: state('qctHits'), 30, 1), state('qctHits'))
        check('from a marker the editor starts with the mouse too', state('qctMouse') is True, state('qctMouse'))
        qx("LocalPlayer.state:set('qctStartMouse', false, false)")
        win('key', '-Keys', 'BACK')
        time.sleep(1)
        check('menu item Ignore: the marker is looked at', look(m))
        right_click()
        check('menu item Ignore takes the marker away', take('Ignore') and wait_for(lambda: (state('qctLooked') or {}).get('id') != m['id'], 15, 0.5), state('qctLooked'))
        check('the menu opens to undo the ignore', open_menu(nui))
        nui.js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))")
        nui.idle(30)
        nui.js("document.getElementById('close').click()")
        show(True, m)
        check('menu item Hide markers: the marker is looked at', look(m))
        right_click()
        check('menu item Hide markers takes them all away', take('Hide markers') and not state('qctMarkers'), state('qctMarkers'))
        check('the menu opens after hiding the markers', open_menu(nui))
        nui.js("document.getElementById('scan').click()")
        nui.idle(120)
        time.sleep(1)
        check('a new scan does not bring hidden markers back', not state('qctMarkers') and not nui.js("document.getElementById('markers').checked"), state('qctMarkers'))
        nui.js("document.getElementById('close').click()")
    freeze(False)
    show(False)


# ---------------------------------------------------------------- scenarios
def scenarios(nui):
    mapfile = lambda r, f: RES / r / 'stream' / f
    qx(f"SetEntityCoords(PlayerPedId(), {BENCH[0]}, {BENCH[1] - 6}, {BENCH[2] + 1})")
    # streaming takes its own time, longest right after joining
    wait_for(lambda: (visible_benches() or [0, 0])[1] >= 2, 60, 2)
    look_north()
    before = visible_benches()
    check('the doubled bench is really in the world', before and before[1] >= 1, f'visible, existing = {before}')
    game_shot('game-1-before')

    check('the command opens the menu', open_menu(nui))
    nui.js("document.getElementById('scan').click()")
    wait_for(lambda: nui.js(r"/\d+ high/.test(document.getElementById('status').textContent)"), 90)
    nui.idle()
    titles = nui.titles()
    for title, what in (('shared_city.ymap', 'the same ymap twice'), ('map_a.ymap + map_b.ymap', 'doubled props'),
                        ('a_types.ytyp + b_types.ytyp', 'an object defined twice'), ('area.ybn + area_b.ybn', 'overlapping collision')):
        check(f'scan finds {what}', title in titles, '' if title in titles else titles)
    check('scan finds the missing this_is_a_map', any('this_is_a_map' in t for t in titles), '')
    nui.shot('menu-1-scan')

    nui.open_card('map_a.ymap + map_b.ymap')
    time.sleep(2)
    nui.shot('menu-2-finding')
    look_north()
    game_shot('game-2-highlight')

    nui.pick('#search', 'prop_bench_01a')
    found = nui.titles()
    check('search by model name', 'map_a.ymap + map_b.ymap' in found and 'area.ybn + area_b.ybn' not in found, found)
    nui.pick('#search', '')
    nui.pick('#type', '.ybn')
    found = nui.titles()
    check('filter by file type', found and all('.ybn' in t for t in found), found)
    nui.pick('#type', '')

    nui.open_card('map_a.ymap + map_b.ymap')
    check('hide button clicked', nui.click('Hide doubled props', card='map_a.ymap + map_b.ymap'))
    nui.idle()
    time.sleep(6)
    hidden = visible_benches()
    check('one bench left to see after hiding', hidden and hidden[0] == 1, f'before {before}, now {hidden}')
    look_north()
    game_shot('game-3-hidden')
    check('the solved finding leaves the list', 'map_a.ymap + map_b.ymap' not in nui.titles())
    nui.show_all(True)
    nui.open_card('map_a.ymap + map_b.ymap')
    check('show-again button clicked', nui.click('Show props again', card='map_a.ymap + map_b.ymap'))
    nui.show_all(False)
    nui.idle()
    time.sleep(6)
    again = visible_benches()
    check('the originals come back', again == before, f'before {before}, now {again}')

    nui.open_card('area.ybn + area_b.ybn')
    nui.click('Ignore', card='area.ybn + area_b.ybn')
    nui.idle()
    check('ignore removes it from the list', 'area.ybn + area_b.ybn' not in nui.titles())
    nui.js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))")
    nui.idle()
    check('Ctrl+Z brings it back', 'area.ybn + area_b.ybn' in nui.titles())

    target = mapfile('map_b', 'shared_city.ymap')
    original = target.read_bytes()
    nui.open_card('shared_city.ymap')
    check('disable button clicked', nui.click('Take out map_b/shared_city.ymap', card='shared_city.ymap'))
    nui.idle()
    check('disabling takes the file away', wait_for(lambda: not target.exists(), 10))
    nui.tab('backups')
    nui.shot('menu-3-undo')
    check('restore button clicked', nui.click('Restore'))
    nui.idle()
    check('restore puts the same bytes back', wait_for(lambda: target.exists() and target.read_bytes() == original, 10))

    nui.tab('info')
    nui.shot('menu-4-details')
    nui.tab('list')
    before = subprocess.run(['pwsh', '-NoProfile', '-Command', 'Get-Clipboard -Raw'], capture_output=True, text=True).stdout
    real_click(nui, '#copy')  # copying is only allowed right after a real click
    time.sleep(3)
    said = nui.js("document.getElementById('toast').textContent")
    copied = subprocess.run(['pwsh', '-NoProfile', '-Command', 'Get-Clipboard -Raw'], capture_output=True, text=True).stdout
    check('Copy list puts the conflicts on the clipboard', copied.startswith('severity\tkind\ttitle'), f'menu said {said!r}, clipboard {copied[:60]!r}')
    subprocess.run(['pwsh', '-NoProfile', '-Command', '$input | Set-Clipboard'], input=before, text=True)
    nui.idle(30)
    nui.js("document.getElementById('export').click()")
    nui.idle()
    exports = RES / 'Quack-ConflictTool' / 'exports'
    kinds = sorted({p.suffix for p in exports.glob('report-*')}) if exports.exists() else []
    check('reports written as json, md, csv and txt', kinds == ['.csv', '.json', '.md', '.txt'], kinds)

    qx(f"SetEntityCoords(PlayerPedId(), {BENCH[0] + 60}, {BENCH[1] + 60}, {BENCH[2] + 2})")
    time.sleep(2)
    nui.open_card('map_a.ymap + map_b.ymap')
    check('go-there button clicked', nui.click('Go there', card='map_a.ymap + map_b.ymap'))
    time.sleep(6)
    at = qx(f"#(GetEntityCoords(PlayerPedId()) - vector3({BENCH[0]}, {BENCH[1]}, {BENCH[2]}))")
    check('go there moves the player to the finding', at and at[0] < 25, f'{at} m away')
    check('the menu closes on go there', not panel_open(nui))
    game_shot('game-4-goto')

    rcon('remove_ace builtin.everyone quackconflict allow')
    qx("ExecuteCommand('conflicttool')")
    time.sleep(3)
    check('without the permission the menu stays closed', not panel_open(nui))
    rcon('add_ace builtin.everyone quackconflict allow')
    check('with the permission it opens again', open_menu(nui))
    swatch = nui.js("(() => { document.getElementById('colour').click(); document.querySelectorAll('#swatches button')[6].click(); "
                    "const got = document.documentElement.style.getPropertyValue('--pink'); document.getElementById('colourReset').click(); "
                    "document.getElementById('colour').click(); return got })()")
    check('the colour picker recolours the menu', swatch == '#5aa9ff', swatch)
    # the button is inside an open finding
    nui.js("(() => { const h = [...document.querySelectorAll('li .head')].find(b => b.textContent.includes('.ybn')); "
           "if (h.getAttribute('aria-expanded') !== 'true') h.click() })()")
    time.sleep(1)
    nui.js("[...document.querySelectorAll('.buttons button')].find(b => b.textContent === 'Prepare for Blender')?.click()")
    check('prepare for blender writes the files', wait_for(lambda: list(exports.glob('blender-*/STEPS.md')), 20))
    # a page that loads after the menu was opened asks for it again
    nui.page('setTimeout(() => location.reload(), 100)')
    time.sleep(4)
    nui.context = None
    check('a page that loads late still gets the menu', wait_for(lambda: panel_open(nui), 10))
    check('and the findings with it', wait_for(lambda: nui.titles(), 10), len(nui.titles()))
    nui.js("document.getElementById('close').click()")
    check('close button closes', wait_for(lambda: not panel_open(nui), 5))

    # the same things with the real keyboard and mouse, as a player does them
    check('the F7 key opens the menu', win('key', '-Keys', 'F7') and wait_for(lambda: panel_open(nui), 8))
    check('a real mouse click opens the Undo tab', real_click(nui, 'nav button[data-tab=backups]')
          and wait_for(lambda: nui.js("document.querySelector('nav button[data-tab=backups]').classList.contains('active')"), 5))
    check('a real Escape closes the menu', win('key', '-Keys', 'ESC') and wait_for(lambda: not panel_open(nui), 8))


def props(model, at):
    """How many of one model the game has created within 1.5 m of a spot (heights ignored)."""
    ask = lambda: qx("(function() local n = 0 for _, o in ipairs(GetGamePool('CObject')) do local c = GetEntityCoords(o) "
             f"if GetEntityModel(o) == joaat('{model}') and #(vector2(c.x, c.y) - vector2({at[0]}, {at[1]})) < 1.5 and c.z > 0 "
             "then n = n + 1 end end return n end)()")
    got = wait_for(ask, 20, 1)  # a hitch can swallow one answer
    return got[0] if got else None


def goto(x, y, z):
    qx(f"SetEntityCoords(PlayerPedId(), {x}, {y}, {z})")


def face_at(at):
    """Turns player and camera so that `at` is in the middle of the screen."""
    x, y, z = map(float, at)
    for _ in range(3):
        time.sleep(1)
        qx(f"(function() local c = GetGameplayCamCoord() local dx, dy, dz = {x} - c.x, {y} - c.y, {z} - c.z "
           "SetEntityHeading(PlayerPedId(), math.deg(math.atan(-dx, dy))) SetGameplayCamRelativeHeading(0.0) "
           "SetGameplayCamRelativePitch(math.deg(math.atan(dz, math.sqrt(dx * dx + dy * dy))), 1.0) return true end)()")


def face_bench():
    qx("(function() SetFollowPedCamViewMode(4) return true end)()")
    # 0.9 m off the middle: the end of the bench, which only its real size covers
    face_at((BENCH[0] + 0.9, BENCH[1], BENCH[2] + 0.4))


def on_screen(at):
    """Where a point of the world is, as fractions of the game window."""
    # float(): the game reads a whole number passed for a decimal as garbage
    got = qx(f"{{ GetScreenCoordFromWorldCoord({float(at[0])}, {float(at[1])}, {float(at[2])}) }}")[0]
    return got[1], got[2]


def ghost():
    """Position and heading of the see-through copy, or None."""
    got = qx("(function() local g = LocalPlayer.state.qctGhost if not g or g == 0 or not DoesEntityExist(g) then return false end "
             "local c = GetEntityCoords(g) return { c.x, c.y, c.z, GetEntityHeading(g) } end)()")[0]
    return got or None


def toward(at, way, pixels):
    """The screen point `pixels` (of 1920x1080) from `at`, in the direction the world vector `way` points."""
    a, b = on_screen(at), on_screen([at[i] + way[i] * 0.5 for i in range(3)])
    dx, dy = (b[0] - a[0]) * 1920, (b[1] - a[1]) * 1080
    long = (dx * dx + dy * dy) ** 0.5
    return a[0] + dx / long * pixels / 1920, a[1] + dy / long * pixels / 1080


def choose(nui, item):
    """Right click well away from the props and take one entry of the menu."""
    win('click', '-X', 0.3, '-Y', 0.3, '-Right')
    time.sleep(1)
    labels = nui.js("[...document.querySelectorAll('#context button')].map(b => b.textContent)")
    found = nui.js("(() => { const b = [...document.querySelectorAll('#context button')].find(b => b.textContent.replace(' (saves now)', '') === %s); "
                   "if (b) b.click(); return !!b })()" % json.dumps(item))
    time.sleep(1)
    return found, labels


def collision(nui):
    """The collision tab: list, show, through walls against the game's own projection, and which copy is loaded."""
    def tab():
        check('the menu opens for the collision tab', open_menu(nui))
        nui.idle(60)
        nui.js("document.getElementById('ybnsTab').click()")
        time.sleep(1.5)

    def press(resource, label, name='quack_floor'):
        # one entry per file name: a copy's own button is in its row, the check is for all of them
        return nui.js("(() => { const li = [...document.querySelectorAll('#content li')].find(li => li.querySelector('b')?.textContent === %s); "
                      "const row = li && [...li.querySelectorAll('.file')].find(f => f.textContent.includes(%s)); const has = x => x && [...x.querySelectorAll('button')].find(b => b.textContent === %s); "
                      "const b = has(row) || (row && has(li.querySelector(':scope > .buttons'))); if (b) b.click(); return !!b })()"
                      % (json.dumps(name + '.ybn'), json.dumps(resource), json.dumps(label)))

    spot = (SITE[0] + 40, SITE[1] + 90, SITE[2])
    qx('(function() SetFollowPedCamViewMode(1) return true end)()')  # the clicks are aimed for third person
    qx(f"(function() SetEntityCoords(PlayerPedId(), {spot[0]:.1f}, {spot[1] - 9:.1f}, {spot[2] + 1:.1f}) SetEntityHeading(PlayerPedId(), 0.0) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(-10.0, 1.0) return true end)()")
    time.sleep(3)
    tab()
    text = nui.js("document.getElementById('content').textContent")
    check('the collision files are listed with their copies', 'quack_floor.ybn' in text and 'Copies: 2' in text, text[:300])
    nui.shot('game-19-ybn-list')
    check('a file is shown', press('map_a', 'Edit collision'))
    state = wait_for(lambda: (qx("LocalPlayer.state.qctMesh or false") or [None])[0], 30, 1)
    check('its faces arrive', bool(state) and state.get('shown') == 4, state)
    time.sleep(1)
    game_shot('game-20-collision')
    view = lambda: (qx('GetFollowPedCamViewMode()') or [None])[0]
    was = view()
    win('key', '-Keys', 'V')
    time.sleep(1.5)
    check('V leaves the game camera alone', view() == was, f'{was} -> {view()}')
    check('V draws it through walls', wait_for(lambda: nui.js("!document.getElementById('xray').hidden"), 10, 1))
    ours = nui.js("(() => { const c = document.getElementById('xray'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v > 0) })()")
    check('something is drawn on the page', ours)
    # the corners of the wall, where the game says they are on screen, must be where the page drew them
    def inked(x, y):
        return nui.js("(() => { const c = document.getElementById('xray'); const d = c.getContext('2d').getImageData(Math.round(%f * c.width) - 4, "
                      "Math.round(%f * c.height) - 4, 9, 9).data; return d.some((v, i) => i %% 4 === 3 && v > 0) })()" % (x, y))
    corners = [on_screen((spot[0] + x, spot[1] + 5, spot[2] + 3)) for x in (-5, 5)]
    found = [inked(x, y) for x, y in corners]
    check('the see-through view lines up with the game', all(found) and not inked(corners[0][0], corners[0][1] - 0.08), f'{corners} {found}')
    game_shot('game-21-xray')
    win('key', '-Keys', 'BACK')
    time.sleep(1)
    check('closing the editor ends the view', nui.js("document.getElementById('xray').hidden") and qx("LocalPlayer.state.qctMesh or false") == [False])
    forget_way_back(nui, (spot[0], spot[1] - 150, spot[2] + 1))
    tab()
    press('map_a', 'Check in game (takes you there)')
    world = wait_for(lambda: (qx("LocalPlayer.state.qctWorld or false") or [None])[0], 40, 1)
    score = {r['resource']: r['found'] / r['of'] for r in world or []}
    check('the check against the world names one copy', len(score) == 2 and max(score.values()) == 1 and min(score.values()) < 1, world)
    time.sleep(1)
    nui.shot('game-22-ybn-check')
    check('the menu offers the way back after Check in game', nui.js("!document.getElementById('return').hidden"))
    nui.js("document.getElementById('close').click()")
    collision_edit(nui, tab, press)


def findings(nui):
    """From a conflict card into the editor: keep, next and hide keys."""
    state = lambda name: (qx(f'LocalPlayer.state.{name} or false') or [None])[0]
    card = 'map_a.ymap + map_b.ymap'
    button = lambda label: nui.js("(() => { const li = [...document.querySelectorAll('#content li')].find(li => li.querySelector('.head b') && li.querySelector('.head b').textContent === %s); "
                                  "return !!li && [...li.querySelectorAll('button')].some(b => b.textContent === %s) })()" % (json.dumps(card), json.dumps(label)))
    check('the menu opens for a conflict', open_menu(nui))
    nui.tab('list')
    nui.open_card(card)
    check('the conflict can be edited in the world', nui.click('Edit in the world', card=card))
    hits = wait_for(lambda: state('qctHits'), 30, 1)
    check('the editor opens on its props', bool(hits) and hits > 0, hits)
    time.sleep(2)
    game_shot('game-26-finding')
    win('key', '-Keys', 'I')
    time.sleep(1)
    game_shot('game-27-all-keys')
    win('key', '-Keys', 'I')
    time.sleep(1)
    game_shot('game-27-hidden')  # to be looked at: only the small "I show help" is left
    win('key', '-Keys', 'I')  # the short strip again
    win('key', '-Keys', 'K')
    time.sleep(2)
    MENU_BACK.clear()
    win('key', '-Keys', 'BACK')
    time.sleep(1)
    check('closing an editor opened from the menu brings the menu back', MENU_BACK == [True], MENU_BACK)
    check('the menu opens after keeping', open_menu(nui))
    nui.tab('list')
    nui.js("(() => { const c = document.getElementById('ignored'); c.checked = true; c.dispatchEvent(new Event('input')) })()")
    nui.open_card(card)
    check('K keeps the conflict: it is ignored', button('Stop ignoring'))
    nui.click('Stop ignoring', card=card)
    nui.idle(30)
    nui.open_card(card)
    check('the menu opens the next conflict', nui.click('Edit in the world', card=card))
    wait_for(lambda: state('qctHits'), 30, 1)
    time.sleep(2)
    before = qx('GetEntityCoords(PlayerPedId())')
    win('key', '-Keys', 'J')
    time.sleep(5)
    after = qx('GetEntityCoords(PlayerPedId())')
    game_shot('game-28-next')
    check('J goes to another conflict', before != after, f'{before} -> {after}')
    win('key', '-Keys', 'BACK')
    time.sleep(1)
    check('the menu opens for the red faces', open_menu(nui))
    nui.tab('list')
    nui.open_card('quack_floor.ybn')
    check('go-there button of the collision finding', nui.click('Go there', card='quack_floor.ybn'))
    time.sleep(5)
    # from the south-east, looking at both walls: where Go there lands, the camera stares at the marker
    x, y, z = SITE[0] + FLOORS['quack_floor'][0], SITE[1] + FLOORS['quack_floor'][1], SITE[2]
    qx(f"(function() SetFollowPedCamViewMode(1) SetEntityCoords(PlayerPedId(), {x + 12:.1f}, {y - 12:.1f}, {z + 1:.1f}) SetEntityHeading(PlayerPedId(), 45.0) "
       "Wait(500) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(-5.0, 1.0) return true end)()")
    open_menu(nui)  # the faces show while the finding is open
    time.sleep(4)
    game_shot('game-29-red-faces')  # to be looked at: the faces are drawn by the game, nothing can be asked
    nui.js("document.getElementById('close').click()")

    goto(SITE[0] + 22, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 22, SITE[1] + 32, SITE[2] + 1.0))
    check('the menu opens for the two models', open_menu(nui))
    nui.tab('list')
    nui.open_card('quack_pair.ydr')
    time.sleep(4)
    game_shot('game-31-model-faces')  # to be looked at
    nui.open_card('quack_tex.ytd')
    colours = lambda: nui.js("[...document.querySelectorAll('#content .textures canvas')].map(c => [...c.getContext('2d').getImageData(0, 0, 1, 1).data])")
    wait_for(lambda: len(colours()) == 2, 30, 1)
    check("both textures' pictures are shown, red and blue", colours() == [[255, 0, 0, 255], [0, 0, 255, 255]], colours())
    nui.pick('#search', 'quack_tex')
    nui.shot('menu-6-textures')
    nui.pick('#search', '')
    nui.js("document.getElementById('close').click()")


# where make-fixtures.ps1 -InGame puts each two-walled floor, from the site
FLOORS = {'quack_floor': (40, 90), 'quack_cut': (0, 150), 'quack_join': (40, 150), 'quack_all': (80, 150), 'quack_faces': (120, 150), 'quack_bound': (160, 150), 'quack_draft': (200, 150)}


def collision_edit(nui, tab, press):
    """Paint, move and turn, remove, merge: each checked in its file now, and in the game after one restart for all."""
    state = lambda name: (qx(f'LocalPlayer.state.{name} or false') or [None])[0]
    at = lambda name: (SITE[0] + FLOORS[name][0], SITE[1] + FLOORS[name][1], SITE[2] + (0 if name == 'quack_floor' else 8))
    copy = lambda resource, name: RES / resource / 'stream' / f'{name}.ybn'
    ybn = copy('map_b', 'quack_floor')

    def show(name, stand, facing=0.0, pitch=-15.0):
        if state('qctMesh'):
            win('key', '-Keys', 'BACK')
            check(f'{name}: the view before it is closed', wait_for(lambda: not state('qctMesh'), 10, 1))
        # the camera takes its heading from the player, a moment after the player has turned
        qx(f"(function() FreezeEntityPosition(PlayerPedId(), true) SetEntityCoords(PlayerPedId(), {stand[0]:.1f}, {stand[1]:.1f}, {stand[2]:.1f}) SetEntityHeading(PlayerPedId(), {facing:.1f}) Wait(500) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch({pitch:.1f}, 1.0) return true end)()")
        time.sleep(3)
        tab()
        press('map_b', 'Edit collision', name)
        wait_for(lambda: state('qctMesh'), 30, 1)
        time.sleep(1)
        win('key', '-Keys', 'M')
        time.sleep(1)
        check(f'{name}: the pointer is out', state('qctMouse') is True, state('qctMouse'))

    def click(point, right=False):
        x, y = on_screen(point)
        win('click', '-X', round(x, 4), '-Y', round(y, 4), *(['-Right'] if right else []))
        time.sleep(1)

    def take(item):
        found = nui.js("(() => { const b = [...document.querySelectorAll('#context button')].find(b => b.textContent.replace(' (saves now)', '') === %s); "
                       "if (b) b.click(); return !!b })()" % json.dumps(item))
        time.sleep(1.5)
        return found

    def written(file, before):
        ok = wait_for(lambda: file.read_bytes() != before, 30, 1)
        time.sleep(3)
        return ok

    def ray(a, b):
        got = qx("(function() local r = StartExpensiveSynchronousShapeTestLosProbe(%.2f, %.2f, %.2f, %.2f, %.2f, %.2f, 1, PlayerPedId(), 4) "
                 "local _, hit, at = GetShapeTestResult(r) return { hit, at.x, at.y, at.z } end)()" % (*a, *b))
        return got[0] if got else None

    def walls(name, height=1.5):
        x, y, z = at(name)
        return (ray((x, y - 9, z + height), (x, y - 1, z + height)), ray((x, y + 1, z + height), (x, y + 9, z + height)))

    hit = lambda got, where: bool(got) and got[0] == 1 and abs(got[2] - where) < 0.1

    def near(name):
        """Stands by a floor until the game has its collision."""
        x, y, z = at(name)
        qx("FreezeEntityPosition(PlayerPedId(), true)")
        goto(x, y + 15, z + 1)
        time.sleep(3)

    def whole_up(name):
        """Takes the whole file and opens its values."""
        x, y, z = at(name)
        click((x + 2, y + 1, z), right=True)
        check(f'{name}: the whole file can be moved', take('Move the whole file'))
        click((x - 3, y - 2, z), right=True)
        check(f'{name}: its values can be typed', take('Type values'))

    def apply_values(name, turn=None):
        nui.js("(() => { const f = document.getElementById('values'); f.elements.z.value = String(Number(f.elements.z.value) + 2); "
               + (f"f.elements.h.value = '{turn}'; " if turn else '') + "f.querySelector('button[type=submit]').click() })()")
        time.sleep(1)

    def save(name, what):
        file = copy('map_b', name)
        before = file.read_bytes()
        win('key', '-Keys', 'ENTER')
        check(what, written(file, before))

    def before_merge():
        # before anything is merged: the game still runs the maps as built
        x, y, z = at('quack_join')
        near('quack_join')
        south, north = walls('quack_join')
        check('before merging, only the wall of the copy that loads is there', hit(south, y - 5) and not north[0], (south, north))
    guarded('collision before merging', before_merge)

    def paint_and_move():
        x, y, z = at('quack_floor')
        show('quack_floor', (x, y + 9, z + 1), 180.0)  # from the far side: the wall must not stand before the floor
        click((x + 2, y + 1, z))
        check('a click chooses a face', state('qctFaces') == 1, state('qctFaces'))
        win('key', '-Keys', 'M')  # the game reports the wheel only while the pointer is away
        time.sleep(1)
        win('wheel', '-Notches', 10)
        time.sleep(1)
        check('the wheel widens the brush', (state('qctBrush') or 0) > 2, state('qctBrush'))
        win('wheel', '-Notches', -14)
        time.sleep(1)
        check('and the wheel narrows it to nothing', state('qctBrush') == 0, state('qctBrush'))
        win('key', '-Keys', 'M')
        time.sleep(1)
        # no synthetic numpad press reaches the client's key mapper, so this runs the commands numpad +/- are bound to
        qx("for i = 1, 10 do ExecuteCommand('qct_grow') end")
        check('the numpad command grows the brush', (state('qctBrush') or 0) > 2, state('qctBrush'))
        check('one brush message is up, the newest', str(state('qctNotice')).count('Brush') == 1, state('qctNotice'))
        qx("for i = 1, 20 do ExecuteCommand('qct_shrink') end")  # to nothing, wherever the wheel left it
        # from one floor triangle into the other, across their shared diagonal: with no brush only a sweep takes both
        a, b = on_screen((x + 2, y - 2, z)), on_screen((x - 2, y + 2, z))
        swept = ('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
        win(*swept)
        time.sleep(1)
        check('holding the button and sweeping chooses both floor faces', state('qctFaces') == 2, state('qctFaces'))
        win(*swept, '-Ctrl')
        time.sleep(1)
        check('with Ctrl held the sweep unchooses them', state('qctFaces') == 0, state('qctFaces'))
        qx("for i = 1, 10 do ExecuteCommand('qct_grow') end")
        click((x + 2, y + 1, z))
        check('one click with a wide brush chooses both floor faces', state('qctFaces') == 2, state('qctFaces'))
        qx("for i = 1, 10 do ExecuteCommand('qct_shrink') end")
        time.sleep(1)
        click((x + 2, y + 1, z), right=True)
        before = ybn.read_bytes()
        check('the chosen face can be painted', take('Paint the chosen faces'))
        game_shot('game-23-paint')
        nui.js("(() => { const f = document.getElementById('paint'); f.elements.surface.value = '56'; "
               "document.querySelector('#flags input[value=\"1\"]').checked = true; f.querySelector('button[type=submit]').click() })()")
        check('painting writes the file', written(ybn, before))

        click((x + 2, y + 1, z), right=True)
        check('the whole file can be moved', take('Move the whole file'))
        click((x - 3, y - 2, z), right=True)
        check('its values can be typed', take('Type values'))
        nui.js("(() => { const f = document.getElementById('values'); f.elements.z.value = String(Number(f.elements.z.value) + 2); "
               "f.elements.h.value = '90'; f.querySelector('button[type=submit]').click() })()")
        time.sleep(1)
        game_shot('game-24-moving')
        before = ybn.read_bytes()
        win('key', '-Keys', 'ENTER')
        check('the move writes the file', written(ybn, before))

        def moved():
            x, y, z = at('quack_floor')
            near('quack_floor')
            floor = ray((x + 1, y + 1, z + 6), (x + 1, y + 1, z - 1))
            check('in the game the floor is 2 m higher', bool(floor) and floor[0] == 1 and abs(floor[3] - (z + 2)) < 0.1, floor)
            wall = ray((x + 9, y, z + 3.5), (x + 1, y, z + 3.5))
            check('in the game the wall has turned to the east side', bool(wall) and wall[0] == 1 and abs(wall[1] - (x + 5)) < 0.1, wall)
        later('edits', 'moved file', moved)
    guarded('paint and move', paint_and_move)

    def remove():
        # remove the wall, on a floor lifted first so the ground cannot pass for it
        x, y, z = at('quack_cut')
        show('quack_cut', (x, y + 9, z + 1), 180.0)
        whole_up('quack_cut')
        apply_values('quack_cut')
        save('quack_cut', 'the lift writes the file')
        show('quack_cut', (x, y - 14, z + 1), 0.0, 0.0)
        # the wall is the only thing with its surface: E on it chooses both its faces
        click((x, y - 5, z + 3.5))
        win('key', '-Keys', 'E')
        time.sleep(1.5)
        check('E chooses the whole surface', state('qctSurface') == 55, state('qctSurface'))
        game_shot('game-25-surface')
        file = copy('map_b', 'quack_cut')
        before = file.read_bytes()
        win('key', '-Keys', 'DELETE')
        time.sleep(1.5)
        check('Delete on a whole surface asks first', file.read_bytes() == before, state('qctNotice'))
        win('key', '-Keys', 'DELETE')
        check('Delete writes the file', written(file, before))

        def cut_wall():
            x, y, z = at('quack_cut')
            near('quack_cut')
            wall = ray((x, y - 9, z + 3.5), (x, y - 1, z + 3.5))
            check('in the game the wall is gone', bool(wall) and wall[0] != 1, wall)
            floor = ray((x + 1, y + 1, z + 6), (x + 1, y + 1, z - 1))
            check('and the floor is still there', bool(floor) and floor[0] == 1 and abs(floor[3] - (z + 2)) < 0.1, floor)
        later('edits', 'removed wall', cut_wall)
    guarded('remove faces', remove)

    def merge():
        # the two copies, each with its own wall, into one file holding both
        win('key', '-Keys', 'BACK')
        time.sleep(1)
        for name, way, what in (('quack_join', 'Loading copy exact, plus what the other adds', 'the merged file'),
                                ('quack_all', 'Keep all of both', 'the keep-all file')):
            check(f'{name}: the menu opens for the merge', open_menu(nui))
            nui.tab('list')
            nui.open_card(f'{name}.ybn')
            file, other = copy('map_b', name), copy('map_a', name)
            before = file.read_bytes()
            nui.merge_way(way, f'{name}.ybn')
            check(f'{name}: the merge button is there', nui.click('Write now', card=f'{name}.ybn'))
            nui.idle(90)
            check(f'{name}: the merge writes the file and takes the other away', written(file, before) and not other.exists())
            nui.js("document.getElementById('close').click()")

            def both(name=name, what=what):
                x, y, z = at(name)
                near(name)
                south, north = walls(name)
                check(f'in the game {what} has both walls', hit(south, y - 5) and hit(north, y + 5), (south, north))
            later('edits', what, both)
    guarded('collision merges', merge)

    def draft():
        x, y, z = at('quack_draft')
        file, other = copy('map_b', 'quack_draft'), copy('map_a', 'quack_draft')
        built = file.read_bytes(), other.read_bytes()
        untouched = lambda: other.exists() and (file.read_bytes(), other.read_bytes()) == built

        def card(label):
            if state('qctMesh'):
                win('key', '-Keys', 'BACK')
                time.sleep(1)
            check(f'the menu opens for "{label}"', open_menu(nui))
            nui.tab('list')
            nui.open_card('quack_draft.ybn')
            if label == 'Try as a draft':
                nui.merge_way('Keep all of both', 'quack_draft.ybn')
            check(f'"{label}" is there', nui.click(label, card='quack_draft.ybn'))
            nui.idle(90)

        def paint(spot, surface):
            # from the east: the draft has a wall on the north and on the south, either would take the click
            show('quack_draft', (x + 10, y, z + 1), 90.0)
            qx("for i = 1, 20 do ExecuteCommand('qct_shrink') end")
            click((x + spot[0], y + spot[1], z))
            check(f'one face of the draft is chosen for surface {surface}', state('qctFaces') == 1, state('qctFaces'))
            click((x + spot[0], y + spot[1], z), right=True)
            check('it can be painted', take('Paint the chosen faces'))
            nui.js("(() => { const f = document.getElementById('paint'); f.elements.surface.value = '%d'; f.querySelector('button[type=submit]').click() })()" % surface)
            time.sleep(3)
            check(f'painting surface {surface} writes no file', untouched())
            win('key', '-Keys', 'BACK')
            time.sleep(1)

        card('Try as a draft')
        check('making a draft writes nothing', untouched())
        nui.js("document.getElementById('close').click()")
        paint((-2, 2), 57)  # taken back below, so it must not reach the file
        check('the menu opens to step back', open_menu(nui))
        nui.js("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }))")
        nui.idle()
        check('Ctrl+Z writes no file', untouched())
        nui.js("document.getElementById('close').click()")
        paint((2, 1), 56)
        card('Write the draft')
        check('writing the draft writes the file and takes the other away', written(file, built[0]) and not other.exists())
        got = surfaces(file)
        check('the written file has the kept paint, not the one taken back', 56 in got and 57 not in got, got)
        nui.js("document.getElementById('close').click()")

        def both():
            x, y, z = at('quack_draft')
            near('quack_draft')
            south, north = walls('quack_draft')
            check('in the game the written draft has both walls', hit(south, y - 5) and hit(north, y + 5), (south, north))
        later('edits', 'written draft', both)
    guarded('merge draft', draft)

    def move_faces():
        x, y, z = at('quack_faces')
        show('quack_faces', (x, y - 14, z + 1), 0.0, 0.0)
        click((x, y - 5, z + 1.5))
        win('key', '-Keys', 'E')
        time.sleep(1.5)
        # without it only the clicked triangle moves, which the wall's ray cannot tell from both
        check('E chooses the whole wall', 'Every face of' in str(state('qctNotice')), state('qctNotice'))
        click((x, y - 5, z + 1.5), right=True)
        check('the chosen faces can be moved', take('Move the chosen faces'))
        click((x - 3, y - 5, z + 2), right=True)
        check('their values can be typed', take('Type values'))
        apply_values('quack_faces')
        save('quack_faces', 'moving the faces writes the file')

        def raised():
            x, y, z = at('quack_faces')
            near('quack_faces')
            # the wall shares its foot with the floor, so the floor's middle goes up half as far. Not the far side: the
            # ground there stands higher than the floor
            up, middle = ray((x, y - 9, z + 4), (x, y - 1, z + 4)), ray((x + 1, y, z + 6), (x + 1, y, z - 1))
            check('in the game the wall is 2 m higher', hit(up, y - 5), up)
            check('and the floor tilts up with it', bool(middle) and middle[0] == 1 and abs(middle[3] - (z + 1)) < 0.15, middle)
        later('edits', 'moved faces', raised)
    guarded('move faces', move_faces)

    def bound():
        # a bound by its handles: the upright arrow dragged up
        x, y, z = at('quack_bound')
        show('quack_bound', (x, y - 14, z + 1), 0.0, 0.0)
        click((x, y - 5, z + 1.5), right=True)
        check('a bound can be taken by its handles', take('Move this part'))
        centre = (x, y, z + 1.5)
        game_shot('game-29-bound-handles')
        a, b = toward(centre, (0, 0, 1), 45), toward(centre, (0, 0, 1), 170)
        win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
        time.sleep(1)
        game_shot('game-30-bound-dragged')
        save('quack_bound', 'dragging the upright handle and Enter writes the file')
        win('key', '-Keys', 'BACK')
        time.sleep(1)

        def lifted():
            x, y, z = at('quack_bound')
            near('quack_bound')
            got = ray((x + 1, y + 1, z + 12), (x + 1, y + 1, z - 1))
            check('in the game the bound went up', bool(got) and got[0] == 1 and got[3] > z + 0.3, got)
        later('edits', 'dragged bound', lifted)
    guarded('bound handles', bound)

    qx("FreezeEntityPosition(PlayerPedId(), false)")


def mouse(nui):
    """Mouse mode: click a prop, drag its handles, then the right-click menu, typed values and the grid."""
    goto(SITE[0] + 10, SITE[1] + 4, SITE[2] + 1)
    time.sleep(5)
    face_bench()
    check('the menu opens for the mouse', open_menu(nui))
    nui.js("document.getElementById('edit').click()")
    time.sleep(1.5)
    win('key', '-Keys', 'M')
    time.sleep(1)
    check('M gives the mouse', qx("LocalPlayer.state.qctMouse")[0] is True)
    # the pointer on the sky, the bench in the middle of the screen: E must take what is under the pointer
    win('click', '-X', 0.5, '-Y', 0.12)
    time.sleep(7)  # longer than a message stays up
    qx("(function() LocalPlayer.state:set('qctNotice', false, false) LocalPlayer.state:set('qctHits', false, false) return true end)()")
    win('key', '-Keys', 'E')
    time.sleep(1.5)
    under = qx("LocalPlayer.state.qctHits or 0")[0], str((qx('LocalPlayer.state.qctNotice or false') or [None])[0])
    check('with the mouse out, E picks under the pointer, not at the middle of the screen', under[0] == 0 and 'Nothing to pick here' in under[1], under)
    x, y = on_screen((BENCH[0] + 0.5, BENCH[1], BENCH[2] + 0.5))
    win('click', '-X', round(x, 4), '-Y', round(y, 4))
    time.sleep(2)
    check('a click picks the prop under the pointer', (qx("LocalPlayer.state.qctHits")[0] or 0) >= 1)
    was = ghost()
    check('the drag handles stand on a see-through copy', bool(was) and abs(was[0] - BENCH_B[0]) < 0.05, was)
    if not was:
        return
    a, b = toward(was[:3], (1, 0, 0), 45), toward(was[:3], (1, 0, 0), 170)
    win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
    time.sleep(1.5)
    now = ghost()
    check('dragging the X handle moves the copy along X only',
          bool(now) and now[0] - was[0] > 0.1 and abs(now[1] - was[1]) < 0.05 and abs(now[2] - was[2]) < 0.05, (was, now))
    game_shot('game-14-handles')

    win('key', '-Keys', '2')
    time.sleep(0.5)
    # the upright ring lies flat around the prop: find its size on screen, then drag along its near side
    c, side = on_screen(now[:3]), on_screen((now[0] + 0.5, now[1], now[2]))
    per_px = 0.5 / (((side[0] - c[0]) * 1920) ** 2 + ((side[1] - c[1]) * 1080) ** 2) ** 0.5
    for reach in (66, 72, 60, 80):
        r = reach * per_px
        a = on_screen((now[0] + 0.5 * r, now[1] - 0.866 * r, now[2]))
        b = on_screen((now[0] - 0.5 * r, now[1] - 0.866 * r, now[2]))
        win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
        time.sleep(1)
        turned = ghost()
        if turned and abs(turned[3] - now[3]) > 5:
            break
    check('the rotate handles turn the copy', bool(turned) and abs(turned[3] - now[3]) > 5, (now, turned, reach))
    game_shot('game-15-rotate')
    win('key', '-Keys', '1')

    ok, labels = choose(nui, 'Type values')
    check('the right click opens the menu', ok, labels)
    nui.js("(() => { const f = document.getElementById('values').elements; f.x.value = %s; f.y.value = %s; f.z.value = %s; f.h.value = 90; "
           "document.getElementById('values').requestSubmit() })()" % (BENCH[0] + 2, BENCH[1], BENCH[2] + 2))
    time.sleep(1.5)
    typed = ghost()
    check('typed values place and turn the copy', bool(typed) and abs(typed[0] - BENCH[0] - 2) < 0.05 and abs(typed[2] - BENCH[2] - 2) < 0.05
          and abs(typed[3] - 90) < 1, typed)
    ok, _ = choose(nui, 'Type values')
    nui.js("(() => { const f = document.getElementById('values').elements; f.x.value = %s; document.getElementById('values').requestSubmit() })()" % (BENCH[0] + 150))
    time.sleep(1.5)
    far, said = ghost(), str((qx('LocalPlayer.state.qctNotice or false') or [None])[0])
    check('a move of more than 100 m is refused or stopped, and said', bool(far) and far[0] - BENCH_B[0] <= 100.01 and '100 m' in said, (far, said))
    # by the arrow keys too: from 99 m, thirty more steps of 10 cm
    ok, _ = choose(nui, 'Type values')
    nui.js("(() => { const f = document.getElementById('values').elements; f.x.value = %s; document.getElementById('values').requestSubmit() })()" % (BENCH_B[0] + 99))
    time.sleep(1.5)
    near = ghost()
    qx("(function() LocalPlayer.state:set('qctNotice', false, false) for i = 1, 30 do ExecuteCommand('qct_right') Wait(30) end return true end)()", 20)
    time.sleep(1.5)
    end, said = ghost(), str((qx('LocalPlayer.state.qctNotice or false') or [None])[0])
    off = lambda g: math.dist(g[:3], BENCH_B) if g else None
    check('the arrows stop the copy at 100 m, and say so', bool(near) and bool(end) and 98 < off(near) < off(end) <= 100.01 and '100 m' in said,
          (off(near), off(end), said))
    ok, _ = choose(nui, 'Snap to ground')
    low = ghost()
    check('Snap to ground puts it back down', ok and bool(low) and abs(low[2] - BENCH[2]) < 0.15, low)
    win('key', '-Keys', 'H')
    time.sleep(0.5)
    win('key', '-Keys', 'UP')
    time.sleep(1)
    snapped = ghost()
    check('with the grid on, a step lands on a quarter metre',
          bool(snapped) and all(abs(v / 0.25 - round(v / 0.25)) < 0.02 for v in snapped[:2]), snapped)
    win('key', '-Keys', 'H')
    win('click', '-X', 0.3, '-Y', 0.3, '-Right')
    time.sleep(1)
    game_shot('game-16-context-menu')
    last = nui.js("[...document.querySelectorAll('#context button')].map(b => b.textContent)")
    check('Remove is last in the right-click menu and says it saves now', bool(last) and last[-1] == 'Remove (saves now)', last)
    win('key', '-Keys', 'ESC')
    time.sleep(1)
    ok, _ = choose(nui, 'Undo changes')
    check('Undo changes drops what was not saved', ok and abs((ghost() or [0])[0] - BENCH_B[0]) < 0.05, ghost())

    # the release goes to another window: the game must notice and give the pointer back
    done = []
    holding = threading.Thread(target=lambda: done.append(win('away', '-X', 0.3, '-Y', 0.3, '-Right', '-Hold', 6000)))
    holding.start()
    check('holding the right button gives the mouse to the camera', wait_for(lambda: qx("LocalPlayer.state.qctLooking or false") == [True], 15))
    holding.join()
    check('the button is released while another window has the focus', done == [True])
    check('back in the game the pointer is back', wait_for(lambda: qx("LocalPlayer.state.qctLooking or false") == [False], 10))
    win('key', '-Keys', 'BACK')
    time.sleep(1)
    check('closing the editor gives the mouse back', qx("LocalPlayer.state.qctMouse")[0] is False and ghost() is None)
    qx("(function() SetFollowPedCamViewMode(1) return true end)()")


def maplist(nui):
    """The map tab: open a file, search a model, edit a prop from the list, then move the whole file by it."""
    ymap = TS / 'data/resources/map_b/stream/map_b.ymap'
    before = ymap.read_bytes()
    forget_way_back(nui, (SITE[0] + 60, SITE[1] + 60, SITE[2] + 1))
    check('the menu opens for the map list', open_menu(nui))
    nui.js("document.getElementById('mapsTab').click()")
    time.sleep(2)
    opened = nui.js("(() => { const b = [...document.querySelectorAll('button.map')].find(b => b.textContent.includes('map_b.ymap')); "
                    "if (b) b.click(); return !!b })()")
    time.sleep(1.5)
    nui.js("(() => { const s = document.getElementById('propSearch'); s.value = 'bench'; s.dispatchEvent(new Event('input')) })()")
    time.sleep(1.5)
    rows = nui.js("[...document.querySelectorAll('#content li.file span')].map(s => s.firstChild.textContent)")
    check('a map lists its props and the search narrows them', opened and rows and all('bench' in r for r in rows), rows)
    game_shot('game-17-map-list')
    nui.js("document.querySelector('#content li.file button').click()")
    time.sleep(6)
    at = qx("(function() local c = GetEntityCoords(PlayerPedId()) return { c.x, c.y } end)()")[0]
    check('Edit goes to the prop and opens the editor on it',
          qx("LocalPlayer.state.qctHits")[0] == 1 and ((at[0] - BENCH[0]) ** 2 + (at[1] - BENCH[1]) ** 2) ** 0.5 < 40, at)
    win('key', '-Keys', 'UP')
    time.sleep(0.5)
    face_bench()
    win('key', '-Keys', 'M')
    time.sleep(1)
    win('click', '-X', 0.2, '-Y', 0.3, '-Right')
    time.sleep(1)
    nui.js("(() => { const b = [...document.querySelectorAll('#context button')].find(b => b.textContent.includes('whole map')); if (b) b.click() })()")
    time.sleep(1)
    asked = nui.js("document.querySelector('#context button.remove')?.textContent || ''")
    check('the whole map is asked about again, with the number of props', re.search(r'\d+ props', asked) and ymap.read_bytes() == before, asked)
    nui.js("document.querySelector('#context button.remove')?.click()")
    wait_for(lambda: ymap.read_bytes() != before, 30, 1)
    check('the whole map is written', ymap.read_bytes() != before)
    nui.idle(60)
    time.sleep(2)
    win('key', '-Keys', 'BACK')
    time.sleep(1)
    check('the menu opens to undo the map move', open_menu(nui))
    check('the menu offers the way back after Edit from the map list', nui.js("!document.getElementById('return').hidden"))
    nui.idle(60)
    win('key', '-Keys', 'CTRL+Z')
    time.sleep(1)
    nui.idle(60)
    wait_for(lambda: ymap.read_bytes() == before, 30, 1)
    check('Ctrl+Z puts the whole map back', ymap.read_bytes() == before)
    nui.idle(60)
    nui.js("document.querySelector('[data-tab=list]').click(); document.getElementById('close').click()")
    qx("(function() SetFollowPedCamViewMode(1) return true end)()")


def editor(nui):
    """Aim at the doubled bench, remove it from one map with the keys, then undo."""
    maps = [TS / f'data/resources/{m}/stream/{m}.ymap' for m in ('map_a', 'map_b')]
    before = [f.read_bytes() for f in maps]
    changed = lambda: sum(f.read_bytes() != b for f, b in zip(maps, before))
    goto(SITE[0] + 10, SITE[1] + 6, SITE[2] + 1)
    time.sleep(5)
    face_bench()
    check('the menu opens for the editor', open_menu(nui))
    check('the Edit props button is there', nui.js("!document.getElementById('edit').hidden && (document.getElementById('edit').click(), true)") is True)
    time.sleep(1.5)
    win('key', '-Keys', 'E')
    time.sleep(1.5)
    game_shot('game-9-editor-pick')
    win('key', '-Keys', 'DELETE')
    wait_for(lambda: changed() == 1, 20, 1)
    check('Delete takes the aimed prop out of exactly one of the two maps', changed() == 1, changed())
    nui.idle(60)
    time.sleep(2)

    # pick again: the copy that is left, nudged upwards
    win('key', '-Keys', 'E')
    time.sleep(1.5)
    removed = [f.read_bytes() for f in maps]
    look_north()  # the arrows follow the camera
    for _ in range(5):
        win('key', '-Keys', 'UP')
        time.sleep(0.2)
    for _ in range(9):
        win('key', '-Keys', 'Z')
        time.sleep(0.2)
    game_shot('game-10-editor-move')
    ghost = qx("(function() local g = LocalPlayer.state.qctGhost if not g or g == 0 or not DoesEntityExist(g) then return false end "
               f"return {{ #(GetEntityCoords(g) - vector3({BENCH[0]}, {BENCH[1] + 0.5}, {BENCH[2]})), GetEntityHeading(g) }} end)()")[0]
    check('a see-through copy stands where the prop will land, turned', bool(ghost) and ghost[0] < 0.1 and abs(ghost[1] - 45) < 1, ghost)
    win('key', '-Keys', 'ENTER')
    moved = lambda: sum(f.read_bytes() != b for f, b in zip(maps, removed))
    wait_for(lambda: moved() == 1, 20, 1)
    check('Enter writes the nudged place into one map', moved() == 1, moved())
    check('the see-through copy is gone once saved', qx("LocalPlayer.state.qctGhost")[0] == 0)
    said = qx("LocalPlayer.state.qctNotice")[0]
    check('the editor says where it saved and when it shows', bool(said) and 'Saved in map_' in said and 'after a server restart' in said, said)
    check('and which key takes it back', 'Y: undo' in str(said), said)
    nui.idle(60)
    cam = lambda: qx("(function() local c = GetFinalRenderedCamCoord() return { c.x, c.y, c.z } end)()")[0]
    win('key', '-Keys', 'F')
    time.sleep(0.5)
    start = cam()
    win('key', '-Keys', 'W', '-Hold', '1500')
    time.sleep(0.5)
    flown = sum((a - b) ** 2 for a, b in zip(cam(), start)) ** 0.5
    check('F frees the camera and W flies it', flown > 3, round(flown, 1))
    game_shot('game-11-free-camera')
    win('key', '-Keys', 'BACK')
    time.sleep(0.5)
    ped = qx("(function() local c = GetEntityCoords(PlayerPedId()) return { c.x, c.y, c.z } end)()")[0]
    check('closing the editor brings the camera back to the player', sum((a - b) ** 2 for a, b in zip(cam(), ped)) ** 0.5 < 8)
    qx("(function() SetFollowPedCamViewMode(1) return true end)()")
    check('the menu opens after editing', open_menu(nui))
    nui.idle(60)
    # the game is the judge of the saved turn: half a metre north and 45 degrees anticlockwise
    def turned():
        goto(SITE[0] + 10, SITE[1] + 6, SITE[2] + 1)
        got = wait_for(lambda: (qx("(function() for _, o in ipairs(GetGamePool('CObject')) do if GetEntityModel(o) == joaat('prop_bench_01a') "
                                   f"and #(GetEntityCoords(o).xy - vector2({BENCH[0]}, {BENCH[1] + 0.5})) < 0.25 then return {{ GetEntityHeading(o) }} end end return false end)()")
                                or [None])[0], 30, 1)
        check('the game shows the moved bench turned the way the preview did', bool(got) and abs(got[0] - 45) < 1, got)

    later('edits', 'editor', turned)  # before the undo, so the moved bench is what gets loaded
    check('the menu opens for the undo', open_menu(nui))
    nui.idle(60)
    for _ in range(2):
        win('key', '-Keys', 'CTRL+Z')
        time.sleep(1)
        nui.idle(60)
    wait_for(lambda: changed() == 0, 30, 1)
    check('two Ctrl+Z put the moved and the removed prop back', changed() == 0, changed())
    nui.idle(60)
    nui.js("document.getElementById('close').click()")


def occluder_tools(nui, ymap, before):
    """Push a face, drag the handles, then shrink and merge against the box that overlaps it."""
    box = lambda: qx("LocalPlayer.state.qctBox or false")[0] or None
    near_face = (SITE[0] + 100, SITE[1] + 85, SITE[2] + 4)
    win('key', '-Keys', 'M')
    time.sleep(1)

    def take(item, at=None):
        x, y = on_screen(at) if at else (0.3, 0.3)
        win('click', '-X', round(x, 4), '-Y', round(y, 4), '-Right')
        time.sleep(1)
        found = nui.js("(() => { const b = [...document.querySelectorAll('#context button')].find(b => b.textContent.replace(' (saves now)', '') === %s); "
                       "if (b) b.click(); else document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); "
                       "return !!b })()" % json.dumps(item))
        time.sleep(1.5)
        return found

    ok = take('Push this side out', near_face)
    got = box()
    check('a side of the occluder is pushed out', ok and bool(got) and abs(got['w'] - 30.25) < 0.01 and abs(got['l'] - 30) < 0.01, got)
    centre = [got['c'][i] for i in range(3)] if got else [SITE[0] + 100, SITE[1] + 100, SITE[2] + 11]
    a, b = toward(centre, (1, 0, 0), 45), toward(centre, (1, 0, 0), 170)
    win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
    time.sleep(1.5)
    moved = box()
    check('the handles move the occluder', bool(moved) and moved['c'][0] - centre[0] > 0.2 and abs(moved['l'] - 30) < 0.01, moved)
    game_shot('game-18-occluder-handles')
    win('key', '-Keys', '4')
    time.sleep(0.5)
    at = moved['c'] if moved else centre
    a, b = toward(at, (1, 0, 0), 70), toward(at, (1, 0, 0), 170)
    win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
    time.sleep(1.5)
    sized = box()
    check('the size handles make it longer', bool(sized) and sized['l'] > 30.5, sized)
    at = sized['c'] if sized else at
    a, b = toward(at, (1, 0, 0), 120), toward(at, (-1, 0, 0), 250)
    win('drag', '-X', round(a[0], 4), '-Y', round(a[1], 4), '-X2', round(b[0], 4), '-Y2', round(b[1], 4))
    time.sleep(1.5)
    thin = box()
    check('dragged to nothing, the box stays thick enough to be saved', bool(thin) and thin['l'] >= 0.25, thin)
    win('key', '-Keys', '1')
    check('the changed box is saved', take('Save') and wait_for(lambda: ymap.read_bytes() != before, 30, 1))
    time.sleep(2)

    for name in ('Shrink until clear', 'Merge with the overlapping ones'):
        # back to the file as it was: undo through the menu, then pick again
        win('key', '-Keys', 'BACK')
        time.sleep(0.5)
        check(f'the menu opens to undo before: {name}', open_menu(nui))
        nui.idle(60)
        win('key', '-Keys', 'CTRL+Z')
        wait_for(lambda: ymap.read_bytes() == before, 30, 1)
        nui.idle(60)
        nui.js("document.getElementById('edit').click()")
        time.sleep(1.5)
        win('key', '-Keys', 'E')
        time.sleep(1.5)
        win('key', '-Keys', 'M')
        time.sleep(1)
        ok = take(name)
        check(f'{name} writes the map', ok and wait_for(lambda: ymap.read_bytes() != before, 30, 1))
        time.sleep(2)
    win('key', '-Keys', 'BACK')
    time.sleep(0.5)
    check('the menu opens to undo the merge', open_menu(nui))
    nui.idle(60)
    win('key', '-Keys', 'CTRL+Z')
    check('everything about the occluder can be undone', wait_for(lambda: ymap.read_bytes() == before, 30, 1))
    nui.idle(60)
    nui.js("document.getElementById('edit').click()")
    time.sleep(1.5)


def occluder(nui):
    """Aim at an occluder box, which has nothing to see in the world, switch it off and take that back."""
    ymap = TS / 'data/resources/map_b/stream/b_occl.ymap'
    before = ymap.read_bytes()
    goto(SITE[0] + 100, SITE[1] + 70, SITE[2] + 1)
    time.sleep(5)
    qx("(function() SetFollowPedCamViewMode(4) SetEntityHeading(PlayerPedId(), 0.0) SetGameplayCamRelativeHeading(0.0) SetGameplayCamRelativePitch(0.0, 1.0) return true end)()")
    time.sleep(1)
    check('the menu opens for the occluder', open_menu(nui))
    nui.js("document.getElementById('edit').click()")
    time.sleep(1.5)
    win('key', '-Keys', 'E')
    time.sleep(1.5)
    game_shot('game-12-occluder')
    occluder_tools(nui, ymap, before)
    win('key', '-Keys', 'E')
    time.sleep(1.5)
    win('key', '-Keys', 'DELETE')
    wait_for(lambda: ymap.read_bytes() != before, 20, 1)
    check('Delete switches the aimed occluder off in its map', ymap.read_bytes() != before)
    time.sleep(2)
    win('key', '-Keys', 'BACK')
    qx("(function() SetFollowPedCamViewMode(1) return true end)()")
    check('the menu opens after the occluder', open_menu(nui))
    nui.idle(60)
    win('key', '-Keys', 'CTRL+Z')
    wait_for(lambda: ymap.read_bytes() == before, 30, 1)
    check('Ctrl+Z switches the occluder back on', ymap.read_bytes() == before)
    nui.idle(60)
    nui.js("document.getElementById('close').click()")


def heights(nui):
    """G has to find the bench left in the air, and Delete acts on it like on a picked one."""
    ymap = TS / 'data/resources/map_a/stream/quack_floating.ymap'
    was = ymap.read_bytes()
    goto(SITE[0] - 40, SITE[1] - 8, SITE[2] + 1)
    time.sleep(6)
    check('the menu opens for the height check', open_menu(nui))
    nui.js("document.getElementById('edit').click()")
    time.sleep(1.5)
    win('key', '-Keys', 'G')
    time.sleep(2)
    game_shot('game-13-heights')
    listed = qx("LocalPlayer.state.qctHits")[0]
    check('only the floating bench is listed, not the props standing on the ground', listed == 1, listed)
    win('key', '-Keys', 'DELETE')
    wait_for(lambda: ymap.read_bytes() != was, 20, 1)
    check('G lists the floating bench first, and it can be acted on', ymap.read_bytes() != was)
    time.sleep(2)
    win('key', '-Keys', 'BACK')
    check('the menu opens after the height check', open_menu(nui))
    nui.idle(60)
    win('key', '-Keys', 'CTRL+Z')
    wait_for(lambda: ymap.read_bytes() == was, 30, 1)
    check('Ctrl+Z puts the floating bench back', ymap.read_bytes() == was)
    nui.idle(60)
    nui.js("document.getElementById('close').click()")


# what a picture must show where no native can tell: the box (fractions of the picture) and the colour
DRAWN = {'skeleton': ((0.570, 0.345, 0.608, 0.445), '$c.B -gt $c.R + 60'), 'break': ((0.570, 0.345, 0.608, 0.445), '$c.B -gt $c.R + 60'), 'occluder': ((0.35, 0.40, 0.65, 0.62), '$c.B -gt $c.R + 60'), 'mesh': ((0.455, 0.445, 0.550, 0.475), '$c.B -gt $c.R + 60'), 'dictionary': ((0.30, 0.39, 0.36, 0.50), '$c.B -gt $c.R + 30'), 'lights': ((0.43, 0.42, 0.59, 0.47), '$c.B -gt 200 -and $c.R -lt 120')}


def surfaces(file):
    """The surface numbers a .ybn's faces use, read by the tool's own reader."""
    code = ("const q = require(process.argv[1]).QCT; const parts = q.ybn.geometry(require('fs').readFileSync(process.argv[2])); "
            "console.log(JSON.stringify([...new Set(parts.flatMap(p => p.polygons.map(f => p.materials[f.material].type)))]))")
    return json.loads(subprocess.run(['node', '-e', code, str(REPO / 'dev' / 'load.js'), str(file)], capture_output=True, text=True, check=True).stdout)


def night_shot(x, name):
    qx("(function() QctHour = 0 NetworkOverrideClockTime(0, 0, 0) return true end)()")
    prop_shot(x, name)
    qx("(function() QctHour = nil NetworkOverrideClockTime(12, 0, 0) return true end)()")


def drawn(name, what):
    """How many pixels of the colour the picture has in the box."""
    (x1, y1, x2, y2), colour = DRAWN[what]
    if not (SHOTS / f'{name}.png').exists():
        return None
    code = (f"Add-Type -AssemblyName System.Drawing; $b = [System.Drawing.Bitmap]::new('{SHOTS / (name + '.png')}'); $n = 0; "
            f"foreach ($y in [int]($b.Height * {y1})..[int]($b.Height * {y2})) {{ foreach ($x in [int]($b.Width * {x1})..[int]($b.Width * {x2})) "
            f"{{ $c = $b.GetPixel($x, $y); if ({colour}) {{ $n++ }} }} }}; $n")
    return int(subprocess.run(['pwsh', '-NoProfile', '-Command', code], capture_output=True, text=True, check=True).stdout)


def fragment_shot(name):
    goto(SITE[0] + 55, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 55, SITE[1] + 32, SITE[2] + 1.0))
    game_shot(name)


def prop_shot(x, name):
    goto(SITE[0] + x + 1, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + x + 1, SITE[1] + 32, SITE[2] + 1.0))
    game_shot(name)


def occluder_shot(name, x=-90):
    goto(SITE[0] + x, SITE[1] + 10, SITE[2] + 1)
    time.sleep(6)
    face_at((SITE[0] + x, SITE[1] + 55, SITE[2] + 1.0))
    time.sleep(2)  # the occlusion follows the camera a moment late
    game_shot(name)


def break_shot(name):
    goto(SITE[0] + 67, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 67, SITE[1] + 32, SITE[2] + 1.0))
    game_shot(name)


def shove():
    """Forces, breaks and throws the quack_break prop; how far it got sideways and in height after each."""
    found = ("local o for _, e in ipairs(GetGamePool('CObject')) do if GetEntityModel(e) == joaat('quack_break') then o = e end end "
             "if not o then return false end ")
    where = lambda: qx(f"(function() {found}local c = GetEntityCoords(o) return {{ c.x, c.y, c.z }} end)()")[0]
    start, out = where(), []
    for act in ("ApplyForceToEntity(o, 1, 0.0, 300.0, 100.0, 0.0, 0.0, 0.5, 0, false, true, true, false, true)",
                "BreakObjectFragmentChild(o, 0, false)", "SetEntityVelocity(o, 0.0, 6.0, 3.0)"):
        qx(f"(function() {found}SetEntityDynamic(o, true) ActivatePhysics(o) FreezeEntityPosition(o, false) {act} return true end)()")
        time.sleep(3)
        now = where()
        out.append((round(math.dist(start[:2], now[:2]), 1), round(now[2] - start[2], 1)) if start and now else None)
    return out


def skeleton_shot(name):
    goto(SITE[0] + 75, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 75, SITE[1] + 32, SITE[2] + 1.0))
    game_shot(name)


def lights_shot(name):
    """No native lists LOD lights: a picture at night, past the real lights' range, is the evidence."""
    qx("(function() QctHour = 0 NetworkOverrideClockTime(0, 0, 0) return true end)()")
    goto(SITE[0] + 50, SITE[1] - 250, SITE[2] + 1)
    time.sleep(8)
    look_north(0.0)
    check(f'{name} is taken at night', qx('GetClockHours()') == [0])
    game_shot(name)
    qx("(function() QctHour = nil NetworkOverrideClockTime(12, 0, 0) return true end)()")
    time.sleep(2)


def move_interior(nui, name='move', x=-200, by=-20, shot='game-32-interior-preview', turn=0, first=None, at=None):
    """One of two overlapping interiors: previewed, then moved."""
    first = first or f'quack_{name}_a.ymap'
    title = f'{first} + quack_{name}_b.ymap'
    file = RES / 'map_a' / 'stream' / first
    before = file.read_bytes()
    px, py, pz = at or (SITE[0] + x, SITE[1] + 40, SITE[2] + 9.0)
    goto(px + 5, py - 25, pz - 8)
    time.sleep(3)
    face_at((px + 5, py, pz))
    check('the menu opens for the interiors', open_menu(nui))
    nui.tab('list')
    nui.open_card(title)
    typed = nui.js("(() => { const li = [...document.querySelectorAll('#content li')].find(li => li.querySelector('.head b') && li.querySelector('.head b').textContent === %s); "
                   "const i = li && li.querySelector('.mover input[type=number]'); if (i) { i.value = '%d'; i.dispatchEvent(new Event('input')); const t = li.querySelectorAll('.mover input[type=number]')[3]; t.value = '%d'; t.dispatchEvent(new Event('input')) } return !!i })()" % (json.dumps(title), by, turn))
    check('a move can be typed', typed)
    check('it can be previewed', nui.click('Preview', card=title))
    time.sleep(3)
    game_shot(shot)  # to be looked at: a yellow box west of the pink one
    check('the preview writes nothing', file.read_bytes() == before)
    check('the move button is there', nui.click('Move interior', card=title))
    check('the move writes the file', wait_for(lambda: file.read_bytes() != before, 60, 1))
    nui.idle(90)
    nui.js("document.getElementById('close').click()")


def move_real_interior(nui):
    """A real interior (make-fixtures.ps1): its rooms and collision have to follow the move."""
    origin = (-34.538, 2879.564, 62.092)
    # points inside it, from its collision: the main floor, a spot with floor under it that a quarter turn carries
    # off the floor, and a spot with no floor that a quarter turn carries onto it
    floor_at, spot_at, bare_at = -3.5, (-3.5, 9.5), (9.5, 3.5)
    inside = (0.0, 0.0, floor_at + 1)
    floor = origin[2] + floor_at

    def place(local, moved=False):
        # moved 40 m west and turned a quarter turn about the interior's origin: (x, y) -> (-y, x)
        x, y, z = local
        if moved:
            x, y = -y - 40, x
        return (origin[0] + x, origin[1] + y, origin[2] + z)

    old, new = place(inside), place(inside, True)
    spot = (*spot_at, inside[2])

    def interior(p):
        got = qx(f'GetInteriorAtCoords({p[0]:.2f}, {p[1]:.2f}, {p[2]:.2f})')
        return got[0] if got else None  # no answer is not "no interior"

    # from just above the floor: the room's furniture, which streams in a moment later, is passed under
    def stands(p):
        got = qx("(function() local r = StartExpensiveSynchronousShapeTestLosProbe(%.2f, %.2f, %.2f, %.2f, %.2f, %.2f, 1, PlayerPedId(), 4) "
                 "local _, hit, at = GetShapeTestResult(r) return hit == 1 and at.z or -999 end)()" % (p[0], p[1], floor + 0.15, p[0], p[1], floor - 2))
        return abs(got[0] - floor) < 0.2 if got else None

    goto(*old)
    # the control: without it the check after the move proves nothing
    there = wait_for(lambda: interior(old) not in (0, None) and stands(old), 30, 2)
    check('before the move the game has the real interior and its floor', there, (interior(old), stands(old)))
    if not there:
        return
    move_interior(nui, 'real', by=-40, shot='game-33-real-interior-preview', turn=90, first='iak_farm_cs610_milo_.ymap', at=(origin[0], origin[1], origin[2] + 14))

    def moved():
        goto(*new)
        ok = wait_for(lambda: interior(new) not in (0, None) and stands(new) and stands(place(spot, True)), 30, 2)
        check('after the move the interior and its floor are at the new place, turned', ok, (interior(new), stands(new), stands(place(spot, True))))
        time.sleep(5)  # the room and its contents stream in
        key = qx('GetRoomKeyFromEntity(PlayerPedId())')
        check('and the player stands in a room of it', bool(key and key[0]), key)
        game_shot('game-34-moved-interior')
        # floor there would mean the interior did not turn, or turned the other way
        empty = stands(place((*bare_at, inside[2]), True))
        check('and no floor where an unturned one would reach', empty is False, empty)
        goto(*old)
        time.sleep(5)
        check('and no longer at the old one', interior(old) == 0 and stands(old) is False, (interior(old), stands(old)))
        goto(SITE[0] + 40, SITE[1] + 35, SITE[2] + 1)  # back from across the map
        time.sleep(8)
    later('rewrites', 'moved interior', moved)


def rewrites(nui):
    """The experimental fixes: the game itself has to load the files the tool wrote."""
    spot = lambda x, y: (SITE[0] + x, SITE[1] + y)
    near = (SITE[0] + 40, SITE[1] + 35, SITE[2] + 1)
    goto(*near)
    time.sleep(8)
    missing = props('prop_bench_01a', spot(55, 50))
    check('before merging, the prop only the losing ymap has is not in the world', missing == 0, missing)

    # map_b loads last, so both spots show its model until map_a's is renamed
    taken = hashlib.sha1((TS / 'data/resources/map_a/stream/quack_prop.ydr').read_bytes()).hexdigest()[:6]
    both = props('quack_prop', spot(10, 32)), props('quack_prop', spot(16, 32))
    check('before renaming, both spots show the one model that loads', both == (1, 1), both)
    frag_taken = hashlib.sha1((TS / 'data/resources/map_a/stream/quack_frag.yft').read_bytes()).hexdigest()[:6]
    frags = props('quack_frag', spot(54, 32)), props('quack_frag', spot(58, 32))
    check('before renaming, both spots show the one fragment that loads', frags == (1, 1), frags)
    # controls for the definitions and the dictionaries: what the pictures and counts looked like before
    twins = props('quack_twin', spot(28, 32)), props('quack_only', spot(34, 32))
    check('before removing the double definition, both of its objects spawn', twins == (1, 1), twins)
    goto(SITE[0] + 43, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 43, SITE[1] + 32, SITE[2] + 1.0))
    game_shot('game-9-dictionary-before')
    fragment_shot('game-9-fragment-before')
    break_shot('game-9-break-before')
    skeleton_shot('game-9-skeleton-before')
    alone = shove()  # the control: the loading copy, unmerged
    lights_shot('game-9-lights-before')
    occluder_shot('game-9-occluder-before')
    occluder_shot('game-9-mesh-before', -150)
    prop_shot(80, 'game-9-layout-before')
    prop_shot(86, 'game-9-lamp-before')
    night_shot(86, 'game-9-lamp-night-before')
    guarded('move an interior', lambda: move_interior(nui))
    guarded('move a real interior', lambda: move_real_interior(nui))
    goto(*near)
    time.sleep(8)

    check('the menu opens for the fixes', open_menu(nui))
    nui.tab('list')
    for label, card, what in (('Bury doubled props', 'map_a.ymap + map_b.ymap', 'bury'),
                              ('Merge the props', 'shared_city.ymap', 'merge'),
                              ('Remove double definitions', 'a_types.ytyp + b_types.ytyp', 'definition'),
                              ('Remove double definitions', 'quack_twin_a.ytyp + quack_twin_b.ytyp', 'twin definition'),
                              ('Merge the models', 'quack_pack.ydd', 'dictionary merge'),
                              ('Merge the models', 'quack_break.yft', 'fragment merge'),
                              ('Merge the models', 'quack_skel.yft', 'skeleton merge'),
                              ('Switch off the occluders', 'quack_cover.ymap \u2192 quack_interior.ymap', 'occluder fix'),
                              ('Rename the other model', 'quack_frag.yft', 'fragment rename'),
                              ('Merge the props', 'quack_big.ymap', 'large merge'),
                              ('Merge the LOD lights', 'quack_lodlights.ymap', 'light merge'),
                              ('Rename the other model', 'quack_prop.ydr', 'model rename'),
                              ('Merge the models', 'quack_pair.ydr', 'model merge'),
                              ('Merge the models', 'quack_layout.ydr', 'two layouts merge'),
                              ('Merge the models', 'quack_lamp.yft', 'lamp merge'),
                              ('Switch off the occluder mesh', 'quack_meshcover.ymap \u2192 quack_meshinterior.ymap', 'occluder mesh fix')):
        nui.open_card(card)
        check(f'{what} button clicked', nui.click(label, card=card))
        nui.idle(90)
    nui.shot('menu-5-after-rewrites')
    nui.js("document.getElementById('close').click()")
    later('rewrites', 'rewritten maps', lambda: rewritten(spot, near, taken, frag_taken, alone))


def rewritten(spot, near, taken, frag_taken, alone):
    goto(*near)
    wait_for(lambda: props('prop_bin_01a', spot(30, 10)), 60, 2)
    time.sleep(3)
    check('the game is running with the rewritten maps', qx('true') == [True])
    for name, model, at, want in (('the merged prop is now there', 'prop_bench_01a', spot(55, 50), 1),
                                  ('the prop both ymaps had is there once', 'prop_bench_01a', spot(50, 50), 1),
                                  ('the winner kept its own prop', 'prop_bin_01a', spot(30, 10), 1),
                                  ('the buried bench is gone, one is left', 'prop_bench_01a', spot(10, 10), 1)):
        got = props(model, at)
        check(name, got == want, got)
    # the screenshot is the proof that both shapes are there: the game has no call that lists a model's parts
    check('the merged model loads, and its other copy is gone', props('quack_pair', spot(22, 32)) == 1
          and not (RES / 'map_a' / 'stream' / 'quack_pair.ydr').exists())
    goto(SITE[0] + 22, SITE[1] + 29.5, SITE[2] + 1)
    time.sleep(3)
    face_at((SITE[0] + 22, SITE[1] + 32, SITE[2] + 1.0))  # the cone's tip stands above the barrel
    game_shot('game-7-merged-model')
    goto(SITE[0] + 55, SITE[1] + 45, SITE[2] + 1)
    time.sleep(3)
    look_north()
    game_shot('game-5-rewritten')

    goto(SITE[0] + 13, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    own = props(f'quack_prop_q{taken}', spot(10, 32)), props('quack_prop', spot(16, 32))
    check('after renaming, each map shows its own model', own == (1, 1), own)
    # a ray from above has to meet each prop: its collision followed it to the new name
    def solid(model, at):
        return qx(f"(function() local ray = StartExpensiveSynchronousShapeTestLosProbe({at[0]}, {at[1]}, {SITE[2] + 4}, {at[0]}, {at[1]}, {SITE[2] - 3}, 16, PlayerPedId(), 7) "
                  f"local _, hit, _, _, entity = GetShapeTestResult(ray) return hit == 1 and GetEntityModel(entity) == joaat('{model}') end)()")[0]
    felt = solid(f'quack_prop_q{taken}', spot(10, 32)), solid('quack_prop', spot(16, 32))
    check('both props are solid after the rename', felt == (True, True), felt)
    face_at((SITE[0] + 13, SITE[1] + 32, SITE[2] + 0.5))  # between the two props
    time.sleep(2)  # the picture is the proof they are drawn: the game calls these two invisible while showing them
    game_shot('game-8-renamed-model')

    goto(SITE[0] + 115, SITE[1] + 10, SITE[2] + 1)
    cones = lambda: (qx("(function() local n = 0 for _, o in ipairs(GetGamePool('CObject')) do "
                        "if GetEntityModel(o) == joaat('prop_roadcone02a') then n = n + 1 end end return n end)()") or [0])[0]
    wait_for(lambda: cones() >= 500, 60, 2)
    got = cones()
    check('the large merged ymap loads with every prop from both files', got == 500, got)
    look_north()
    game_shot('game-6-large-merge')

    goto(SITE[0] + 43, SITE[1] + 26, SITE[2] + 1)
    time.sleep(3)
    time.sleep(3)  # the game only creates these objects near the player
    twins = props('quack_twin', spot(28, 32)), props('quack_only', spot(34, 32))
    check("with its definition gone, map_b's object still spawns from map_a's, and its own one does too", twins == (1, 1), twins)

    # no native tells what a dictionary draws: the two pictures are the evidence
    face_at((SITE[0] + 43, SITE[1] + 32, SITE[2] + 1.0))
    game_shot('game-9-dictionary-after')
    fragment_shot('game-9-fragment-after')
    break_shot('game-9-break-after')
    skeleton_shot('game-9-skeleton-after')
    check('the fragment merged onto another skeleton loads and is solid', solid('quack_skel', spot(74, 32)))
    # the merged fragment has to behave, not only load: it is hit by a ray and thrown
    at = spot(66, 32)
    check('the merged fragment is solid where its first copy stood', solid('quack_break', at))
    merged = shove()
    check('forced, broken and thrown, the merged fragment reacts as the unmerged one did, and the game goes on',
          None not in alone + merged and any(x[0] or x[1] for x in alone) and all(abs(x[0] - y[0]) < 1 and abs(x[1] - y[1]) < 0.5 for x, y in zip(alone, merged)),
          (alone, merged))
    game_shot('game-9-break-pushed')
    frags = props(f'quack_frag_q{frag_taken}', spot(54, 32)), props('quack_frag', spot(58, 32))
    check('after renaming the fragment, each map shows its own', frags == (1, 1), frags)

    lights_shot('game-9-lights-after')
    occluder_shot('game-9-occluder-after')
    occluder_shot('game-9-mesh-after', -150)
    # to be looked at: two barrels side by side, and the post box with the lamp beside or inside it, lit at night
    for name, x, model in (('layout', 80, 'quack_layout'), ('lamp', 86, 'quack_lamp')):
        prop_shot(x, f'game-9-{name}-after')
        check(f'{model}: the merged model loads, and its other copy is gone', props(model, spot(x, 32)) == 1
              and not list((RES / 'map_a' / 'stream').glob(f'{model}.y*')))
    night_shot(86, 'game-9-lamp-night-after')
    check('the game keeps running with the merged light files loaded', qx('1 + 1') is not None)
    for what in DRAWN:
        before, after = drawn(f'game-9-{what}-before', what), drawn(f'game-9-{what}-after', what)
        # the mesh is judged on the three post boxes alone, about 200 pixels, so that the sky past the wall does not count
        hidden, rise = (50, 150) if what == 'mesh' else (200, 500)
        check(f'{what}: drawn only after the fix', None not in (before, after) and before < hidden and after > before + rise, (before, after))


def script_errors(since):
    bad = [l for l in log_text(since_log).splitlines() if 'SCRIPT ERROR' in l or re.search(r'script:Quack.*(Error|error)', l)]
    check('no script errors on the server', not bad, bad[:3])
    logs = Path(os.environ['LOCALAPPDATA']) / 'FiveM' / 'FiveM.app' / 'logs'
    fresh = [p for p in logs.glob('*.log') if p.stat().st_mtime > since] if logs.exists() else []
    bad = [l.strip() for p in fresh for l in p.read_text('utf-8', 'replace').splitlines()
           if 'SCRIPT ERROR' in l and ('Quack' in l or 'qct' in l)]
    check('no script errors on the client', fresh and not bad, bad[:3] if fresh else 'no client log found')


def server_only():
    """--server: build the test maps, start the server and read its log. No game, screen or mouse."""
    global since_log
    since_log = 0
    if client_title():
        sys.exit('FiveM is open: this check would close it, so it does not run')
    try:
        prepare(False)
        if start_server():
            time.sleep(3)
            bad = [l for l in log_text().splitlines() if re.search(r'SCRIPT ERROR|[Ee]rror|Couldn|[Ww]arning', l)]
            check('the server log is clean', not bad, bad[:5])
    finally:
        stop_server()
    sys.exit(0 if all(ok for _, ok, _ in results) else 1)


def main():
    sys.stdout.reconfigure(encoding='utf-8')  # finding titles hold characters the console's code page lacks
    if '--server' in sys.argv:
        server_only()
    since = time.time()
    global since_log
    since_log = 0
    args = [a for a in sys.argv[1:] if a != '--close']
    SHOTS.mkdir(exist_ok=True)
    (SHOTS / 'crash.txt').unlink(missing_ok=True)
    for old in SHOTS.glob('*.png'):
        old.unlink()
    if not (TS / 'server' / 'FXServer.exe').exists():
        sys.exit('no test server: run dev\\ingame\\setup.ps1 first')
    try:
        reuse = reusable()
        if reuse:
            print('the game is still open: restarting the resources only', flush=True)
            since_log = LOG.stat().st_size
        prepare(reuse)
        loaded = TS / 'loaded.json'
        if reuse and (not loaded.exists() or json.loads(loaded.read_text()) != map_files()):
            print('the game holds other maps: starting everything again', flush=True)
            reuse, since_log = False, 0
            prepare(False)
        loaded.write_text(json.dumps(map_files()))
        baseline.update(map_state())
        if reuse and not took(since_log):
            print('the restart left the old script running: starting everything again', flush=True)
            reuse, since_log = False, 0
            prepare(False)
        if reuse or (start_server() and join()):
            nui = Nui()
            PANEL[:] = [nui]
            experimental = 'Config.Experimental' in (RES / 'Quack-ConflictTool' / 'config.lua').read_text('utf-8')
            suites = {'menu': scenarios, 'markers': markers, **({'keys': keys, 'editor': editor, 'mouse': mouse, 'maplist': maplist, 'findings': findings, 'collision': collision, 'occluder': occluder, 'heights': heights, 'rewrites': rewrites} if experimental else {})}
            # only by name: the new interior check alone, which `rewrites` also runs
            if 'interior' in args:
                suites['interior'] = move_real_interior
            chosen = args or list(suites)
            if 'menu' not in chosen:  # the menu suite scans; the others need a scan to work from
                check('the menu opens', open_menu(nui))
                nui.js("document.getElementById('scan').click()")
                nui.idle(120)
                nui.js("document.getElementById('close').click()")
            for name, suite in suites.items():
                if name in chosen:
                    guarded(name, lambda: suite(nui))
            verify()
        script_errors(since)
    except Exception as e:  # a broken step still ends in a report
        with open(SHOTS / 'crash.txt', 'a', encoding='utf-8') as out:
            out.write(traceback.format_exc())
        traceback.print_exc(file=sys.stdout)
        check('the run finished', False, f'{type(e).__name__}: {e}')
    finally:
        passed = sum(ok for _, ok, _ in results)
        rows = ''.join('| {} | {} | {} |\n'.format('pass' if ok else '**FAIL**', n, d.replace('|', '/')[:200]) for n, ok, d in results)
        (SHOTS / 'report.md').write_text(f'# In-game run, {time.strftime("%Y-%m-%d %H:%M")}: {passed}/{len(results)} passed\n\n'
                                         f'| Result | Check | Detail |\n|---|---|---|\n{rows}', encoding='utf-8')
        print(f'{passed}/{len(results)} passed, pictures and report in {SHOTS}')
        win('back')
        # left running for the next run, which then skips the game's start; --close shuts both down
        if '--close' in sys.argv:
            if 'Quack local test' in client_title():
                close_client()
            stop_server()
    sys.exit(0 if passed == len(results) else 1)


if __name__ == '__main__':
    main()
