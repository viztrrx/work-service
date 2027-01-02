// The owner's own Mac on the console: who may open it, what passes (web/screen.js, web/term.js, worker.js),
// and how the agent keeps the line busy and the wait short (Pace in agent/saints-agent.py).
// The link's seal: screenwire.test.mjs. The whole way: tests/browser/screen.mjs. A real Mac: tests/mac/real-screen.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import worker from '../worker.js';
import { TermHub, makeTicket, readTicket } from '../web/term.js';
import { ScreenLink, ScreenDesk, SCREEN_AGENT, SCREEN_MAX_MS, SCREEN_QUIET_MS, PASS_MS, screenTicket, stillOwner } from '../web/screen.js';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../agent/saints-agent.py'), ID = '0123456789abcdef', CID = 'fedcba9876543210';
const storage = () => { const m = new Map(); return { m, alarm: 0, get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async (k) => { [].concat(k).forEach((x) => m.delete(x)); }, async setAlarm(t) { this.alarm = t; }, async deleteAlarm() { this.alarm = 0; } }; };
const sealed = (n = 30, kind = 2) => { const u = new Uint8Array(n); u[0] = kind; return u.buffer; };

// ---- what passes ----
const V = [0, 0], acct = (o) => JSON.stringify({ user: 'Ivan', ownerVerified: true, epoch: 0, ...o });
function visit({ met = true } = {}) {
  const socks = [], logged = [], kv = new Map([['acct:ivan', acct()], ['config', '{}']]), ctx = { storage: storage(), waitUntil() {}, getWebSockets: (tag) => socks.filter((s) => !tag || s.tag === tag) };
  const l = new ScreenLink(ctx, { TELEMETRY: { get: async (k) => JSON.parse(kv.get(k) || 'null') } }, async (env, e) => { logged.push(e); });
  const add = (side, a) => { const ws = { tag: 's:' + side, readyState: 1, got: [], at: { k: 's', side, since: Date.now(), ...a }, send(m) { this.got.push(m); }, close(code, why) { if (this.readyState === 1) { this.readyState = 3; this.code = code; this.why = why; } }, serializeAttachment(x) { this.at = structuredClone(x); }, deserializeAttachment() { return structuredClone(this.at); } }; socks.push(ws); return ws; };
  const cl = add('cl', { user: 'ivan', v: V, agent: ID, name: 'mini' }), ag = add('ag'), say = (ws, m) => l.message(ws, m, ws.deserializeAttachment());
  if (met) { say(cl, sealed(99, 1)); say(ag, sealed(99, 1)); assert.deepEqual([ag.got.length, cl.got.length, cl.readyState], [1, 1, 1]); }
  return { l, cl, ag, say, logged, kv, ctx };
}
test('a visit: greetings, sealed messages, and the count of what has arrived', () => {
  const { cl, ag, say } = visit();
  say(cl, sealed()); say(cl, sealed(12, 3)); say(ag, sealed(600 * 1024));
  assert.deepEqual([ag.got.length, cl.got.length, cl.readyState, ag.readyState], [3, 2, 1, 1]);
  const no = visit({ met: false }); no.say(no.cl, sealed(99, 1)); no.say(no.ag, sealed(2, 1));
  assert.equal(no.cl.got.length, 1, 'the Mac turns someone away');
});
for (const [name, side, msg, met = true] of [
  ['text', 'cl', 'hello'], ['text from the Mac', 'ag', '{"t":"x"}'], ['nothing', 'cl', new ArrayBuffer(0)],
  ['another greeting', 'cl', sealed(99, 1)], ['a note once it has greeted', 'ag', sealed(20, 4)], ['a second greeting from the Mac', 'ag', sealed(99, 1)],
  ['a note from the viewer', 'cl', sealed(20, 4)], ['another kind', 'cl', sealed(30, 9)], ['a count of another size', 'cl', sealed(13, 3)], ['a sealed message without a seal', 'cl', sealed(24)],
  ['too long from the viewer', 'cl', sealed(1400 * 1024 + 1)], ['too long from the Mac', 'ag', sealed(1024 * 1024 + 1)],
  ['a sealed message before greeting', 'cl', sealed(), false], ['the Mac greeting nobody', 'ag', sealed(99, 1), false], ['a picture to nobody', 'ag', sealed(), false], ['a long note', 'ag', sealed(4097, 4), false]
]) test('ends it, for both: ' + name, () => {
  const v = visit({ met }), other = side === 'cl' ? v.ag : v.cl, n = other.got.length;
  v.say(v[side], msg);
  assert.deepEqual([v.cl.code, v.ag.code, other.got.length], [1008, 1008, n]);
  assert.deepEqual(v.logged.map((e) => e.action), ['term_screen_end'], 'once');
});
test('a flood from the viewer ends it; a fast mouse and a long paste don’t', () => {
  const a = visit(); for (let i = 0; i < 2500; i++) a.say(a.cl, sealed()); a.say(a.cl, sealed(1300 * 1024)); assert.equal(a.cl.readyState, 1);
  for (let i = 0; i < 2000; i++) if (a.cl.readyState === 1) a.say(a.cl, sealed()); assert.equal(a.cl.why, 'Too much at once.');
  const b = visit(); for (let i = 0; i < 9; i++) if (b.cl.readyState === 1) b.say(b.cl, sealed(1024 * 1024)); assert.equal(b.cl.code, 1008);
});
test('looked at every minute: signed out, not the owner any more, silent, or open too long', async () => {
  const good = visit(); await good.l.alarm(); assert.equal(good.cl.readyState, 1); assert.ok(good.ctx.storage.alarm > Date.now() + 50e3, 'and again in a minute');
  for (const [why, change, code] of [
    ['every session ended', (v) => v.kv.set('acct:ivan', acct({ epoch: 1 })), 4003], ['everyone’s session ended', (v) => v.kv.set('config', '{"sessionEpoch":3}'), 4003], ['the account is off', (v) => v.kv.set('acct:ivan', acct({ disabled: true })), 4003],
    ['silent', (v) => { v.l.heard -= SCREEN_QUIET_MS + 1; }, 4008], ['too long', (v) => { v.cl.at.since -= SCREEN_MAX_MS + 1; }, 4008]
  ]) { const v = visit(); change(v); await v.l.alarm(); assert.deepEqual([v.cl.code, v.ag.code], [code, code], why); assert.equal(v.ctx.storage.alarm, 0); }
});
test('the Audit log gets when and how long, and nothing of what was there', () => {
  const v = visit(); v.say(v.ag, sealed(500 * 1024)); v.l.finish(1000, '');
  assert.deepEqual(v.logged, [{ route: '/term/screen', action: 'term_screen_end', actor: 'ivan', admin: 'ivan', target: 'mini', meta: { agent: ID, minutes: 0, mb: 0.5 } }]);
});

