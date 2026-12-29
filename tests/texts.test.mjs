// The owner's own iMessage and SMS, through their Mac: what the agent reads and
// sends (agent/saints-agent.py, against the made-up Mac of
// tests/fixtures/mac-messages.py), and who the Worker lets ask (web/term.js).
// (The whole path, with a browser: tests/browser/own-computer.mjs texts.)
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { termApi, textsArgs, textsSetup, TEXTS_AGENT } from '../web/term.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOAD = `
import importlib.util, json, os, sys, tempfile, shutil, time
def load(name, p):
    spec = importlib.util.spec_from_file_location(name, os.path.join(${JSON.stringify(ROOT)}, p)); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m
A, M = load('agent', 'agent/saints-agent.py'), load('mac_messages', 'tests/fixtures/mac-messages.py')
home = tempfile.mkdtemp(); os.environ['HOME'] = home; os.environ['TZ'] = 'UTC'
import atexit; atexit.register(shutil.rmtree, home, True)
def mac():
    M.make(home); open(os.path.join(home, '.allow-send'), 'w').close()
    class R:
        def __init__(s, x): s.returncode, s.stdout, s.stderr = x
    run = A.subprocess.run
    A.subprocess.run = lambda argv, *a, **k: R(M.osascript(home, argv)) if argv[0] == A.OSASCRIPT else R((0, 'en_US', '')) if argv[0] == 'defaults' else run(argv, *a, **k)
    return A.Texts()
out = lambda x: print(json.dumps(x, ensure_ascii=False))
`;
const py = (code) => JSON.parse(execFileSync('python3', ['-I', '-c', LOAD + code], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } }));

test('text as newer Macs keep it: short, long, any script; nonsense is empty, never an error', () => {
  const r = py(`
said = ['Hi', 'héllo 😊\\n“quoted”', 'x' * 127, 'x' * 128, 'é' * 300, '長' * 30000, '+ \\x01+ plus']
bad = [b'', None, b'streamtyped', M.body('Hello')[:40], M.body('Hello')[:70], b'\\x04\\x0bstreamtyped' + os.urandom(200), b'\\x04\\x0bstreamtyped\\x01+']
out([[A.typed_text(M.body(t)) == t for t in said], [isinstance(A.typed_text(b), str) for b in bad]])`);
  assert.deepEqual(r, [Array(7).fill(true), Array(7).fill(true)]);
});

test('who to write to: numbers as people type them, addresses, and what is neither', () => {
  const r = py(`out([A.handle_new(x) for x in ['(555) 010-0001', '1 555 010 0001', '+44 20 7946 0958', 'Ada@Example.com', '72975', '0101', '555 0100', 'mom', '+1', '555-010-0001; rm', '']])`);
  assert.deepEqual(r, ['+15550100001', '+15550100001', '+442079460958', 'ada@example.com', '72975', '0101', '', '', '', '', '']);
});

test('conversations: one per person with an id that stays, names from Contacts, no junk, nothing marked as sent that isn’t yet', () => {
  const r = py(`
t = mac(); con = M.db(home)
first = t.chats(); mom = first[0]['id']
M.say(con, con.execute("SELECT ROWID FROM chat WHERE guid = 'SMS;-;+15550100001'").fetchone()[0], 'by SMS now', M.MOM, 1); con.commit()
again = t.chats()
M.say(con, con.execute("SELECT ROWID FROM chat WHERE guid = 'any;-;+15550100001'").fetchone()[0], 'for later', None, -3600, schedule_type=2, is_sent=0, is_delivered=0, date_delivered=0); con.commit()
last = t.read(mom)['messages'][-1]
out([[c['name'] for c in first], again[0]['id'] == mom, again[0]['service'], [again[0]['last']['text'], t.read(mom, limit=200)['messages'][0]['text']], [last['text'], last['state']], t.read(mom)['chat']['id'] == mom])`);
  assert.deepEqual(r[0], ['Mom', 'Family', 'Jay, +1 (555) 010-0009', '72975', 'Ada Byron']);
  assert.deepEqual(r.slice(1), [true, 'SMS', ['by SMS now', 'Got the new phone working'], ['for later', 'later'], true]);
});

test('older messages come in pages without a gap or a double, and a tapback that was taken back is gone', () => {
  const r = py(`
