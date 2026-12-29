// A Wisp server of the person's own, as a wss:// address.
//
// The console's Proxy connects through a Wisp server. One started in a terminal
// on a paired computer (or the cloud computer) listens there on 127.0.0.1, which
// nothing else can reach. So the computer's agent (agent/saints-agent.py) notices
// it, checks that it really is a Wisp server, and this Worker gives it an address:
//
//   wss://<this Worker>/wisp/<computer's id><secret>/
//
//   The address   is made once for each computer and stays the same, so the Proxy
//                 is set once. Its secret (128 random bits) is all it takes to use
//                 it: Wisp has no sign-in. "wisp new" makes another; the old one
//                 stops at once. Kept by the account's hub (web/term.js).
//   A connection  is checked by the hub, which tells the computer; the agent then
//                 connects back here (/term/wisp, with its key) and to the server on
//                 that computer. Only a port the agent found a Wisp server on:
//                 nothing in the address can name another one.
//   A WispLink    is a Durable Object for each connection, apart from the hub so
//                 browsing doesn't slow the terminals. It holds the two ends and
//                 passes the (binary) messages between them.
//
// How much is on its way is up to the agent: a Durable Object isn't told when
// what it sends isn't being read, and may only hold so much. The downloaded file's
// proxy says what it has received ("a<bytes>", as text: Wisp itself is all binary),
// and the agent waits for that; for other Wisp clients it keeps to a steady rate.

const PATH_RE = /^\/wisp\/([a-f0-9]{16})([A-Za-z0-9_-]{22})\/?$/;
export const WISP_AGENT = '1.3.0';          // the first agent that does this
export const WISP_WAIT_MS = 15e3;           // for the other end to connect
export const WISP_EARLY_MAX = 1024 * 1024;  // sent before it has
export const wispPath = (path) => { const m = PATH_RE.exec(path); return m ? { id: m[1], secret: m[2] } : null; };
export const wispAddress = (origin, id, secret) => String(origin).replace(/^http/, 'ws').replace(/\/+$/, '') + '/wisp/' + id + secret + '/';
export function wispSecret() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
// What the agent says is running there, as kept and shown.
export const cleanWisps = (list) => (Array.isArray(list) ? list : []).slice(0, 4)
  .map((w) => ({ port: Number(w && w.port), sid: /^[a-f0-9]{1,40}$/.test((w && w.sid) || '') ? w.sid : '', at: Number(w && w.at) || 0 }))
  .filter((w) => Number.isInteger(w.port) && w.port > 0 && w.port < 65536);
// The protocol a client asks for (Wisp v2 does): the computer's server is asked for the same.
export const wispProtocol = (h) => { const p = String(h || '').split(',')[0].trim(); return /^[\w.+-]{1,60}$/.test(p) ? p : ''; };

const OTHER = { cl: 'ag', ag: 'cl' };
// cl: the proxy's end; ag: the computer's. The sockets hibernate, so what they
// are is found again from their tags.
export class WispLink {
  constructor(ctx) { this.ctx = ctx; this.early = []; this.size = 0; this.timer = 0; }
  end(side) { return this.ctx.getWebSockets('w:' + side).find((ws) => ws.readyState <= 1) || null; }
  join(req, side) {
    if (!OTHER[side] || this.end(side)) return new Response('taken', { status: 409 });
    const pair = new WebSocketPair(), [client, server] = Object.values(pair), other = this.end(OTHER[side]);
    this.ctx.acceptWebSocket(server, ['w:' + side]);
    server.serializeAttachment({ k: 'w', side });
    if (other) {
      clearTimeout(this.timer);
      const early = this.early; this.early = []; this.size = 0;
      try { for (const m of early) server.send(m); } catch (e) { this.closed(server, side, 1011); }
    } else this.timer = setTimeout(() => { const ws = this.end(side); if (ws && !this.end(OTHER[side])) hangUp(ws, 1013, 'The computer didn’t answer.'); }, WISP_WAIT_MS);
    const proto = side === 'cl' ? wispProtocol(req.headers.get('Sec-WebSocket-Protocol')) : '';
    return new Response(null, { status: 101, webSocket: client, headers: proto ? { 'Sec-WebSocket-Protocol': proto } : {} });
  }
  message(ws, msg, side) {
    // Text is only ever the proxy's count of what it has received.
    if (typeof msg === 'string' && (side !== 'cl' || !/^a\d{1,12}$/.test(msg))) return;
    const other = this.end(OTHER[side]);
    if (other) { try { other.send(msg); } catch (e) { this.closed(other, OTHER[side], 1011); } return; }
    this.size += typeof msg === 'string' ? msg.length : msg.byteLength;
    if (this.size > WISP_EARLY_MAX) { this.early = []; hangUp(ws, 1009, 'Too much at once.'); return; }
    this.early.push(msg);
  }
  closed(ws, side, code, why) {
    hangUp(ws, code, why);
    const other = this.end(OTHER[side]);
    if (other) hangUp(other, code, why);
  }
}
function hangUp(ws, code, why) {
  const c = code === 1000 || (code >= 1007 && code <= 1014 && code !== 1010) || (code >= 3000 && code < 5000) ? code : 1011;
  try { ws.close(c, String(why || '').slice(0, 100)); } catch (e) { /* closed */ }
}
