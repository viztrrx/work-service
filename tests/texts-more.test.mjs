// The owner's texts, the rest of it: who shares their location in Find My, maps,
// muting, read receipts and Focus (agent/saints-agent.py, against the made-up Mac
// of tests/fixtures/mac-messages.py and mac-screen.py), and what the Worker lets by.
// (With a browser: tests/browser/own-computer.mjs texts. On a real Mac: tests/mac.)
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { textsArgs } from '../web/term.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOAD = `
import importlib.util, json, os, sys, time
def load(name, p):
    spec = importlib.util.spec_from_file_location(name, os.path.join(${JSON.stringify(ROOT)}, p)); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
home = os.environ['HOME']; sys.argv = [os.path.join(${JSON.stringify(ROOT)}, 'agent/saints-agent.py')]
M, W = load('mac_messages', 'tests/fixtures/mac-messages.py'), load('mac_screen', 'tests/fixtures/mac-screen.py')
M.make(home); W.focus_make(home)
A = load('agent', 'agent/saints-agent.py')
scene = lambda **k: W.state(home, lambda s: s.update(k))
now = lambda *k: [W.state(home)[x] for x in k]
scene(access=True); T = A.Texts()
def said(f, *a, **k):
    try: return f(*a, **k)
    except A.TextsError as e: return [str(e), e.more]
def tool():
    d = os.path.expanduser(A.TEXTS_DIR); os.makedirs(d); open(os.path.join(d, 'maps'), 'w').close(); os.chmod(os.path.join(d, 'maps'), 0o755)
ids = lambda: {c['name']: c['id'] for c in T.chats()}
out = lambda x: print(json.dumps(x, ensure_ascii=False))
`;
// Runs as if on a Mac, with a home folder of its own.
const mac = (code) => new Promise((ok, no) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-mac-')), file = path.join(home, 'run.py');
  fs.writeFileSync(file, LOAD + code); ['.allow-disk', '.allow-send'].forEach((f) => fs.writeFileSync(path.join(home, f), ''));
  execFile('python3', [path.join(ROOT, 'tests/fixtures/as-mac.py'), file], { encoding: 'utf8', timeout: 100000, env: { ...process.env, HOME: home, TZ: 'UTC', AS_MAC_TEXTS: '1', PYTHONDONTWRITEBYTECODE: '1' } }, (e, stdout, stderr) => {
    fs.rmSync(home, { recursive: true, force: true });
    if (e) no(new Error(stderr || e.message)); else ok(JSON.parse(stdout.trim().split('\n').pop()));
  });
});
const all = [], it = (name, f) => all.push([name, f]);   // (each is a Mac of its own, so they run side by side)

test('the Worker passes on what these need and nothing else', () => {
  assert.deepEqual(textsArgs({ do: 'mute', chat: '7', on: true, x: 1 }), { do: 'mute', chat: 7, on: true });
  assert.deepEqual(textsArgs({ do: 'mute', chat: 7, on: 'yes' }), { do: 'mute', chat: 7, on: false });
  assert.deepEqual(textsArgs({ do: 'seen', chat: 7 }), { do: 'seen', chat: 7 });
  assert.deepEqual(textsArgs({ do: 'people', wake: true, name: 'x' }), { do: 'people', wake: true });
  assert.deepEqual(textsArgs({ do: 'where', who: '0123456789ab' }), { do: 'where', who: '0123456789ab' });
  assert.equal(textsArgs({ do: 'where', who: 'Mom' }), null);
  assert.deepEqual(textsArgs({ do: 'map', who: ['0123456789ab', '../x', 5], w: 9999, h: 1, dark: 1, span: -4, mid: [1e9, 'x'] }), { do: 'map', who: ['0123456789ab'], w: 900, h: 60, dark: false, span: 0, mid: null });
  assert.deepEqual(textsArgs({ do: 'map', mid: [39.8, -89.6], span: 2000, w: 300, h: 100, dark: true }), { do: 'map', who: [], w: 300, h: 100, dark: true, span: 2000, mid: [39.8, -89.6] });
  assert.deepEqual(textsArgs({ do: 'focus' }), { do: 'focus', id: '', on: false });
  assert.deepEqual(textsArgs({ do: 'focus', id: 'com.apple.focus.work', on: true }), { do: 'focus', id: 'com.apple.focus.work', on: true });
  // What only the set-up at the Mac may ask for never comes from a browser.
  for (const what of ['allow', 'access', 'shortcut', 'press', 'details', '__proto__']) assert.equal(textsArgs({ do: what }), null, what);
});

it('Find My’s rows, as each macOS writes them', async () => {
  const r = await mac(`
