"""What a Mac shows on its screen, made up: the Find My app's People list (as macOS 27 lays it out,
or 26 with "layout": 26), the Messages app's Conversation menu, the Focuses and the Shortcuts app.

It stands in for macOS's Accessibility in the agent's class Seen, and for the few commands
around it. Everything is kept in HOME/.screen.json, so a program that starts anew sees the
same screen; what was pressed is written down there. Everyone in it is invented.
"""
import json, os, plistlib, sqlite3, struct, time, zlib  # noqa: E401
from urllib.parse import parse_qs, urlsplit

FINDMY, MESSAGES, SHORTCUTS, OTHER = 910, 920, 930, 940
START = {'access': False, 'locked': False, 'idle': 600, 'layout': 27, 'running': [OTHER], 'front': OTHER, 'tab': 'Devices', 'signed_in': True, 'asleep': False, 'selected': '', 'opens': 0, 'row': '', 'sheet': '', 'page': 0,
         'mutes': {}, 'shortcut': False, 'asked': False, 'pressed': [],
         'people': [{'name': 'Mom', 'far': '2 mi', 'place': 'Springfield, IL', 'age': 'Now', 'address': '100 Example Ave\nSpringfield, IL 62701\nUnited States'},
                    {'name': 'Jay Kim', 'far': '1,210 mi', 'place': 'Boston, MA', 'age': '12 min. ago', 'address': '20 Sample St\nBoston, MA 02108\nUnited States'},
                    {'name': 'Dana Lopez', 'none': 'No location found'},
                    {'name': 'Robin Vale', 'far': '3 mi', 'place': 'Home', 'age': '1 hr. ago', 'address': '7 Made Up Ln\nSpringfield, IL 62704\nUnited States'},
                    {'name': 'Sam Marsh', 'none': 'Sam can see your location'}]}


def state(home, change=None):
    p = os.path.join(home, '.screen.json')
    try:
        with open(p, encoding='utf-8') as f:
            s = dict(START, **json.load(f))
    except (OSError, ValueError):
        s = json.loads(json.dumps(START))
    if change:
        change(s)
        with open(p + '.new', 'w', encoding='utf-8') as f:
            json.dump(s, f)
        os.replace(p + '.new', p)
        mutes = os.path.join(home, 'Library/Preferences/com.apple.MobileSMS.CKDNDList.plist')   # (macOS keeps it here)
        if s['mutes'] or os.path.exists(mutes):
            os.makedirs(os.path.dirname(mutes), exist_ok=True)
            was = open(mutes, 'rb').read() if os.path.exists(mutes) else b''   # noqa: SIM115
            now = plistlib.dumps({'CKDNDListKey': s['mutes']})
            if now != was:
                with open(mutes, 'wb') as f:
                    f.write(now)
    return s


class Node:
    def __init__(self, role, label='', id='', kids=(), value=None, press=None, does=None, on=True, selected=None):
        self.role, self.text, self.id, self.below, self.value, self.on, self.selected = role, label, id, list(kids), value, on, selected
        self.does = does if callable(does) else lambda: dict(does or {}, **({'AXPress': press} if press else {}))


