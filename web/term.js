// The terminal (the shell's "ssh"): a real shell on a computer of the owner's
// or an admin's own, opened from the web app or the downloaded file.
//
// A Worker can't reach into a home network (it runs in Cloudflare's data
// centers, and a home router lets nothing in), so it goes the other way, as
// remote-desktop and tunnel tools do: a small program on the computer at home
// (agent/saints-agent.py, served at /term/agent.py) connects OUT to the Worker
// and keeps that connection open. The Worker passes the terminal between it and
// the console. On that computer, the agent can also look around its network for
// devices (an ESP32, a Raspberry Pi, a printer) and make requests to them, so
// anything running there (claude included) can work with them. For the console's
// own scan it does so only on the Wi-Fi the console is open on (see LAN_OPS).
//
//   Pairing    The shell's "agent add" asks for a code (POST /term/pair-code,
//              10 minutes, once). On the computer: python3 saints-agent.py
//              --pair CODE, which trades it for the agent's own key
//              (POST /term/pair). Only a hash of the key is kept here.
//   The agent  connects to /term/agent (WebSocket, "Authorization: Bearer
//              <id>.<key>"). Its account must still be the owner's or an
//              admin's each time it connects.
//   Terminals  POST /term/ticket gives a ticket for one computer, good for one
//              minute and one use; the console opens /term/ws?t=<ticket>.
//   One hub    TermHub, a Durable Object per account, holds the sockets of that
//              account's computers and terminals and passes messages between
//              them. Nobody else's terminals or computers are in it.
//   Texts      On a Mac that was set up for it, the owner (nobody else) reads
//              and sends that Mac's own messages: textsArgs below.
//   Wisp       A Wisp server started on one of the computers gets a wss://
//              address here, for the console's Proxy: web/wisp.js.
// Every pairing, terminal, scan and request to a device is in the Audit log.
import AGENT_PY from './agent.generated.js';
import { ScreenDesk, ScreenLink, SCREEN_AGENT, PASS_MS, screenOld, screenSetup, screenState, screenTicket, stillOwner, isMac } from './screen.js';
import { WispLink, wispPath, wispAddress, wispSecret, wispProtocol, cleanWisps, WISP_AGENT } from './wisp.js';

export const TERM_TICKET_MS = 60e3;
export const PAIR_TTL_S = 600;
export const AGENTS_MAX = 10;
const AGENT_ID_RE = /^[a-f0-9]{16}$/;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const randHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const userKey = (u) => String(u || '').trim().toLowerCase().slice(0, 40);
export function pairCode() {
  const a = crypto.getRandomValues(new Uint8Array(8));
  const s = [...a].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}
const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const cleanName = (s, fallback) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 40) || fallback;
// Same comparison time whatever the input.
async function sameHash(a, b) {
  const [x, y] = await Promise.all([sha256('cmp|' + a), sha256('cmp|' + b)]);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0 && a.length === b.length;
}

// ---- Tickets: signed, one minute, one use (the hub remembers the nonce) ----
let keyMemo = { src: '', key: null };
async function ticketKey(env) {
  const src = (env && (env.ADMIN_TOKEN || env.TERM_SECRET)) || '';
  if (!src) return null;
  if (keyMemo.src !== src) {
    const raw = await crypto.subtle.digest('SHA-256', enc.encode('gpa-term-ticket-v1|' + src));
    keyMemo = { src, key: await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) };
  }
  return keyMemo.key;
}
// p: what else the ticket is for ('cloud-start', 'cloud-stop', 'cloud-reset', 'screen'); a terminal's ticket has none.
export async function makeTicket(env, user, agent, now = Date.now(), p, v) {
  const k = await ticketKey(env); if (!k) return null;
  const body = b64u(enc.encode(JSON.stringify({ u: userKey(user), a: agent, n: randHex(12), e: now + TERM_TICKET_MS, ...(p ? { p } : {}), ...(v ? { v } : {}) })));
  return body + '.' + b64u(await crypto.subtle.sign('HMAC', k, enc.encode(body)));
}
export async function readTicket(env, ticket, now = Date.now()) {
  const k = await ticketKey(env); if (!k) return null;
  const [body, sig] = String(ticket || '').split('.');
  if (!body || !sig || body.length > 400) return null;
  let ok = false;
  try { ok = await crypto.subtle.verify('HMAC', k, unb64u(sig), enc.encode(body)); } catch (e) { return null; }
  if (!ok) return null;
  let p; try { p = JSON.parse(new TextDecoder().decode(unb64u(body))); } catch (e) { return null; }
  if (!p || typeof p.u !== 'string' || !AGENT_ID_RE.test(p.a || '') || !(p.e > now) || p.e - now > TERM_TICKET_MS + 5000) return null;
  return p;
}

// ---- The agents an account has paired (KV) ----
const agentRec = (kv, id) => kv.get('termagent:' + id, 'json');
async function agentIds(kv, user) { const l = await kv.get('termagents:' + userKey(user), 'json'); return Array.isArray(l) ? l.filter((x) => AGENT_ID_RE.test(x)) : []; }
// One Durable Object of the same class for each connection to a Wisp server (web/wisp.js).
const wispLink = (env, agent, id) => env.TERM_HUB.get(env.TERM_HUB.idFromName('w:' + agent + ':' + id));
// … and one for each visit to the owner's own Mac's screen (web/screen.js).
const screenLink = (env, agent, id) => env.TERM_HUB.get(env.TERM_HUB.idFromName('s:' + agent + ':' + id));
const hub = (env, user) => env.TERM_HUB.get(env.TERM_HUB.idFromName('u:' + userKey(user)));
const publicAgent = (r, online) => ({ id: r.id, name: r.name, host: r.host || '', os: r.os || '', at: r.at, seen: r.seen || 0, online: !!online, info: online && online.info ? online.info : null, since: online ? online.since : 0, wisp: online && online.wisp ? online.wisp : null, ...(r.cloud ? { cloud: true } : {}) });

// ---- The cloud computer ----
// A container that a second Worker (cloud/ in the repository, "saints-cloud")
// starts when you type "cloud". Inside it runs this same agent, which connects
// here like a computer at home. This Worker never calls that one: the console
// takes a one-minute ticket from here to there, and that Worker brings it back
// here (/term/cloud/redeem) to learn whose computer to start, and with which key.
// Its key is kept by the account's hub (not KV), so a container far away is
// never told no by a copy that hasn't caught up.
export function cloudUrl(env, url) {
  const set = String((env && env.CLOUD_URL) || '').trim().replace(/\/+$/, '');
  if (set) return /^https?:\/\/[^\s/]+$/.test(set) ? set : '';
  const h = url.hostname.split('.');
  return url.hostname.endsWith('.workers.dev') && h.length >= 4 ? 'https://saints-cloud.' + h.slice(1).join('.') : '';
}
const cloudKeyId = (user) => 'c-' + b64u(enc.encode(userKey(user)));

