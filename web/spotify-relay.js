// Spotify's player, carried by the Worker, for the downloaded file.
//
// The file must never talk to Spotify itself: not for the player's code, its
// live connection, the licence that unlocks a song, or the sound. So the
// player frame is opened at
//
//   /spotify/r/<ticket>/player
//
// and everything Spotify's own player asks for goes to
//
//   /spotify/r/<ticket>/<spotify host>/<path>
//
// where the Worker makes the same request to that host and hands the answer
// back unread. A few lines (`shim`) run first in each of the player's pages
// and turn its Spotify addresses into these. The page's Content-Security-Policy
// allows this ticket's own addresses and nothing else, so an address the shim
// missed is refused by the browser instead of slipping out to Spotify.
//
// Spotify's code therefore runs on this Worker's address, the same one as the
// web app and the admin API. The policy (`relayCsp`) is what keeps it away from
// them: no requests outside its ticket, no windows, no leaving its frame, and
// the player's pages never open as a tab of their own.
//
// The songs stay protected: they pass through still encrypted, and only the
// browser's own protected player can open them, as on any website.
//
// The ticket is made for a signed-in owner or admin (GET /spotify/player-link)
// and stops working when it ends, they disconnect, are signed out everywhere or
// lose the role (open live connections too), so this is not a relay for anyone
// who finds the address. It reaches Spotify's hosts only.

export const RELAY = '/spotify/r/';
const SDK_HOST = 'sdk.scdn.co';
const HOSTS = '^(?:(?:[a-z0-9-]+\\.)+(?:spotify\\.com|scdn\\.co|spotifycdn\\.com|spotifycdn\\.net|pscdn\\.co)|audio[a-z0-9-]*-spotify-com\\.akamaized\\.net)$';
const HOST_RE = new RegExp(HOSTS);
// Spotify's websites and sign-in pages are never served from our address,
// under any of their names (accounts-x.spotify.com, x.accounts.spotify.com).
const SITE_RE = /(?:^|\.)(?:accounts|challenge|login\d*|www|open|play|developer|support|payments?|artists|ads)(?:-[a-z0-9-]+)?\.(?:[a-z0-9-]+\.)*spotify\.com$/;
export const relayHost = (host) => HOST_RE.test(host) && !SITE_RE.test(host);

// Tests point hosts at stand-ins: "sdk.scdn.co=http://127.0.0.1:1234, …".
function upstreamBase(env, host) {
  for (const pair of String((env && env.SPOTIFY_RELAY_TEST) || '').split(',')) {
    const [h, to] = pair.trim().split('=');
    if (h && h === host) return to;
  }
  return 'https://' + host;
}