def find_my(home):
    s, new = state(home), None
    set_ = lambda **k: state(home, lambda s: s.update(k))   # noqa: E731
    bad = lambda what: (lambda: state(home, lambda s: s['pressed'].append(what)))   # noqa: E731
    new = s['layout'] >= 27
    tabs = [Node('AXRadioButton', t, value=lambda t=t: int(state(home)['tab'] == t), press=lambda t=t: set_(tab=t, page=0)) for t in ('People', 'Devices', 'Items')]
    if not s['signed_in']:
        return Node('AXWindow', 'Find My', kids=[Node('AXTabGroup', kids=tabs), Node('AXStaticText', 'Sign In')])
    rows, more = [], []
    per, everyone = 4, s['people'] if s['tab'] == 'People' else [{'name': 'AirTag', 'far': '1 mi', 'place': 'Springfield, IL', 'age': 'Now'}]
    for p in everyone[s['page'] * (per - 1):][:per]:
        age, sel = ('Paused' if s['asleep'] and p.get('age') else p.get('age')), s['row'] == p['name']
        if new:
            place = p['address'].split('\n')[0] if sel and p.get('address') else p.get('place')
            text = '\u00a0· '.join(x for x in ((p['name'], p['none']) if p.get('none') else (p['name'], p['far'], place, age)) if x)
            does = {'Name:Open Details…\nTarget:0x0\nSelector:(null)': lambda p=p: set_(sheet=p['name'])} if sel and p.get('address') else {}
            rows.append(Node('AXButton', text, 'ListEntityRow', selected=1 if sel else 0, press=lambda p=p, sel=sel: set_(row='' if sel else p['name']), does=does))
        else:
            rows.append(Node('AXGroup', ', '.join(x for x in ((p['name'], p['none']) if p.get('none') else (p['name'], p['place'], age, p['far'])) if x), 'HomeElementCell', press=lambda p=p: set_(row=p['name'])))

    def turn():
        at = state(home)['page']
        return {**({'AXScrollDownByPage': lambda: set_(page=at + 1)} if len(everyone) > at * (per - 1) + per else {}), **({'AXScrollUpByPage': lambda: set_(page=at - 1)} if at else {})}
    list_ = Node('AXGroup', kids=[Node('AXGroup', kids=rows)], does=turn)
    open_ = next((p for p in s['people'] if p['name'] == s['sheet']), None)
    if open_ and new:
        more.append(Node('AXSheet', kids=[Node('AXGroup', id='PrimaryLabel', kids=[Node('AXStaticText', open_['name'])]), Node('AXStaticText', open_['address'], 'SecondaryLabel'),
                                          Node('AXButton', 'Stop Sharing My Location', press=bad('stop sharing')), Node('AXButton', 'Remove ' + open_['name'], press=bad('remove')), Node('AXButton', 'Close', 'Close', press=lambda: set_(sheet=''))]))
    elif open_:
        more.append(Node('AXPopover', kids=[Node('AXStaticText', open_['name']), Node('AXStaticText', open_['address']), Node('AXStaticText', open_['age'])], does={'AXCancel': lambda: set_(sheet='', row='')}))
    elif s['row'] and not new:
        more.append(Node('AXButton', 'More Info', press=lambda: set_(sheet=s['row'])))
    inside = [Node('AXHeading', s['tab']), Node('AXTabGroup', kids=tabs), list_]
    return Node('AXWindow', 'Find My', kids=[Node('AXGroup', id='CardContainerView', kids=inside) if new else Node('AXGroup', kids=inside), *more])


def messages(home):
    s = state(home)
    con = sqlite3.connect(os.path.join(home, 'Library/Messages/chat.db'), timeout=10)
    at = con.execute('SELECT ROWID, chat_identifier, style, group_id, properties FROM chat WHERE guid = ?', (s['selected'].split('-', 1)[-1],)).fetchone() if s['selected'] else None
    front = s['front'] == MESSAGES

    def hide():
        state(home, lambda s: s['pressed'].append('hide alerts'))
        if s['layout'] >= 27:
            key = at[3] if at[2] == 43 else at[1]
            state(home, lambda s: s['mutes'].pop(key) if key in s['mutes'] else s['mutes'].update({key: 64092211200.0}))
        else:
            was = plistlib.loads(at[4]) if at[4] else {}
            con.execute('UPDATE chat SET properties = ? WHERE ROWID = ?', (plistlib.dumps(dict(was, ignoreAlertsFlag=not was.get('ignoreAlertsFlag')), fmt=plistlib.FMT_BINARY), at[0]))
            con.commit()

    def off(what):
        return lambda: state(home, lambda s: s['pressed'].append(what))
    menu = [Node('AXMenuItem', 'Mark as Unread', 'keyCommandToggleUnreadState:', on=front and bool(at), press=off('mark as unread')), Node('AXMenuItem', 'Hide Alerts', 'toggleHideAlerts:', on=front and bool(at), press=hide),
            Node('AXMenuItem', 'Block Person…', 'blockUserFromBuddyMenu:', on=front, press=off('block')), Node('AXMenuItem', 'Delete Conversation…', 'keyCommandDeleteConversation:', on=front, press=off('delete'))]
    return Node('AXMenuBar', kids=[Node('AXMenuBarItem', 'File', kids=[Node('AXMenu', kids=[Node('AXMenuItem', 'New Message', 'new_message')])]), Node('AXMenuBarItem', 'Conversation', kids=[Node('AXMenu', kids=menu)])])


