"""The agent's Mac parts on a real Mac: GitHub's (.github/workflows/mac-agent.yml), because it puts
made-up conversations into the Messages app and gives permissions without asking. Never on your own.

  /usr/bin/python3 tests/mac/real-mac.py [words from the names of the parts to run]

There is no Apple Account there, so a filled Find My list and adding the shortcut can't be tried; those
are only in the made-up Mac (tests/fixtures/mac-screen.py).
"""
import base64, importlib.util, json, os, plistlib, shutil, sqlite3, subprocess, sys, time  # noqa: E401
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
AGENT = os.path.join(HERE, '../../agent/saints-agent.py')
HOME = os.path.expanduser('~')
if not os.environ.get('GITHUB_ACTIONS'):
    sys.exit('Only for GitHub’s test machines: it changes this Mac’s messages, shortcuts and permissions.')


def load(name, p):
    spec = importlib.util.spec_from_file_location(name, p)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


A, M = load('agent', AGENT), load('mac_messages', os.path.join(HERE, '../fixtures/mac-messages.py'))
S, results = A.Seen, []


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


def run(*a, **k):
    try:
        r = subprocess.run(a, capture_output=True, text=True, errors='replace', timeout=k.pop('timeout', 60), stdin=None if 'input' in k else subprocess.DEVNULL, **k)
    except subprocess.TimeoutExpired as e:
        return (e.stdout or b'').decode('utf-8', 'replace') if isinstance(e.stdout, bytes) else (e.stdout or '')
    return (r.stdout + r.stderr).strip()


def said(f, *a, **k):
    try:
        return f(*a, **k)
    except A.TextsError as e:
        return {'error': str(e), **e.more}


def unguarded(con, f):
    """Messages' own database has triggers that call functions only Apple's programs have."""
    guards = con.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").fetchall()
    for n, _ in guards:
        con.execute('DROP TRIGGER ' + n)
    r = f()
    for _, q in guards:
        con.execute(q)
    con.commit()
    return r


def quiet():
    """Everyone Messages itself has on its list of hidden alerts."""
    r = subprocess.run(['defaults', 'export', 'com.apple.MobileSMS.CKDNDList', '-'], capture_output=True, timeout=10)
    try:
        return set(plistlib.loads(r.stdout).get('CKDNDListKey') or {})
    except plistlib.InvalidFileException:
        return set()


def stop(*names):
    for n in names:
        run('killall', n)


NEW = int(run('sw_vers', '-productVersion').split('.')[0]) >= 27


@part('system')
def _():
    print(run('sw_vers'), run('sysctl', '-n', 'hw.model'))
    ok('Other apps may be read, the screen isn’t locked, nobody is typing', S.allowed() and not A.screen_locked() and A.hands_off() > 6, (S.allowed(), A.screen_locked(), A.hands_off()))


@part('front and back')
def _():
    run('open', '-a', 'TextEdit'); time.sleep(4); was = A.front_pid()   # noqa: E702
    ok('It knows which app is in front', was and was == A.app_pid('TextEdit'), (was, A.app_pid('TextEdit'), run('lsappinfo', 'info', '-only', 'pid', run('lsappinfo', 'front'))))
    f = A.FindMy(); f.start()   # noqa: E702
    ok('Find My opens behind it', A.front_pid() == was, A.front_pid())
    f.app.set('AXFrontmost'); time.sleep(1); now = A.front_pid(); A.give_back(was, f.app.pid()); time.sleep(1)   # noqa: E702
    ok('…comes to the front when asked, and gives it back', now == f.app.pid() and A.front_pid() == was, (now, f.app.pid(), A.front_pid(), was))
    r = said(A.FindMy().people)
    ok('Find My without an account says so', r.get('need') == 'findmy' if isinstance(r, dict) else False, r)