t = mac(); mom = t.chats()[0]['id']; ids, before, pages = [], '', 0
while True:
    p = t.read(mom, before, 20); ids = [m['id'] for m in p['messages']] + ids; before = p['before']; pages += 1
    if not before or pages > 20: break
con = M.db(home); all_ = [r[0] for r in con.execute("SELECT m.ROWID FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id WHERE c.chat_identifier = ? AND m.associated_message_type = 0 ORDER BY m.date", (M.MOM,))]
i, g = M.find(con, 'Look who came by the garden')[:2]
chat = con.execute('SELECT chat_id FROM chat_message_join WHERE message_id = ?', (i,)).fetchone()[0]
tap = lambda n: (M.say(con, chat, '', M.MOM, 0, associated_message_guid='p:0/' + g, associated_message_type=n), con.commit(), t.read(mom)['messages'][-1].get('taps'))[2]
out([ids == all_, pages, tap(2001), tap(3001)])`);
  assert.deepEqual(r, [true, 4, [{ e: '👍', from: 'Mom' }], null]);
});

test('sending: once for each press, in the right conversation, and “sent” only when the Mac has it there', () => {
  const r = py(`
t = mac(); mom = next(c for c in t.chats() if c['name'] == 'Mom')['id']
n = lambda: M.db(home).execute('SELECT COUNT(*) FROM message WHERE is_from_me = 1').fetchone()[0]
def go(*a, **k):
    a0 = n()
    try: r = t.send(*a, **k); return [r['message']['state'], r['message'].get('error', 0), n() - a0]
    except A.TextsError as e: return [str(e)[:40], e.more, n() - a0]
A.time.sleep, real = (lambda s: real(min(s, .01))), A.time.sleep
a = go('hello', mom, ref='r1'); b = go('hello', mom, ref='r1'); c = go('hello', mom, ref='r2')
open(os.path.join(home, '.no-sms'), 'w').close(); bad = go('nobody there', mom, ref='r3'); os.remove(os.path.join(home, '.no-sms'))
now = time.time; t0 = now(); A.time.time = lambda: t0 + (now() - t0) * 200
ghost = go('ghost', mom, ref='r4'); A.time.time = now; again = go('ghost', mom, ref='r4')
out([a, b, c, bad, ghost, again, go('  ', mom), go('x' * 10001, mom)[2], go('hi', 0, 'not a number')[2]])`);
  assert.deepEqual(r[0], ['sent', 0, 1]);
  assert.deepEqual(r[1], ['sent', 0, 0], 'the same press again isn’t a second text');
  assert.deepEqual(r[2], ['sent', 0, 1]);
  assert.deepEqual(r[3], ['failed', 22, 1]);
  assert.deepEqual([r[4][1], r[4][2]], [{ unsure: true }, 1], 'a row that’s in no conversation isn’t “sent”');
  assert.deepEqual([r[5][1], r[5][2]], [{ unsure: true }, 0], '…and asking again sends nothing');
  assert.deepEqual(r.slice(6).flat().filter((x) => typeof x === 'number'), [0, 0, 0]);
});

test('to someone without iMessage: a green text by itself, and from then on; back to blue once they answer in blue', () => {
  const r = py(`
t = mac(); flag = lambda f, on: open(os.path.join(home, f), 'w').close() if on else os.remove(os.path.join(home, f))
rows = lambda: [list(x) for x in M.db(home).execute('SELECT m.service, m.error FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id WHERE c.chat_identifier = ? ORDER BY m.ROWID', (M.ANDROID,))]
got = []
def go(**k):
    r = t.send('hi %d' % len(got), ref='', **k); got.append([r['message']['service'], r['message']['state'], r['message'].get('error', 0)]); return r['chat']
