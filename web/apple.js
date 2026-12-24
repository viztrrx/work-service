// Apple Music tab: the Worker's half. For the owner and admins. The same shape
// as the Spotify tab (web/spotify.js).
//
// People sign in to Apple Music in ONE place: the web app (/console/), usually
// on their phone. The sign-in is kept here under their Saints Service account,
// so the downloaded file they're signed in to has it too, and never opens an
// Apple page itself:
//
//   /apple/link        (POST, the web app only) a link to start connecting
//   /apple/start       a page naming the Saints Service account, with Apple's
//                      own sign-in behind its button
//   /apple/finish      (POST) that page hands over the sign-in; checked, kept
//   /apple/status      is this account connected?
//   /apple/api         (POST) one Apple Music API call, from a fixed list
//   /apple/token       (the web app only) what the player below needs
//   /apple/player-link the player's address for the downloaded file
//   /apple/r/…         that player, with everything it needs from Apple
//                      carried by this Worker (web/apple-relay.js)
//   /apple/player      the player for the web app: Apple's MusicKit
//   /apple/img         cover art (Apple's image hosts only)
//   /apple/disconnect  (POST) forget the sign-in
//
// Apple has two tokens. The developer token is made here, from the owner's
// MusicKit key; the ones a browser gets are short-lived and only good on this
// Worker's address. The Music User Token is the person's sign-in; Apple gives
// it out for about six months and has no way to renew it, only to connect
// again. It is kept encrypted in KV, and the downloaded file never gets it.
//
// Needs the Apple Developer Program: the Worker secrets APPLE_MUSIC_TEAM_ID,
// APPLE_MUSIC_KEY_ID and APPLE_MUSIC_PRIVATE_KEY (the whole .p8 file).
//
// For tests: APPLE_API, APPLE_SDK, APPLE_IMG_TEST (one extra image host),
// APPLE_RELAY_TEST.

import { RELAY, RELAY_CSP, SDK_HOST, relay, relayShim } from './apple-relay.js';
import { connectPage, coverArt, esc, fromB64, randomId, readCookie, ticketChecker, toB64, vault } from './vault.js';

const LINK_MS = 10 * 60e3;          // how long a "connect" link works
const TICKET_MS = 24 * 3600e3;      // how long the file's player address works
const PLAYER_MS = 12 * 3600e3;      // how long the web app's player may go on
const PAGE_COOKIE = '__Host-am_page';   // proves the sign-in came from our own page
const SDK_URL = 'https://' + SDK_HOST + '/musickit/v3/musickit.js';
const apiBase = (env) => (env && env.APPLE_API) || 'https://api.music.apple.com/v1';
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const err = (message, status, extra) => Object.assign(new Error(message), { status, extra: extra || {} });
export const appleReady = (env) => !!(env && env.APPLE_MUSIC_TEAM_ID && env.APPLE_MUSIC_KEY_ID && env.APPLE_MUSIC_PRIVATE_KEY);
export const userKey = (who) => 'apple:' + String(who).trim().toLowerCase().slice(0, 40);
const { seal, unseal, signLink, readLink } = vault('apple', (env) => env.APPLE_MUSIC_PRIVATE_KEY);