// ---- Scans are of the Wi-Fi the console is open on ----
// The console looks around its own Wi-Fi itself. A paired computer only does it
// (it sees more) when it is on that same Wi-Fi, which it checks: the console
// sends what its browser says of itself (WebRTC's one-time .local name or its
// address, and a one-time secret), and only a computer on that network can reach
// it (browser_here() in the agent). So a scan never shows where a computer
// elsewhere is, or the data center this Worker or the cloud computer runs in.
export const LAN_OPS = ['scan', 'http', 'near'];
export const LAN_AGENT = '1.2.0';   // the first agent that checks
export function cleanIce(x) {
  const word = (v) => (typeof v === 'string' && /^[A-Za-z0-9+/]{4,256}$/.test(v) ? v : '');
  const home = (h) => { const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h); if (!m || m.slice(1).some((n) => +n > 255)) return false; const [a, b] = [+m[1], +m[2]]; return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32); };
  const cands = (x && Array.isArray(x.cands) ? x.cands : []).slice(0, 12).map((c) => ({ host: String((c && c.host) || '').toLowerCase(), port: Number(c && c.port) }))
    .filter((c) => (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.local$/.test(c.host) || home(c.host)) && Number.isInteger(c.port) && c.port > 0 && c.port < 65536).slice(0, 6);
  const ufrag = word(x && x.ufrag), pwd = word(x && x.pwd);
  return cands.length && ufrag && pwd ? { cands, ufrag, pwd } : null;
}
export function atLeast(v, want) {
  const a = String(v || '0').split('.').map(Number), b = want.split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; }
  return true;
}
// ---- The owner's texts, from the Mac's own Messages (agent/saints-agent.py) ----
// They pass through here and nothing of them is kept: not in KV, not in the
// hub, not in the Audit log.
export const TEXTS_AGENT = '1.5.0';        // the first agent that does this
export const TEXTS_MORE = '1.6.0';         // … and the first with places (Find My), muting and Focus
const MORE_OPS = ['people', 'where', 'map', 'mute', 'seen', 'focus'];
export const textsOld = (rec, origin) => 'The agent on ' + rec.name + ' is older and can’t do this. On the Mac itself, in Terminal: ' + textsSetup(origin);
export const textsSetup = (origin) => 'curl -fsSLo saints-agent.py ' + origin + '/term/agent.py && python3 saints-agent.py --messages';
// Only what the agent knows, in the sizes it takes; null for anything else.
export function textsArgs(a) {
  const id = (v) => Math.max(0, Math.min(2 ** 48, Math.floor(Number(v)) || 0)), s = (v, n) => String(v == null ? '' : v).slice(0, n), what = s(a.do, 10);
  if (what === 'status') return { do: what };
  if (what === 'look') return { do: what, chat: id(a.chat), mark: s(a.mark, 40), wait: Math.max(0, Math.min(25, Number(a.wait) || 0)), limit: Math.min(200, id(a.limit) || 50) };
  if (what === 'older') return { do: what, chat: id(a.chat), before: s(a.before, 20), limit: Math.min(200, id(a.limit) || 50) };
  if (what === 'check') return { do: what, chat: id(a.chat) };
  if (what === 'chats') return { do: what, limit: Math.min(300, id(a.limit) || 80) };
  if (what === 'find') return { do: what, q: s(a.q, 120) };
  if (what === 'photo') return { do: what, id: id(a.id) };
  // Hide Alerts, and marking as read: pressed in the Mac's Messages app.
  if (what === 'mute') return { do: what, chat: id(a.chat), on: a.on === true };
  if (what === 'seen') return { do: what, chat: id(a.chat) };
  // Who shares their location with the owner (Find My). A person is an id the Mac gave.
  const who = (v) => (/^[0-9a-f]{12}$/.test(String(v || '')) ? String(v) : ''), num = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  if (what === 'people') return { do: what, wake: a.wake === true };
  if (what === 'where') return who(a.who) ? { do: what, who: who(a.who) } : null;
  if (what === 'map') {
    const mid = Array.isArray(a.mid) && a.mid.length === 2 && a.mid.every((v) => Number.isFinite(v)) ? [num(a.mid[0], -85, 85), num(a.mid[1], -180, 180)] : null;
    return { do: what, who: (Array.isArray(a.who) ? a.who : []).map(who).filter(Boolean).slice(0, 40), w: num(a.w, 80, 900), h: num(a.h, 60, 700), dark: a.dark === true, span: num(a.span, 0, 12000000), mid };
  }
  // The Focuses; with an id, that one is turned on or off.
  if (what === 'focus') return { do: what, id: s(a.id, 120), on: a.on === true };
  // (One character more than fits, so the Mac says that it's too long instead of sending a part.)
  if (what === 'send') return { do: what, text: s(a.text, 10001), chat: id(a.chat), to: s(a.to, 120), service: a.service === 'SMS' ? 'SMS' : '', ref: s(a.ref, 64) };
  return null;
}
// Why this computer may not look around for the console, or ''.
export function lanRefusal(rec, info, ice) {
  if (rec.cloud) return 'The cloud computer is in a data center: it can’t see your Wi-Fi. Type scan alone to look from this device.';
  if (!ice) return 'Scans are now of the Wi-Fi this device is on. Get the newest file (Update now), or reload the web app, and try again.';
  if (!atLeast(info && info.v, LAN_AGENT)) return 'The agent on ' + rec.name + ' is older and can’t tell whether it’s on your Wi-Fi. Download it again there and restart it.';
  return '';
}

const wispOld = (rec, origin) => (rec.cloud ? 'The cloud computer was started before it could give Wisp servers an address. Type cloud stop, wait a minute, then cloud.'
  : 'The agent on ' + rec.name + ' is older and can’t give Wisp servers an address. In its own Terminal, get the new one: curl -fsSLo saints-agent.py ' + origin + '/term/agent.py && python3 saints-agent.py --install');

// The agent, with this Worker's address in it so --server isn't needed.
export function agentScript(origin) {
  return AGENT_PY.replace(/^DEFAULT_SERVER = ''$/m, 'DEFAULT_SERVER = ' + JSON.stringify(String(origin || '').replace(/\/+$/, '')));
}

const plain = (text, status, extra) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...(extra || {}) } });