c = go(to=M.ANDROID); go(chat=c); way = t.read(c)['chat']['service']
flag('.sms-off', True); go(chat=c); off = t.check(c); flag('.sms-off', False); go(chat=c)
con = M.db(home); at = con.execute('SELECT ROWID FROM chat WHERE chat_identifier = ?', (M.ANDROID,)).fetchone()[0]
before = rows(); M.say(con, at, 'got an iPhone', M.ANDROID, -1, service='iMessage'); con.commit()
mail = next(x for x in t.chats() if x['name'] == 'Ada Byron')['id']; go(chat=mail)
out([got, way, before, t.read(c)['chat']['service'], off, t.check(c)])`);
  assert.deepEqual(r[0], [['SMS', 'sent', 0], ['SMS', 'sent', 0], ['SMS', 'failed', 4], ['SMS', 'sent', 0], ['iMessage', 'sent', 0]]);
  assert.equal(r[1], 'SMS');
  assert.deepEqual(r[2], [['iMessage', 22], ['SMS', 0], ['SMS', 0], ['SMS', 4], ['SMS', 0]], 'iMessage is tried once');
  assert.equal(r[3], 'iMessage');
  assert.deepEqual(r[4].accounts, [{ kind: 'imessage', on: true, up: true }, { kind: 'sms', on: false, up: false }]);
  assert.deepEqual([r[4].month.failed, r[5].accounts[1]], [{ 4: 1 }, { kind: 'sms', on: true, up: true }]);
  assert.doesNotMatch(JSON.stringify(r[4]), /555|hi \d|Mom/, 'the check names nobody');
});

test('the check notices an own number stored without its “+”, and says everything in plain words', () => {
  const r = py(`
t = mac(); con = M.db(home); mom = t.chats()[0]['id']; a = t.check(mom)
con.execute("UPDATE chat SET last_addressed_handle = '15550109000' WHERE chat_identifier = ?", (M.MOM,)); con.execute("UPDATE chat SET last_addressed_handle = '+15550109000' WHERE chat_identifier <> ?", (M.MOM,)); con.commit()
b = t.check(mom); os.remove(os.path.join(home, '.allow-send')); c = t.check()
out([a['noplus'], a['noplusHere'], b['noplus'], b['noplusHere'], c.get('accounts'), bool(c['why']), A.texts_say(b), A.texts_say({'os': '27.2', 'v': '1.5.1', 'accounts': [], 'month': {'received': 0, 'sent': 0, 'failed': {'4': 2}}})])`);
  assert.deepEqual(r.slice(0, 6), [0, false, 2, true, null, true]);
  assert.match(r[6].join('\n'), /Messages app: on\n[\s\S]*without its “\+”: 2 \(this one too\)/);
  assert.match(r[7].join('\n'), /not there: Text Message Forwarding is off[\s\S]*2 with error 4/);
});

test('only pictures from Messages’ own folder are read, wherever the database points', () => {
  const r = py(`
t = mac(); con = M.db(home); got = []
open(os.path.join(home, 'secret.jpg'), 'wb').write(b'secret')
folder = os.path.join(home, 'Library/Messages/Attachments/x'); os.makedirs(folder); os.symlink(os.path.join(home, 'secret.jpg'), os.path.join(folder, 'link.jpg'))
for p in ['~/secret.jpg', '~/Library/Messages/Attachments/../../../secret.jpg', '~/Library/Messages/Attachments/x/link.jpg', '~/Library/Messages/chat.db', '/etc/passwd']:
    i = con.execute("INSERT INTO attachment (guid, original_guid, filename, mime_type, transfer_name) VALUES (?, ?, ?, 'image/jpeg', 'a.jpg')", (p, p, p)).lastrowid; con.commit()
    try: t.photo(i); got.append(p)
    except A.TextsError: pass
