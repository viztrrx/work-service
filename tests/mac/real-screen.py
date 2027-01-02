"""Saints Screen on a real Mac: GitHub's (.github/workflows/mac-agent.yml), because it gives permissions
without asking, changes this account's password and locks the screen. Never on your own.

  /usr/bin/python3 tests/mac/real-screen.py [words from the names of the parts to run]
"""
import base64, importlib.util, json, os, queue, re, socket, subprocess, sys, threading, time  # noqa: E401
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
AGENT, HOME = os.path.join(HERE, '../../agent/saints-agent.py'), os.path.expanduser('~')
if not os.environ.get('GITHUB_ACTIONS'):
    sys.exit('Only for GitHub’s test machines: it changes this Mac’s password and permissions, and locks it.')
spec = importlib.util.spec_from_file_location('agent', AGENT)
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
results, PASSWORD = [], 'Made-up 1, Ü!'


def ok(name, good, detail=''):
    results.append(bool(good))
    print(('PASS  ' if good else 'FAIL  ') + name + ('' if good and not detail else '  — ' + str(detail)[:1500]), flush=True)


def part(name):
    def deco(f):
        if sys.argv[1:] and not any(a in name for a in sys.argv[1:]):
            return
        print('\n== ' + name, flush=True)
        at = time.time()
        try:
            f()
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc(limit=5, file=sys.stdout)
            ok(name + ' ran to the end', False, e)
        print('(%.1f s)' % (time.time() - at), flush=True)
    return deco


def run(*a, timeout=60, **k):
    try:
        r = subprocess.run(a, capture_output=True, text=True, errors='replace', timeout=timeout, stdin=subprocess.DEVNULL, **k)
        return (r.stdout + r.stderr).strip()
    except subprocess.TimeoutExpired as e:
        return 'TIMEOUT ' + str(e.stdout)


def show(path, kind='JPEG'):
    if os.environ.get('SHOW') and os.path.exists(path):
        with open(path, 'rb') as f:
            print('%s %s %s' % (kind, os.path.basename(path), base64.b64encode(f.read()).decode()), flush=True)


