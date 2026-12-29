"""A look at a real Mac (GitHub's), for what the made-up one can't tell. Nothing private is there."""
import base64, importlib.util, json, os, plistlib, shutil, sqlite3, subprocess, sys, time  # noqa: E401
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
AGENT = os.path.join(HERE, '../../agent/saints-agent.py')


def load(name, p):
    spec = importlib.util.spec_from_file_location(name, p); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


A, M = load('agent', AGENT), load('mac_messages', os.path.join(HERE, '../fixtures/mac-messages.py'))
S, HOME = A.Seen, os.path.expanduser('~')


def part(name):
    def deco(f):
        print('\n=====', name, flush=True)
        at = time.time()
        try:
            f()
        except Exception as e:  # noqa: BLE001
            import traceback; traceback.print_exc(limit=4, file=sys.stdout)
            print('!!', type(e).__name__, e, getattr(e, 'more', ''))
        print('(%.1f s)' % (time.time() - at), flush=True)
    return deco


def run(*a, **k):
    r = subprocess.run(a, capture_output=True, text=True, errors='replace', timeout=k.pop('timeout', 60), **k)
    return (r.stdout + (' | ' + r.stderr if r.stderr else '')).strip() + ('' if r.returncode == 0 else ' (exit %d)' % r.returncode)


def tree(el, most=120):
    n = 0
    def go(e, d):
        nonlocal n
        if n >= most:
            return
        n += 1
        bits = [e.get('AXRole') or '?', e.get('AXSubrole') or '', '#' + str(e.get('AXIdentifier') or '')[:60], repr(e.label())[:90]]
        print('  ' * d + ' '.join(x for x in bits if x and x != '#'), [a.split('\n')[0] for a in e.actions() if a not in ('AXShowMenu', 'AXScrollToVisible')] or '')
        for k in e.kids():
            go(k, d + 1)
    go(el, 0)


@part('system')
def _():
    print(run('sw_vers'), 'allowed:', S.allowed(), 'locked:', A.screen_locked(), 'hands off:', A.hands_off(), 'front:', A.front_pid(), run('lsappinfo', 'front'), run('csrutil', 'status'))


@part('taking an app to the front and back')
def _():
    run('open', '-a', 'TextEdit'); time.sleep(4); was = A.front_pid(); print('front', was, A.app_pid('TextEdit'))
    f = A.FindMy(); f.start(); print('Find My', f.app.pid(), 'front now', A.front_pid())
    print(f.app.set('AXFrontmost')); time.sleep(1); print('front', A.front_pid()); A.give_back(was, f.app.pid()); time.sleep(1); print('front', A.front_pid())


@part('Find My, signed out')
def _():
    print(A.FindMy().people())


@part('the set-up, with the switches turned on for it')
def _():
    folder = os.path.join(HOME, 'Library/Messages'); print(run('ls', '-la', folder))
    if os.path.exists(folder + '/chat.db'):
        shutil.move(folder, folder + '.was')
    M.make(HOME)
    for db, services in (('/Library/Application Support/com.apple.TCC/TCC.db', ('kTCCServiceAccessibility', 'kTCCServiceSystemPolicyAllFiles')), (HOME + '/Library/Application Support/com.apple.TCC/TCC.db', ('kTCCServiceAppleEvents',))):
        for s in services:
            extra = ", 'com.apple.MobileSMS', 0" if s == 'kTCCServiceAppleEvents' else ", 'UNUSED', NULL"
            sql = "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, indirect_object_identifier_type, flags) VALUES ('%s', '%s', 0, 2, 4, 1%s, 0);" % (s, A.TEXTS_ID, extra)
            print(s, run('sudo', 'sqlite3', db, sql) or 'ok')
    print(run('sudo', 'killall', 'tccd'))
    print(run('/usr/bin/python3', AGENT, '--messages', timeout=240))
    d = os.path.expanduser(A.TEXTS_DIR); print(run('ls', '-la', d)); print(run('cat', '/tmp/saints-messages.log'))


@part('asked through the helper')
def _():
    ask = lambda q: A.texts_ask(q, 80)
    chats = ask({'do': 'chats'})['chats']; print([(c['name'], c['muted']) for c in chats])
    for q in ({'do': 'access'}, {'do': 'people'}, {'do': 'focus'}, {'do': 'mute', 'chat': chats[0]['id'], 'on': True}):
        at = time.time()
        try:
            r = ask(q)
        except A.TextsError as e:
            r = (str(e), e.more)
        print(q, '→', json.dumps(r, ensure_ascii=False)[:1500], '%.1f s' % (time.time() - at), flush=True)


@part('maps')
def _():
    t = A.Texts(); t.whose = lambda p: None
    t.friends = {'at': time.time(), 'people': [{'id': 'a', 'name': 'Ada', 'place': 'Cupertino, CA', 'address': '1 Infinite Loop, Cupertino, CA 95014, United States'}, {'id': 'b', 'name': 'Bo', 'place': 'Boston, MA'}, {'id': 'c', 'name': 'Cy', 'place': 'Home'}]}
    for who, w, h, dark in ((['a'], 480, 210, True), ([], 640, 480, False)):
        r = t.map(who, w, h, dark); d = r.pop('data'); print(r, len(d)); print('JPEG', d)


