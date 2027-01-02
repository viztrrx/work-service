// The owner's own Mac, seen and used from the console: the way in between.
//
//   Mac    Saints Screen (agent/screen/saints-screen.m), behind the agent
//   here   who may open it, and the passing on of sealed bytes
//   viewer the console (script.js, with web/screenwire.js)
//
// What goes through here is encrypted between the Mac and the viewer, with keys
// made for each visit and proved with the "screen key", which is made on the Mac
// and typed into one device. So that the owner's other devices needn't be given it,
// a device that has it leaves a copy here, locked with the PIN (lockbox in
// web/screenwire.js). That copy is locked once more with this Worker's own secret,
// goes only to the owner's session right after the right PIN, and is thrown away when
// the PIN changes. The Worker never sees the key itself; but a short PIN can be
// guessed by someone who has both this Worker's secrets and its storage. Who wants
// that closed too turns it off (screen share off): then the key is on the Mac and the
// devices it was typed into, and nowhere else. What is checked here keeps everyone
// else away from the Mac's door in the first place:
//
//   1. a signed-in session of the owner's, from the web app or the file (worker.js)
//   2. the PIN, each time, with the sign-in's own limits and locks. A connection
//      that breaks comes back without it: with a pass that works once, for that
//      session and that Mac, and is kept only in the open page (PASS_MS at most).
//   3. a ticket that works once, within a minute, and travels outside the address
//   4. the page's own origin, and the owner and session looked up again
//   5. one visit at a time: a new one ends the one before
//
// Each visit is a Durable Object of its own (ScreenLink), under a random name that
// only the hub, the Mac's agent and nobody else is told. It lets through what the
// two programs send each other, in the order, sizes and numbers they do, and ends
// the visit at anything else. It looks up every minute whether the session still
// counts. Nothing is kept: no picture, no key, no word; the Audit log has when a
// visit began and how long it was.

export const SCREEN_AGENT = '1.7.0';        // the first agent that does this
export const PASS_MS = 4 * 3600e3;          // from the PIN, for connections that broke
export const SCREEN_WAIT_MS = 15e3;         // for the Mac to connect
export const SCREEN_MAX_MS = 12 * 3600e3;
export const SCREEN_QUIET_MS = 150e3;       // a viewer says something every few seconds
export const SCREEN_CHECK_MS = 60e3;
export const SCREEN_PROTO = 'saints-screen';
const HELLO = 99, COUNT = 12, SEALED_MIN = 25;
const MAX = { cl: 1400 * 1024, ag: 1024 * 1024 }, NOTE_MAX = 4096;
const PER_S = 1000, BURST = 3000, BYTES_S = 1024 * 1024, BYTES_BURST = 6 * 1024 * 1024;   // of the viewer's: a fast mouse and a long paste fit

export const screenSetup = (origin) => 'curl -fsSLo saints-agent.py ' + origin + '/term/agent.py && python3 saints-agent.py --screen';
export const screenOld = (rec, origin) => 'The agent on ' + rec.name + ' is older and can’t do this. On the Mac itself, in Terminal: ' + screenSetup(origin);
export const isMac = (rec, online) => !rec.cloud && /^(macOS|Darwin)/i.test((online && online.info && online.info.os) || rec.os || '');
// What the Mac says of itself, for the console's set-up steps.
export const screenState = (r) => ({ screen: r.screen === true, control: r.control === true, locked: r.locked === true, off: r.off === true, key: r.key === true, open: r.open === true });
// Is this still the owner, with a session that wasn't ended? v: [the account's epoch, everyone's], as the session had them.
export async function stillOwner(env, user, v) {
  const kv = env && env.TELEMETRY; if (!kv || !Array.isArray(v)) return false;
  const [acct, cfg] = await Promise.all([kv.get('acct:' + user, 'json'), kv.get('config', 'json')]);
  return !!acct && !acct.disabled && acct.ownerVerified === true && (acct.epoch || 0) === v[0] && ((cfg && cfg.sessionEpoch) || 0) === v[1];
}
// The ticket is the second name the viewer asks for in Sec-WebSocket-Protocol: addresses end up in logs, that doesn't.
export const screenTicket = (req) => { const p = (req.headers.get('Sec-WebSocket-Protocol') || '').split(',').map((x) => x.trim()); return p[0] === SCREEN_PROTO && p.length === 2 ? p[1] : ''; };