def look(home, con, guid):
    """Messages shows this conversation, in front: what's new in it is read."""
    con.execute('UPDATE message SET is_read = 1 WHERE is_from_me = 0 AND ROWID IN (SELECT j.message_id FROM chat_message_join j JOIN chat c ON c.ROWID = j.chat_id WHERE c.guid = ?)', (guid,))
    con.commit()


def open_(home, what):
    s = state(home)
    if what.startswith('imessage:open?'):
        q = {k: v[0] for k, v in parse_qs(urlsplit(what).query).items()}
        con = sqlite3.connect(os.path.join(home, 'Library/Messages/chat.db'), timeout=10)
        ident = q.get('groupid') or q.get('address')
        r = con.execute('SELECT guid, style FROM chat WHERE chat_identifier = ? AND is_filtered < 2 ORDER BY ROWID DESC', (ident,)).fetchone()

        def go(s):
            s['running'] = sorted({*s['running'], MESSAGES})
            s['front'], s['opens'] = MESSAGES, s['opens'] + 1
            if r and (r[1] != 43 or s['opens'] > 1):   # (a group it hasn't had open yet: only the second time)
                s['selected'] = 'list-' + r[0]
        state(home, go)
        if r and state(home)['selected'] == 'list-' + r[0]:
            look(home, con, r[0])
        con.close()
    elif what.endswith('.shortcut'):
        state(home, lambda s: s.update(asked=True))
    elif what in ('com.apple.findmy', 'com.apple.shortcuts'):
        state(home, lambda s: s.update(running=sorted({*s['running'], FINDMY if 'findmy' in what else SHORTCUTS})))
    return s


def seen(home):
    """The class to use in place of the agent's Seen (which it's given, for the parts that are the same)."""
    def make(Real):
        class Seen(Real):
            nodes = {}

            def __init__(self, node, mine=True):
                self.n = node

            def __del__(self):
                pass

            def __eq__(self, other):
                return self is other

            def __hash__(self):
                return id(self)

            @classmethod
            def allowed(cls, ask=False):
                if ask:
                    state(home, lambda s: s['pressed'].append('asked for the switch'))
                return state(home)['access']

            @classmethod
            def app(cls, pid):
                a = cls(Node('AXApplication'))
                a.is_ = pid
                return a

            def pid(self):
                return self.is_

            def get(self, name):
                if name in ('AXWindows', 'AXMenuBar'):
                    s = state(home)
                    if self.is_ not in s['running'] or not s['access'] or s['locked']:
                        return None
                    if name == 'AXMenuBar':
                        return type(self)(messages(home))
                    return [type(self)(find_my(home))] if self.is_ == FINDMY else [type(self)(Node('AXWindow', 'Messages'))]
                n = self.n
                if name == 'AXChildren':
                    return [type(self)(k) for k in n.below]
                return {'AXRole': n.role, 'AXDescription': n.text, 'AXIdentifier': n.id, 'AXValue': n.value() if callable(n.value) else n.value, 'AXEnabled': n.on, 'AXSelected': n.selected}.get(name)

            def set(self, name):
                if name == 'AXFrontmost':
                    state(home, lambda s: s.update(front=self.is_, asleep=False if self.is_ == FINDMY else s['asleep']))
                return True

            def actions(self):
                return list(self.n.does())

            def do(self, action='AXPress'):
                f = self.n.does().get(action)
                if f:
                    f()
                return bool(f)
        return Seen
    return make


