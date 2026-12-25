// A music service's own web player, carried by the Worker, for the downloaded
// file. Used by web/spotify-relay.js and web/apple-relay.js.
//
// The file must never talk to the service itself: not for the player's code,
// the licence that unlocks a song, or the sound. So the player frame is
// opened at
//
//   <base><ticket>/player
//
// and everything the service's player asks for goes to
//
//   <base><ticket>/<service host>/<path>
//
// where the Worker makes the same request to that host and hands the answer
// back unread. A few lines (the shim) run first in each of the player's pages
// and turn its addresses into these. The page's Content-Security-Policy allows
// this Worker and nothing else, so an address the shim missed is refused by
// the browser instead of slipping out.
//
// The songs stay protected: they pass through still encrypted, and only the
// browser's own protected player can open them, as on any website.
//
// The ticket is made for a signed-in owner or admin and stops working when it
// ends, they disconnect, or they lose the role, so this is not a relay for
// anyone who finds the address. A browser may only use it from the player page
// itself (sameSite below), and it reaches the service's own hosts only.
//
// When something fails on the way, it is tried again: by the shim when the
// Worker can't be reached, by the Worker when the service can't (persist), and
// a song that breaks off halfway is picked up where it stopped (steady).

const MAX_UP = 4 * 1024 * 1024;   // the player sends small things: licences, clicks