R = lambda *a: (lambda p: p and [p['name'], p['place'], p['away'], p['age']])(A.FindMy.row(*a))
out([R('Ada Byron\\u00a0· 1 mi\\u00a0· Boston, MA\\u00a0· 2 min. ago'), R('Ada Byron, 1,204 mi, Boston, MA · Now'), R('Byron, Ada, PhD, 3 km, Paris, France · 2 minutes ago'), R('Ada Byron, Boston, MA, Now, 5 mi'),
     R('Ada Byron · No location found'), R('Ada Byron · Nearby · Home · Live'), R('Ada Byron · Boston, MA · Paused'), R('+1 (555) 010-0001 · 2 ft · 1 Main St · Yesterday'), R('Ada can see your location'), R('Ada Byron · Ada can see your location'),
     R('', 'Ada Byron', ('Boston, MA, Now', '5 mi')), R('', 'Ada Byron', ('No location found', None)), R('Me · Home · Now'), R(''), R('Ada Byron · Address unavailable · 4 hr. ago')])`);
  assert.deepEqual(r, [['Ada Byron', 'Boston, MA', '1 mi', '2 min. ago'], ['Ada Byron', 'Boston, MA', '1,204 mi', 'Now'], ['Byron, Ada, PhD', 'Paris, France', '3 km', '2 minutes ago'], ['Ada Byron', 'Boston, MA', '5 mi', 'Now'],
    ['Ada Byron', '', '', ''], ['Ada Byron', 'Home', 'Nearby', 'Live'], ['Ada Byron', 'Boston, MA', '', 'Paused'], ['+1 (555) 010-0001', '1 Main St', '2 ft', 'Yesterday'], null, null,
    ['Ada Byron', 'Boston, MA', '5 mi', 'Now'], ['Ada Byron', '', '', ''], null, null, ['Ada Byron', '', '', '4 hr. ago']]);
});

it('who shares their location: matched to their contact and conversations; two of a name match nobody', async () => {
  const r = await mac(`
c = ids(); p = T.people()['people']; first = [[x['name'], x['place'], x.get('chat'), x.get('to'), x.get('in'), bool(x.get('known'))] for x in p]
T.book.load(); T.book.people.append({'name': 'Mom', 'nick': '', 'handles': ['+15550107777'], 'names': {'mom'}}); T.friends['at'] = 0
two = next(x for x in T.people()['people'] if x['name'] == 'Mom'); again = T.people()
out([c, first, 'chat' in two, now('pressed', 'front', 'tab'), len(p[0]['id']), 'looked' in str(again)])`), [c, people, two, screen] = r;
  assert.deepEqual(people, [['Mom', 'Springfield, IL', c.Mom, '+15550100001', [c.Mom, c.Family], true], ['Jay Kim', 'Boston, MA', 0, '+15550100003', [c.Family, c['Jay, +1 (555) 010-0009']], true],
    ['Dana Lopez', '', 0, '+15550100002', [c.Family], true], ['Robin Vale', 'Home', null, null, null, false]]);
  assert.equal(two, false);
  assert.deepEqual(screen, [[], 940, 'People']);   // nothing pressed but the tab, and whatever was in front still is
  assert.deepEqual(r.slice(4), [12, false]);
});

it('a whole address comes from their own entry, which is closed again: on macOS 27 and before', async () => {
  const code = (v) => `
scene(layout=${v}); p = {x['name']: x for x in T.people()['people']}
a = T.where(p['Jay Kim']['id'])['person']['address']; n = len(now('pressed')[0]); b = T.where(p['Jay Kim']['id'])['person']['address']
h = T.where(p['Robin Vale']['id'])['person']['address']; d = T.where(p['Dana Lopez']['id'])['person'].get('address')
out([a, b, h, d, now('sheet', 'pressed', 'front'), now('row') if ${v} == 27 else [''], said(T.where, 'ffffffffffff')[0]])`;
  for (const r of await Promise.all([mac(code(27)), mac(code(26))])) {
    assert.deepEqual(r, ['20 Sample St, Boston, MA 02108, United States', '20 Sample St, Boston, MA 02108, United States', '7 Made Up Ln, Springfield, IL 62704, United States', null, ['', [], 940], [''], 'That person doesn’t share a location with you any more.']);
  }
});

it('Find My asleep: a few seconds in front wake it, but never while someone uses the Mac', async () => {
  const r = await mac(`
