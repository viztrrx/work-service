"""A look at a real Mac (GitHub's), for what the made-up one can't tell. Nothing private is there."""
import importlib.util, json, os, plistlib, subprocess, sys, tempfile, time  # noqa: E401
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('agent', os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../agent/saints-agent.py'))
A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
S = A.Seen


def part(name):
    def deco(f):
        print('\n=====', name, flush=True)
        try:
            f()
        except Exception as e:  # noqa: BLE001
            import traceback; traceback.print_exc(limit=4)
            print('!!', type(e).__name__, e)
        sys.stdout.flush()
    return deco


def run(*a, **k):
    r = subprocess.run(a, capture_output=True, text=True, errors='replace', timeout=k.pop('timeout', 60), **k)
    return (r.stdout + (' | ' + r.stderr if r.stderr else '')).strip() + ('' if r.returncode == 0 else ' (exit %d)' % r.returncode)


def pid(name):
    r = subprocess.run(['pgrep', '-x', '-U', str(os.getuid()), name], capture_output=True, text=True).stdout.split()
    return int(r[0]) if r else 0


def tree(el, deep=30, most=260):
    n = 0
    def go(e, d):
        nonlocal n
        if n >= most or d > deep:
            return
        n += 1
        bits = [e.get('AXRole') or '?', e.get('AXSubrole') or '', '#' + str(e.get('AXIdentifier') or '')[:60], repr(e.label())[:90]]
        acts = [a.split('\n')[0] for a in e.actions() if a not in ('AXShowMenu', 'AXScrollToVisible', 'AXShowDefaultUI', 'AXShowAlternateUI')]
        print('  ' * d + ' '.join(x for x in bits if x and x != '#'), acts or '')
        for k in e.kids():
            go(k, d + 1)
    go(el, 0)


@part('system')
def _():
    print(sys.version, run('sw_vers'), 'allowed:', S.allowed())


@part('front')
def _():
    f = S.front(); print(f and (f.label(), f.pid()))


@part('Messages: menus')
def _():
    print(run('open', '-g', '-a', 'Messages')); time.sleep(8)
    p = pid('Messages'); app = S.app(p); print('pid', p, 'windows', len(app.get('AXWindows') or []))
    bar = app.get('AXMenuBar')
    for item in bar.kids():
        rows = [(m.label(), m.get('AXEnabled'), m.get('AXMenuItemMarkChar'), m.get('AXIdentifier')) for menu in item.kids() for m in menu.kids()]
        print(item.label(), rows if item.label() in ('Conversation', 'Edit', 'View', 'File') else len(rows))
    for w in app.get('AXWindows') or []:
        tree(w, most=60)


@part('Find My')
def _():
    print(run('open', '-g', '-a', 'FindMy')); time.sleep(10)
    p = pid('FindMy'); app = S.app(p); print('pid', p, 'windows', len(app.get('AXWindows') or []))
    for w in app.get('AXWindows') or []:
        tree(w, most=160)


@part('Focus files')
def _():
    d = os.path.expanduser('~/Library/DoNotDisturb/DB'); print(run('ls', '-la', d))
    for f in ('ModeConfigurations.json', 'Assertions.json'):
        with open(os.path.join(d, f)) as x:
            print(f, x.read()[:1800])


@part('signing a shortcut')
def _():
    with tempfile.TemporaryDirectory() as t:
        with open(t + '/in.shortcut', 'wb') as f:
            plistlib.dump({'WFWorkflowActions': [{'WFWorkflowActionIdentifier': 'is.workflow.actions.nothing', 'WFWorkflowActionParameters': {}}], 'WFWorkflowClientVersion': '2700.0.0', 'WFWorkflowMinimumClientVersion': 900,
                           'WFWorkflowIcon': {'WFWorkflowIconStartColor': 946986751, 'WFWorkflowIconGlyphNumber': 61440}, 'WFWorkflowTypes': [], 'WFWorkflowImportQuestions': [], 'WFWorkflowInputContentItemClasses': ['WFStringContentItem']}, f, fmt=plistlib.FMT_BINARY)
        for mode in ('people-who-know-me', 'anyone'):
            print(mode, run('shortcuts', 'sign', '--mode', mode, '-i', t + '/in.shortcut', '-o', t + '/%s.shortcut' % mode, timeout=90)); print(run('ls', '-l', t))


@part('maps')
def _():
    with tempfile.TemporaryDirectory() as t:
        with open(t + '/m.m', 'w') as f:
            f.write(A.MAPS_M)
        print(run('cc', '-fobjc-arc', '-O2', '-Wall', '-framework', 'AppKit', '-framework', 'MapKit', '-framework', 'CoreLocation', '-o', t + '/m', t + '/m.m', timeout=120))
        for q in ({'find': ['1 Infinite Loop, Cupertino, CA', 'Cupertino, CA', 'zzzz qqqq 99']}, {'to': t + '/a.jpg', 'lat': 37.3318, 'lon': -122.0312, 'w': 320, 'h': 200, 'span': 3000, 'dark': True, 'pins': [[37.3318, -122.0312], [37.34, -122.02]]}):
            at = time.time(); r = subprocess.run([t + '/m'], input=json.dumps(q), capture_output=True, text=True, timeout=90)
            print(r.returncode, r.stdout[:600], r.stderr[-400:], round(time.time() - at, 1), 's')
        print(run('ls', '-l', t), run('file', t + '/a.jpg'))
        out = os.environ.get('OUT')
        if out and os.path.exists(t + '/a.jpg'):
            os.makedirs(out, exist_ok=True); os.replace(t + '/a.jpg', out + '/map.jpg')


@part('selected conversation, mutes')
def _():
    print(run('defaults', 'read', 'com.apple.MobileSMS')[:600]); print(run('defaults', 'export', 'com.apple.MobileSMS.CKDNDList', '-')[:400])