const OTHER = { cl: 'ag', ag: 'cl' };
const un64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const BOX = /^1\.[A-Za-z0-9+/]{24}\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]{64}$/;
async function copyKey(env) {
  const src = (env && (env.ADMIN_TOKEN || env.TERM_SECRET)) || ''; if (!src) return null;
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode('gpa-screen-copy-v1|' + src)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hash = async (s) => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('screen-pass|' + s))));

// The hub's part (web/term.js): which visit is open, the pass for coming back, and the locked copy of the key.
export class ScreenDesk {
  constructor(ctx, link, env) { this.ctx = ctx; this.link = link; this.env = env; }
  async pass(agent, sid, until) {
    const token = b64(crypto.getRandomValues(new Uint8Array(32)));
    await this.ctx.storage.put('screenpass', { hash: await hash(token), agent, sid, until });
    return token;
  }
  // Once: the next one comes with it. A wrong one ends them all, and the PIN is asked for.
  async use(token, agent, sid) {
    const p = await this.ctx.storage.get('screenpass');
    await this.ctx.storage.delete('screenpass');
    if (!p || p.until < Date.now() || p.agent !== agent || p.sid !== sid || (await hash(String(token))) !== p.hash) return '';
    return this.pass(agent, sid, p.until);
  }
  // The copy for the owner's other devices. pin: a mark of the account's PIN; with another one the copy is worth nothing.
  async copy(agent, pin) {
    const at = 'screencopy:' + agent, c = await this.ctx.storage.get(at);
    if (!c) return {};
    if (c.off) return { off: true };
    const k = await copyKey(this.env);
    if (k && c.pin === pin) try { return { box: new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un64(c.iv), additionalData: new TextEncoder().encode(agent) }, k, un64(c.box))) }; } catch (e) { /* the Worker has another secret now */ }
    await this.ctx.storage.delete(at);
    return {};
  }
  // From a visit that's open, so from someone who typed the PIN: by its pass, which this doesn't use up.
  async keep(agent, sid, token, pin, box) {
    const p = await this.ctx.storage.get('screenpass'), at = 'screencopy:' + agent, was = await this.ctx.storage.get(at), k = await copyKey(this.env);
    if (!k || !BOX.test(box) || (was && was.off) || !p || p.until < Date.now() || p.agent !== agent || p.sid !== sid || (await hash(String(token))) !== p.hash) return false;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    await this.ctx.storage.put(at, { pin, iv: b64(iv), box: b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(agent) }, k, new TextEncoder().encode(box)))) });
    return true;
  }
  async share(agent, on) { if (on) { const c = await this.ctx.storage.get('screencopy:' + agent); if (c && c.off) await this.ctx.storage.delete('screencopy:' + agent); } else await this.ctx.storage.put('screencopy:' + agent, { off: true }); }
  async open(agent, id) {
    const was = await this.ctx.storage.get('screen');
    await this.ctx.storage.put('screen', { agent, id });
    if (was && was.id !== id) await this.close(was, 4000, 'elsewhere');
  }
  async close(v, code, why) { try { await this.link(v.agent, v.id).fetch('https://hub/screen-end', { method: 'POST', body: JSON.stringify({ code, why }) }); } catch (e) { /* it's over */ } }
  // Closed by hand: the pass is over, and what it opened. Only with that pass: a device that another one took over from ends nothing.
  async leave(token, sid) {
    const p = await this.ctx.storage.get('screenpass');
    if (p && p.sid === sid && (await hash(String(token))) === p.hash) await this.drop('');
  }
  async drop(agent) {   // the computer was removed, or the owner closed the visit
    const was = await this.ctx.storage.get('screen');
    await this.ctx.storage.delete(['screenpass', 'screen', ...(agent ? ['screencopy:' + agent] : [])]);
    if (was && (!agent || was.agent === agent)) await this.close(was, 4001, 'removed');
  }
}