// Runs before the player's own code, in its pages and its workers. Plain old
// JavaScript in a string: a bundler must not touch it.
const shimCode = (origin, base, sdkHost, hosts) => `(function(){'use strict';
var O=${JSON.stringify(origin)},B=${JSON.stringify(base)},SDK=${JSON.stringify(sdkHost)},H=new RegExp(${JSON.stringify(hosts)}),W=O.replace(/^http/,'ws'),G=self;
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
var F0=G.fetch;
function off(s){return !!(s&&s.aborted);}
function F(g,i,o){
  var R=G.Request&&i instanceof G.Request,b=o&&o.body,sig=(o&&o.signal)||(R&&i.signal);
  if(b&&G.ReadableStream&&b instanceof G.ReadableStream)return F0.call(G,i,o);
  function go(n){
    return F0.call(G,R&&n<3?i.clone():i,o).catch(function(e){
      if(n>=3||off(sig)||(e&&e.name==='AbortError'))throw e;
      return new Promise(function(r){setTimeout(r,[400,1200,3000][n]);}).then(function(){if(off(sig))throw e;return go(n+1);});
    });
  }
  return go(0);
}
G.fetch=function(i,o){
  if(G.Request&&i instanceof G.Request){
    var m=map(i.url);
    if(m===i.url)return F(G,i,o);
    if(!i.body)return F(G,new Request(m,i),o);
    return i.arrayBuffer().then(function(b){return F(G,m,Object.assign({method:i.method,headers:i.headers,body:b,credentials:i.credentials,signal:i.signal},o||{}));});
  }
  return F(G,map(i),o);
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

// 'self' is this Worker, WebSockets included. Nothing else is reachable.
export const RELAY_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; frame-src 'self'; media-src 'self' blob: data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; base-uri 'none'; form-action 'none'";

// What never goes to the service (this Worker's own cookies and sign-in
// headers, where the request came from) …
const DROP_UP = /^(?:host|cookie|origin|referer|connection|upgrade|content-length|accept-encoding|cf-.*|x-forwarded-.*|x-real-ip|true-client-ip|cdn-loop|x-gpa-.*|sec-.*)$/i;
// … and what never comes back from it onto our address.
const DROP_DOWN = /^(?:set-cookie|content-encoding|content-length|transfer-encoding|content-security-policy.*|x-frame-options|x-xss-protection|access-control-.*|cross-origin-.*|strict-transport-security|service-worker-allowed|clear-site-data|report-to|reporting-endpoints|nel|alt-svc|link|refresh|location|permissions-policy|server-timing)$/i;

// ---- Trying again ----
const nap = (ms) => new Promise((res) => setTimeout(res, ms));
const NAPS = [250, 800, 2000];
const HEAD_MS = 20e3;   // how long the service may take to start answering
// One request, sent again when the service can't be reached or is having a bad
// moment. What the player sends is safe to send twice, but a POST it did get
// (it answered, with an error) only for licences.
export async function persist(target, init) {
  const twice = init.method !== 'POST' || /licen[sc]e/i.test(target);
  for (let i = 0; ; i++) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), HEAD_MS);
    let r = null, bad = null;
    try { r = await fetch(target, { ...init, signal: stop.signal }); } catch (e) { bad = e; }
    clearTimeout(t);
    const wait = r && r.status === 429 ? Number(r.headers.get('Retry-After') || 1) * 1000 : NAPS[i];
    const again = bad || (twice && /^(?:429|500|502|503|504|52\d)$/.test(r.status) && wait <= 3000);
    if (!again || i >= NAPS.length) { if (bad) throw bad; return r; }
    if (r && r.body) r.body.cancel().catch(() => {});
    await nap(Math.max(wait, NAPS[i]));
  }
}
// A song's bytes. If the connection to the service breaks halfway, the rest is
// asked for from where it stopped, so the player never notices.
function steady(up, target, headers) {
  const size = Number(up.headers.get('Content-Length')), range = /^bytes (\d+)-(\d+)\//.exec(up.headers.get('Content-Range') || '');
  const whole = up.status === 200 && /bytes/i.test(up.headers.get('Accept-Ranges') || '');
  if (!up.body || !size || up.headers.get('Content-Encoding') || !(whole || (up.status === 206 && range))) return up.body;
  const first = range ? Number(range[1]) : 0, last = first + size - 1, tag = up.headers.get('ETag');
  const { readable, writable } = typeof FixedLengthStream === 'function' ? new FixedLengthStream(size) : new TransformStream();
  (async () => {
    const out = writable.getWriter();
    let reader = up.body.getReader(), got = 0, left = 4;
    for (;;) {
      let part;
      try {
        part = await reader.read();
        if (part.done && got < size) throw new Error('cut off');
      } catch (e) {
        let next = null;
        while (!next && left-- > 0) {
          await nap(NAPS[3 - left] || 250);
          const h = new Headers(headers);
          h.set('Range', 'bytes=' + (first + got) + '-' + last);
          if (tag && !/^W\//.test(tag)) h.set('If-Range', tag);
          try { next = await fetch(target, { headers: h, redirect: 'manual' }); } catch (e2) { continue; }
          const from = /^bytes (\d+)-/.exec(next.headers.get('Content-Range') || '');
          if (next.status !== 206 || !from || Number(from[1]) !== first + got || !next.body) { if (next.body) next.body.cancel().catch(() => {}); next = null; }
        }
        if (!next) { out.abort(e).catch(() => {}); return; }
        reader = next.body.getReader();
        continue;
      }
      if (part.done) { out.close().catch(() => {}); return; }
      const bytes = part.value.subarray(0, size - got);
      try { await out.write(bytes); } catch (e) { reader.cancel().catch(() => {}); return; }   // the player doesn't want it any more
      got += bytes.byteLength;
      if (got >= size) { reader.cancel().catch(() => {}); out.close().catch(() => {}); return; }
    }
  })();
  return readable;
}
export const refuse = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

// Browsers say where a request came from, and a page can't change that: only
// the player page itself may use the relay, not another website with a copied
// address. (Older browsers don't say; the ticket still has to be good.)
const sameSite = (req) => { const s = req.headers.get('Sec-Fetch-Site'); return !s || s === 'same-origin'; };

// o: name (for messages), base, sdkHost (where the player's code lives), hosts
//    (a pattern of the service's hosts), never (ones never served from here:
//    websites, sign-in pages), blocked (a pattern of paths that are never
//    passed on), origin(selfOrigin) (what the player's requests
//    say they come from), testVar (the env var that points hosts at stand-ins:
//    "host=http://127.0.0.1:1234, …"), headers(headers, host, extra) (last
//    changes to what is sent), lists (rewrite addresses inside HLS playlists).
export function makeRelay(o) {
  const hostRe = new RegExp(o.hosts);
  const relayHost = (host) => hostRe.test(host) && !o.never.test(host);
  const relayShim = (origin, ticket) => shimCode(origin, o.base + ticket + '/', o.sdkHost, o.hosts);
  const upstreamBase = (env, host) => {
    for (const pair of String((env && env[o.testVar]) || '').split(',')) {
      const [h, to] = pair.trim().split('=');
      if (h && h === host) return to;
    }
    return 'https://' + host;
  };
  // Addresses in a playlist the browser reads by itself, where no shim runs.
  const mapList = (text, base, host) => text.replace(/(^|URI=")(https?:\/\/([^/"\s]+))?(\/[^"\s]*)/gm, (all, lead, full, h, path) => {
    if (full && !relayHost(h.toLowerCase())) return all;
    return lead + base + (full ? h.toLowerCase() : host) + path;
  });

  // One request of the player's. `rest` is "<host>/<path>" after the ticket.
  async function relay(req, env, url, ticket, rest, extra) {
    const cut = rest.indexOf('/'), host = (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase(), path = cut < 0 ? '/' : rest.slice(cut);
    if (!relayHost(host)) return refuse(403, 'Only ' + o.name + '’s player goes through here.');
    if (o.blocked && o.blocked.test(path)) return refuse(403, 'Not from here.');
    if (!sameSite(req)) return refuse(403, 'Only the player page may ask.');
    // Nothing may install itself on our address.
    if (req.headers.get('Service-Worker')) return refuse(403, 'Not here.');
    if (!/^(?:GET|HEAD|POST|PUT|DELETE|PATCH)$/.test(req.method)) return refuse(405, 'Not here.');
    if (Number(req.headers.get('Content-Length')) > MAX_UP) return refuse(413, 'Too big.');
    const base = o.base + ticket + '/', target = upstreamBase(env, host) + path + url.search;
    const headers = new Headers();
    for (const [k, v] of req.headers) if (!DROP_UP.test(k)) headers.set(k, v);
    const from = o.origin(url.origin);
    headers.set('Origin', from);
    headers.set('Referer', from + '/');
    if (o.headers) o.headers(headers, host, extra);

    if ((req.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      headers.set('Upgrade', 'websocket');
      const proto = req.headers.get('Sec-WebSocket-Protocol');
      if (proto) headers.set('Sec-WebSocket-Protocol', proto);
      let up = null;
      for (let i = 0; ; i++) {
        try { up = await fetch(target, { headers }); } catch (e) { up = null; }
        if ((up && (up.webSocket || up.status < 500)) || i >= NAPS.length) break;
        await nap(NAPS[i]);
      }
      if (!up) return refuse(502, 'Couldn’t reach ' + o.name + '.');
      if (!up.webSocket) return refuse(502, o.name + ' didn’t open the connection (' + up.status + ').');
      const back = up.headers.get('Sec-WebSocket-Protocol');
      return new Response(null, { status: 101, webSocket: up.webSocket, headers: back ? { 'Sec-WebSocket-Protocol': back } : {} });
    }

    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer();
    if (body && body.byteLength > MAX_UP) return refuse(413, 'Too big.');
    let up;
    try { up = await persist(target, { method: req.method, headers, body, redirect: 'manual' }); } catch (e) { return refuse(502, 'Couldn’t reach ' + o.name + '.'); }
    const out = new Headers();
    for (const [k, v] of up.headers) if (!DROP_DOWN.test(k)) out.append(k, v);
    if (!up.headers.get('Content-Encoding') && up.headers.get('Content-Length')) out.set('Content-Length', up.headers.get('Content-Length'));
    out.set('X-Content-Type-Options', 'nosniff');
    out.set('Referrer-Policy', 'no-referrer');
    out.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (up.status >= 300 && up.status < 400 && up.status !== 304) {
      let to;
      try { to = new URL(up.headers.get('Location') || '', 'https://' + host + path); } catch (e) { to = null; }
      if (!to || !relayHost(to.hostname)) return refuse(502, o.name + ' pointed somewhere else.');
      out.set('Location', base + to.hostname + to.pathname + to.search);
      return new Response(null, { status: up.status, headers: out });
    }

    const type = (up.headers.get('Content-Type') || '').toLowerCase();
    if (host === o.sdkHost && up.ok && /html|javascript/.test(type)) {
      // The player's own pages and code: the shim goes first, and the address
      // it knows itself by (for messages between its pages) becomes ours.
      let text = await up.text();
      if (o.rename !== false) text = text.split('https://' + o.sdkHost).join(url.origin);
      out.delete('Content-Length');
      if (/html/.test(type)) {
        const tag = '<script>' + relayShim(url.origin, ticket).replace(/<\//g, '<\\/') + '</script>';
        text = /<head[^>]*>/i.test(text) ? text.replace(/<head[^>]*>/i, (m) => m + tag) : tag + text;
        out.set('Content-Security-Policy', RELAY_CSP);
        out.set('Cache-Control', 'no-store');   // it carries this ticket
      } else if (/worker/.test(req.headers.get('Sec-Fetch-Dest') || '')) {
        text = relayShim(url.origin, ticket) + '\n' + text;
      }
      return new Response(text, { status: up.status, headers: out });
    }
    // Everything else is data for the player, never a page of its own.
    if (/html|xml|svg/.test(type)) out.set('Content-Type', 'text/plain; charset=utf-8');
    out.set('Content-Security-Policy', "default-src 'none'; sandbox");
    if (o.lists && up.ok && /mpegurl/.test(type) && req.method === 'GET') {
      out.delete('Content-Length');
      return new Response(mapList(await up.text(), base, host), { status: up.status, headers: out });
    }
    const sound = req.method === 'GET' && up.ok && /^(?:audio|video)\/|octet-stream/.test(type);
    return new Response([204, 205, 304].includes(up.status) ? null : sound ? steady(up, target, headers) : up.body, { status: up.status, headers: out });
  }
  return { relay, relayHost, relayShim };
}