@part('muting and Mark as read, in the Messages app')
def _():
    stop('Messages', 'imagent', 'IMDPersistenceAgent'); time.sleep(1); con = M.db(HOME)   # noqa: E702

    def fill():
        who = {'Mom': (M.chat(con, 'any;-;' + M.MOM, [M.MOM]), M.MOM), 'Family': (M.chat(con, 'any;+;chat100200300', [M.MOM, M.DAD, M.JAY], 'Family'), M.DAD),
               'Ada': (M.chat(con, 'iMessage;-;' + M.MAIL, [M.MAIL]), M.MAIL), 'Jay': (M.chat(con, 'any;-;' + M.JAY, [M.JAY]), M.JAY)}
        for i, (name, (c, h)) in enumerate(who.items()):
            for k in range(3):
                M.say(con, c, 'made up %d' % k, h, 3600 * (3 - k) + i, read=0 if name == 'Jay' else 1)
        con.execute("UPDATE chat SET original_group_id = group_id, account_id = '5D5C4F5B-1111-4B5E-9C6E-0A1B2C3D4E5F', account_login = 'E:', state = 3, successful_query = 1")
        return who
    who = unguarded(con, fill)
    run('open', '-g', '-a', 'Messages'); time.sleep(12)   # noqa: E702
    for w in S.app(A.app_pid('Messages')).get('AXWindows') or []:   # (“Sign in to iMessage”)
        b = next((e for e in w.walk() if e.get('AXRole') == 'AXButton' and e.label() in ('Cancel', 'Not Now')), None)
        if b:
            b.do(); time.sleep(2)   # noqa: E702
    run('open', '-a', 'TextEdit'); time.sleep(2); was = A.front_pid()   # noqa: E702
    t = A.Texts(); t.look_at = A.messages_press   # noqa: E702
    kept = lambda: run('defaults', 'read', 'com.apple.MobileSMS.CKDNDList')   # noqa: E731
    muted = lambda: sorted(n for n, (c, h) in who.items() if t.read(c)['chat']['muted'])   # noqa: E731
    for name in ('Mom', 'Family', 'Ada'):
        for on in (True, False):
            at = time.time(); r = said(t.mute, who[name][0], on)   # noqa: E702
            ok('%s %s: that one and no other' % ('Mute' if on else 'Unmute', name), r == {'chat': who[name][0], 'muted': on} and muted() == ([name] if on else []), '%s %s %.1f s %s' % (r, muted(), time.time() - at, '' if r.get('muted') == on else kept()))
    new = lambda: con.execute('SELECT COUNT(*) FROM message WHERE is_read = 0 AND is_from_me = 0').fetchone()[0]   # noqa: E731
    n = new(); r = said(t.seen, who['Jay'][0])   # noqa: E702
    ok('Mark as read', n == 3 and r == {'chat': who['Jay'][0], 'unread': 0} and new() == 0, (n, r, new()))
    ok('…and what was in front still is', was and A.front_pid() == was, (A.front_pid(), was))
    stop('Messages', 'imagent', 'IMDPersistenceAgent')


@part('set-up')
def _():
    folder = os.path.join(HOME, 'Library/Messages'); shutil.move(folder, folder + '.was'); M.make(HOME)   # noqa: E702
    for db, services in (('/Library/Application Support/com.apple.TCC/TCC.db', ('kTCCServiceAccessibility', 'kTCCServiceSystemPolicyAllFiles')), (HOME + '/Library/Application Support/com.apple.TCC/TCC.db', ('kTCCServiceAppleEvents',))):
        for s in services:
            extra = ", 'com.apple.MobileSMS', 0" if s == 'kTCCServiceAppleEvents' else ", 'UNUSED', NULL"
            print(s, run('sudo', 'sqlite3', db, "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, indirect_object_identifier, indirect_object_identifier_type, flags) VALUES ('%s', '%s', 0, 2, 4, 1%s, 0);" % (s, A.TEXTS_ID, extra)) or 'given')
    run('sudo', 'killall', 'tccd')
    out = run('/usr/bin/python3', AGENT, '--messages', timeout=60 if NEW else 150); print(out)   # noqa: E702
    ok('It makes the app and reads', 'made the app' in out and 'reading texts works' in out)
    if not NEW:   # (macOS 27 keeps its answer about sending where even sudo doesn't get at it)
        ok('…sends, and gets to the extra steps', 'sending texts works' in out and 'isn’t signed in' in out and 'Focus' in out)
    ask = lambda q: said(A.texts_ask, q, 80)   # noqa: E731
    ok('The console’s questions are answered by that app', [c['name'] for c in ask({'do': 'chats'}).get('chats', [])][:2] == ['Mom', 'Family'] and ask({'do': 'access'}) == {'access': True} and ask({'do': 'people'}).get('need') == 'findmy', (ask({'do': 'access'}), ask({'do': 'people'})))
    # Someone Messages may know from the part above, and someone it has never seen: that one is muted, or nobody is.
    con, new = M.db(HOME), '+15550100077'
    c = unguarded(con, lambda: M.chat(con, 'any;-;' + new, [new])); unguarded(con, lambda: M.say(con, c, 'made up', new, 60))   # noqa: E702
    for name, chat, h in (('Someone it knows', 1, M.MOM), ('Someone new', c, new)):
        before = quiet(); r = ask({'do': 'mute', 'chat': chat, 'on': True}); now = quiet()   # noqa: E702
        ok(name + ': only ever the one that was asked for', now == before | {h} if r.get('muted') else now == before and 'nothing was pressed' in r.get('error', ''), (r, before, now))
        if r.get('muted'):
            r = ask({'do': 'mute', 'chat': chat, 'on': False}); ok('…and back', r == {'chat': chat, 'muted': False} and quiet() == before, (r, quiet()))   # noqa: E702