scene(asleep=True, idle=4); age = lambda: T.friends['people'][0]['age']
T.people(); a = age(); T.friends['at'] -= 10; busy = T.people(wake=True).get('busy'); b = age(); scene(idle=600); T.friends['at'] -= 10; T.people(wake=True)
out([a, busy, b, age(), now('front', 'asleep')])`);
  assert.deepEqual(r, ['Paused', true, 'Paused', 'Now', [940, false]]);
});

it('what’s missing is said in words, with what to do', async () => {
  const r = await mac(`
x = []
for s in ({'access': False}, {'access': True, 'locked': True}, {'locked': False, 'signed_in': False}, {'signed_in': True, 'people': []}):
    scene(**s); x.append(said(T.people))
x.append(said(T.map, [], 300, 150)); T.friends['people'] = [{'id': 'a' * 12, 'name': 'Q', 'place': 'Home'}]; x.append(said(T.map, [], 300, 150)); T.friends['people'] = [{'id': 'a' * 12, 'name': 'Q', 'place': 'Boston, MA'}]; x.append(said(T.map, [], 300, 150))
out(x)`);
  assert.deepEqual(r.map((x) => (Array.isArray(x) ? x[1].need : x.people)), ['access', 'unlock', 'findmy', [], 'place', 'place', 'maps']);
  assert.match(r[0][0], /Accessibility, turn on Saints Messages/);
});

it('a map: only of places it knows, pins where they are, “Home” alone isn’t a place', async () => {
  const r = await mac(`
tool(); p = {x['name']: x['id'] for x in T.people()['people']}
all_ = T.map([], 400, 200); T.where(p['Mom']); T.where(p['Robin Vale']); one = T.map([p['Mom']], 400, 200, dark=True); both = T.map([p['Mom'], p['Robin Vale']], 400, 200); far = T.map([p['Mom']], 400, 200, span=50000, mid=[39.8, -89.6])
short = lambda m: [[(x['id'], x['x'], x['y'], x['exact']) for x in m['pins']], round(m['span']), len(m['data']) > 500]
out([p, short(all_), short(one), short(both), short(far), now('pressed')[0].count('geocode'), os.listdir(home + '/Library/Application Support/Saints Messages'), T.do({'do': 'map', 'who': [p['Mom']], 'w': 100, 'h': 80, 'span': 0, 'mid': None})['w']])`), [p, all, one, both, far] = r;
  assert.deepEqual(all[0].map((x) => x[0]), [p.Mom, p['Jay Kim']]); assert.equal(all[0][0][3], false);
  assert.ok(all[0][0][1] < all[0][1][1] && all[0][0][2] > all[0][1][2], 'Boston is to the right of Springfield, IL, and above it');
  assert.deepEqual(one, [[[p.Mom, 200, 100, true]], 1500, true]);
  assert.ok(both[0].every((x) => x[1] > 0 && x[1] < 400 && x[2] > 0 && x[2] < 200)); assert.ok(both[0][1][2] > both[0][0][2], 'south is below');
  assert.ok(far[0][0][1] < 200 && far[1] === 50000);
  assert.equal(r[5], 3); assert.deepEqual(r[6], ['maps']); assert.equal(r[7], 100);   // (only for places that are new), and no picture stays behind
});

it('muting: the right conversation and nothing else, people and groups, on macOS 27 and before', async () => {
  const code = (v) => `
scene(layout=${v}); c = ids(); q = lambda: {x['name']: x['muted'] for x in T.chats() if x['muted']}
a = q(); T.mute(c['Mom'], True); b = q(); T.mute(c['Mom'], True); T.mute(c['Family'], True); d = q(); o = T.read(c['Family'])['chat']['muted']; T.mute(c['Mom'], False); e = q()
out([a, b, d, o, e, now('pressed', 'front')])`;
  for (const r of await Promise.all([mac(code(27)), mac(code(26))])) assert.deepEqual(r, [{}, { Mom: true }, { Mom: true, Family: true }, true, { Family: true }, [['hide alerts', 'hide alerts', 'hide alerts'], 940]]);
});

it('muting that can’t be done presses nothing and says why', async () => {
  const r = await mac(`
c = ids(); x = []; scene(idle=2); x.append(said(T.mute, c['Mom'], True)); scene(idle=600, access=False); x.append(said(T.mute, c['Mom'], True)); scene(access=True)
con = M.db(home); con.execute("UPDATE chat SET is_filtered = 2 WHERE chat_identifier = '+15550100001'"); con.commit(); x.append(said(T.mute, c['Mom'], True))
con.execute("UPDATE chat SET chat_identifier = 'odd&body=hi' WHERE guid LIKE '%ada@example.com'"); con.commit(); x.append(said(T.mute, c['Ada Byron'], True))
x.append(said(T.mute, 99999, True)); out([x, now('pressed', 'front', 'mutes')])`), [x, after] = r;
  assert.match(x[0][0], /Someone is using the Mac/); assert.equal(x[1][1].need, 'access'); assert.match(x[2][0], /didn’t go to that conversation, so nothing was pressed/); assert.match(x[3][0], /can’t be opened from here/); assert.match(x[4][0], /isn’t on the Mac any more/);
  assert.deepEqual(after, [[], 940, {}]);
});

it('mark as read; and read receipts with their times', async () => {
  const r = await mac(`