// ---- who may open it ----
test('the pass of a visit that broke off: once, for that session and that Mac, and only for a while', async () => {
  const ended = [], d = new ScreenDesk({ storage: storage() }, (a, id) => ({ fetch: async (u, o) => { ended.push([a, id, JSON.parse(o.body).code]); } }));
  const one = await d.pass(ID, 's1', Date.now() + 1000), two = await d.use(one, ID, 's1');
  assert.ok(two && two !== one); assert.doesNotMatch(JSON.stringify([...d.ctx.storage.m]), new RegExp(two), 'only its hash is kept');
  assert.equal(await d.use(one, ID, 's1'), '', 'not twice'); assert.equal(await d.use(two, ID, 's1'), '', 'and after a wrong one no other either');
  for (const [a, s, t] of [[CID, 's1', 1000], [ID, 's2', 1000], [ID, 's1', -1]]) assert.equal(await d.use(await d.pass(ID, 's1', Date.now() + t), a, s), '');
  await d.open(ID, 'a'); await d.open(ID, 'b'); assert.deepEqual(ended, [[ID, 'a', 4000]], 'a new visit ends the one before');
  await d.leave('', 's1'); await d.leave(await d.pass(ID, 's1', Date.now() + 1000), 's2'); assert.equal(ended.length, 1, 'someone else’s goodbye ends nothing');
  await d.leave(await d.pass(ID, 's1', Date.now() + 1000), 's1'); assert.deepEqual(ended.pop(), [ID, 'b', 4001]); await d.open(ID, 'b');
  const p = await d.pass(ID, 's1', Date.now() + 1000); await d.drop(ID); assert.deepEqual(ended[1], [ID, 'b', 4001]); assert.equal(await d.use(p, ID, 's1'), '');
});
const memory = (o = {}) => { const store = new Map(Object.entries(o)); return { store, async get(k, t) { const v = store.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); }, async list({ prefix = '' } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; } }; };
const PIN = 'a'.repeat(64), BAD = 'b'.repeat(64);
async function site({ os = 'macOS 26.1', v = SCREEN_AGENT, online = true, state = { screen: true, control: true } } = {}) {
  const env = { TELEMETRY: memory(), ADMIN_TOKEN: 'admin-token-very-secret-1234', OWNER: 'boss', OWNER_CODE: 'owner-code-9' }, told = [], hubs = new Map();
  env.CHAT_ROOMS = { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{"ok":true}') }) };
  const hub = (name) => { if (!hubs.has(name)) { const ctx = { storage: storage(), waitUntil() {}, getWebSockets: (t) => (online && name === 'u:boss' && ['agent', 'a:' + ID].includes(t) ? [mac] : []) }; hubs.set(name, new TermHub(ctx, env)); } return hubs.get(name); };
  const mac = { readyState: 1, deserializeAttachment: () => ({ k: 'a', id: ID, since: 1, info: { os, v } }), send: (m) => { m = JSON.parse(m); told.push(m); if (m.t === 'ask') hub('u:boss').webSocketMessage(mac, JSON.stringify({ t: 'answer', id: m.id, ok: true, result: state })); } };
  env.TERM_HUB = { idFromName: (n) => n, get: (n) => ({ fetch: (u, o) => hub(n).fetch(u instanceof Request ? u : new Request(u, o)) }) };
  for (const u of ['boss', 'adm']) for (const [k, x] of [['termagents:' + u, [u === 'boss' ? ID : CID]], ['termagent:' + (u === 'boss' ? ID : CID), { id: u === 'boss' ? ID : CID, user: u, name: 'mini', os: 'Darwin' }]]) await env.TELEMETRY.put(k, JSON.stringify(x));
  const call = async (p, { method = 'POST', token, body, headers = {} } = {}) => { const r = await worker.fetch(new Request('https://w.test' + p, { method, headers: { Origin: 'https://w.test', 'CF-Connecting-IP': '1.2.3.4', ...(token ? { 'X-GPA-Session': token } : {}), ...headers }, body: body && JSON.stringify(body) }), env, { waitUntil() {} }); const text = await r.text(); let d = { text }; try { d = JSON.parse(text); } catch (e) { /* plain */ } return { status: r.status, ...d }; };
  const token = (await call('/auth/register', { headers: { 'X-GPA-Owner': 'owner-code-9' }, body: { user: 'boss', verifier: PIN } })).token; assert.ok(token);
  const get = (body, o) => call('/term/screen-ticket?user=boss', { token, body: { agent: ID, ...body }, ...o });
  return { env, call, get, token, told, hub, audit: () => [...env.TELEMETRY.store].filter(([k]) => k.startsWith('audit')).map(([, x]) => x).join(' ') };
}
test('a ticket takes the owner’s session and the PIN; the next time the pass is enough, once', async () => {
  const s = await site(), r = await s.get({ verifier: PIN });
  assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.ws, 'wss://w.test/term/screen', 'the ticket isn’t in the address');
  const tk = await readTicket(s.env, r.ticket); assert.deepEqual([tk.u, tk.a, tk.p, tk.v], ['boss', ID, 'screen', [0, 0]]);
  const again = await s.get({ pass: r.pass }); assert.equal(again.ok, true); assert.notEqual(again.pass, r.pass);
  const used = await s.get({ pass: r.pass }); assert.deepEqual([used.status, used.pin, used.ticket], [401, true, undefined]);
  assert.equal((await s.get({ pass: again.pass })).status, 401, 'then the PIN is needed');
  for (const body of [{}, { verifier: '' }, { verifier: 'zz' }]) assert.equal((await s.get(body)).status, 401);
  const left = await s.get({ verifier: PIN }); await s.call('/term/screen-leave?user=boss', { token: s.token, body: { pass: left.pass } }); assert.equal((await s.get({ pass: left.pass })).status, 401, 'closed by hand: the pass is over');
  const old = await s.get({ verifier: PIN }), now = await s.get({ verifier: PIN }); await s.call('/term/screen-leave?user=boss', { token: s.token, body: { pass: old.pass } }); assert.equal((await s.get({ pass: now.pass })).ok, true, 'the card of a visit that was taken over ends nothing');
  assert.ok(PASS_MS <= 4 * 3600e3);
});
const BOX = ['1', 'S'.repeat(24), 'I'.repeat(16), 'K'.repeat(64)].join('.');
test('the key for the other devices: kept by a visit that’s open, given out only right after the PIN', async () => {
  const s = await site(), keep = (body, o) => s.call('/term/screen-copy?user=boss', { token: s.token, body: { agent: ID, ...body }, ...o });
  const r = await s.get({ verifier: PIN }); assert.deepEqual(r.copy, {}, 'none yet');
  for (const body of [{ box: BOX }, { box: BOX, pass: 'wrong' }, { box: 'x'.repeat(108), pass: r.pass }, { box: BOX + 'K', pass: r.pass }, { pass: r.pass }]) assert.equal((await keep(body)).status, 409, JSON.stringify(body));
  assert.deepEqual((await s.get({ verifier: PIN })).copy, {}); const now = await s.get({ verifier: PIN });
  assert.equal((await keep({ box: BOX, pass: now.pass })).ok, true); assert.equal((await s.get({ pass: now.pass })).ok, true, 'that uses up no pass');
  assert.deepEqual((await s.get({ verifier: PIN })).copy, { box: BOX });
  const held = [...s.hub('u:boss').ctx.storage.m]; assert.ok(held.some(([k]) => k === 'screencopy:' + ID)); assert.doesNotMatch(JSON.stringify(held), /K{20}/, 'locked once more here');
  const bad = await s.get({ verifier: BAD }), by = await s.get({ pass: (await s.get({ verifier: PIN })).pass }); assert.deepEqual([bad.copy, by.ok, by.copy], [undefined, true, undefined], 'not with a wrong PIN, and not with the pass');
  const off = await keep({ share: false }); assert.equal(off.ok, true); const p2 = await s.get({ verifier: PIN }); assert.deepEqual(p2.copy, { off: true }); assert.equal((await keep({ box: BOX, pass: p2.pass })).ok, false, 'turned off stays off');
  assert.doesNotMatch(JSON.stringify([...s.hub('u:boss').ctx.storage.m]), /"box"/); await keep({ share: true }); assert.deepEqual((await s.get({ verifier: PIN })).copy, {});
  const log = s.audit(); for (const a of ['term_screen_copy', 'term_screen_share_off', 'term_screen_share_on']) assert.ok(log.includes(a), a); assert.ok(!/K{20}|S{20}/.test(log));
  assert.equal(s.told.length, 0, 'the Mac isn’t asked for it by the Worker');
});
test('the copy goes with another PIN, another secret, and the computer', async () => {
  const fill = async (o) => { const s = await site(o), r = await s.get({ verifier: PIN }); assert.equal((await s.call('/term/screen-copy?user=boss', { token: s.token, body: { agent: ID, box: BOX, pass: r.pass } })).ok, true); return s; }, left = (s) => [...s.hub('u:boss').ctx.storage.m.keys()].filter((k) => k.startsWith('screencopy'));
  const a = await fill(), k = JSON.parse(a.env.TELEMETRY.store.get('acct:boss')); await a.env.TELEMETRY.put('acct:boss', JSON.stringify({ ...k, salt: k.salt + '1' }));
  await a.get({ verifier: PIN }); await a.env.TELEMETRY.put('acct:boss', JSON.stringify(k)); assert.equal(left(a).length, 1, 'a wrong PIN throws nothing away');
  const d = new ScreenDesk({ storage: a.hub('u:boss').ctx.storage }, null, a.env); assert.deepEqual(await d.copy(ID, 'the mark of another PIN'), {}); assert.equal(left(a).length, 0);
  const b = await fill(); b.env.ADMIN_TOKEN = 'another-secret-1234567'; const at = new ScreenDesk({ storage: b.hub('u:boss').ctx.storage }, null, b.env), c = b.hub('u:boss').ctx.storage.m.get('screencopy:' + ID); assert.deepEqual(await at.copy(ID, c.pin), {}); assert.equal(left(b).length, 0);
  const e = await fill(); await new ScreenDesk({ storage: e.hub('u:boss').ctx.storage }, () => ({ fetch: async () => {} }), e.env).drop(ID); assert.equal(left(e).length, 0);
});
test('wrong PINs count like wrong sign-ins, and lock the same way', async () => {
  const s = await site(); let r;
  for (let i = 0; i < 7; i++) { r = await s.get({ verifier: BAD, device: String(i).repeat(32) }); assert.deepEqual([r.status, r.wrong], [401, true]); }
  r = await s.get({ verifier: BAD, device: 'c'.repeat(32) }); assert.deepEqual([r.status, r.accountLocked], [423, true]);
  assert.equal((await s.get({ verifier: PIN })).status, 423, 'even with the right one');
  const d = await site(); for (let i = 0; i < 5; i++) r = await d.get({ verifier: BAD, device: 'd'.repeat(32) }); assert.equal(r.deviceLocked, true);
});
test('nobody else: an admin, no session, the admin token alone, another website', async () => {
  const s = await site();
  const made = await s.call('/auth/register', { body: { user: 'adm', verifier: PIN }, headers: { Origin: 'null' } }); assert.equal(made.ok, true, JSON.stringify(made));
  const k = JSON.parse(s.env.TELEMETRY.store.get('acct:adm')); await s.env.TELEMETRY.put('acct:adm', JSON.stringify({ ...k, role: 'admin' }));
  const adm = (await s.call('/auth/login', { body: { user: 'adm', verifier: PIN, takeover: true } })).token;
  for (const [p, body] of [['/term/screen-ticket', { agent: CID, verifier: PIN }], ['/term/ask', { agent: CID, op: 'screen' }], ['/term/screen-copy', { agent: CID, share: true }], ['/term/screen-copy', { agent: CID, box: BOX, pass: 'x' }]]) { const r = await s.call(p + '?user=adm', { token: adm, body }); assert.deepEqual([r.status, r.ownerOnly], [403, true], p); }
  assert.equal((await s.call('/term/screen-ticket?user=boss', { body: { agent: ID, verifier: PIN } })).status, 401);
  assert.equal((await s.call('/term/screen-ticket?user=boss', { headers: { Authorization: 'Bearer ' + s.env.ADMIN_TOKEN }, body: { agent: ID, verifier: PIN } })).status, 403, 'the token isn’t the PIN');
  assert.equal((await s.get({ verifier: PIN }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  for (const h of [{ token: undefined }, { headers: { Origin: 'https://evil.example' }, token: s.token }, { token: undefined, headers: { Authorization: 'Bearer ' + s.env.ADMIN_TOKEN } }]) assert.ok([401, 403].includes((await s.call('/term/screen-copy?user=boss', { body: { agent: ID, share: false }, ...h })).status));
  assert.equal(s.told.length, 0, 'the Mac never heard of any of it');
});
test('the door itself: origin, ticket, once, still the owner', async () => {
  const s = await site(), t = async () => (await s.get({ verifier: PIN })).ticket;
  const open = (ticket, h = {}) => s.call('/term/screen', { method: 'GET', headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'saints-screen, ' + ticket, ...h } });
  assert.equal((await s.call('/term/screen', { method: 'GET' })).status, 426);
  assert.equal((await open(await t(), { Origin: 'https://evil.example' })).status, 403); assert.equal((await open(await t(), { Origin: '' })).status, 403);
  assert.equal((await open('x.y')).status, 401);
  const other = await makeTicket(s.env, 'boss', ID); assert.equal((await open(other)).status, 401, 'a terminal’s ticket isn’t one');
  assert.match((await s.call('/term/ws?t=' + encodeURIComponent(await t()), { method: 'GET', headers: { Upgrade: 'websocket' } })).text, /ticket is wrong/, 'nor the other way round');
  assert.equal((await open(await makeTicket(s.env, 'boss', ID, Date.now() - 61e3, 'screen', [0, 0]))).status, 401, 'older than a minute');
  assert.equal((await open(await makeTicket(s.env, 'adm', CID, Date.now(), 'screen', [0, 0]))).status, 403);
  const k = await t(), a = JSON.parse(s.env.TELEMETRY.store.get('acct:boss')); await s.env.TELEMETRY.put('acct:boss', JSON.stringify({ ...a, epoch: 1 }));
  assert.equal((await open(k)).status, 403, 'signed out everywhere meanwhile'); assert.equal((await open(k)).status, 409, 'and a ticket works once');
  assert.equal((await s.call('/term/screen-link?c=' + 'a'.repeat(32), { method: 'GET', headers: { Upgrade: 'websocket', Authorization: 'Bearer ' + ID + '.' + 'k'.repeat(43) } })).status, 401, 'the Mac’s end takes the Mac’s key');
  assert.equal(s.told.length, 0);
});
test('what the console learns of the Mac: set up or not, an older agent, another computer, offline', async () => {
  const ask = (s) => s.call('/term/ask?user=boss', { token: s.token, body: { agent: ID, op: 'screen' } });
  assert.deepEqual((await ask(await site({ state: { screen: true, control: false, locked: true, v: '1.7.0', secret: 1 } }))).result, { screen: true, control: false, locked: true, off: false, key: false, open: false });
  const not = await ask(await site({ state: { fail: 'The screen isn’t set up on this Mac yet.', need: 'setup' } })); assert.deepEqual([not.ok, not.need], [false, 'setup']);
  const old = await site({ v: '1.6.0' }); assert.match((await ask(old)).error, /--screen$/); assert.equal((await old.get({ verifier: PIN })).old, true);
  assert.equal((await ask(await site({ os: 'Debian' }))).need, 'mac');
  const off = await (await site({ online: false })).get({ verifier: PIN }); assert.deepEqual([off.offline, !!off.pass, off.ticket], [true, true, undefined], 'the PIN doesn’t have to be typed again when it’s back');
});
test('helpers', async () => {
  const req = (p) => new Request('https://w.test', { headers: p ? { 'Sec-WebSocket-Protocol': p } : {} });
  assert.deepEqual(['saints-screen, a.b', 'saints-screen', 'a.b, saints-screen', 'saints-screen, a, b', ''].map((p) => screenTicket(req(p))), ['a.b', '', '', '', '']);
  const env = (a, c) => ({ TELEMETRY: memory({ 'acct:ivan': a, config: c || '{}' }) });
  assert.deepEqual(await Promise.all([stillOwner(env(acct()), 'ivan', [0, 0]), stillOwner(env(acct({ ownerVerified: false })), 'ivan', [0, 0]), stillOwner(env(acct()), 'ivan', undefined), stillOwner(env('null'), 'ivan', [0, 0])]), [true, false, false, false]);
});

// ---- the agent's pace ----
// A line with a speed and a distance, a Mac that makes pictures as fast as it may, a viewer that says what arrived.
const pace = (speeds, way, fps = 60) => { const r = spawnSync('python3', ['-I', '-c', `
import importlib.util, json, heapq
spec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)}); A = importlib.util.module_from_spec(spec); spec.loader.exec_module(A)
def go(speeds, way, fps):
    p, now, free, arrive, out, shown, enc = A.Pace(), 0.0, 0.0, [], [], [], 0.0
    p.fps, p.top = fps, 8e7; upto = p.upto(0); i = 0
    while now < 20:
        speed = speeds[min(len(speeds) - 1, int(now / (20 / len(speeds))))]
        while arrive and arrive[0][0] <= now:
            t, n, made = heapq.heappop(arrive); p.ack(n, now); shown.append((now, now - way / 2 - made))
        p.tune(now); upto = p.upto(now)
        if now >= enc and p.sent < upto:
            size = int(p.rate / fps / 8); p.send(size, now); i += 1
            free = max(free, now) + size * 8 / speed; heapq.heappush(arrive, (free + way, p.sent, now)); enc = max(enc + 1 / fps, now - .002)
        now += 0.001
    def part(a, b):
        s = [x for t, x in shown if a <= t < b]; s.sort()
        return {'fps': round(len(s) / (b - a), 1), 'late': round(1000 * s[len(s) // 2]), 'worst': round(1000 * s[int(len(s) * .95)])} if s else {}
    k = 20 / len(speeds)
    return [{**part(k * j + k * .5, k * (j + 1)), 'rate': 0} for j in range(len(speeds))] + [round(p.rate / 1e6, 1)]
print(json.dumps(go(${JSON.stringify(speeds)}, ${way}, ${fps})))`], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
test('the pace: a fast line gets all its pictures, a slow one short waits, and a change is followed', () => {
  const [fast] = pace([1e8], 0.04, 120); assert.ok(fast.fps > 115 && fast.worst < 60, JSON.stringify(fast));
  const [slow, rate] = pace([2e6], 0.06); assert.ok(slow.fps > 25 && slow.late < 260, JSON.stringify([slow, rate])); assert.ok(rate > 0.9 && rate < 3, 'about what the line takes: ' + rate);
  const [a, b, c] = pace([3e7, 1.5e6, 3e7], 0.05); assert.ok(a.fps > 55 && b.late < 350 && c.fps > 50, JSON.stringify([a, b, c]));
  const [far] = pace([5e7], 0.3, 60); assert.ok(far.fps > 50, 'far away: late, but all of them ' + JSON.stringify(far));
});