// Runs before the player's own code, in its pages and its workers. Plain old
// JavaScript in a string: a bundler must not touch it.
const shim = (origin, base) => `(function(){'use strict';
var O=${JSON.stringify(origin)},B=${JSON.stringify(base)},SDK=${JSON.stringify(SDK_HOST)},H=new RegExp(${JSON.stringify(HOSTS)}),W=O.replace(/^http/,'ws'),G=self;
function map(u){
  var s=String(u),x;
  if(/^(?:blob|data|about|javascript):/i.test(s))return u;
  var here=G.document?G.document.baseURI:G.location.href;
  if(!/^https?:/.test(here))here=O+B+SDK+'/';
  try{x=new URL(s,here);}catch(e){return u;}
  var ws=/^wss?:$/.test(x.protocol),rest=x.pathname+x.search+x.hash,out=ws?W:O;
  if(x.origin===O||x.origin===W)return x.pathname.indexOf(B)===0?u:out+B+SDK+rest;
  return (ws||/^https?:$/.test(x.protocol))&&H.test(x.hostname)?out+B+x.hostname+rest:u;
}
var F=G.fetch;
G.fetch=function(i,o){
  if(G.Request&&i instanceof G.Request){
    var m=map(i.url);
    if(m===i.url)return F.call(G,i,o);
    if(!i.body)return F.call(G,new Request(m,i),o);
    return i.arrayBuffer().then(function(b){return F.call(G,m,Object.assign({method:i.method,headers:i.headers,body:b,credentials:i.credentials,signal:i.signal},o||{}));});
  }
  return F.call(G,map(i),o);
};
if(G.XMLHttpRequest){var open=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){var a=[].slice.call(arguments);a[1]=map(a[1]);return open.apply(this,a);};}
['WebSocket','EventSource','Worker','SharedWorker'].forEach(function(n){if(G[n])G[n]=new Proxy(G[n],{construct:function(T,a){a=[].slice.call(a);a[0]=map(a[0]);return Reflect.construct(T,a);}});});
if(G.importScripts){var imp=G.importScripts;G.importScripts=function(){return imp.apply(G,[].map.call(arguments,map));};}
if(G.navigator&&navigator.sendBeacon){var sb=navigator.sendBeacon;navigator.sendBeacon=function(u,d){return sb.call(navigator,map(u),d);};}
if(G.document){
  [['HTMLScriptElement','src'],['HTMLIFrameElement','src'],['HTMLImageElement','src'],['HTMLMediaElement','src'],['HTMLSourceElement','src'],['HTMLLinkElement','href']].forEach(function(p){
    var P=G[p[0]]&&G[p[0]].prototype,d=P&&Object.getOwnPropertyDescriptor(P,p[1]);
    if(d&&d.set)Object.defineProperty(P,p[1],{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,map(v));}});
  });
  var sa=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(n,v){return sa.call(this,n,/^(?:src|href)$/i.test(n)&&/^(?:SCRIPT|IFRAME|IMG|AUDIO|VIDEO|SOURCE|LINK)$/i.test(this.tagName)?map(v):v);};
}
})();`;

export const relayShim = (origin, ticket) => shim(origin, RELAY + ticket + '/');
// Only this ticket's own addresses are reachable, not the rest of the Worker,
// and code only comes from the SDK's host. The sandbox takes away windows,
// dialogs, downloads and moving the page around it. It keeps the page's origin
// (allow-same-origin): browsers don't unlock protected audio without one.
export function relayCsp(origin, ticket) {
  const all = origin + RELAY + ticket + '/', code = all + SDK_HOST + '/', live = all.replace(/^http/, 'ws');
  return `default-src 'none'; script-src 'unsafe-inline' blob: ${code}; worker-src blob: ${code}; connect-src ${all} ${live} blob: data:; frame-src ${code}; media-src ${all} blob: data:; img-src ${all} data: blob:; style-src 'unsafe-inline' ${code}; font-src ${code} data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-same-origin`;
}

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_UP = 2 * 1024 * 1024;      // what the player may send at once (it sends a few KB)
const MAX_CODE = 8 * 1024 * 1024;    // one of the SDK's own files (under 1 MB in 2026)
const ANSWER_MS = 20e3;              // how long Spotify has to start answering

// What never goes to Spotify (this Worker's own cookies and sign-in headers,
// where the request came from) …
const DROP_UP = /^(?:host|cookie|origin|referer|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|expect|content-length|accept-encoding|via|forwarded|cf-.*|x-forwarded-.*|x-real-ip|x-client-ip|true-client-ip|cdn-loop|x-gpa-.*|x-operation-id|sec-.*)$/i;
// … and what never comes back from it onto our address.
const DROP_DOWN = /^(?:set-cookie2?|connection|keep-alive|proxy-.*|trailer|upgrade|www-authenticate|content-encoding|content-length|content-disposition|transfer-encoding|content-security-policy.*|x-frame-options|x-xss-protection|access-control-.*|cross-origin-.*|origin-agent-cluster|strict-transport-security|service-worker-allowed|clear-site-data|report-to|reporting-endpoints|nel|alt-svc|link|refresh|location|permissions-policy|document-policy|speculation-rules|accept-ch|critical-ch|(?:x-)?sourcemap|server-timing)$/i;
export const refuse = (status, text, headers) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', ...headers } });