// ---- The developer token ---------------------------------------------------------
// Signed with the owner's key. `origin`: only good in a browser on this address
// (Apple checks it); left out for the Worker's own calls.
const b64json = (o) => toB64(new TextEncoder().encode(JSON.stringify(o)));
let signer = { from: '', key: null };
async function signingKey(env) {
  const from = String(env.APPLE_MUSIC_PRIVATE_KEY);
  if (signer.from === from) return signer.key;
  let key;
  // However it was pasted: with its first and last line or without, on one
  // line, or with "\n" written out.
  try { key = await crypto.subtle.importKey('pkcs8', fromB64(from.replace(/-----[^-]+-----/g, '').replace(/\\[nr]/g, '').replace(/[\s"']/g, '')), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']); }
  catch (e) { throw err('APPLE_MUSIC_PRIVATE_KEY on the Worker isn’t a MusicKit key. Paste the whole .p8 file.', 503); }
  signer = { from, key };
  return key;
}
const claims = (env, ms, origin) => {
  const now = Math.floor(Date.now() / 1000);
  return b64json({ alg: 'ES256', kid: clean(env.APPLE_MUSIC_KEY_ID, 40), typ: 'JWT' }) + '.' + b64json({ iss: clean(env.APPLE_MUSIC_TEAM_ID, 40), iat: now - 30, exp: now + Math.floor(ms / 1000), ...(origin ? { origin: [origin] } : {}) });
};
async function developerToken(env, ms, origin) {
  const key = await signingKey(env), body = claims(env, ms, origin);
  return body + '.' + toB64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body)));
}
let ownToken = { for: '', value: '', until: 0 };   // the Worker's own, reused
async function workerToken(env) {
  const mine = [env.APPLE_MUSIC_TEAM_ID, env.APPLE_MUSIC_KEY_ID, env.APPLE_MUSIC_PRIVATE_KEY].join('|');
  if (ownToken.for !== mine || ownToken.until < Date.now()) ownToken = { for: mine, value: await developerToken(env, 3600e3), until: Date.now() + 50 * 60e3 };
  return ownToken.value;
}
// Shaped like the real ones, so the player starts; Apple refuses both.
const placeholders = (env, ms, origin) => ({ developer: claims(env, ms, origin) + '.' + 'A'.repeat(86), user: 'kept-on-the-worker' });

// ---- The saved sign-in --------------------------------------------------------------
async function readAccount(env, kv, who) {
  const raw = await kv.get(userKey(who), 'json');
  if (!raw || !raw.sealed) return null;
  const t = await unseal(env, raw.sealed);
  return t && t.user ? { store: raw.store || 'us', name: raw.name || '', at: raw.at || 1, user: t.user } : null;
}
const wanted = (a) => { if (!a) throw err('Connect your Apple Music first.', 401, { connect: true }); return a; };

async function ask(env, user, path, { method = 'GET', query, body } = {}) {
  const url = new URL(apiBase(env) + path);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const headers = { Authorization: 'Bearer ' + await workerToken(env), 'Music-User-Token': user, ...(body ? { 'Content-Type': 'application/json' } : {}) };
  let r;
  try { r = await fetch(url.href, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }); }
  catch (e) { throw err('Couldn’t reach Apple Music. Try again in a minute.', 502); }
  const text = await r.text();
  let d = null;
  try { d = text ? JSON.parse(text) : null; } catch (e) { /* nothing to read */ }
  return { ok: r.ok, status: r.status, d, retryAfter: Number(r.headers.get('Retry-After')) || 0 };
}
const NO_KEY = 'Apple refused the key on the Worker (APPLE_MUSIC_TEAM_ID / APPLE_MUSIC_KEY_ID / APPLE_MUSIC_PRIVATE_KEY).';
// Which country's Apple Music this sign-in belongs to. Also tells a good
// sign-in from a bad one: null when Apple no longer takes it.
async function storefront(env, user) {
  const r = await ask(env, user, '/me/storefront');
  if (r.status === 401) throw err(NO_KEY, 502);
  if (r.status === 403) return null;
  const s = r.ok && r.d && r.d.data && r.d.data[0];
  if (!s || !/^[a-z]{2}$/.test(s.id || '')) throw err('Apple Music answered ' + r.status + '. Try again in a minute.', 502);
  return { store: s.id, name: clean(s.attributes && s.attributes.name, 60) };
}

// ---- The Apple Music API, one fixed list of calls ---------------------------------------
// Only what the tab uses. /catalog/… gets the person's own country put in here.
const CAT = '[0-9]{1,20}', LIB = '[ilpr]\\.[A-Za-z0-9]{1,64}', LIST = 'pl\\.[A-Za-z0-9-]{1,80}(?:\\.[A-Za-z0-9-]{1,40})?';
const SONG = `(?:songs/${CAT}|library-songs/i\\.[A-Za-z0-9]{1,64})`;
const ALLOWED = {
  GET: ['/me/recent/played', '/me/recent/played/tracks', '/me/recommendations', '/me/history/heavy-rotation', '/me/library/(?:songs|albums|artists|playlists)',
    `/me/library/(?:albums|playlists)/${LIB}(?:/tracks)?`, `/me/library/artists/${LIB}(?:/albums)?`, `/me/ratings/${SONG}`,
    '/catalog/search', `/catalog/albums/${CAT}(?:/tracks)?`, `/catalog/playlists/${LIST}(?:/tracks)?`, `/catalog/artists/${CAT}(?:/albums|/view/top-songs)?`],
  PUT: [`/me/ratings/${SONG}`],
  POST: ['/me/library', `/me/library/playlists/${LIB}/tracks`],
  DELETE: [`/me/ratings/${SONG}`]
};
const ALLOWED_RE = Object.fromEntries(Object.entries(ALLOWED).map(([m, list]) => [m, new RegExp('^(?:' + list.join('|') + ')$')]));
export const callAllowed = (method, path) => Object.hasOwn(ALLOWED_RE, method) && ALLOWED_RE[method].test(path);
const QUERY = /^(?:term|types|limit|offset|include|include\[(?:songs|library-songs|library-albums)\]|sort|ids\[(?:songs|albums|playlists)\])$/;
// What is sent along is built here too, never passed on as it came.
function callBody(method, path, b) {
  if (method === 'PUT') return { type: 'rating', attributes: { value: 1 } };
  if (method !== 'POST' || path === '/me/library') return undefined;
  const data = (Array.isArray(b && b.data) ? b.data : []).slice(0, 100).map((x) => ({ id: String((x && x.id) || ''), type: String((x && x.type) || '') })).filter((x) => new RegExp('^' + SONG + '$').test(x.type + '/' + x.id));
  if (!data.length) throw err('Pick a song first.', 400);
  return { data };
}
async function callApi(env, kv, who, { method, path, query, body }) {
  const a = wanted(await readAccount(env, kv, who));
  const q = {};
  for (const [k, v] of Object.entries(query || {})) if (QUERY.test(k) && v !== undefined && v !== null && v !== '') q[k] = String(v).slice(0, 2000);
  const r = await ask(env, a.user, path.replace(/^\/catalog\//, '/catalog/' + a.store + '/'), { method, query: q, body: callBody(method, path, body) });
  if (r.ok) return r.d;
  const e = (r.d && r.d.errors && r.d.errors[0]) || {}, said = clean(e.detail || e.title, 200);
  if (r.status === 401) throw err(NO_KEY, 502);
  if (r.status === 403) {
    // "No" to this one thing, or is the whole sign-in over?
    if (await storefront(env, a.user)) throw err('Apple Music doesn’t allow that. It needs a subscription with Sync Library on.', 403, { reason: 'NOT_ALLOWED' });
    await kv.delete(userKey(who));
    throw err('Your Apple Music sign-in ended. Connect again.', 401, { connect: true, expired: true });
  }
  if (r.status === 404) throw err('Apple Music couldn’t find that.', 404);
  if (r.status === 429) throw err('Apple Music is asking us to slow down. Try again in ' + (r.retryAfter > 90 ? 'a while' : 'a few seconds') + '.', 429, { retryAfter: r.retryAfter });
  if (r.status >= 500) throw err('Apple Music is having trouble right now. Try again in a minute.', 502);
  throw err('Apple Music answered ' + r.status + (said ? ': ' + said : '.'), 400);
}

// ---- Routes for signed-in people ----------------------------------------------------
// `who` is the verified account name (worker.js checks the session, the role,
// the allowed list and blocks before calling this). `inApp`: asked from the
// web app, the only place where connecting starts.
export async function appleApi(req, env, url, { who, inApp, json }) {
  const kv = env.TELEMETRY, path = url.pathname;
  try {
    if (path === '/apple/status' && req.method === 'GET') {
      if (!appleReady(env)) return json({ ok: true, ready: false });
      try { await signingKey(env); } catch (e) { return json({ ok: true, ready: false, problem: e.message }); }
      const a = await readAccount(env, kv, who);
      return json({ ok: true, ready: true, connected: !!a, name: a ? a.name : '', store: a ? a.store : '', at: a ? a.at : 0 });
    }
    if (!appleReady(env)) return json({ ok: false, setup: true, error: 'Apple Music isn’t set up on the Worker yet.' }, 503);
    if (path === '/apple/link' && req.method === 'POST') {
      if (!inApp) return json({ ok: false, useApp: true, error: 'Connect Apple Music in the Saints Service web app on your phone.' }, 403);
      const t = await signLink(env, { u: who, n: randomId(18), x: Date.now() + LINK_MS });
      return json({ ok: true, url: url.origin + '/apple/start?t=' + encodeURIComponent(t) });
    }
    if (path === '/apple/disconnect' && req.method === 'POST') {
      await kv.delete(userKey(who));
      return json({ ok: true });
    }
    if (path === '/apple/token' && req.method === 'GET') {
      // The file has no use for these: its player gets placeholders.
      if (!inApp) return json({ ok: false, error: 'Only the web app’s player gets this.' }, 403);
      const a = wanted(await readAccount(env, kv, who));
      return json({ ok: true, developer: await developerToken(env, PLAYER_MS, url.origin), user: a.user, store: a.store, until: Date.now() + PLAYER_MS });
    }
    if (path === '/apple/player-link' && req.method === 'GET') {
      const a = wanted(await readAccount(env, kv, who)), until = Date.now() + TICKET_MS;
      const t = await signLink(env, { u: who, n: randomId(12), x: until, k: 'player', at: a.at });
      return json({ ok: true, url: url.origin + RELAY + t + '/player', until });
    }
    if (path === '/apple/api' && req.method === 'POST') {
      const b = await req.json().catch(() => null);
      const method = String((b && b.method) || 'GET').toUpperCase(), p = String((b && b.path) || '');
      if (!callAllowed(method, p)) return json({ ok: false, error: 'That Apple Music call isn’t supported.' }, 400);
      return json({ ok: true, data: await callApi(env, kv, who, { method, path: p, query: b.query, body: b.body }) });
    }
    return json({ ok: false, error: 'Not found' }, 404);
  } catch (e) {
    return json({ ok: false, error: e.status ? e.message : 'Something went wrong with Apple Music. Try again.', ...(e.extra || {}) }, e.status || 500);
  }
}

// ---- Routes a browser opens by itself (no session headers) ----------------------------
const sdkUrl = (env) => (env && env.APPLE_SDK) || SDK_URL;
const APPLE = 'https://*.apple.com https://*.mzstatic.com';
const startCsp = (env, nonce) => `default-src 'none'; script-src 'nonce-${nonce}' ${new URL(sdkUrl(env)).origin}; style-src 'unsafe-inline'; connect-src 'self' ${APPLE}; img-src ${APPLE} data:; frame-src ${APPLE}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`;
const page = (env, title, inner, o = {}) => connectPage(title, inner, { ...o, csp: startCsp(env, o.nonce || 'none') });

const liveTicket = ticketChecker({ readLink }, async (env, who) => { const a = await env.TELEMETRY.get(userKey(who), 'json'); return a ? a.at || 1 : 0; });
// What the relay puts in on the way to Apple. Kept a minute, like the ticket.
let real = { ticket: '', user: '', until: 0 };
async function realTokens(env, ticket, link) {
  if (real.ticket !== ticket || real.until < Date.now()) {
    const a = await readAccount(env, env.TELEMETRY, link.u);
    if (!a || a.at !== link.at) return null;
    real = { ticket, user: a.user, until: Date.now() + 60e3 };
  }
  return { user: real.user, developer: await workerToken(env) };
}

// mayUse(name): may this account use Apple Music right now? (worker.js)
export async function applePages(req, env, url, { mayUse }) {
  const path = url.pathname;
  if (path.startsWith(RELAY)) {
    const [, ticket, rest] = /^([\w.-]+)\/(.*)$/.exec(path.slice(RELAY.length)) || [];
    const link = ticket && appleReady(env) && env.TELEMETRY ? await liveTicket(env, ticket, mayUse) : null;
    const tokens = link && await realTokens(env, ticket, link);
    if (!tokens) return new Response('This player link has ended.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    if (rest === 'player' && req.method === 'GET') return playerPage(env, { origin: url.origin, ticket, tokens: placeholders(env, link.x - Date.now(), url.origin) });
    return relay(req, env, url, ticket, rest, tokens);
  }
  if (path === '/apple/player' && req.method === 'GET') return playerPage(env);
  if (path === '/apple/img' && req.method === 'GET') return coverArt(url, /^(?:[a-z0-9-]+\.)+mzstatic\.com$|^store-\d+\.blobstore\.apple\.com$/, env.APPLE_IMG_TEST);
  if (path === '/apple/finish' && req.method === 'POST') return finish(req, env, url);
  if (path !== '/apple/start' || req.method !== 'GET') return null;
  if (!appleReady(env) || !env.TELEMETRY) return page(env, 'Apple Music', '<h1>Apple Music isn’t set up yet</h1><p>The owner needs to add the Apple Music key to the Worker.</p>', { status: 503 });

  // Names the account being connected before Apple's sign-in opens. Otherwise
  // someone could send you their link and have your Apple Music land on their
  // account. Finishing needs a random value that is both in this page and in
  // a cookie, so no other website can do it for you.
  const token = url.searchParams.get('t'), link = await readLink(env, token);
  if (!link) return page(env, 'Apple Music', '<h1>This link has ended</h1><p>Go back to the Apple Music tab in the web app and press Connect again.</p>', { status: 400 });
  let developer;
  try { developer = await developerToken(env, link.x - Date.now() + 60e3, url.origin); }
  catch (e) { return page(env, 'Apple Music', `<h1>Apple Music isn’t set up yet</h1><p>${esc(e.message)}</p>`, { status: 503 }); }
  const proof = randomId(18), nonce = randomId(12);
  return page(env, 'Connect Apple Music', `<h1>Connect Apple Music</h1><p>Your Apple Music will be connected to the Saints Service account <b>${esc(link.u)}</b>.</p><p>Not your account? Close this window.</p>
<button id="go" type="button" disabled>Continue to Apple Music</button><p id="say" role="status">Loading…</p>
<script nonce="${nonce}">${startScript({ link: token, proof, developer, sdk: sdkUrl(env) })}</script>`, { nonce, headers: { 'Set-Cookie': `${PAGE_COOKIE}=${proof}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${LINK_MS / 1000}` } });
}

const inScript = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
const startScript = (d) => `(function () {
  'use strict';
  var D = ${inScript(d)}, music = null, go = document.getElementById('go'), note = document.getElementById('say');
  function say(t) { note.textContent = t || ''; }
  // MusicKit keeps a sign-in in this browser. Ours is kept on the Worker.
  function tidy() { try { Object.keys(localStorage).forEach(function (k) { if (/^music\\./.test(k)) localStorage.removeItem(k); }); } catch (e) {} }
  function fail(t) { say(t); go.disabled = false; }
  tidy();
  // Apple's window is told this page's address: not with the link in it.
  history.replaceState(null, '', '/apple/start');
  document.addEventListener('musickitloaded', function () {
    Promise.resolve(MusicKit.configure({ developerToken: D.developer, app: { name: 'Saints Service', build: '1' }, persist: 'memory', suppressErrorDialog: true })).then(function (m) { music = m || MusicKit.getInstance(); go.disabled = false; say(''); }, function () { say('Apple Music didn’t load here. Try again in a minute.'); });
  });
  go.addEventListener('click', function () {
    go.disabled = true; say('Sign in with Apple in the window that opened.');
    music.authorize().then(function (token) {
      tidy();
      if (!token) { fail('Apple Music wasn’t given permission. Press Continue to try again.'); return; }
      say('Connecting…');
      return fetch('/apple/finish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: D.link, page: D.proof, token: token }) }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d.ok) { fail(d.error || 'That didn’t work. Try again.'); return; }
        go.remove(); document.querySelector('h1').textContent = 'Apple Music is connected';
        say('It’s ready here and in the downloaded file on your computer.');
        setTimeout(function () { location.replace('/console/#tab=applemusic'); }, 1500);
      });
    }).catch(function () { tidy(); fail('Apple’s sign-in didn’t finish. Press Continue to try again.'); });
  });
  // Some phones don't let a home-screen app hear back from a second window.
  if (navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)) {
    var tip = document.createElement('p'), copy = document.createElement('button');
    tip.textContent = 'If nothing happens after you sign in, copy this link and open it in your browser. It works for 10 minutes. Don’t share it.';
    copy.type = 'button'; copy.className = 'plain'; copy.textContent = 'Copy link';
    copy.addEventListener('click', function () { navigator.clipboard.writeText(location.origin + '/apple/start?t=' + encodeURIComponent(D.link)).then(function () { copy.textContent = 'Copied'; }, function () { copy.textContent = 'Couldn’t copy'; }); });
    document.querySelector('main').append(tip, copy);
  }
  var s = document.createElement('script');
  s.src = D.sdk;
  s.onerror = function () { say('Apple Music didn’t load. Check your connection and open this page again.'); };
  document.head.appendChild(s);
})();`;

// The connect page hands over what Apple gave it. Checked with Apple first.
async function finish(req, env, url) {
  const done = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(o.ok ? { 'Set-Cookie': `${PAGE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` } : {}) } });
  if (!appleReady(env) || !env.TELEMETRY) return done({ ok: false, error: 'Apple Music isn’t set up yet.' }, 503);
  if (req.headers.get('Origin') !== url.origin || Number(req.headers.get('Content-Length')) > 8000) return done({ ok: false, error: 'Not from here.' }, 403);
  const b = await req.json().catch(() => null) || {}, proof = readCookie(req, PAGE_COOKIE);
  if (!proof || b.page !== proof) return done({ ok: false, error: 'Open this page again from the Apple Music tab.' }, 403);
  const link = await readLink(env, b.link);
  if (!link) return done({ ok: false, error: 'This page has been open too long. Press Connect again in the Apple Music tab.' }, 400);
  if (typeof b.token !== 'string' || !/^[\x21-\x7e]{20,4000}$/.test(b.token)) return done({ ok: false, error: 'Apple didn’t finish the sign-in. Try again.' }, 400);
  try {
    const s = await storefront(env, b.token);
    if (!s) return done({ ok: false, error: 'Apple didn’t accept that sign-in. It needs an Apple Music subscription.' }, 403);
    await env.TELEMETRY.put(userKey(link.u), JSON.stringify({ store: s.store, name: s.name, at: Date.now(), sealed: await seal(env, { user: b.token }) }));
    return done({ ok: true });
  } catch (e) { return done({ ok: false, error: e.status ? e.message : 'Something went wrong. Try again.' }, e.status || 500); }
}

// The page the console frames for sound: Apple's MusicKit, the queue it plays,
// and nothing else. It reports what's playing to the page that framed it.
// Messages back go to '*' because the downloaded file's origin is "null"; they
// carry only what is playing. The web app's asks its page for the two tokens;
// `via` (the file's) starts with placeholders and sends everything through the
// Worker, which puts the real ones in.
const playerPage = (env, via) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>Apple Music player</title>
<style>html,body{margin:0;height:100%;background:transparent}#go{width:100%;height:100%;border:0;border-radius:10px;background:#2dd4bf;color:#06201d;font:600 13px system-ui,sans-serif;cursor:pointer}</style>${via ? '<script>' + relayShim(via.origin, via.ticket) + '</script>' : ''}</head>
<body><button id="go" type="button">Tap to start the sound</button>
<script>${playerScript({ sdk: via ? SDK_URL : sdkUrl(env), tokens: via ? via.tokens : null })}</script></body></html>`, { headers: {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': via ? 'no-store' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': via ? 'no-referrer' : 'strict-origin-when-cross-origin',
  'Content-Security-Policy': via ? RELAY_CSP : `default-src 'none'; script-src 'unsafe-inline' ${new URL(sdkUrl(env)).origin}; worker-src blob:; style-src 'unsafe-inline'; connect-src blob: data: ${APPLE}; media-src blob: data: ${APPLE}; img-src ${APPLE} data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`
} });

const playerScript = (d) => `(function () {
  'use strict';
  var D = ${inScript(d)}, music = null, started = false, volume = 0.6, shuffle = false, repeat = 'off', plays = 0, loading = Promise.resolve(), timer = 0, lastTime = 0, over = false, store = 'us', lined = [];
  function tell(type, data) { parent.postMessage({ saintsApple: 1, type: type, data: data === undefined ? null : data }, '*'); }
  // Signing in happens on the connect page only: MusicKit never gets to open
  // Apple's window from here.
  window.open = function () { return null; };

  // ---- What's playing ----
  function slim(i) {
    var a = i.attributes || {}, p = a.playParams || {};
    return { id: String(i.id), catalogId: String(p.catalogId || (p.isLibrary ? '' : i.id)), name: a.name || i.title || '', artist: a.artistName || i.artistName || '', artwork: a.artwork && a.artwork.url ? { url: a.artwork.url } : null, duration: a.durationInMillis || i.playbackDuration || 0 };
  }
  function now() {
    timer = 0; lastTime = Date.now();
    var i = music.nowPlayingItem, S = MusicKit.PlaybackStates, s = music.playbackState;
    if (!i) { tell('state', null); return; }
    var t = slim(i);
    tell('state', { track: t, position: Math.round((music.currentPlaybackTime || 0) * 1000), duration: Math.round((music.currentPlaybackDuration || 0) * 1000) || t.duration,
      paused: [S.none, S.paused, S.stopped, S.ended, S.completed].indexOf(s) >= 0, shuffle: shuffle, repeat: repeat });
  }
  function soon() { if (!timer) timer = setTimeout(now, 60); }
  function queue() {
    var q = music.queue, items = (q && q.items) || [], at = music.nowPlayingItemIndex;
    var from = Math.max(0, at - 1);   // jump counts from the start, so say where this piece begins
    tell('queue', { items: items.slice(from, from + 150).map(slim), at: at - from, from: from });
  }
  function kind(e) {
    var r = (e && (e.reason || e.name)) || '', drm = /NO DRM/.test((e && e.message) || '');
    return drm ? 'drm' : r === 'SUBSCRIPTION_ERROR' ? 'subscription' : 'playback';
  }
  function oops(e) {
    var r = (e && (e.reason || e.name)) || '';
    if (r === 'USER_INTERACTION_REQUIRED' || r === 'NotAllowedError') { tell('blocked'); return; }
    if (r === 'AbortError') return;   // another song was picked meanwhile
    var k = kind(e);
    if (k !== 'playback') over = true;
    tell('error', { kind: k, fatal: over });
  }

  // ---- Playing ----
  function start(what, again) {
    var mine = again || ++plays;
    lined = [];
    // One queue at a time, and only the last one asked for gets to play.
    loading = loading.then(function () {
      if (mine !== plays) return;
      var o = { repeatMode: { off: 0, track: 1, context: 2 }[repeat], startPlaying: false };
      if (what.songs) { o.songs = what.songs; if (what.start > 0) o.startWith = what.songs[what.start]; }
      else { o[what.album ? 'album' : 'playlist'] = what.album || what.playlist; if (what.start) o.startWith = String(what.start); }
      music.shuffleMode = 0;   // back on once the picked song is the one playing
      return music.setQueue(o).then(function () { if (mine !== plays) return; music.play().catch(oops); if (!what.songs) rest(what, mine, 100); });
    }).catch(function (e) {
      if (mine !== plays) return;
      // Songs Apple no longer has: play the rest.
      var gone = e && Array.isArray(e.data) ? e.data.map(function (x) { return x && String(x.id); }) : [];
      var left = !again && what.songs ? what.songs.filter(function (id) { return gone.indexOf(id) < 0; }) : [];
      if (left.length && left.length < what.songs.length) { start({ songs: left, start: Math.max(0, left.indexOf(what.songs[what.start])) }, mine); return; }
      oops(e);
    });
  }
  // MusicKit takes the first 100 songs of a playlist or album. The rest are
  // added behind them.
  function rest(what, mine, from) {
    var id = what.album || what.playlist, kind = what.album ? 'albums/' : 'playlists/';
    if (music.queue.length < 100 || from >= 2000) return;
    music.api.music('/v1/' + (/^[lp]\\./.test(id) ? 'me/library/' : 'catalog/' + store + '/') + kind + id + '/tracks', { offset: from, limit: 100 }).then(function (r) {
      var d = (r && r.data) || {};
      if (mine !== plays || !d.data || !d.data.length) return;
      return music.playLater({ items: d.data }).then(function () { if (d.next && mine === plays) rest(what, mine, from + 100); });
    }).catch(function () {});   // the first ones still play
  }
  // Adding to the queue: right after this song (next), after this song and
  // whatever was added before it (soon, as Spotify does), or at the very end.
  // It waits for a queue that is still loading, and says how it went.
  function add(d) {
    var had = 0;
    loading = loading.then(function () {
      var items = (music.queue && music.queue.items) || [], left = lined.slice(), k = music.nowPlayingItemIndex + 1, o = { songs: d.songs }, j;
      had = items.length;
      while (k < items.length && (j = left.indexOf(String(items[k].id))) >= 0) { left.splice(j, 1); k++; }
      return d.next ? music.playNext(o) : d.soon && k > 0 && k < items.length ? music.playAt(k, o) : music.playLater(o);
    }).then(function () {
      var ok = music.queue.items.length > had;
      if (ok) lined = d.next ? d.songs.concat(lined) : d.soon ? lined.concat(d.songs) : lined;
      tell('added', { n: d.n, ok: ok }); soon();
    }, function (e) { tell('added', { n: d.n, ok: false }); if (!d.n) oops(e); });
  }
  function act(a, d) {
    var S = MusicKit.PlaybackStates, p;
    if (a === 'play') return start(d);
    if (a === 'start') return window.saintsStart();
    if (a === 'toggle') p = music.isPlaying ? music.pause() : music.playbackState === S.completed ? music.changeToMediaAtIndex(0) : music.play();
    else if (a === 'pause') p = music.pause();
    else if (a === 'next') p = music.skipToNextItem();
    else if (a === 'previous') p = music.currentPlaybackTime > 3 || music.nowPlayingItemIndex < 1 ? music.seekToTime(0) : music.skipToPreviousItem();
    else if (a === 'seek') p = music.seekToTime(d.value / 1000);
    else if (a === 'jump') p = music.changeToMediaAtIndex(d.value);
    else if (a === 'add') add(d);
    else if (a === 'shuffle') { shuffle = !!d.value; music.shuffleMode = shuffle ? 1 : 0; soon(); }
    else if (a === 'repeat') { repeat = d.value; music.repeatMode = { off: 0, track: 1, context: 2 }[repeat] || 0; soon(); }
    if (p && p.then) p.then(soon, oops);
  }

  // ---- Starting ----
  function configure(t) {
    if (started) return;
    started = true;
    Promise.resolve(MusicKit.configure({ developerToken: t.developer, app: { name: 'Saints Service', build: '1' }, persist: 'memory', suppressErrorDialog: true })).then(function (m) {
      var E = MusicKit.Events;
      music = m || MusicKit.getInstance();
      music.musicUserToken = t.user;
      music.volume = volume;
      // Also tells MusicKit which country's Apple Music this is.
      return music.me().then(function (me) {
        if (!me || !me.subscription || !me.subscription.active) { over = true; tell('error', { kind: 'subscription', fatal: true }); return; }
        store = me.subscription.storefront || store;
        [E.playbackStateDidChange, E.playbackDurationDidChange].forEach(function (n) { music.addEventListener(n, soon); });
        music.addEventListener(E.playbackTimeDidChange, function () { if (Date.now() - lastTime > 5000) soon(); });
        music.addEventListener(E.nowPlayingItemDidChange, function () { var j = music.nowPlayingItem ? lined.indexOf(String(music.nowPlayingItem.id)) : -1; if (j >= 0) lined = lined.slice(j + 1); if (shuffle && music.nowPlayingItem && !music.shuffleMode) music.shuffleMode = 1; soon(); setTimeout(queue, 60); });
        [E.queueItemsDidChange, E.queuePositionDidChange].forEach(function (n) { music.addEventListener(n, function () { setTimeout(queue, 60); }); });
        music.addEventListener(E.mediaPlaybackError, oops);
        music.addEventListener(E.drmUnsupported, function () { music.stop(); if (!over) { over = true; tell('error', { kind: 'drm', fatal: true }); } });
        tell('ready');
      });
    }).catch(function () { over = true; tell('error', { kind: 'setup', fatal: true }); });
  }
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || typeof e.data.saintsAppleDo !== 'string') return;
    var d = e.data, a = d.saintsAppleDo;
    if (a === 'token') { if (!D.tokens && window.MusicKit) configure(d); return; }
    if (a === 'volume') { volume = Math.min(1, Math.max(0, Number(d.value) || 0)); if (music) music.volume = volume; return; }
    if (music && !over) try { act(a, d); } catch (x) { oops(x); }
  });
  // On an iPhone: a music player's sound, so the silent switch and a locked
  // screen don't stop it.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  // The web app calls these from a tap of its own (same address). Loading an
  // empty player during a tap is what lets it start by itself later.
  var woken = false;
  window.saintsWake = function () {
    if (!music || music.nowPlayingItem) return;
    // MusicKit's own way: it makes its players now and uses them later.
    if (!woken && music.deferPlayback) { woken = true; music.deferPlayback(); }
    [].forEach.call(document.querySelectorAll('audio, video'), function (el) { if (!el.currentSrc && !el.srcObject) el.load(); });
  };
  window.saintsStart = function () { if (music) music.play().then(function () { tell('unblocked'); }, oops); };
  document.getElementById('go').addEventListener('click', window.saintsStart);
  document.addEventListener('musickitloaded', function () { if (D.tokens) configure(D.tokens); else tell('token'); });
  var s = document.createElement('script');
  s.src = D.sdk;
  s.onerror = function () { tell('error', { kind: 'sdk_blocked', fatal: true }); };
  document.head.appendChild(s);
})();`;