c = ids(); n = lambda: [x['unread'] for x in T.chats() if x['name'] == 'Mom'][0]; a = n(); T.seen(c['Mom']); b = n(); opens = now('opens'); T.seen(c['Mom']); again = now('opens') == opens
m = [x for x in T.read(c['Mom'], limit=200)['messages'] if x['me']]; last = m[-1]; none = [x for x in m if x['state'] != 'read']
out([a, b, again, now('pressed', 'front'), last['state'], round((last['read'] - last['at']) / 1000), 'came' in last, any('read' in x for x in none)])`);
  assert.deepEqual(r, [1, 0, true, [[], 940], 'read', 360, true, false]);
});

it('Focus: the ones people made too, which one is on, on and off through one shortcut', async () => {
  const r = await mac(`
tool(); a = T.focus(); why = said(T.focus, 'com.apple.focus.work', True); made = T.focus_make(); asked = now('asked'); scene(shortcut=True); names = lambda f: [m['name'] for m in f['modes'] if m['id'] == f['on']]
gym = next(m['id'] for m in a['modes'] if m['name'] == 'Gym'); b = T.focus(gym, True); d = T.focus('com.apple.donotdisturb.mode.default', True); wrong = T.focus(gym, False); e = T.focus('com.apple.donotdisturb.mode.default', False)
c = W.focus_file(home, 'ModeConfigurations.json'); c['data'][0]['modeConfigurations'][gym]['mode']['name'] = 'Work'; W.focus_file(home, 'ModeConfigurations.json', c); twin = said(T.focus, gym, True)
out([[m['name'] for m in a['modes']], a['on'], a['ready'], why, made, asked, names(b), abs(b['since'] / 1000 - time.time()) < 5, b['ready'], names(d), names(wrong), names(e), twin[0], said(T.focus, 'nope', True)[0], T.focus_make()])`);
  assert.deepEqual(r[0], ['Do Not Disturb', 'Sleep', 'Work', 'Gym', 'Deep Work', 'Gaming']);   // (Driving is hidden on this Mac)
  assert.deepEqual(r.slice(1, 3), ['', false]); assert.equal(r[3][1].need, 'shortcut'); assert.deepEqual(r.slice(4, 12), [{ ready: false, asked: true }, [true], ['Gym'], true, true, ['Do Not Disturb'], ['Do Not Disturb'], []]);
  assert.match(r[12], /Two Focuses are called “Work”/); assert.match(r[13], /isn’t on the Mac any more/); assert.deepEqual(r[14], { ready: true });
});

it('a Focus that turns itself on at a time of day counts, until it’s turned off', async () => {
  const r = await mac(`
import datetime
def plan(start, end, days, on=2):
    c = W.focus_file(home, 'ModeConfigurations.json')
    c['data'][0]['modeConfigurations']['com.apple.sleep.sleep-mode']['triggers'] = {'triggers': [{'class': 'DNDModeConfigurationScheduleTrigger', 'enabledSetting': on, 'timePeriodStartTimeHour': start.hour, 'timePeriodStartTimeMinute': start.minute, 'timePeriodEndTimeHour': end.hour, 'timePeriodEndTimeMinute': end.minute, 'timePeriodWeekdays': days}]}
    W.focus_file(home, 'ModeConfigurations.json', c)
    return A.focus_read()['on']
t, h = datetime.datetime.now(), datetime.timedelta(hours=1); began = t - h
x = [plan(began, t + h, 127), plan(began, t + h, 1 << began.weekday()), plan(began, t + h, 127 ^ (1 << began.weekday())), plan(began, t + h, 127, on=0), plan(t + h, t + 2 * h, 127)]
plan(began, t + h, 127); W.focus_on(home, 'com.apple.focus.work', time.time() - 978307200); x.append(A.focus_read()['on']); W.focus_on(home, '', time.time() - 978307200); x.append(A.focus_read()['on'])
out(x)`), sleep = 'com.apple.sleep.sleep-mode';
  assert.deepEqual(r, [sleep, sleep, '', '', '', 'com.apple.focus.work', '']);
});

describe('on the Mac', { concurrency: 6 }, () => { all.forEach(([name, f]) => test(name, f)); });