// Asked by anything but the player's own pages? Browsers say so themselves; one
// too old to say it is still held to the ticket. 'null' is what our no-referrer
// pages send with a beacon, never with a live connection.
function outsider(req, url, live) {
  const site = req.headers.get('Sec-Fetch-Site'), origin = req.headers.get('Origin');
  return (!!site && site !== 'same-origin') || req.headers.get('Sec-Fetch-Dest') === 'document'
    || (!!origin && origin !== url.origin && (live || origin !== 'null'));
}

// Redirects are never followed here: each one is checked (see relay). The clock
// stops once the answer starts, so a long song isn't cut off.
async function ask(target, init) {
  const stop = new AbortController(), clock = setTimeout(() => stop.abort(), ANSWER_MS);
  try { return await fetch(target, { ...init, redirect: 'manual', signal: stop.signal }); } finally { clearTimeout(clock); }
}

// All of a body, or null when it's longer than `max`.
async function readUpTo(from, max) {
  if (Number(from.headers.get('Content-Length')) > max) return null;
  if (!from.body) return new Uint8Array(0);
  const reader = from.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

// A live connection can stay open for days, so the ticket is asked about again
// as messages pass (the player sends one every half minute): it closes within
// about a minute of the ticket ending.
export function carryLive(up, stillGood) {
  const [client, server] = Object.values(new WebSocketPair());
  up.accept(); server.accept();
  for (const ws of [up, server]) { try { ws.binaryType = 'arraybuffer'; } catch (e) { /* already so */ } }
  const shut = (ws, code, why) => { try { ws.close(code, why); } catch (e) { /* already closed */ } };
  let asking = false;
  const check = async () => {
    if (asking) return;
    asking = true;
    try { if (!(await stillGood())) for (const ws of [server, up]) shut(ws, 1008, 'This player link has ended.'); } catch (e) { /* asked again with the next message */ }
    asking = false;
  };
  for (const [from, to] of [[server, up], [up, server]]) {
    from.addEventListener('message', (e) => { try { to.send(e.data); } catch (err) { /* other side gone */ } return check(); });
    // 1005, 1006 and 1015 only describe a close; they can't be sent.
    from.addEventListener('close', (e) => shut(to, !e.code || [1005, 1006, 1015].includes(e.code) ? 1000 : e.code, String(e.reason || '').slice(0, 40)));
    from.addEventListener('error', () => shut(to, 1011, 'The other side failed.'));
  }
  return client;
}

// One request of the player's. `rest` is "<host>/<path>" after the ticket;
// `stillGood()` says whether that ticket still counts.
export async function relay(req, env, url, ticket, rest, stillGood) {
  // Nothing thrown here may reach the Worker's own error report: it would put
  // the address, ticket included, in the owner's notifications.
  try { return await carry(req, env, url, ticket, rest, stillGood); } catch (e) {
    console.error('Spotify relay:', String((e && e.message) || e).split(ticket).join('…'));
    return refuse(502, 'That didn’t go through.');
  }
}
async function carry(req, env, url, ticket, rest, stillGood) {
  const cut = rest.indexOf('/'), host = (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase(), path = cut < 0 ? '/' : rest.slice(cut);
  if (!relayHost(host)) return refuse(403, 'Only Spotify’s player goes through here.');
  const live = (req.headers.get('Upgrade') || '').toLowerCase() === 'websocket';
  if (outsider(req, url, live)) return refuse(403, 'Only the player uses this address.');
  if (!METHODS.has(req.method)) return refuse(405, 'Not here.', { Allow: [...METHODS].join(', ') });
  // Nothing may install itself on our address.
  if (req.headers.get('Service-Worker')) return refuse(403, 'Not here.');
  const base = RELAY + ticket + '/', target = upstreamBase(env, host) + path + url.search;
  const headers = new Headers();
  for (const [k, v] of req.headers) if (!DROP_UP.test(k)) headers.set(k, v);
  // Where Spotify's player really comes from, as it says on any website.
  headers.set('Origin', 'https://' + SDK_HOST);
  headers.set('Referer', 'https://' + SDK_HOST + '/');

  if (live) {
    headers.set('Upgrade', 'websocket');
    const proto = req.headers.get('Sec-WebSocket-Protocol');
    if (proto) headers.set('Sec-WebSocket-Protocol', proto);
    let up;
    try { up = await ask(target, { headers }); } catch (e) { return refuse(502, 'Couldn’t reach Spotify.'); }
    if (!up.webSocket) return refuse(502, 'Spotify didn’t open the connection (' + up.status + ').');
    const back = up.headers.get('Sec-WebSocket-Protocol');
    return new Response(null, { status: 101, webSocket: carryLive(up.webSocket, stillGood), headers: back ? { 'Sec-WebSocket-Protocol': back } : {} });
  }

  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readUpTo(req, MAX_UP);
  if (body === null) return refuse(413, 'That’s too much at once.');
  let up;
  try { up = await ask(target, { method: req.method, headers, body }); } catch (e) { return refuse(502, 'Couldn’t reach Spotify.'); }
  const out = new Headers();
  for (const [k, v] of up.headers) if (!DROP_DOWN.test(k)) out.append(k, v);
  if (!up.headers.get('Content-Encoding') && up.headers.get('Content-Length')) out.set('Content-Length', up.headers.get('Content-Length'));
  out.set('X-Content-Type-Options', 'nosniff');
  out.set('Referrer-Policy', 'no-referrer');
  out.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (up.status >= 300 && up.status < 400 && up.status !== 304) {
    let to;
    try { to = new URL(up.headers.get('Location') || '', 'https://' + host + path); } catch (e) { to = null; }
    if (!to || to.protocol !== 'https:' || to.port || to.username || to.password || !relayHost(to.hostname)) return refuse(502, 'Spotify pointed somewhere else.');
    out.set('Location', base + to.hostname + to.pathname + to.search);
    return new Response(null, { status: up.status, headers: out });
  }

  const type = (up.headers.get('Content-Type') || '').toLowerCase();
  if (host === SDK_HOST && up.ok && /html|javascript/.test(type)) {
    // The player's own pages and code: the shim goes first, and the address it
    // knows itself by (for messages between its two pages) becomes ours.
    const code = await readUpTo(up, MAX_CODE);
    if (!code) return refuse(502, 'Spotify’s player is bigger than expected.');
    let text = new TextDecoder().decode(code).split('https://' + SDK_HOST).join(url.origin);
    out.delete('Content-Length');
    if (/html/.test(type)) {
      const tag = '<script>' + relayShim(url.origin, ticket).replace(/<\//g, '<\\/') + '</script>';
      text = /<head[^>]*>/i.test(text) ? text.replace(/<head[^>]*>/i, (m) => m + tag) : tag + text;
      out.set('Content-Security-Policy', relayCsp(url.origin, ticket));
      out.set('Cache-Control', 'no-store');   // it carries this ticket
    } else if (/worker/.test(req.headers.get('Sec-Fetch-Dest') || '')) {
      text = relayShim(url.origin, ticket) + '\n' + text;
    }
    return new Response(text, { status: up.status, headers: out });
  }
  // Everything else is data for the player, never a page or code of its own.
  if (/html|xml|svg|javascript|ecmascript/.test(type)) out.set('Content-Type', 'text/plain; charset=utf-8');
  out.set('Content-Security-Policy', "default-src 'none'; sandbox");
  return new Response([204, 205, 304].includes(up.status) ? null : up.body, { status: up.status, headers: out });
}