def shortcuts(home, argv, given):
    s = state(home)
    if argv[1] == 'list':
        return 'Good Morning\n' + ('Saints Focus\n' if s['shortcut'] else '')
    if argv[1] == 'sign':
        if SHORTCUTS not in s['running']:
            return 1, '', 'Error: The file couldn’t be opened because it isn’t in the correct format.\n'
        with open(argv[argv.index('-i') + 1], 'rb') as f:
            steps = [a['WFWorkflowActionIdentifier'] for a in plistlib.load(f)['WFWorkflowActions']]
        if steps.count('is.workflow.actions.dnd.set') != 2:
            return 1, '', 'Error: odd\n'
        with open(argv[argv.index('-o') + 1], 'wb') as f:
            f.write(b'AEA1')
        return ''
    if argv[1] == 'run' and argv[2] == 'Saints Focus' and s['shortcut']:
        q = json.loads(given)
        modes = focus_modes(home)
        key = next((k for k, m in modes.items() if m['mode']['name'] == q['focus']), None)
        if not key:
            return 1, '', 'Error: The Focus wasn’t found.\n'
        at = time.time() - 978307200
        focus_on(home, key if q['on'] else '', at)
        return ''
    return 1, '', 'Error: The operation couldn’t be completed. Couldn’t find shortcut\n'


FOCUS = [('com.apple.donotdisturb.mode.default', 'Do Not Disturb', 'moon.fill', 'systemIndigoColor'), ('com.apple.sleep.sleep-mode', 'Sleep', 'bed.double.fill', 'systemMintColor'), ('com.apple.focus.work', 'Work', 'person.lanyardcard.fill', 'systemTealColor'),
         ('com.apple.donotdisturb.mode.custom1', 'Gym', 'dumbbell.fill', 'systemOrangeColor'), ('com.apple.donotdisturb.mode.custom2', 'Deep Work', 'book.closed.fill', 'systemPurpleColor'), ('com.apple.donotdisturb.mode.custom3', 'Gaming', 'gamecontroller.fill', 'systemBlueColor')]


def focus_file(home, name, value=None):
    p = os.path.join(home, 'Library/DoNotDisturb/DB', name)
    if value is None:
        with open(p, encoding='utf-8') as f:
            return json.load(f)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(value, f)


def focus_modes(home):
    return focus_file(home, 'ModeConfigurations.json')['data'][0]['modeConfigurations']


def focus_make(home):
    c = {i: {'mode': {'name': n, 'modeIdentifier': i, 'symbolImageName': s, 'tintColorName': t, 'visibility': 0}, 'triggers': {'triggers': []}} for i, n, s, t in FOCUS}
    c['com.apple.focus.hidden'] = {'mode': {'name': 'Driving', 'modeIdentifier': 'com.apple.focus.hidden', 'symbolImageName': 'car.fill', 'visibility': 1}}
    focus_file(home, 'ModeConfigurations.json', {'header': {'version': 3}, 'data': [{'modeConfigurations': c}]})


def focus_on(home, key, at):
    r = [{'assertionStartDateTimestamp': at, 'assertionDetails': {'assertionDetailsModeIdentifier': key}}] if key else []
    off = [] if key else [{'invalidationRequestDateTimestamp': at, 'invalidationRequestPredicate': {'invalidationPredicateType': 'any'}}]
    focus_file(home, 'Assertions.json', {'header': {'version': 8}, 'data': [{'storeAssertionRecords': r, 'storeInvalidationRequestRecords': off}]})


PLACES = {'100 Example Ave': (39.80, -89.65), '20 Sample St': (42.36, -71.06), '7 Made Up Ln': (39.77, -89.68), 'Springfield, IL': (39.7990, -89.6440), 'Boston, MA': (42.3601, -71.0589)}