@part('maps')
def _():
    if not os.path.exists(os.path.expanduser(A.TEXTS_DIR + '/maps')):
        os.makedirs(os.path.expanduser(A.TEXTS_DIR), exist_ok=True); A.mac_compile(A.MAPS_M, os.path.expanduser(A.TEXTS_DIR), 'maps', ('AppKit', 'MapKit', 'CoreLocation'))   # noqa: E702
    t = A.Texts(); t.whose = lambda p: None   # noqa: E702
    t.friends = {'at': time.time(), 'people': [{'id': 'a', 'name': 'Ada', 'place': 'Cupertino, CA', 'address': '1 Infinite Loop, Cupertino, CA 95014, United States'}, {'id': 'b', 'name': 'Bo', 'place': 'Boston, MA'}, {'id': 'c', 'name': 'Cy', 'place': 'Home'}]}
    one, all_ = t.map(['a'], 480, 210, True), t.map([], 640, 480, False)
    for r in (one, all_):
        d = base64.b64decode(r.pop('data')); p = '/tmp/map-%d.jpg' % r['w']   # noqa: E702
        with open(p, 'wb') as f:
            f.write(d)
        print(r, len(d), run('sips', '-g', 'pixelWidth', p).split()[-1], 'pixels wide')
        if os.environ.get('SHOW'):
            print('JPEG', base64.b64encode(d).decode())
    ok('A map around one address, in the middle', [(p['x'], p['y'], p['exact']) for p in one['pins']] == [(240, 105, True)], one)
    a, b = all_['pins']
    ok('Two towns: Boston to the right of Cupertino, and above it; “Home” isn’t a place', a['x'] < 160 and b['x'] > 480 and b['y'] < a['y'] and not b['exact'], all_)


@part('Focus')
def _():
    ok('Do Not Disturb is there', [m['name'] for m in A.focus_read()['modes']] == ['Do Not Disturb'], A.focus_read())
    # The shortcut can't be signed without an account, so an empty one is made in the app and gets our steps.
    run('open', '-g', '-b', 'com.apple.shortcuts'); time.sleep(8); app = S.app(A.app_pid('Shortcuts'))   # noqa: E702
    item = next(m for top in app.get('AXMenuBar').kids() if top.label() == 'File' for menu in top.kids() for m in menu.kids() if m.get('AXIdentifier') == 'newShortcut:')
    app.set('AXFrontmost'); time.sleep(1); item.do(); time.sleep(5); stop('Shortcuts', 'siriactionsd', 'BackgroundShortcutRunner'); time.sleep(1)   # noqa: E702
    w = A.focus_shortcut(); con = sqlite3.connect(HOME + '/Library/Shortcuts/Shortcuts.sqlite', timeout=10); blob = lambda x: plistlib.dumps(x, fmt=plistlib.FMT_BINARY)   # noqa: E702,E731
    con.execute('UPDATE ZSHORTCUTACTIONS SET ZDATA = ?', (blob(w['WFWorkflowActions']),))
    con.execute('UPDATE ZSHORTCUT SET ZNAME = ?, ZACTIONCOUNT = ?, ZHASSHORTCUTINPUTVARIABLES = 1, ZINPUTCLASSESDATA = ?', (A.FOCUS_SHORTCUT, len(w['WFWorkflowActions']), blob(w['WFWorkflowInputContentItemClasses'])))
    con.commit(); con.close(); time.sleep(2)   # noqa: E702
    # One of our own
    p, key = os.path.expanduser(A.FOCUS_DB + '/ModeConfigurations.json'), 'com.apple.donotdisturb.mode.custom-gym'
    with open(p) as f:
        d = json.load(f)
    m = d['data'][0]['modeConfigurations']; m[key] = json.loads(json.dumps(m['com.apple.donotdisturb.mode.default']))   # noqa: E702
    m[key]['mode'].update(name='Gym', modeIdentifier=key, identifier='B1F5F4F5-E9AA-4D6B-A20C-5E0844FC78EA', semanticType=-1, symbolImageName='dumbbell.fill')
    stop('donotdisturbd')
    with open(p, 'w') as f:
        json.dump(d, f)
    stop('donotdisturbd'); time.sleep(3)   # noqa: E702
    t = A.Texts(); dnd = 'com.apple.donotdisturb.mode.default'   # noqa: E702
    for name, i, on in (('Do Not Disturb', dnd, True), ('Do Not Disturb', dnd, False), ('Gym', key, True), ('Do Not Disturb', dnd, True), ('Do Not Disturb', dnd, False)):
        at = time.time(); r = said(t.focus, i, on)   # noqa: E702
        ok('%s %s' % (name, 'on' if on else 'off'), r.get('on') == (i if on else ''), '%s %.1f s' % (r if r.get('on') != (i if on else '') else '', time.time() - at))
    t.focus_ready = lambda: False; r = said(t.focus_make)   # noqa: E702
    ok('Without an account the shortcut can’t be signed, and it says why', 'iCloud' in r.get('error', ''), r)


print('\n%d/%d checks passed' % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