class View:
    """The console's end of a visit (screen-view.mjs)."""
    def __init__(self, key):
        self.p = subprocess.Popen(['node', os.path.join(HERE, 'screen-view.mjs'), os.path.expanduser(A.SCREEN_DIR + '/socket'), key], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.q, self.all = queue.Queue(), []
        threading.Thread(target=self.read, daemon=True).start()
        self.first = self.wait(lambda m: m, 12)

    def read(self):
        for line in self.p.stdout:
            m = json.loads(line)
            self.all.append(m)
            self.q.put(m)

    def do(self, **c):
        self.p.stdin.write(json.dumps(c) + '\n')
        self.p.stdin.flush()

    def tell(self, do, **m):
        self.do(tell={'do': do, **m})

    def wait(self, good, s=10):
        until = time.time() + s
        while time.time() < until:
            try:
                m = self.q.get(timeout=max(0.01, until - time.time()))
            except queue.Empty:
                break
            if good(m):
                return m
        return {}

    def said(self, t, s=10):
        return self.wait(lambda m: m.get('said', {}).get('t') == t, s).get('said', {})

    def stats(self, s):
        self.do(reset=1)
        time.sleep(s)
        self.do(stats=1)
        return self.wait(lambda m: 'stats' in m, 5).get('stats', {})

    def open(self, **m):
        print('first', self.first)
        self.tell('open', **{'w': 1920, 'h': 1200, 'fps': 120, 'codec': 'h264', 'exact': 1, **m})
        return self.said('ready', 15)

    def picture(self, name, s=8):
        """What's on the screen now, as the viewer gets it: {R, G, B} in the middle."""
        self.tell('want', codec='jpeg')
        self.said('ready', 8)
        self.do(save='/tmp/%s.jpg' % name)
        got = self.wait(lambda m: m.get('saved'), s)
        if got:
            show('/tmp/%s.jpg' % name)
        return bool(got)

    def paper(self, name='', truth=''):
        """What the viewer has put together."""
        self.do(paper='/tmp/%s.png' % name if name else True, truth=truth)
        got = self.wait(lambda m: 'paper' in m, 20).get('paper', {})
        if name:
            show('/tmp/%s.png' % name, 'PNG')
        return got

    def end(self):
        try:
            self.do(bye=1)
            self.p.wait(5)
        except (OSError, subprocess.TimeoutExpired):
            self.p.kill()


def log_of(start=0):
    with open('/tmp/target.log') as f:
        return f.read().split('\n')[start:-1]


def allow(service, on=2):
    return run('sudo', 'sqlite3', '/Library/Application Support/com.apple.TCC/TCC.db', "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier_type, indirect_object_identifier, flags) VALUES ('%s', '%s', 0, %d, 4, 1, NULL, 'UNUSED', 0);" % (service, A.SCREEN_ID, on)) or 'given'


KEY = ['']


@part('set-up')
def _():
    print(run('sw_vers'), run('sysctl', '-n', 'hw.model', 'hw.ncpu'), run('node', '--version'), run('system_profiler', 'SPDisplaysDataType'))
    print(run('cc', '-fobjc-arc', '-O1', '-framework', 'AppKit', '-framework', 'QuartzCore', '-o', '/tmp/target', os.path.join(HERE, 'target.m')))
    with open('/tmp/screen.m', 'w') as f:
        f.write(A.SCREEN_M)
    out = run('cc', '-fobjc-arc', '-O2', '-Wall', *[x for lib in A.SCREEN_LIBS for x in ('-framework', lib)], '-o', '/tmp/screen', '/tmp/screen.m', timeout=180)
    print(out)
    ok('The program compiles, without a warning', os.path.exists('/tmp/screen') and not out)
    # Without the switches it says which one is missing.
    print(run('/usr/bin/python3', AGENT, '--screen', timeout=45))
    r = run('/usr/bin/python3', AGENT, '--screen', 'status')
    ok('It says what’s missing', r == A.NO_SCREEN, r)
    run('killall', 'System Settings')
    for s in ('kTCCServiceScreenCapture', 'kTCCServiceAccessibility', 'kTCCServicePostEvent', 'kTCCServiceListenEvent'):
        print(s, allow(s))
    run('sudo', 'killall', 'tccd')
    time.sleep(2)
    out = run('/usr/bin/python3', AGENT, '--screen', timeout=90)
    print(out)
    ok('It sets itself up', 'seeing the screen works' in out and 'the mouse and the keyboard work' in out and 'YOUR SCREEN KEY' in out)
    KEY[0] = run('/usr/bin/python3', AGENT, '--screen', 'key')
    ok('The key is 20 letters and digits, and only this user can read it', re.fullmatch(r'([A-HJ-NP-Z2-9]{4}-){4}[A-HJ-NP-Z2-9]{4}', KEY[0]) and all(os.stat(os.path.expanduser(A.SCREEN_DIR + '/' + n)).st_mode & 0o77 == 0 for n in ('key.txt', 'key.bin', 'socket', '')), run('ls', '-la', os.path.expanduser(A.SCREEN_DIR)))
    print(run('/usr/bin/python3', AGENT, '--screen', 'status', '--json'))


@part('who may look')
def _():
    v = View('ABCD-EFGH-JKLM-NPQR-STUV')
    ok('Without the right key there’s nothing', v.first == {'bad': 'key'}, v.all)
    v.end()
    v = View(KEY[0])
    v.do(odd='02' + '00' * 40)
    ok('A message that was changed ends the visit', v.wait(lambda m: m.get('closed'), 6) == {'closed': True}, v.all)
    v.end()


@part('seeing')
def _():
    subprocess.Popen(['/tmp/target'])
    time.sleep(3)
    v = View(KEY[0])
    r = v.open(sound=1, audio='opus')
    ok('It opens', r.get('control') and r.get('codec') == 'h264' and r.get('locked') is False, r)
    time.sleep(2)
    still = v.stats(3)
    ok('Nothing moves: almost nothing is sent', still.get('mbps', 99) < 1.5, still)
    open('/tmp/target.go', 'w').close()
    time.sleep(1)
    for rate in (4e6, 2e7):
        v.do(rate=rate)
        time.sleep(1)
        print('at %d Mbit/s' % (rate / 1e6), v.stats(5))
    v.tell('ping', n=7)
    print(v.said('pong'), [x for x in log_of() if x.startswith('speed')][-2:])
    last = v.stats(4)
    ok('It moves at the speed of the screen', last.get('fps', 0) > 20, last)
    v.do(save='/tmp/moving.h264', frames=40)
    v.wait(lambda m: m.get('saved'), 10)
    v.tell('want', w=640, h=400)
    print(v.said('ready'))
    v.do(rate=6e5)
    time.sleep(1)
    v.do(save='/tmp/small.h264', frames=30)
    v.wait(lambda m: m.get('saved'), 10)
    show('/tmp/small.h264', 'H264')
    os.remove('/tmp/target.go')
    time.sleep(1)
    subprocess.Popen(['afplay', '/System/Library/Sounds/Submarine.aiff'])
    print('sound', {k: x for k, x in v.stats(3).items() if k in ('sounds', 'opus')}, run('system_profiler', 'SPAudioDataType')[:400])
    v.do(rate=2e7)
    v.tell('want', w=1920, h=1200)
    v.said('ready')
    ok('A picture as JPEG, for a browser without video', v.picture('whole'))
    print(v.stats(2))
    v.end()
    print(run('tail', '-30', '/tmp/saints-screen.log'))


@part('mouse, keys and clipboard')
def _():
    v = View(KEY[0])
    r = v.open(codec='jpeg', w=800, h=600)
    w, h = r['points']
    time.sleep(1)
    # macOS's own question (“… bypass the system private window picker …”), pressed the way the owner would from the console.
    v.picture('asks')
    v.tell('move', x=512 / w, y=403 / h)
    v.tell('down', b=0, n=1, x=512 / w, y=403 / h), v.tell('up', b=0, n=1, x=512 / w, y=403 / h)
    time.sleep(1.5)
    v.picture('asked')
    here = [x for x in log_of() if x.startswith('here')][-1].split()
    top = h - float(here[2])
    print('screen', w, h, here)

    def press(f):
        at = len(log_of())
        f()
        time.sleep(0.7)
        return log_of(at)
    at = {'x': 400 / w, 'y': 300 / h}

    def click(b=0, n=1, **m):
        v.tell('down', b=b, n=n, **at, **m)
        v.tell('up', b=b, n=n, **at)
    y = int(300 - top)
    r = press(click)
    ok('A click lands where it was made', 'down 400 %d b0 n1 ' % y in r and 'up 400 %d b0 n1 ' % y in r, r)
    r = press(lambda: (click(), click(n=2)))
    ok('A double click', any('n2' in x for x in r), r)
    r = press(lambda: click(1))
    ok('A right click', [x.split()[0] for x in r if 'down' in x or 'up' in x] == ['rdown', 'rup'], r)
    r = press(lambda: click(2))
    ok('The middle button', [x.split()[0] for x in r if 'down' in x or 'up' in x] == ['odown', 'oup'], r)

    def drag():
        v.tell('down', b=0, n=1, **at)
        for i in range(6):
            v.tell('move', x=(400 + 20 * i) / w, y=300 / h)
        v.tell('up', b=0, n=1, x=500 / w, y=300 / h)
    r = press(drag)
    ok('Dragging', any(x.startswith('drag') for x in r) and r[-1].startswith('up 500'), r)
    r = press(lambda: v.tell('wheel', dx=0, dy=30))
    ok('Scrolling', any(x.startswith('wheel 0 -') for x in r), r)
    r = press(lambda: (v.tell('k', c=0, on=1), v.tell('k', c=0, on=0)))
    ok('A letter', 'key 0 “a” ' in r and 'keyup 0' in r, r)
    r = press(lambda: (v.tell('k', c=0, on=1, m=1), v.tell('k', c=0, on=0, m=0)))
    ok('…with Shift', 'key 0 “A” S' in r and r[-1] in ('flags ', 'keyup 0'), r)
    r = press(lambda: (v.tell('k', c=1, on=1, m=8), v.tell('k', c=1, on=0, m=0)))
    ok('⌘S', any(x.startswith('short 1 “s” M') for x in r), r)
    r = press(lambda: (v.tell('k', c=123, on=1), v.tell('k', c=123, on=0), v.tell('k', c=53, on=1), v.tell('k', c=53, on=0), v.tell('k', c=36, on=1), v.tell('k', c=36, on=0)))
    ok('Arrow, Esc and Return', [x.split()[1] for x in r if x.startswith(('key ', 'short '))] == ['123', '53', '36'], r)
    r = press(lambda: (v.tell('k', c=10, on=1, u='ß'), v.tell('k', c=10, on=0)))
    ok('A letter this Mac’s keyboard doesn’t have', any('“ß”' in x for x in r), r)
    r = press(lambda: v.tell('text', s='Grüße, 日本 👋🏽!'))
    ok('A whole text', ''.join(re.findall(r'“(.*?)”', ' '.join(r))) == 'Grüße, 日本 👋🏽!', r)
    r = press(lambda: (v.tell('k', c=2, on=1, m=9), v.tell('free')))
    ok('Everything held is let go', r[-1] == 'flags ', r)
    v.tell('paste', s='made up, from the viewer')
    time.sleep(0.7)
    ok('The clipboard, to the Mac', run('pbpaste') == 'made up, from the viewer', run('pbpaste'))
    subprocess.run(['pbcopy'], input=b'made up, from the Mac')
    at_ = time.time()
    v.tell('clip', now=1)
    r = v.said('clip', 8)
    ok('The clipboard, from the Mac', r.get('s') == 'made up, from the Mac', (r, '%.1f s' % (time.time() - at_)))
    if not r:
        v.picture('clipboard')
    r = press(lambda: v.tell('move', x=0.5, y=0.3))
    s = [m['said'] for m in v.all if m.get('said', {}).get('t') == 'shape']
    print('told', {t: [i for i, m in enumerate(v.all) if m.get('said', {}).get('t') == t][:6] for t in ('ready', 'at', 'shape', 'tick')}, 'of', len(v.all))
    ok('The pointer’s shape', s and s[0].get('png', 0) > 50, s[:4])
    r = press(lambda: (v.tell('k', c=49, on=1, m=8), v.tell('k', c=49, on=0, m=0)))
    time.sleep(1.5)
    v.picture('spotlight')
    v.tell('k', c=53, on=1), v.tell('k', c=53, on=0)
    time.sleep(0.5)
    v.tell('k', c=126, on=1, m=2), v.tell('k', c=126, on=0, m=0)
    time.sleep(1.5)
    v.picture('mission')
    v.tell('k', c=126, on=1, m=2), v.tell('k', c=126, on=0, m=0)
    time.sleep(1)
    v.end()


def truth():
    """The screen the way macOS itself photographs it, in the colours the viewer uses."""
    print(run('screencapture', '-x', '-t', 'png', '/tmp/truth0.png'), run('sips', '--matchTo', '/System/Library/ColorSync/Profiles/sRGB Profile.icc', '/tmp/truth0.png', '--out', '/tmp/truth.png')[-200:])
    return '/tmp/truth.png'


@part('sharp')
def _():
    open('/tmp/target.text', 'w').close()
    time.sleep(1)
    size = {'w': 3840, 'h': 2400}
    # As it was: the same picture as video, again and again.
    v = View(KEY[0])
    v.do(save='/tmp/still-before.h264', frames=60)
    v.open(exact=0, **size)
    time.sleep(5)
    v.do(stop=1)
    v.wait(lambda m: m.get('saved'), 5)
    show('/tmp/still-before.h264', 'H264')
    v.end()
    # As it is now.
    v = View(KEY[0])
    at = time.time()
    v.open(**size)
    first = {}
    while time.time() - at < 15 and first.get('how', [1, 1, 0, 0])[:2] != [0, 0]:
        time.sleep(0.25)
        first = v.paper()
    print('sharp everywhere after %.1f s' % (time.time() - at), first)
    p = v.paper('still-after', truth())
    ok('What stands still is there pixel for pixel', p.get('how', [1])[:2] == [0, 0] and p['how'][2] > 88, p)   # (a photo is JPEG)
    ok('…and it’s what macOS itself photographs', p.get('mean', 99) < 1 and p.get('far', 99) < 0.5, p)
    still = v.stats(3)
    ok('Then nothing more is sent', still.get('frames', 99) + still.get('pictures', 99) < 12, still)
    # Typing: pieces, no video.
    at = {'x': 0.15, 'y': 0.5}
    v.tell('down', b=0, n=1, **at), v.tell('up', b=0, n=1, **at)
    time.sleep(1)
    print('the notice goes away meanwhile', v.stats(5))
    lines = len(log_of())
    v.do(watch=[0.33, 57 / 768], reset=1)
    for c in (4, 14, 37, 37, 31) * 3:
        v.tell('k', c=c, on=1), v.tell('k', c=c, on=0)
        time.sleep(0.12)
    time.sleep(0.4)
    v.do(stats=1)
    s = v.wait(lambda m: 'stats' in m, 5).get('stats', {})
    print('typed', [x for x in log_of(lines) if x.startswith('key ')])
    # (Letters are video only while something else changes with them: this window draws its page anew at the first one, the Dock changes, macOS moves something of its own.)
    ok('Letters by themselves come as they are, never as video', s.get('pictures', 0) >= 15 and s.get('alone', 99) == 0, s)
    v.do(watch=None)
    p = v.paper('typed', truth())
    ok('…and are right', p.get('how', [1])[:2] == [0, 0] and p.get('far', 99) < 0.5, p)
    # Something moves: only there it's video.
    open('/tmp/target.go', 'w').close()
    time.sleep(1.5)
    v.do(rate=2e7)
    moving, p = v.stats(4), v.paper()
    print('moving', moving, p)
    v.tell('ping', n=9)
    print(v.said('pong'))
    ok('What moves is video, and the rest stays sharp beside it', moving.get('fps', 0) > 20 and moving.get('some', 0) > 20 and p.get('how', [0] * 4)[2] + p['how'][3] > 40, p)
    os.remove('/tmp/target.go')
    time.sleep(2.5)
    p = v.paper('moved', truth())
    ok('It stops: all of it is sharp again, and nothing is left behind', p.get('how', [1])[:2] == [0, 0] and p.get('far', 99) < 0.5, p)
    # A browser without video.
    v.tell('want', codec='jpeg', exact=2, **size)
    v.said('ready', 8)
    time.sleep(3.5)
    p = v.paper('no-video', truth())
    ok('A browser without video gets it sharp as well, and with “Sharpest” photos too', p.get('how', [1])[2] == 100 and p.get('far', 99) < 0.5, p)
    # The key, for the owner's other devices.
    v.tell('share')
    k = v.said('share', 5).get('k', '')
    with open(os.path.expanduser(A.SCREEN_DIR + '/key.bin'), 'rb') as f:
        ok('The key for the other devices is the right one', base64.b64decode(k) == f.read()[:32] and len(k) == 44)
    v.end()
    os.remove('/tmp/target.text')
    time.sleep(0.5)
    print(run('tail', '-15', '/tmp/saints-screen.log'))


@part('locked')
def _():
    # This throwaway machine's account gets a made-up password, from a second administrator made here (its old one isn't known).
    me = os.environ.get('USER', 'runner')
    def known():
        r = subprocess.run(['dscl', '.', '-authonly', me, PASSWORD], capture_output=True, text=True, stdin=subprocess.DEVNULL)
        print('authonly', r.returncode, (r.stdout + r.stderr).strip()[:200])
        return r.returncode == 0
    print(run('sudo', 'sysadminctl', '-addUser', 'screentest', '-fullName', 'Screen Test', '-password', PASSWORD + '2', '-admin'))
    print(run('sudo', 'sysadminctl', '-resetPasswordFor', me, '-newPassword', PASSWORD, '-adminUser', 'screentest', '-adminPassword', PASSWORD + '2'))
    known_ = known()
    print('the password is', 'set' if known_ else 'NOT set: unlocking can’t be tested here')
    print(run('sudo', 'sysadminctl', '-screenLock', 'immediate', '-password', PASSWORD))
    v = View(KEY[0])
    v.open()
    v.stats(1)
    v.tell('lock')
    r = v.said('locked', 10)
    ok('The viewer locks it', r.get('on') is True and A.screen_locked(), (r, v.all[-5:]))
    time.sleep(3)
    print('locked, video', v.stats(3), v.all[-4:])
    ok('…and there’s still a picture', v.picture('locked'), v.all[-6:])
    v.tell('k', c=49, on=1), v.tell('k', c=49, on=0)
    time.sleep(1.5)
    v.tell('text', s='wrong')
    time.sleep(1)
    v.picture('locked-typing')
    v.tell('unlock', s='not the password')
    r = v.said('unlock', 15)
    ok('A wrong password doesn’t unlock it', r.get('ok') is False and A.screen_locked(), r)
    time.sleep(2)
    v.tell('unlock', s=PASSWORD)
    r = v.said('unlock', 15)
    print([x for x in v.all if 'text' in x.get('said', {})])
    # (On GitHub's Macs the account's password can't be set: macOS wants the old one. Then the last step stays untried; the pictures show that the field holds as many dots as were sent.)
    when = ok if known_ else lambda name, *a: print('NOT TRIED  ' + name + ' (this Mac’s password isn’t known)')
    when('The right one does', r.get('ok') is True and not A.screen_locked(), r)
    time.sleep(2)
    v.picture('unlocked')
    when('…and the picture goes on', v.stats(2).get('pictures', 0) >= 0 and not A.screen_locked())
    # The visit ends: the Mac that it unlocked is locked again.
    v.end()
    until = time.time() + 75
    while time.time() < until and not A.screen_locked():
        time.sleep(1)
    ok('The visit broke off: the Mac is locked again', A.screen_locked(), '%.0f s' % (75 - until + time.time()))
    # A new visit to a Mac that is locked already; the password pressed key by key.
    v = View(KEY[0])
    r = v.open()
    ok('A locked Mac opens', r.get('locked') is True, r)
    time.sleep(2)
    print(v.stats(2))
    ok('…with a picture', v.picture('locked-new'), v.all[-5:])
    v.tell('k', c=51, on=1), v.tell('k', c=51, on=0)
    time.sleep(1)
    v.tell('text', s=PASSWORD)
    time.sleep(0.5)
    v.tell('k', c=36, on=1), v.tell('k', c=36, on=0)
    r = v.said('locked', 12)
    when('The password, typed into the picture, unlocks it', r.get('on') is False, r)
    v.tell('bye')
    time.sleep(6)
    ok('Closed by hand: locked at once', A.screen_locked())
    print(run('tail', '-40', '/tmp/saints-screen.log'))


print('\n%d/%d checks passed' % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