// The routes that don't use a console sign-in: the agent's download, pairing,
// the agent's own connection and a terminal's connection (by ticket).
// o: { json, mayUse(user) → still owner/admin, audit(entry) }. null = not ours.
export async function termPublic(req, env, url, o) {
  const path = url.pathname, json = o.json, kv = env && env.TELEMETRY;
  if (path === '/term/agent.py' && (req.method === 'GET' || req.method === 'HEAD')) {
    return new Response(req.method === 'HEAD' ? null : agentScript(url.origin), { headers: {
      'Content-Type': 'text/x-python; charset=utf-8', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*',
      'Content-Disposition': 'attachment; filename="saints-agent.py"', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (!['/term/pair', '/term/agent', '/term/ws', '/term/cloud/redeem', '/term/screen', '/term/screen-link'].includes(path) && !(path === '/term/wisp' && req.method === 'GET') && !path.startsWith('/wisp/')) return null;
  if (!kv || !env.TERM_HUB) return json({ ok: false, error: 'The terminal is not set up on this Worker (TERM_HUB).' }, 503);
  if (path.startsWith('/wisp/')) return wispPublic(req, env, url, o);

  if (path === '/term/pair') {
    if (req.method !== 'POST') return json({ ok: false, error: 'POST' }, 405);
    let b = {}; try { b = await req.json(); } catch (e) { /* empty */ }
    const code = cleanCode(b.code);
    if (code.length !== 8) return json({ ok: false, error: 'That isn’t a pairing code. It looks like ABCD-EFGH.' }, 400);
    const p = await kv.get('termpair:' + code, 'json');
    if (!p) return json({ ok: false, error: 'That code is unknown or used up. Type “agent add” in the shell for a new one (each works once, for 10 minutes).' }, 404);
    await kv.delete('termpair:' + code);
    if (!(await o.mayUse(p.user))) return json({ ok: false, error: 'That account may not use the terminal any more.' }, 403);
    const ids = await agentIds(kv, p.user);
    if (ids.length >= AGENTS_MAX) return json({ ok: false, error: 'That account has ' + AGENTS_MAX + ' computers already. Remove one with “agent remove”.' }, 409);
    const id = randHex(8), key = b64u(crypto.getRandomValues(new Uint8Array(32)));
    const rec = { id, user: userKey(p.user), name: cleanName(p.name || b.host, 'computer'), keyHash: await sha256('agent|' + key), at: Date.now(),
      host: cleanName(b.host, ''), os: cleanName(b.os, '') };
    await kv.put('termagent:' + id, JSON.stringify(rec));
    await kv.put('termagents:' + rec.user, JSON.stringify([...ids, id]));
    await o.audit({ route: path, action: 'term_paired', actor: rec.user, admin: rec.user, target: rec.name, meta: { agent: id, host: rec.host, os: rec.os } });
    return json({ ok: true, id, key, name: rec.name, user: rec.user, server: url.origin });
  }

  if (path === '/term/cloud/redeem') {
    // The cloud Worker, with the ticket the console brought it.
    if (req.method !== 'POST') return json({ ok: false, error: 'POST' }, 405);
    let b = {}; try { b = await req.json(); } catch (e) { /* empty */ }
    const purpose = String(b.purpose || '');
    const tk = await readTicket(env, b.ticket);
    if (!tk || !['start', 'stop', 'reset'].includes(purpose) || tk.p !== 'cloud-' + purpose) return json({ ok: false, error: 'The ticket is wrong or older than a minute. Type cloud again.' }, 401);
    if (!(await o.mayUse(tk.u))) return json({ ok: false, error: 'This account may not use the terminal.' }, 403);
    const h = hub(env, tk.u);
    const used = await h.fetch('https://hub/nonce', { method: 'POST', body: JSON.stringify({ n: tk.n, e: tk.e }) });
    if (!used.ok) return json({ ok: false, error: 'This ticket was used already.' }, 409);
    await o.audit({ route: path, action: 'term_cloud_' + purpose, actor: tk.u, admin: tk.u, target: 'cloud', meta: { agent: tk.a } });
    if (purpose !== 'start') return json({ ok: true, box: tk.a, user: tk.u });
    // A new key each start: the one an older container had stops working.
    const key = b64u(crypto.getRandomValues(new Uint8Array(32)));
    await h.fetch('https://hub/cloud-set', { method: 'POST', body: JSON.stringify({ id: tk.a, keyHash: await sha256('agent|' + key) }) });
    return json({ ok: true, box: tk.a, user: tk.u, name: 'cloud', key: cloudKeyId(tk.u) + '.' + key, server: url.origin });
  }

  if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return plain('This address is for WebSocket connections.', 426);

  if (path === '/term/screen') return screenPublic(req, env, url, o);
  if (path === '/term/agent' || path === '/term/wisp' || path === '/term/screen-link') {
    const who = await agentOf(req, env, o);
    if (who.no) return who.no;
    const h = new Headers(req.headers);
    h.delete('Authorization'); h.set('X-Term-Agent', who.id);
    if (path === '/term/wisp') {   // the computer's end of a connection to its Wisp server
      const id = url.searchParams.get('c') || '';
      if (!/^[a-f0-9]{32}$/.test(id)) return plain('Which connection?', 400);
      h.set('X-Term-Role', 'wisp'); h.set('X-Term-Side', 'ag');
      return wispLink(env, who.id, id).fetch(new Request('https://hub/wisp', { headers: h }));
    }
    if (path === '/term/screen-link') {   // the Mac's end of a visit to its screen
      const id = url.searchParams.get('c') || '';
      if (!/^[a-f0-9]{32}$/.test(id) || !o.isOwner(who.user)) return plain('Which visit?', 400);
      h.set('X-Term-Role', 'screen'); h.set('X-Term-Side', 'ag');
      return screenLink(env, who.id, id).fetch(new Request('https://hub/screen', { headers: h }));
    }
    h.set('X-Term-Role', 'agent'); h.set('X-Term-Name', encodeURIComponent(who.name)); h.set('X-Term-Origin', url.origin);
    return hub(env, who.user).fetch(new Request('https://hub/agent', { headers: h }));
  }

  // path === '/term/ws': a terminal in the console
  const tk = await readTicket(env, url.searchParams.get('t'));
  if (!tk || tk.p) return plain('The ticket is wrong or older than a minute. Open the terminal again.', 401);
  if (!(await o.mayUse(tk.u))) return plain('This account may not use the terminal.', 403);
  const h = new Headers(req.headers);
  h.set('X-Term-Role', 'client'); h.set('X-Term-Agent', tk.a); h.set('X-Term-Nonce', tk.n); h.set('X-Term-Exp', String(tk.e));
  return hub(env, tk.u).fetch(new Request('https://hub/client', { headers: h }));
}

// The viewer's end of a visit to the owner's Mac (web/screen.js): by a ticket that the PIN got.
async function screenPublic(req, env, url, o) {
  const from = req.headers.get('Origin') || '';
  if (from !== url.origin && from !== 'null' && from !== 'file://') return plain('This opens in the Saints Service web app and the downloaded file.', 403);
  const tk = await readTicket(env, screenTicket(req));
  if (!tk || tk.p !== 'screen') return plain('The ticket is wrong or older than a minute.', 401);
  const used = await hub(env, tk.u).fetch('https://hub/nonce', { method: 'POST', body: JSON.stringify({ n: tk.n, e: tk.e }) });
  if (!used.ok) return plain('This ticket was used already.', 409);
  const rec = await agentRec(env.TELEMETRY, tk.a);
  if (!o.isOwner(tk.u) || !rec || rec.user !== tk.u || !(await stillOwner(env, tk.u, tk.v))) return plain('Only the owner can open this.', 403);
  const id = randHex(16), h = new Headers({ Upgrade: 'websocket', 'X-Term-Role': 'screen', 'X-Term-Side': 'cl', 'X-Term-Visit': encodeURIComponent(JSON.stringify({ user: tk.u, v: tk.v, agent: rec.id, name: rec.name })) });
  const res = await screenLink(env, rec.id, id).fetch(new Request('https://hub/screen', { headers: h }));
  if (res.status !== 101) return res;
  const r = await (await hub(env, tk.u).fetch('https://hub/screen-open', { method: 'POST', body: JSON.stringify({ agent: rec.id, id }) })).json().catch(() => ({}));
  if (!r.ok) { const ws = res.webSocket; ws.accept(); ws.close(1013, 'offline'); return plain('The Mac isn’t connected.', 503); }
  await o.audit({ route: '/term/screen', action: 'term_screen', actor: tk.u, admin: tk.u, target: rec.name, meta: { agent: rec.id } });
  o.opened(rec);
  return res;
}

// Which computer is connecting, by its key: { id, user, name }, or { no: why not }.
async function agentOf(req, env, o) {
  const auth = (req.headers.get('Authorization') || '').trim();
  const cm = /^Bearer\s+c-([A-Za-z0-9_-]{1,80})\.([A-Za-z0-9_-]{20,80})$/.exec(auth);
  if (cm) {   // the cloud computer: its key is checked by the account's hub
    let user = ''; try { user = userKey(new TextDecoder().decode(unb64u(cm[1]))); } catch (e) { /* not ours */ }
    if (!user) return { no: plain('The cloud computer’s key is wrong.', 401) };
    const ok = await (await hub(env, user).fetch('https://hub/cloud-auth', { method: 'POST', body: JSON.stringify({ keyHash: await sha256('agent|' + cm[2]) }) })).json().catch(() => ({}));
    if (!ok.id) return { no: plain('This cloud computer’s key is old (a newer one was started). It stops now.', 401) };
    if (!(await o.mayUse(user))) return { no: plain('This account may not use the terminal any more.', 403) };
    return { id: ok.id, user, name: 'cloud' };
  }
  const m = /^Bearer\s+([a-f0-9]{16})\.([A-Za-z0-9_-]{20,80})$/.exec(auth);
  if (!m) return { no: plain('The agent’s key is missing.', 401) };
  const rec = await agentRec(env.TELEMETRY, m[1]);
  if (!rec || !(await sameHash(await sha256('agent|' + m[2]), rec.keyHash))) return { no: plain('This computer isn’t paired (or was removed). Pair it again: saints-agent.py --pair CODE', 401) };
  if (!(await o.mayUse(rec.user))) return { no: plain('The account this computer is paired with may not use the terminal any more.', 403) };
  return { id: rec.id, user: rec.user, name: rec.name };
}

// wss://…/wisp/<address>/: the Proxy's way to the Wisp server on a computer.
// Opened as a page (or asked by the console), it says how that server is doing.
async function wispPublic(req, env, url, o) {
  const at = wispPath(url.pathname), nowhere = () => o.json({ ok: false, wisp: false, error: 'There’s no Wisp server at this address. It may have been changed (wisp new).' }, 404);
  const rec = at && (await agentRec(env.TELEMETRY, at.id));
  if (!rec || !(await o.mayUse(rec.user))) return nowhere();
  const ws = (req.headers.get('Upgrade') || '').toLowerCase() === 'websocket', id = ws ? randHex(16) : '';
  const r = await (await hub(env, rec.user).fetch('https://hub/wisp-open', { method: 'POST', body: JSON.stringify({ agent: at.id, secret: at.secret, id, proto: ws ? wispProtocol(req.headers.get('Sec-WebSocket-Protocol')) : '' }) })).json().catch(() => ({}));
  if (!r.known) return nowhere();
  const why = !r.online ? 'The computer this Wisp server runs on isn’t connected (asleep, off, or its agent isn’t running).' : !r.running ? 'No Wisp server is running on that computer right now. Type wisp in the shell to start one.' : '';
  if (!ws) return o.json({ ok: !why, wisp: true, online: !!r.online, running: !!r.running, ...(why ? { error: why } : { say: 'This is a Wisp server’s address. Put it in the Proxy tab: ' + wispAddress(url.origin, at.id, at.secret) }) });
  if (why) return o.json({ ok: false, wisp: true, error: why }, 503);
  if (r.log) await o.audit({ route: '/wisp/', action: 'term_wisp', actor: rec.user, admin: rec.user, target: rec.name, meta: { agent: rec.id } });
  const h = new Headers(req.headers);
  h.set('X-Term-Role', 'wisp'); h.set('X-Term-Side', 'cl'); h.set('X-Term-Agent', at.id);
  return wispLink(env, at.id, id).fetch(new Request('https://hub/wisp', { headers: h }));
}

// The routes behind the console's sign-in (worker.js checks it first: a
// verified owner or admin, from the web app or the downloaded file).
// o: { who, owner, json, audit(entry), safeUrl(url) }
export async function termApi(req, env, url, o) {
  const path = url.pathname, json = o.json, kv = env && env.TELEMETRY, me = userKey(o.who);
  if (!env.TERM_HUB) return json({ ok: false, error: 'The terminal is not set up on this Worker (TERM_HUB).' }, 503);
  let b = {};
  if (req.method === 'POST') { try { b = await req.json(); } catch (e) { b = {}; } }
  const audit = (action, target, meta) => o.audit({ route: path, action, actor: me, admin: me, target, meta });
  const status = async () => {
    let d; try { d = await (await hub(env, me).fetch('https://hub/status')).json(); } catch (e) { return { agents: [] }; }
    // (Each computer's Wisp address, and what runs behind it.)
    for (const a of d.agents || []) a.wisp = a.secret ? { url: wispAddress(url.origin, a.id, a.secret), list: a.wisps || [] } : null;
    return d;
  };
  const mine = async (id) => { if (!AGENT_ID_RE.test(String(id || ''))) return null; const r = await agentRec(kv, id); return r && r.user === me ? r : null; };
  // "home" or an id: one of this account's computers (the only one, or the only online one, when none is named).
  async function pick(want) {
    const recs = (await Promise.all((await agentIds(kv, me)).map((id) => agentRec(kv, id)))).filter(Boolean);
    const on = new Map(((await status()).agents || []).map((a) => [a.id, a]));
    const w = String(want || '').trim().toLowerCase();
    let r = null;
    if (w) r = recs.find((x) => x.id === w) || recs.find((x) => x.name.toLowerCase() === w) || recs.find((x) => (x.host || '').toLowerCase() === w) || recs.find((x) => x.name.toLowerCase().startsWith(w));
    else {
      // No name: the only computer (or the only one online), counting the cloud one only when there's nothing else.
      const homes = recs.filter((x) => !x.cloud), pool = homes.length ? homes : recs;
      r = pool.filter((x) => on.has(x.id)).length === 1 ? pool.find((x) => on.has(x.id)) : pool.length === 1 ? pool[0] : null;
    }
    if (!r) {
      const e = new Error(!recs.length ? 'No computer is paired yet. Type “agent add” to pair one.' : w ? 'There’s no computer called “' + want + '”. Type “agents” to see them.' : 'Which computer? Type “agents” to see them, then for example: ssh ' + recs[0].name);
      e.status = 404; throw e;
    }
    return { rec: r, online: on.get(r.id) || null };
  }
  try {
    if (path === '/term/agents' && req.method === 'GET') {
      const recs = (await Promise.all((await agentIds(kv, me)).map((id) => agentRec(kv, id)))).filter(Boolean);
      const on = new Map(((await status()).agents || []).map((a) => [a.id, a]));
      return json({ ok: true, agents: recs.map((r) => publicAgent(r, on.get(r.id))), max: AGENTS_MAX });
    }
    if (path === '/term/pair-code' && req.method === 'POST') {
      const cid = await kv.get('termcloud:' + me);
      if ((await agentIds(kv, me)).filter((x) => x !== cid).length >= AGENTS_MAX) return json({ ok: false, error: 'You have ' + AGENTS_MAX + ' computers already. Remove one first: agent remove <name>' }, 409);
      const code = pairCode();
      await kv.put('termpair:' + cleanCode(code), JSON.stringify({ user: me, name: cleanName(b.name, ''), at: Date.now() }), { expirationTtl: PAIR_TTL_S });
      await audit('term_pair_code', cleanName(b.name, '') || null);
      return json({ ok: true, code, expires: Date.now() + PAIR_TTL_S * 1000, script: url.origin + '/term/agent.py', server: url.origin });
    }
    if (path === '/term/forget' && req.method === 'POST') {
      const r = await mine(b.id); if (!r) return json({ ok: false, error: 'There’s no such computer.' }, 404);
      await kv.delete('termagent:' + r.id);
      if (r.cloud) { await kv.delete('termcloud:' + me); await hub(env, me).fetch('https://hub/cloud-set', { method: 'POST', body: JSON.stringify({ id: '', keyHash: '' }) }).catch(() => {}); }
      await kv.put('termagents:' + me, JSON.stringify((await agentIds(kv, me)).filter((x) => x !== r.id)));
      await hub(env, me).fetch('https://hub/kick', { method: 'POST', body: JSON.stringify({ agent: r.id }) }).catch(() => {});
      await audit('term_removed', r.name, { agent: r.id });
      return json({ ok: true, name: r.name });
    }
    if (path === '/term/ticket' && req.method === 'POST') {
      const { rec, online } = await pick(b.agent);
      const ticket = await makeTicket(env, me, rec.id);
      if (!ticket) return json({ ok: false, error: 'The Worker has no ADMIN_TOKEN, which signs terminal tickets.' }, 503);
      await audit('term_open', rec.name, { agent: rec.id, run: b.run ? String(b.run).slice(0, 80) : undefined });
      return json({ ok: true, ticket, ws: url.origin.replace(/^http/, 'ws') + '/term/ws?t=' + encodeURIComponent(ticket), agent: publicAgent(rec, online) });
    }
    if (path === '/term/ask' && req.method === 'POST') {
      const op = String(b.op || '');
      if (!['scan', 'http', 'near', 'sessions', 'info', 'tools', 'plan', 'save', 'wisp', 'wisp-stop', 'messages', 'screen'].includes(op)) return json({ ok: false, error: 'unknown op' }, 400);
      // The texts on a Mac are the owner's alone: no admin gets here, not even with a Mac of their own.
      if (op === 'messages' && !o.owner) return json({ ok: false, ownerOnly: true, error: 'Texts are only for the owner.' }, 403);
      if (op === 'screen' && !o.owner) return json({ ok: false, ownerOnly: true, error: 'The screen is only for the owner.' }, 403);
      const { rec, online } = await pick(b.agent);
      if (!online) return json({ ok: false, offline: true, error: rec.name + ' isn’t connected. Start the agent there: python3 saints-agent.py' }, 409);
      const args = b.args && typeof b.args === 'object' ? b.args : {};
      if (LAN_OPS.includes(op)) {
        args.ice = cleanIce(args.ice);
        const why = lanRefusal(rec, online.info, args.ice);
        if (why) return json({ ok: false, near: false, error: why }, 409);
      }
      if (op === 'http') { let host = ''; try { host = new URL(String(args.url || '')).host; } catch (e) { /* the agent says why */ } await audit('term_lan', host || String(args.url || '').slice(0, 80), { agent: rec.id, method: String(args.method || 'GET').slice(0, 8) }); }
      if (op === 'scan') await audit('term_scan', rec.name, { agent: rec.id });
      if (op === 'messages') {
        if (rec.cloud || !/^(macOS|Darwin)/i.test((online.info && online.info.os) || '')) return json({ ok: false, error: 'Texts work only through a Mac: it has the Messages app.' }, 409);
        const q = textsArgs(args);
        if (!q) return json({ ok: false, error: 'unknown' }, 400);
        if (!atLeast(online.info.v, MORE_OPS.includes(q.do) ? TEXTS_MORE : TEXTS_AGENT)) return json({ ok: false, old: true, error: textsOld(rec, url.origin) }, 409);
        // (That they were opened is in the Audit log, once per visit. Never with whom, or what was said.)
        if (q.do === 'look' && !q.mark) await audit('term_texts', rec.name, { agent: rec.id });
        if (q.do === 'focus' && q.id) await audit('term_focus', rec.name, { agent: rec.id });
        const r = await hub(env, me).fetch('https://hub/ask', { method: 'POST', body: JSON.stringify({ agent: rec.id, op, args: q, wait: q.do === 'send' ? 58000 : 45000 }) });
        const d = await r.json().catch(() => ({ ok: false, error: 'The computer’s answer was garbled.' }));
        // (No answer to a text that was to be sent: it may have gone out.)
        if (q.do === 'send' && !d.ok && !d.offline) d.unsure = d.lost = true;
        return json(d.ok && d.result && d.result.fail ? { ok: false, ...d.result, error: d.result.fail } : d, r.status);
      }
      if (op === 'screen') {   // is it set up there?
        if (!isMac(rec, online)) return json({ ok: false, need: 'mac', error: 'Only a Mac’s screen can be shown.' }, 409);
        if (!atLeast(online.info.v, SCREEN_AGENT)) return json({ ok: false, old: true, need: 'setup', error: screenOld(rec, url.origin) }, 409);
        const r = await (await hub(env, me).fetch('https://hub/ask', { method: 'POST', body: JSON.stringify({ agent: rec.id, op, args: {}, wait: 25000 }) })).json().catch(() => ({ ok: false, error: 'The Mac’s answer was garbled.' }));
        if (!r.ok || r.result.fail) return json({ ok: false, need: r.ok ? r.result.need : undefined, error: r.ok ? r.result.fail : r.error }, 200);
        return json({ ok: true, result: screenState(r.result), setup: screenSetup(url.origin) });
      }
      if (op.startsWith('wisp') && !atLeast(online.info && online.info.v, WISP_AGENT)) return json({ ok: false, old: true, error: wispOld(rec, url.origin) }, 409);
      const r = await hub(env, me).fetch('https://hub/ask', { method: 'POST', body: JSON.stringify({ agent: rec.id, op, args, wait: op === 'scan' ? 40000 : op === 'save' ? 60000 : 25000 }) });
      const d = await r.json().catch(() => ({ ok: false, error: 'The computer’s answer was garbled.' }));
      return json({ ...d, agent: publicAgent(rec, online) }, r.status);
    }
    // The Mac's screen key for the owner's other devices (web/screen.js): kept by a device that has it, or turned off and on.
    const pinMark = () => sha256('screen-copy|' + o.session.pin), copies = async (d) => (await hub(env, me).fetch('https://hub/screen-copy', { method: 'POST', body: JSON.stringify(d) })).json().catch(() => ({}));
    if (path === '/term/screen-copy' && req.method === 'POST') {
      if (!o.owner || !o.session) return json({ ok: false, ownerOnly: true, error: 'The screen is only for the owner, signed in with the PIN.' }, 403);
      const { rec } = await pick(b.agent);
      const r = await copies({ agent: rec.id, ...(typeof b.share === 'boolean' ? { share: b.share } : { box: String(b.box || '-').slice(0, 200), pass: String(b.pass || '').slice(0, 100), sid: o.session.sid, pin: await pinMark() }) });
      if (r.ok) await audit(typeof b.share !== 'boolean' ? 'term_screen_copy' : b.share ? 'term_screen_share_on' : 'term_screen_share_off', rec.name, { agent: rec.id });
      return json({ ok: !!r.ok }, r.ok ? 200 : 409);
    }
    // A way to the Mac's screen: the owner, with a session, and with the PIN typed just now (or the pass of a visit that broke off).
    if (path === '/term/screen-ticket' && req.method === 'POST') {
      if (!o.owner || !o.session) return json({ ok: false, ownerOnly: true, error: 'The screen is only for the owner, signed in with the PIN.' }, 403);
      const { rec, online } = await pick(b.agent);
      if (!isMac(rec, online)) return json({ ok: false, need: 'mac', error: 'Only a Mac’s screen can be shown.' }, 409);
      const desk = async (d) => (await (await hub(env, me).fetch('https://hub/screen-pass', { method: 'POST', body: JSON.stringify({ agent: rec.id, sid: o.session.sid, ...d }) })).json().catch(() => ({}))).pass || '';
      let pass = '', copy;
      if (b.pass) {
        pass = await desk({ pass: String(b.pass).slice(0, 100) });
        if (!pass) return json({ ok: false, pin: true, error: 'Type your PIN again.' }, 401);
      } else {
        const no = await o.checkPin(b); if (no) return no;
        pass = await desk({ until: Date.now() + PASS_MS });
        copy = await copies({ agent: rec.id, pin: await pinMark() });
      }
      if (!online) return json({ ok: false, offline: true, pass, copy, error: rec.name + ' isn’t connected: it’s off, asleep, or its agent isn’t running.' }, 409);
      if (!atLeast(online.info && online.info.v, SCREEN_AGENT)) return json({ ok: false, old: true, need: 'setup', error: screenOld(rec, url.origin) }, 409);
      const ticket = await makeTicket(env, me, rec.id, Date.now(), 'screen', o.session.v);
      if (!ticket) return json({ ok: false, error: 'The Worker has no ADMIN_TOKEN, which signs tickets.' }, 503);
      return json({ ok: true, ticket, pass, copy, ws: url.origin.replace(/^http/, 'ws') + '/term/screen', agent: publicAgent(rec, online) });
    }
    if (path === '/term/screen-leave' && req.method === 'POST') {   // closed by hand: the pass is over too
      if (!o.owner || !o.session) return json({ ok: false }, 403);
      await hub(env, me).fetch('https://hub/screen-leave', { method: 'POST', body: JSON.stringify({ pass: String(b.pass || '').slice(0, 100), sid: o.session.sid }) });
      return json({ ok: true });
    }
    if (path === '/term/wisp-new' && req.method === 'POST') {
      const { rec, online } = await pick(b.agent);
      const d = await (await hub(env, me).fetch('https://hub/wisp-new', { method: 'POST', body: JSON.stringify({ agent: rec.id, origin: url.origin }) })).json();
      await audit('term_wisp_new', rec.name, { agent: rec.id });
      return json({ ok: true, url: d.url, agent: publicAgent(rec, online) });
    }
    if (path === '/term/net' && req.method === 'POST') return json(await workerNet(req, b, o, audit));
    if (path === '/term/cloud' && req.method === 'POST') {
      const op = String(b.op || 'status'), where = cloudUrl(env, url);
      let id = await kv.get('termcloud:' + me), rec = id ? await agentRec(kv, id) : null;
      if (rec && (rec.user !== me || !rec.cloud)) rec = null;
      const on = rec ? (((await status()).agents || []).find((a) => a.id === rec.id) || null) : null;
      if (op === 'status') return json({ ok: true, url: where, agent: rec ? publicAgent(rec, on) : null });
      if (op === 'stop') {
        if (!on) {
          // Nothing here to tell. But with a Wisp server on it, the cloud Worker may be about to start it again: the console tells that one.
          const ticket = rec && where ? await makeTicket(env, me, rec.id, Date.now(), 'cloud-stop') : '';
          return json({ ok: true, stopped: true, ...(ticket ? { url: where, ticket } : {}) });
        }
        await hub(env, me).fetch('https://hub/shutdown', { method: 'POST', body: JSON.stringify({ agent: rec.id, save: b.save !== false }) });
        await audit('term_cloud_stop', 'cloud', { agent: rec.id, save: b.save !== false });
        return json({ ok: true, stopping: true });
      }
      if (op !== 'start' && op !== 'reset') return json({ ok: false, error: 'unknown op' }, 400);
      if (!where) return json({ ok: false, setup: true, error: 'The cloud computer isn’t set up on this Worker (CLOUD_URL).' }, 503);
      if (!rec) {
        id = randHex(8);
        rec = { id, user: me, name: 'cloud', cloud: true, at: Date.now(), host: '', os: '' };
        await kv.put('termagent:' + id, JSON.stringify(rec));
        await kv.put('termagents:' + me, JSON.stringify([...(await agentIds(kv, me)).filter((x) => x !== id), id]));
        await kv.put('termcloud:' + me, id);
      }
      if (op === 'start' && on) return json({ ok: true, online: true, url: where, agent: publicAgent(rec, on) });
      if (op === 'reset' && on) await hub(env, me).fetch('https://hub/shutdown', { method: 'POST', body: JSON.stringify({ agent: rec.id, save: false }) });
      const ticket = await makeTicket(env, me, rec.id, Date.now(), 'cloud-' + op);
      if (!ticket) return json({ ok: false, error: 'The Worker has no ADMIN_TOKEN, which signs terminal tickets.' }, 503);
      return json({ ok: true, url: where, ticket, agent: publicAgent(rec, on) });
    }
    return json({ ok: false, error: 'not found' }, 404);
  } catch (e) {
    return json({ ok: false, error: e.status ? e.message : 'Something went wrong. Try again.' }, e.status || 500);
  }
}

// ---- What the Worker itself can do from its data center ----
// A Worker is not a computer with a shell: no programs, no files, no way into
// private networks. It can make requests to the public internet, though, so
// these are its commands: where, dig, curl, tcping.
async function workerNet(req, b, o, audit) {
  const op = String(b.op || ''), cf = req.cf || {};
  if (op === 'where') {
    return { ok: true, where: { colo: cf.colo || '', city: cf.city || '', region: cf.region || '', country: cf.country || '', asn: cf.asn || 0, org: cf.asOrganization || '',
      you: req.headers.get('CF-Connecting-IP') || '', http: cf.httpProtocol || '', tls: cf.tlsVersion || '', time: new Date().toISOString() } };
  }
  if (op === 'dig') {
    const name = String(b.name || '').trim().toLowerCase().replace(/\.+$/, ''), type = String(b.type || 'A').toUpperCase();
    if (!/^[a-z0-9_.-]{1,253}$/.test(name) || !/^(A|AAAA|CNAME|MX|TXT|NS|SOA|CAA|SRV|PTR|HTTPS)$/.test(type)) return { ok: false, error: 'Like: dig example.com, dig example.com MX' };
    const t0 = Date.now();
    const r = await fetch('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(name) + '&type=' + type, { headers: { Accept: 'application/dns-json' } });
    const d = await r.json().catch(() => null);
    if (!d) return { ok: false, error: 'The DNS server didn’t answer.' };
    return { ok: true, dns: { name, type, status: d.Status, ms: Date.now() - t0, answers: (d.Answer || []).slice(0, 40).map((a) => ({ name: a.name, ttl: a.TTL, type: a.type, data: String(a.data).slice(0, 500) })) } };
  }
  if (op === 'curl') {
    const method = String(b.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) return { ok: false, error: 'The Worker only reads: GET or HEAD.' };
    const target = o.safeUrl ? o.safeUrl(String(b.url || '')) : null;
    if (!target) return { ok: false, error: 'Only public http(s) addresses. For a device at home, use: lan get http://192.168.1.50/' };
    await audit('term_curl', String(target).slice(0, 200));
    const t0 = Date.now();
    let r;
    try { r = await fetch(String(target), { method, redirect: 'manual', headers: { 'User-Agent': 'saints-service-worker/1 (curl)' }, signal: AbortSignal.timeout(15000) }); }
    catch (e) { return { ok: false, error: 'No answer: ' + String((e && e.message) || e).slice(0, 200) }; }
    const ms = Date.now() - t0, headers = [...r.headers].slice(0, 40);
    let body = '';
    if (method === 'GET' && r.body) {
      const reader = r.body.getReader(), parts = []; let n = 0;
      while (n < 65536) { const { value, done } = await reader.read(); if (done) break; parts.push(value); n += value.length; }
      try { await reader.cancel(); } catch (e) { /* done */ }
      const all = new Uint8Array(Math.min(n, 65536)); let off = 0; for (const p of parts) { all.set(p.subarray(0, all.length - off), off); off += p.length; if (off >= all.length) break; }
      body = new TextDecoder('utf-8', { fatal: false }).decode(all);
    }
    return { ok: true, http: { url: String(target), status: r.status, statusText: r.statusText, ms, headers, body, cut: body.length >= 65000 } };
  }
  if (op === 'tcp') {
    const host = String(b.host || '').trim(), port = Number(b.port || 443);
    if (!/^[a-z0-9.-]{1,253}$/i.test(host) || !(port >= 1 && port <= 65535) || port === 25) return { ok: false, error: 'Like: tcping example.com 443' };
    if (!o.safeUrl || !o.safeUrl('http://' + host + '/')) return { ok: false, error: 'Only public addresses.' };
    let connect;
    try { ({ connect } = await import('cloudflare:sockets')); } catch (e) { return { ok: false, error: 'This Worker can’t open connections.' }; }
    const times = [];
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      try {
        const s = connect({ hostname: host, port });
        await Promise.race([s.opened, new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 5000))]);
        times.push(Date.now() - t0); s.close().catch(() => {});
      } catch (e) { times.push(null); }
    }
    return { ok: true, tcp: { host, port, times } };
  }
  return { ok: false, error: 'unknown op' };
}

// ---- The hub: one per account ----
// Sockets are tagged a:<agent id> (a computer) and c:<client id> (a terminal
// in the console; also ca:<agent id>, the computer it talks to). With the
// hibernation API the hub sleeps between messages and keeps the sockets open;
// pings are answered without waking it.
export class TermHub {
  static log = null;   // (env, entry): the Audit log, from worker.js
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.asks = new Map(); this.wispLogged = new Map(); this.link = new WispLink(ctx);
    this.screen = new ScreenLink(ctx, env, TermHub.log); this.desk = new ScreenDesk(ctx, (agent, id) => screenLink(env, agent, id), env);
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}')); } catch (e) { /* older runtime */ }
  }
  sockets(tag) { try { return this.ctx.getWebSockets(tag); } catch (e) { return []; } }
  // A ticket works once: its nonce is kept until it would have expired anyway.
  async useNonce(nonce, exp) {
    if (!/^[a-f0-9]{24}$/.test(String(nonce || ''))) return false;
    const seen = (await this.ctx.storage.get('nonces')) || {}, now = Date.now();
    if (seen[nonce]) return false;
    for (const k of Object.keys(seen)) if (seen[k] < now) delete seen[k];
    seen[nonce] = Number(exp || 0) + 5000; await this.ctx.storage.put('nonces', seen);
    return true;
  }
  att(ws) { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } }
  // The computer's connection: its newest. One that died without a word (the
  // computer slept, its Wi-Fi changed) stays in the list for a long time after
  // it's closed here, and whatever is sent to it is lost.
  agentSockets(tag) { return this.sockets(tag).filter((ws) => !this.att(ws).gone && !(ws.readyState > 1)); }
  agentSocket(id) { return this.agentSockets('a:' + id).reduce((best, ws) => (!best || this.att(ws).since >= this.att(best).since ? ws : best), null); }
  replace(ws, code, why) { try { ws.serializeAttachment({ ...this.att(ws), gone: true }); } catch (e) { /* closed */ } try { ws.close(code, why); } catch (e) { /* gone */ } }
  send(ws, m) { try { ws.send(typeof m === 'string' ? m : JSON.stringify(m)); return true; } catch (e) { return false; } }
  toClients(agent, m) { for (const ws of this.sockets('ca:' + agent)) this.send(ws, m); }
  // The secret in a computer's Wisp address, made the first time it connects (fresh: another one).
  async wispSecret(agent, fresh) {
    const all = (await this.ctx.storage.get('wisp')) || {};
    if (!all[agent] || fresh) { all[agent] = wispSecret(); await this.ctx.storage.put('wisp', all); }
    return all[agent];
  }
  async wispSay(agent, ws) {   // to the terminals on that computer: what runs there, and its address
    const a = this.att(ws), secret = await this.wispSecret(agent);
    return { t: 'wisp', url: a.origin ? wispAddress(a.origin, agent, secret) : '', list: a.wisps || [] };
  }
  async fetch(req) {
    const u = new URL(req.url), role = req.headers.get('X-Term-Role');
    if (role === 'wisp') return this.link.join(req, req.headers.get('X-Term-Side'));
    if (role === 'screen') return this.screen.join(req, req.headers.get('X-Term-Side'));
    if (u.pathname === '/screen-end') { const { code, why } = await req.json().catch(() => ({})); this.screen.finish(code, why); return Response.json({ ok: true }); }
    if (u.pathname === '/screen-pass') {
      const { agent, sid, pass, until } = await req.json().catch(() => ({}));
      return Response.json({ pass: pass ? await this.desk.use(pass, agent, sid) : await this.desk.pass(agent, sid, until) });
    }
    if (u.pathname === '/screen-open') {
      const { agent, id } = await req.json().catch(() => ({})), ws = this.agentSocket(agent);
      if (ws) await this.desk.open(agent, id);
      return Response.json({ ok: !!ws && this.send(ws, { t: 'screen-open', id }) });
    }
    if (u.pathname === '/screen-copy') {   // the key for the owner's other devices, locked with the PIN
      const { agent, pin, sid, pass, box, share } = await req.json().catch(() => ({}));
      if (share != null) { await this.desk.share(agent, share === true); return Response.json({ ok: true }); }
      return Response.json(box ? { ok: await this.desk.keep(agent, sid, pass, pin, String(box)) } : await this.desk.copy(agent, pin));
    }
    if (u.pathname === '/screen-leave') { const { pass, sid } = await req.json().catch(() => ({})); await this.desk.leave(pass, sid); return Response.json({ ok: true }); }
    if (u.pathname === '/status') {
      const all = (await this.ctx.storage.get('wisp')) || {};
      return Response.json({ agents: this.agentSockets('agent').map((ws) => { const a = this.att(ws); return { id: a.id, since: a.since, info: a.info || null, wisps: a.wisps || [], secret: a.info && atLeast(a.info.v, WISP_AGENT) ? all[a.id] || '' : '' }; }) });
    }
    if (u.pathname === '/wisp-open') {
      const { agent, secret, id, proto } = await req.json().catch(() => ({}));
      const all = (await this.ctx.storage.get('wisp')) || {};
      if (!all[agent] || !(await sameHash(String(secret || ''), all[agent]))) return Response.json({ known: false });
      const ws = this.agentSocket(agent), running = !!ws && (this.att(ws).wisps || []).length > 0;
      if (id && running) this.send(ws, { t: 'wisp-open', id, p: proto || '' });
      // In the Audit log at most every 10 minutes: a proxy connects again whenever it likes.
      const log = !!id && running && !(this.wispLogged.get(agent) > Date.now() - 600e3);
      if (log) this.wispLogged.set(agent, Date.now());
      return Response.json({ known: true, online: !!ws, running, log });
    }
    if (u.pathname === '/wisp-new') {
      const { agent, origin } = await req.json().catch(() => ({}));
      const url = wispAddress(origin, agent, await this.wispSecret(agent, true)), ws = this.agentSocket(agent);
      if (ws) { this.send(ws, { t: 'wisp', url, drop: true }); this.toClients(agent, await this.wispSay(agent, ws)); }
      return Response.json({ url });
    }
    if (u.pathname === '/kick') {
      const { agent } = await req.json().catch(() => ({}));
      for (const ws of this.sockets('a:' + agent)) this.replace(ws, 4001, 'removed');
      this.toClients(agent, { t: 'agent', online: false, removed: true });
      await this.desk.drop(agent);
      const all = await this.ctx.storage.get('wisp');
      if (all && all[agent]) { delete all[agent]; await this.ctx.storage.put('wisp', all); }
      return Response.json({ ok: true });
    }
    if (u.pathname === '/nonce') {
      const { n, e } = await req.json().catch(() => ({}));
      return (await this.useNonce(n, e)) ? Response.json({ ok: true }) : Response.json({ ok: false }, { status: 409 });
    }
    if (u.pathname === '/cloud-set') {
      const { id, keyHash } = await req.json().catch(() => ({}));
      if (id && !AGENT_ID_RE.test(id)) return Response.json({ ok: false }, { status: 400 });
      await this.ctx.storage.put('cloud', { id: id || '', keyHash: keyHash || '', at: Date.now() });
      // An older container still connected has the old key: it goes.
      if (id) for (const ws of this.sockets('a:' + id)) this.replace(ws, 4000, 'replaced');
      return Response.json({ ok: true });
    }
    if (u.pathname === '/cloud-auth') {
      const { keyHash } = await req.json().catch(() => ({}));
      const c = (await this.ctx.storage.get('cloud')) || {};
      return Response.json(c.id && c.keyHash && keyHash && (await sameHash(String(keyHash), c.keyHash)) ? { id: c.id } : {});
    }
    if (u.pathname === '/shutdown') {
      const { agent, save } = await req.json().catch(() => ({}));
      const ws = this.agentSocket(agent);
      return Response.json({ ok: !!ws && this.send(ws, { t: 'shutdown', save: !!save }) });
    }
    if (u.pathname === '/ask') {
      const { agent, op, args, wait } = await req.json().catch(() => ({}));
      const ws = this.agentSocket(agent);
      if (!ws) return Response.json({ ok: false, offline: true, error: 'That computer isn’t connected.' }, { status: 409 });
      const id = crypto.randomUUID();
      const answer = await new Promise((done) => {
        const timer = setTimeout(() => { this.asks.delete(id); done({ ok: false, error: 'The computer didn’t answer in time.' }); }, Math.min(60000, Number(wait) || 25000));
        this.asks.set(id, (m) => { clearTimeout(timer); this.asks.delete(id); done(m); });
        if (!this.send(ws, { t: 'ask', id, op, args })) { clearTimeout(timer); this.asks.delete(id); done({ ok: false, error: 'The computer’s connection broke.' }); }
      });
      return Response.json(answer.ok === false ? { ok: false, error: answer.error || 'It didn’t work.' } : { ok: true, result: answer.result });
    }
    if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return new Response('not found', { status: 404 });
    const agent = req.headers.get('X-Term-Agent') || '';
    if (!AGENT_ID_RE.test(agent)) return new Response('bad agent', { status: 400 });
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    if (role === 'agent') {
      // A new connection from the same computer replaces the old one.
      for (const old of this.sockets('a:' + agent)) this.replace(old, 4000, 'replaced');
      this.ctx.acceptWebSocket(server, ['a:' + agent, 'agent']);
      server.serializeAttachment({ k: 'a', id: agent, name: decodeURIComponent(req.headers.get('X-Term-Name') || ''), since: Date.now(), info: null, origin: req.headers.get('X-Term-Origin') || '' });
      this.send(server, { t: 'wisp', url: (await this.wispSay(agent, server)).url });
      this.toClients(agent, { t: 'agent', online: true });
    } else if (role === 'client') {
      const nonce = req.headers.get('X-Term-Nonce') || '', exp = Number(req.headers.get('X-Term-Exp')) || 0, now = Date.now();
      if (!/^[a-f0-9]{24}$/.test(nonce)) return new Response('bad ticket', { status: 400 });
      if (!(await this.useNonce(nonce, exp))) return new Response('This ticket was used already.', { status: 409 });
      const cid = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      this.ctx.acceptWebSocket(server, ['c:' + cid, 'ca:' + agent]);
      server.serializeAttachment({ k: 'c', id: cid, agent, since: now });
      const a = this.agentSocket(agent);
      this.send(server, { t: 'hello', online: !!a, info: a ? this.att(a).info : null });
      if (a && (this.att(a).wisps || []).length) this.send(server, await this.wispSay(agent, a));
    } else return new Response('who?', { status: 400 });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, msg) {
    const a = this.att(ws);
    if (a.k === 'w') { this.link.message(ws, msg, a.side); return; }
    if (a.k === 's') { if (!a.over) this.screen.message(ws, msg, a); return; }
    if (typeof msg !== 'string') return;   // text only
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    if (!m || typeof m !== 'object' || a.gone) return;
    if (m.t === 'ping') { this.send(ws, { t: 'pong' }); return; }   // (normally answered without waking the hub)
    if (a.k === 'a') {
      if (m.t === 'hello') {
        const info = { host: cleanName(m.host, ''), os: cleanName(m.os, ''), user: cleanName(m.user, ''), shell: cleanName(m.shell, ''), pty: !!m.pty, v: String(m.v || '').slice(0, 20), ips: (Array.isArray(m.ips) ? m.ips : []).slice(0, 8).map((x) => String(x).slice(0, 45)), ...(m.cloud ? { cloud: true } : {}) };
        ws.serializeAttachment({ ...a, info });
        this.toClients(a.id, { t: 'agent', online: true, info });
        const kv = this.env && this.env.TELEMETRY;
        if (kv) { try { const r = await kv.get('termagent:' + a.id, 'json'); if (r) await kv.put('termagent:' + a.id, JSON.stringify({ ...r, host: info.host, os: info.os, seen: Date.now() })); } catch (e) { /* best effort */ } }
        return;
      }
      if (m.t === 'wisp') { ws.serializeAttachment({ ...a, wisps: cleanWisps(m.list) }); this.toClients(a.id, await this.wispSay(a.id, ws)); return; }
      if (m.t === 'answer') { const f = this.asks.get(m.id); if (f) f(m); return; }
      if (typeof m.c === 'string') { for (const c of this.sockets('c:' + m.c)) { if (this.att(c).agent === a.id) this.send(c, msg); } }
      return;
    }
    if (a.k === 'c') {
      if (!['open', 'in', 'size', 'close', 'attach', 'ack', 'list'].includes(m.t)) return;
      m.c = a.id;
      const ag = this.agentSocket(a.agent);
      if (!ag || !this.send(ag, m)) this.send(ws, { t: 'err', sid: m.sid, offline: true, error: 'The computer isn’t connected.' });
    }
  }
  async webSocketClose(ws, code, why) {
    const a = this.att(ws);
    if (a.k === 'w') { this.link.closed(ws, a.side, code, why); return; }
    if (a.k === 's') { this.screen.closed(ws, a, code, why); return; }
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch (e) { /* already closed */ }
    if (a.k === 'a') { const now = this.agentSocket(a.id); if (!now || now === ws) this.toClients(a.id, { t: 'agent', online: false }); }
    else if (a.k === 'c') { const ag = this.agentSocket(a.agent); if (ag) this.send(ag, { t: 'detach', c: a.id }); }
  }
  async webSocketError(ws) { return this.webSocketClose(ws, 1011); }
  async alarm() { await this.screen.alarm(); }   // (only a visit sets one)
}