// One visit. cl: the viewer's end, ag: the Mac's.
export class ScreenLink {
  constructor(ctx, env, log) { this.ctx = ctx; this.env = env; this.log = log; this.early = null; this.timer = 0; this.heard = Date.now(); this.room = { n: BURST, b: BYTES_BURST, at: Date.now() }; this.bytes = 0; }
  end(side) { return this.ctx.getWebSockets('s:' + side).find((ws) => ws.readyState <= 1) || null; }
  att(ws) { try { return ws.deserializeAttachment() || {}; } catch (e) { return {}; } }
  async join(req, side) {
    if (!OTHER[side] || this.ctx.getWebSockets().length > (side === 'ag' ? 1 : 0) || (side === 'ag' && !this.end('cl'))) return new Response('no', { status: 409 });
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, ['s:' + side]);
    const info = side === 'cl' ? JSON.parse(decodeURIComponent(req.headers.get('X-Term-Visit') || '{}')) : {};
    server.serializeAttachment({ k: 's', side, since: Date.now(), ...info });
    if (side === 'cl') {
      this.timer = setTimeout(() => { if (!this.end('ag')) this.finish(1013, 'The Mac didn’t answer.'); }, SCREEN_WAIT_MS);
      await this.ctx.storage.setAlarm(Date.now() + SCREEN_CHECK_MS);
      return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': SCREEN_PROTO } });
    }
    clearTimeout(this.timer);
    if (this.early) { this.pass(server, this.early); this.early = null; }
    return new Response(null, { status: 101, webSocket: client });
  }
  pass(ws, msg) { try { ws.send(msg); } catch (e) { this.finish(1011, ''); } }
  message(ws, msg, a) {
    const side = a.side, n = typeof msg === 'string' ? 0 : msg.byteLength, kind = n ? new Uint8Array(msg, 0, 1)[0] : 0;
    const odd = () => this.finish(1008, 'That isn’t how the two talk.');
    if (!n || n > MAX[side]) { odd(); return; }
    const other = this.end(OTHER[side]);
    if (side === 'ag') {
      // Before its greeting the Mac may say why there won't be one; after it there are only sealed messages.
      const good = a.met ? kind === 2 && n >= SEALED_MIN : (kind === 1 && (n === HELLO || n === 2)) || (kind === 4 && n <= NOTE_MAX);
      if (!good || !other) { odd(); return; }
      if (kind === 1 && n === HELLO) { if (!this.att(other).met) { odd(); return; } ws.serializeAttachment({ ...a, met: true }); }
      this.bytes += n;
      this.pass(other, msg);
      return;
    }
    this.heard = Date.now();
    const r = this.room, t = this.heard;
    r.n = Math.min(BURST, r.n + (t - r.at) / 1000 * PER_S) - 1; r.b = Math.min(BYTES_BURST, r.b + (t - r.at) / 1000 * BYTES_S) - n; r.at = t;
    if (r.n < 0 || r.b < 0) { this.finish(1008, 'Too much at once.'); return; }
    if (!a.met) {
      if (kind !== 1 || n !== HELLO) { odd(); return; }
      ws.serializeAttachment({ ...a, met: true });
      if (other) this.pass(other, msg); else this.early = msg;
      return;
    }
    if (!other || !this.att(other).met || !((kind === 2 && n >= SEALED_MIN) || (kind === 3 && n === COUNT))) { odd(); return; }
    this.pass(other, msg);
  }
  // Once a minute: is the viewer still there, is it still the owner, has it been long enough?
  async alarm() {
    const ws = this.end('cl'); if (!ws) { this.finish(1000, ''); return; }
    const a = this.att(ws), now = Date.now();
    if (now - a.since > SCREEN_MAX_MS) { this.finish(4008, 'long'); return; }
    if (now - this.heard > SCREEN_QUIET_MS) { this.finish(4008, 'quiet'); return; }
    let ok = true; try { ok = await stillOwner(this.env, a.user, a.v); } catch (e) { /* asked again in a minute */ }
    if (!ok) { this.finish(4003, 'signed out'); return; }
    await this.ctx.storage.setAlarm(now + SCREEN_CHECK_MS);
  }
  closed(ws, a, code, why) { this.finish(code, why); hangUp(ws, code, why); }
  finish(code, why) {
    clearTimeout(this.timer); this.early = null;
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws); if (a.over) continue;
      try { ws.serializeAttachment({ ...a, over: true }); } catch (e) { /* closed */ }
      if (a.side === 'cl' && this.log) this.ctx.waitUntil(Promise.resolve(this.log(this.env, { route: '/term/screen', action: 'term_screen_end', actor: a.user, admin: a.user, target: a.name, meta: { agent: a.agent, minutes: Math.round((Date.now() - a.since) / 6e3) / 10, mb: Math.round(this.bytes / 1e5) / 10 } })).catch(() => {}));
      hangUp(ws, code, why);
    }
    this.ctx.waitUntil(this.ctx.storage.deleteAlarm().catch(() => {}));
  }
}
function hangUp(ws, code, why) {
  const c = code === 1000 || (code >= 1007 && code <= 1014 && code !== 1010) || (code >= 3000 && code < 5000) ? code : 1011;
  try { ws.close(c, String(why || '').slice(0, 100)); } catch (e) { /* closed */ }
}