@part('Focus: a shortcut like ours, put there by hand')
def _():
    print(json.dumps(A.focus_read())[:600])
    print(run('open', '-g', '-b', 'com.apple.shortcuts')); time.sleep(8)
    app = S.app(A.app_pid('Shortcuts'))
    for top in app.get('AXMenuBar').kids():
        if top.label() == 'File':
            rows = [m for menu in top.kids() for m in menu.kids()]; print([(m.label(), m.get('AXIdentifier'), m.get('AXEnabled')) for m in rows])
            app.set('AXFrontmost'); time.sleep(1); print('new', rows[0].do())
    time.sleep(5)
    for w in app.get('AXWindows') or []:
        print(w.label())
    db = HOME + '/Library/Shortcuts/Shortcuts.sqlite'; print(run('ls', '-la', HOME + '/Library/Shortcuts')); print(run('shortcuts', 'list'))
    con = sqlite3.connect(db, timeout=10)
    for t in ('ZSHORTCUT', 'ZSHORTCUTACTIONS'):
        print(t, [r[1] for r in con.execute('PRAGMA table_info(%s)' % t)], con.execute('SELECT COUNT(*) FROM ' + t).fetchone())
    rows = con.execute('SELECT s.Z_PK, s.ZNAME, a.Z_PK, length(a.ZDATA) FROM ZSHORTCUT s LEFT JOIN ZSHORTCUTACTIONS a ON a.ZSHORTCUT = s.Z_PK').fetchall(); print(rows)
    con.close()
    if not rows:
        return
    run('killall', 'Shortcuts'); time.sleep(1); print(run('killall', 'siriactionsd', 'BackgroundShortcutRunner')); time.sleep(1)
    w = A.focus_shortcut(); con = sqlite3.connect(db, timeout=10)
    s, _, a, _ = rows[-1]
    cols = {r[1] for r in con.execute('PRAGMA table_info(ZSHORTCUT)')}
    con.execute('UPDATE ZSHORTCUTACTIONS SET ZDATA = ? WHERE Z_PK = ?', (plistlib.dumps(w['WFWorkflowActions'], fmt=plistlib.FMT_BINARY), a))
    con.execute('UPDATE ZSHORTCUT SET ZNAME = ?%s WHERE Z_PK = ?' % (', ZACTIONCOUNT = %d' % len(w['WFWorkflowActions']) if 'ZACTIONCOUNT' in cols else ''), (A.FOCUS_SHORTCUT, s))
    if 'ZHASSHORTCUTINPUTVARIABLES' in cols:
        con.execute('UPDATE ZSHORTCUT SET ZHASSHORTCUTINPUTVARIABLES = 1, ZINPUTCLASSESDATA = ? WHERE Z_PK = ?', (plistlib.dumps(w['WFWorkflowInputContentItemClasses'], fmt=plistlib.FMT_BINARY), s)) if 'ZINPUTCLASSESDATA' in cols else None
    con.commit(); con.close(); time.sleep(2); print(run('shortcuts', 'list'))


@part('Focus: another one of our own, put there by hand')
def _():
    p = os.path.expanduser(A.FOCUS_DB + '/ModeConfigurations.json')
    with open(p) as f:
        d = json.load(f)
    m = d['data'][0]['modeConfigurations']; one = json.loads(json.dumps(m['com.apple.donotdisturb.mode.default'])); key = 'com.apple.donotdisturb.mode.custom-gym'
    one['mode'].update(name='Gym', modeIdentifier=key, identifier='B1F5F4F5-E9AA-4D6B-A20C-5E0844FC78EA', semanticType=-1, symbolImageName='dumbbell.fill'); m[key] = one
    print(run('killall', 'donotdisturbd'))
    with open(p, 'w') as f:
        json.dump(d, f)
    print(run('killall', 'donotdisturbd')); time.sleep(3); print(json.dumps(A.focus_read())[:600])


@part('Focus: on and off')
def _():
    t = A.Texts()
    for name, on in (('Do Not Disturb', True), ('Do Not Disturb', False), ('Gym', True), ('Do Not Disturb', True), ('Do Not Disturb', False)):
        at = time.time()
        try:
            i = next(m['id'] for m in A.focus_read()['modes'] if m['name'] == name); r = t.focus(i, on); print(name, on, '→', r['on'], r['since'], r['ready'], '%.1f s' % (time.time() - at))
        except Exception as e:  # noqa: BLE001
            print(name, on, '!!', e, getattr(e, 'more', ''), '%.1f s' % (time.time() - at)); print(run('shortcuts', 'run', A.FOCUS_SHORTCUT, input=json.dumps({'focus': name, 'on': on})))
        sys.stdout.flush()
    with open(os.path.expanduser(A.FOCUS_DB + '/Assertions.json')) as f:
        print(f.read()[:2500])


@part('Focus: making the shortcut')
def _():
    t = A.Texts(); t.focus_ready = lambda: False; print(t.focus_make())


@part('Messages after being asked to open someone')
def _():
    for w in S.app(A.app_pid('Messages')).get('AXWindows') or []:
        tree(w, 60)