out(got)`);
  assert.deepEqual(r, []);
});

// ---- the Worker ----
const ID = '0123456789abcdef', MAC = { os: 'macOS 26.1', v: TEXTS_AGENT };
function worker({ owner, info = MAC, online = true, answer = { ok: true, result: { chats: [] } }, cloud = false } = {}) {
  const kv = new Map([['termuser:ivan', JSON.stringify([ID])], ['termagents:ivan', JSON.stringify([ID])], ['termagent:' + ID, JSON.stringify({ id: ID, user: 'ivan', name: 'mini', cloud })]]);
  const asked = [], logged = [];
  const env = { TELEMETRY: { get: async (k, t) => { const v = kv.get(k) ?? null; return v && (t === 'json' || (t && t.type === 'json')) ? JSON.parse(v) : v; }, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); }, list: async () => ({ keys: [...kv.keys()].map((name) => ({ name })), list_complete: true }) },
    TERM_HUB: { idFromName: (n) => n, get: () => ({ fetch: async (u, o) => (String(u).endsWith('/status') ? Response.json({ agents: online ? [{ id: ID, info }] : [] }) : (asked.push(JSON.parse(o.body)), Response.json(answer)))}) } };
  const before = JSON.stringify([...kv]);
  const ask = async (args, op = 'messages') => { const r = await termApi(new Request('https://w.example/term/ask', { method: 'POST', body: JSON.stringify({ agent: ID, op, args }) }), env, new URL('https://w.example/term/ask'), { who: 'ivan', owner, json: (d, s = 200) => Response.json(d, { status: s }), safeUrl: () => null, audit: async (e) => { logged.push(e); } }); return { status: r.status, ...(await r.json()) }; };
  return { ask, asked, logged, kept: () => JSON.stringify([...kv]) !== before };
}

test('the Worker: anyone but the owner is refused before the Mac hears of it', async () => {
  for (const owner of [false, undefined]) {
    const w = worker({ owner });
    for (const what of ['status', 'look', 'older', 'chats', 'find', 'send', 'photo']) { const r = await w.ask({ do: what, text: 'x', to: '+15550100001' }); assert.equal(r.status, 403); assert.equal(r.ownerOnly, true); }
    assert.deepEqual([w.asked, w.logged], [[], []]);
  }
});

test('the Worker: the owner’s questions go to the Mac; nothing said in them is stored or logged', async () => {
  const w = worker({ owner: true });
  assert.equal((await w.ask({ do: 'look' })).ok, true);
  await w.ask({ do: 'look', mark: 'm1', wait: 20 });
  await w.ask({ do: 'send', to: '+15550100001', text: 'a private line', ref: 'r1', extra: 'no' });
  assert.deepEqual(w.asked.at(-1).args, { do: 'send', text: 'a private line', chat: 0, to: '+15550100001', service: '', ref: 'r1' });
  assert.equal(w.logged.length, 1, 'once for each visit');
  assert.equal(w.logged[0].action, 'term_texts');
  assert.doesNotMatch(JSON.stringify(w.logged), /private|5550100/);
  assert.equal(w.kept(), false);
});

test('the Worker: an older agent, another kind of computer, one that’s off, and what the Mac answers when it isn’t set up', async () => {
  let r = await worker({ owner: true, info: { os: 'macOS 15.6', v: '1.4.0' } }).ask({ do: 'look' });
  assert.equal(r.old, true); assert.ok(r.error.includes(textsSetup('https://w.example')));
  // One from before places, muting and Focus: the texts go on, only these ask for the set-up again.
  const mid = worker({ owner: true, info: { os: 'macOS 15.6', v: '1.5.1' } });
  assert.equal((await mid.ask({ do: 'look' })).ok, true);
  for (const what of [{ do: 'people' }, { do: 'mute', chat: 1, on: true }, { do: 'seen', chat: 1 }, { do: 'map' }, { do: 'where', who: '0123456789ab' }, { do: 'focus' }]) { r = await mid.ask(what); assert.equal(r.old, true, what.do); assert.ok(r.error.includes(textsSetup('https://w.example'))); }
  assert.equal(mid.asked.length, 1);
  const linux = worker({ owner: true, info: { os: 'Ubuntu 26.04', v: TEXTS_AGENT } });
  assert.match((await linux.ask({ do: 'look' })).error, /only through a Mac/); assert.deepEqual(linux.asked, []);
  assert.equal((await worker({ owner: true, online: false }).ask({ do: 'look' })).offline, true);
  r = await worker({ owner: true, answer: { ok: true, result: { fail: 'Not set up.', need: 'setup' } } }).ask({ do: 'look' });
  assert.deepEqual([r.ok, r.error, r.need], [false, 'Not set up.', 'setup']);
  r = await worker({ owner: true, answer: { ok: false, error: 'The computer didn’t answer in time.' } }).ask({ do: 'send', to: '72975', text: 'x' });
  assert.deepEqual([r.ok, r.unsure, r.lost], [false, true, true], 'no answer isn’t “not sent”');
  assert.equal((await worker({ owner: true }).ask({ do: 'erase' })).status, 400);
});

test('only what the agent knows gets through, in sizes it takes', () => {
  assert.equal(textsArgs({}), null); assert.equal(textsArgs({ do: 'allow' }), null); assert.equal(textsArgs({ do: '__proto__' }), null);
  assert.deepEqual(textsArgs({ do: 'look', chat: 'x', wait: 999, limit: 1e9, mark: 'm'.repeat(99) }), { do: 'look', chat: 0, mark: 'm'.repeat(40), wait: 25, limit: 200 });
  assert.equal(textsArgs({ do: 'send', text: 'x'.repeat(20000) }).text.length, 10001, 'too long is told, not cut');
  assert.equal(textsArgs({ do: 'send', service: 'sms; x' }).service, '');
});
