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
// allows this Worker and nothing else, so an address the shim missed is
// refused by the browser instead of slipping out to Spotify.
//
// The songs stay protected: they pass through still encrypted, and only the
// browser's own protected player can open them, as on any website.
//
// The ticket is made for a signed-in owner or admin (GET /spotify/player-link)
// and stops working when it ends or they lose the role, so this is not a relay
// for anyone who finds the address. It reaches Spotify's hosts only.

export const RELAY = '/spotify/r/';
const SDK_HOST = 'sdk.scdn.co';
const HOSTS = '^(?:(?:[a-z0-9-]+\\.)+(?:spotify\\.com|scdn\\.co|spotifycdn\\.com|spotifycdn\\.net|pscdn\\.co)|audio[a-z0-9-]*-spotify-com\\.akamaized\\.net)$';
const HOST_RE = new RegExp(HOSTS);
// Spotify's websites and sign-in pages are never served from our address.
const SITE_RE = /^(?:accounts|challenge|www|open|developer|support|payments?|artists|ads)\.spotify\.com$/;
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
// 'self' is this Worker, WebSockets included. Nothing else is reachable.
export const RELAY_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; frame-src 'self'; media-src 'self' blob: data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; base-uri 'none'; form-action 'none'";

// What never goes to Spotify (this Worker's own cookies and sign-in headers,
// where the request came from) …
const DROP_UP = /^(?:host|cookie|origin|referer|connection|upgrade|content-length|accept-encoding|cf-.*|x-forwarded-.*|x-real-ip|true-client-ip|cdn-loop|x-gpa-.*|sec-.*)$/i;
// … and what never comes back from it onto our address.
const DROP_DOWN = /^(?:set-cookie|content-encoding|content-length|transfer-encoding|content-security-policy.*|x-frame-options|x-xss-protection|access-control-.*|cross-origin-.*|strict-transport-security|service-worker-allowed|clear-site-data|report-to|reporting-endpoints|nel|alt-svc|link|refresh|location|permissions-policy|server-timing)$/i;
const refuse = (status, text) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

// One request of the player's. `rest` is "<host>/<path>" after the ticket.
export async function relay(req, env, url, ticket, rest) {
  const cut = rest.indexOf('/'), host = (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase(), path = cut < 0 ? '/' : rest.slice(cut);
  if (!relayHost(host)) return refuse(403, 'Only Spotify’s player goes through here.');
  // Nothing may install itself on our address.
  if (req.headers.get('Service-Worker')) return refuse(403, 'Not here.');
  const base = RELAY + ticket + '/', target = upstreamBase(env, host) + path + url.search;
  const headers = new Headers();
  for (const [k, v] of req.headers) if (!DROP_UP.test(k)) headers.set(k, v);
  // Where Spotify's player really comes from, as it says on any website.
  headers.set('Origin', 'https://' + SDK_HOST);
  headers.set('Referer', 'https://' + SDK_HOST + '/');

  if ((req.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
    headers.set('Upgrade', 'websocket');
    const proto = req.headers.get('Sec-WebSocket-Protocol');
    if (proto) headers.set('Sec-WebSocket-Protocol', proto);
    let up;
    try { up = await fetch(target, { headers }); } catch (e) { return refuse(502, 'Couldn’t reach Spotify.'); }
    if (!up.webSocket) return refuse(502, 'Spotify didn’t open the connection (' + up.status + ').');
    const back = up.headers.get('Sec-WebSocket-Protocol');
    return new Response(null, { status: 101, webSocket: up.webSocket, headers: back ? { 'Sec-WebSocket-Protocol': back } : {} });
  }

  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer();
  let up;
  try { up = await fetch(target, { method: req.method, headers, body, redirect: 'manual' }); } catch (e) { return refuse(502, 'Couldn’t reach Spotify.'); }
  const out = new Headers();
  for (const [k, v] of up.headers) if (!DROP_DOWN.test(k)) out.append(k, v);
  if (!up.headers.get('Content-Encoding') && up.headers.get('Content-Length')) out.set('Content-Length', up.headers.get('Content-Length'));
  out.set('X-Content-Type-Options', 'nosniff');
  out.set('Referrer-Policy', 'no-referrer');
  if (up.status >= 300 && up.status < 400 && up.status !== 304) {
    let to;
    try { to = new URL(up.headers.get('Location') || '', 'https://' + host + path); } catch (e) { to = null; }
    if (!to || !relayHost(to.hostname)) return refuse(502, 'Spotify pointed somewhere else.');
    out.set('Location', base + to.hostname + to.pathname + to.search);
    return new Response(null, { status: up.status, headers: out });
  }

  const type = (up.headers.get('Content-Type') || '').toLowerCase();
  if (host === SDK_HOST && up.ok && /html|javascript/.test(type)) {
    // The player's own pages and code: the shim goes first, and the address it
    // knows itself by (for messages between its two pages) becomes ours.
    let text = (await up.text()).split('https://' + SDK_HOST).join(url.origin);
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
  return new Response([204, 205, 304].includes(up.status) ? null : up.body, { status: up.status, headers: out });
}