def maps(home, given):
    """The Mac's Maps: knows the few places above, and draws a town that isn't one."""
    q = json.loads(given)
    state(home, lambda s: s['pressed'].append('map' if q.get('to') else 'geocode'))
    if 'find' in q:
        return json.dumps({'found': [next((list(at) for p, at in PLACES.items() if x.startswith(p)), None) for x in q['find']]})
    w, h, span = int(q['w']), int(q['h']), q['span']
    per = w / span * 111320
    spot = lambda lat, lon: ((lon - q['lon']) * per * 0.77 + w / 2, (lat - q['lat']) * per + h / 2)   # noqa: E731
    land, street, park, water = ((38, 40, 46), (74, 78, 88), (34, 62, 48), (28, 52, 84)) if q['dark'] else ((240, 237, 229), (255, 255, 255), (203, 228, 186), (166, 204, 232))
    raw = bytearray()
    for y in range(h):
        row = bytearray()
        for x in range(w):
            river = abs(y - h * 0.78 - 14 * ((x * 5 // w) % 2) - x * 0.06) < h * 0.05
            c = water if river else street if (x + y // 6) % 58 < 5 or (y - x // 9) % 46 < 4 else park if w * .62 < x < w * .84 and h * .12 < y < h * .42 else land
            row += bytes(c)
        raw += b'\0' + row
    part = lambda k, d: struct.pack('>I', len(d)) + k + d + struct.pack('>I', zlib.crc32(k + d))   # noqa: E731
    with open(q['to'], 'wb') as f:   # (a PNG: a browser shows it all the same)
        f.write(b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + part(b'IDAT', zlib.compress(bytes(raw), 6)) + part(b'IEND', b''))
    return json.dumps({'pins': [spot(*p) for p in q['pins']], 'size': [w, h]})


def commands(home):
    """What the agent asks of the system about all this."""
    def pgrep(argv, given):
        pid = {'FindMy': FINDMY, 'Messages': MESSAGES}.get(argv[-1])
        return '%d\n' % pid if pid in state(home)['running'] else (1, '', '')

    def ioreg(argv, given):
        s, fake = state(home), os.environ.get('SAINTS_FAKE_SCREEN')
        if fake:
            with open(os.path.join(fake, 'state.json')) as f:
                s = {**s, 'locked': json.load(f).get('locked')}
        return '  "HIDIdleTime" = %d\n' % (s['idle'] * 1e9) if 'IOHIDSystem' in argv else plistlib.dumps({'IOConsoleUsers': [{'CGSSessionScreenIsLocked': True} if s['locked'] else {}]})

    def lsappinfo(argv, given):
        if argv[1] == 'front':
            return 'ASN:0x0-0x1b01b:\n'
        return ('"pid"=%d\n' if state(home)['layout'] < 27 else '[ NULL ]  [ NULL ]  \n    bundleID=[ NULL ] \n    pid = %d !cgsConnection !signalled type=[ NULL ]\n') % state(home)['front']

    def defaults(argv, given):
        s = state(home)
        if argv[1] == 'export':
            return plistlib.dumps({'CKDNDListKey': s['mutes']} if s['mutes'] else {})
        if argv[-1] == 'CKLastSelectedItemIdentifier':
            return s['selected'] + '\n' if s['selected'] else (1, '', 'does not exist\n')
        return 'en_US\n'
    return {'pgrep': pgrep, 'ioreg': ioreg, 'lsappinfo': lsappinfo, 'defaults': defaults, 'shortcuts': lambda argv, given: shortcuts(home, argv, given), 'maps': lambda argv, given: maps(home, given)}


def cc(argv):
    """Apple's own libraries aren't here: the maps' program is an empty one, and commands() answers for it."""
    if '-fobjc-arc' not in argv:
        return None
    to = argv[argv.index('-o') + 1]
    fake = os.environ.get('SAINTS_FAKE_SCREEN')
    with open(to, 'w') as f:
        f.write('#!/bin/sh\n' + ('exec "$SAINTS_NODE" "%s" "$@"\n' % os.path.join(os.path.dirname(os.path.abspath(__file__)), 'screen-mac.mjs') if fake and 'ScreenCaptureKit' in argv else ''))
    os.chmod(to, 0o755)
    return ''



if __name__ == '__main__':   # python3 mac-screen.py make HOME | set HOME '{"idle": 2}' | get HOME
    import sys
    if sys.argv[1] == 'make':
        focus_make(sys.argv[2])
    elif sys.argv[1] == 'set':
        state(sys.argv[2], lambda s: s.update(json.loads(sys.argv[3])))
    print(json.dumps(state(sys.argv[2])))
