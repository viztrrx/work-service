// Spotify tab: the Worker's half. For the owner and admins.
//
// People sign in to Spotify in ONE place: the web app (/console/), usually on
// their phone. The sign-in is kept here under their Saints Service account, so
// the downloaded file they're signed in to has it too, and never opens a
// Spotify page itself:
//
//   /spotify/link        (POST, the web app only) a link to start connecting
//   /spotify/start       a page naming the Saints Service account, then Spotify
//   /spotify/callback    Spotify sends the person back here; keeps the sign-in
//   /spotify/status      is this account connected?
//   /spotify/api         (POST) one Spotify Web API call, from a fixed list
//   /spotify/token       a short-lived token for the player below
//   /spotify/player-link the player's address, for the web app and the
//                        downloaded file
//   /spotify/r/…         that player: Spotify's Web Playback SDK, with
//                        everything it needs from Spotify carried by this
//                        Worker (web/spotify-relay.js)
//   /spotify/player      the same with Spotify's own frame, for a web app where
//                        the one above doesn't work
//   /spotify/img         cover art (Spotify's image hosts only)
//   /spotify/lyrics      the words of a song, with their times (web/lyrics.js)
//   /spotify/disconnect  (POST) forget the sign-in
//
// The refresh token never leaves the Worker (kept encrypted in KV). The
// browser only ever gets the one-hour access token the playback SDK needs.
//
// Needs an app from developer.spotify.com: the Worker secrets
// SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET, with
// <this Worker>/spotify/callback as a redirect URI.
//
// Base URLs can be pointed elsewhere for tests: SPOTIFY_API, SPOTIFY_ACCOUNTS,
// SPOTIFY_SDK, SPOTIFY_IMG_TEST (one extra image host), SPOTIFY_RELAY_TEST,
// LYRICS_API.

import { APP_CSP, RELAY, RELAY_CSP, relay, relayShim } from './spotify-relay.js';
import { findLyrics } from './lyrics.js';
import { connectPage, coverArt, esc, randomId, readCookie, ticketChecker, vault } from './vault.js';

export const SCOPES = [
  'streaming', 'user-read-email', 'user-read-private',                       // the playback SDK
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'user-library-read', 'user-library-modify', 'user-follow-read', 'user-follow-modify',
  'playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-public', 'playlist-modify-private',
  'user-read-recently-played', 'user-top-read'
].join(' ');
const LINK_MS = 10 * 60e3;          // how long a "connect" link works
const TICKET_MS = 24 * 3600e3;      // how long a player's address works
const EARLY_MS = 2 * 60e3;          // renew the access token this long before it ends
const COOKIE = 'sp_link';
const PAGE_COOKIE = '__Host-sp_page';   // proves Continue was pressed on our own page
const accountsBase = (env) => (env && env.SPOTIFY_ACCOUNTS) || 'https://accounts.spotify.com';
const apiBase = (env) => (env && env.SPOTIFY_API) || 'https://api.spotify.com/v1';
const nap = (ms) => new Promise((res) => setTimeout(res, ms));
const NAPS = [250, 900];             // between tries when Spotify can't be reached or is having a bad moment
const ASK_MS = 7.5e3;                // how long Spotify may take to answer (three tries fit in the 25 s the page waits)
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const err = (message, status, extra) => Object.assign(new Error(message), { status, extra: extra || {} });
export const spotifyReady = (env) => !!(env && env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);
export const userKey = (who) => 'spotify:' + String(who).trim().toLowerCase().slice(0, 40);

const { seal, unseal, signLink, readLink } = vault('spotify', (env) => env.SPOTIFY_CLIENT_SECRET);

// ---- Spotify sign-in -----------------------------------------------------------
async function tokenCall(env, form) {
  let r;
  // Renewing can be asked again; a sign-in code only works once.
  for (let i = 0; ; i++) {
    const last = form.grant_type !== 'refresh_token' || i >= NAPS.length;
    try {
      r = await fetch(accountsBase(env) + '/api/token', {
        method: 'POST',
        headers: { Authorization: 'Basic ' + btoa(env.SPOTIFY_CLIENT_ID + ':' + env.SPOTIFY_CLIENT_SECRET), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(ASK_MS)
      });
    } catch (e) { if (last) throw err('Couldn’t reach Spotify. Try again in a minute.', 502); await nap(NAPS[i]); continue; }
    if (r.status < 500 || last) break;
    await nap(NAPS[i]);
  }
  const d = await r.json().catch(() => ({}));
  if (r.ok && d.access_token) return d;
  if (d.error === 'invalid_grant') throw err('Your Spotify sign-in ended. Connect again.', 401, { connect: true, expired: true });
  if (d.error === 'invalid_client') throw err('Spotify refused the app keys on the Worker (SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET).', 502);
  throw err('Spotify sign-in answered ' + r.status + '. Try again in a minute.', 502);
}
async function readAccount(env, kv, who) {
  const raw = await kv.get(userKey(who), 'json');
  if (!raw || !raw.sealed) return null;
  const t = await unseal(env, raw.sealed);
  return t && t.refresh ? { name: raw.name || '', id: raw.id || '', product: raw.product || '', at: raw.at || 0, ...t } : null;
}
async function writeAccount(env, kv, who, a) {
  await kv.put(userKey(who), JSON.stringify({ name: a.name, id: a.id, product: a.product, at: a.at, sealed: await seal(env, { refresh: a.refresh, access: a.access, until: a.until }) }));
}
// The access token, renewed when it's about to end (or when Spotify refused it).
async function accessFor(env, kv, who, force) {
  const a = await readAccount(env, kv, who);
  if (!a) throw err('Connect your Spotify account first.', 401, { connect: true });
  if (!force && a.access && a.until - EARLY_MS > Date.now()) return a;
  let d;
  try { d = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: a.refresh }); }
  catch (e) {
    if (!(e.extra && e.extra.expired)) {
      // Spotify's sign-in is down for a moment, and the token still works.
      if (!force && a.access && a.until - 5e3 > Date.now()) return a;
      throw e;
    }
    // Another request may have renewed it at the same moment, with a new
    // refresh token in place of ours. Only when it's still ours has it ended.
    await nap(NAPS[0]);
    const now = await readAccount(env, kv, who);
    if (now && now.refresh !== a.refresh && now.access && now.until > Date.now()) return now;
    if (now && now.refresh === a.refresh) await kv.delete(userKey(who));
    throw e;
  }
  a.access = d.access_token;
  a.until = Date.now() + (Number(d.expires_in) || 3600) * 1000;
  if (d.refresh_token) a.refresh = d.refresh_token;   // Spotify may hand out a new one
  // Not being able to keep it is no reason to stop the music: the next request
  // renews it again. A new refresh token has to be kept, though.
  try { await writeAccount(env, kv, who, a); }
  catch (e) { if (d.refresh_token) { await nap(1100); await writeAccount(env, kv, who, a); } }   // one write a second
  return a;
}

// ---- The Web API, one fixed list of calls ------------------------------------------
// Only what the tab uses. The paths follow Spotify's 2026 Web API (playlist
// songs at /items, one /me/library for everything saved).
const ID = '[A-Za-z0-9]{1,64}';
const ALLOWED = {
  GET: ['/me', '/me/playlists', '/me/tracks', '/me/albums', '/me/following', '/me/top/(?:tracks|artists)', '/me/player', '/me/player/devices', '/me/player/queue',
    '/me/player/recently-played', '/me/library/contains', '/search', `/playlists/${ID}`, `/playlists/${ID}/items`, `/albums/${ID}`, `/albums/${ID}/tracks`, `/artists/${ID}`, `/artists/${ID}/albums`],
  PUT: ['/me/player', '/me/player/(?:play|pause|seek|repeat|shuffle|volume)', '/me/library'],
  POST: ['/me/player/(?:next|previous|queue)', `/playlists/${ID}/items`],
  DELETE: ['/me/library']
};
const ALLOWED_RE = Object.fromEntries(Object.entries(ALLOWED).map(([m, list]) => [m, new RegExp('^(?:' + list.join('|') + ')$')]));
export const callAllowed = (method, path) => !!ALLOWED_RE[method] && ALLOWED_RE[method].test(path);

function apiProblem(status, d, retryAfter, text) {
  const e = (d && d.error) || {};
  const reason = clean(e.reason, 60), said = clean(typeof e === 'string' ? e : e.message || (d ? '' : text), 200);   // some refusals are plain text
  if (status === 429) return err('Spotify is asking us to slow down. Try again in ' + (retryAfter > 90 ? 'a while' : 'a few seconds') + '.', 429, { retryAfter });
  if (reason === 'PREMIUM_REQUIRED' || /premium required/i.test(said)) return err('Spotify only lets Premium accounts control playback from other apps.', 403, { reason: 'PREMIUM_REQUIRED' });
  if (reason === 'NO_ACTIVE_DEVICE' || (status === 404 && /device/i.test(said))) return err('No Spotify device is ready. Pick one in Devices.', 404, { reason: 'NO_ACTIVE_DEVICE' });
  if (status === 403 && /premium subscription.*owner/i.test(said)) return err('Spotify needs the owner of the app to have Premium.', 403, { reason: 'OWNER_PREMIUM' });
  if (status === 403 && /not (?:be )?registered|developer\.spotify\.com/i.test(said)) return err(NOT_ADDED, 403, { reason: 'NOT_ADDED' });
  if (status === 403) return err(said && !/^forbidden\.?$/i.test(said) ? 'Spotify said no: ' + said : 'Spotify doesn’t allow that here.', 403, { reason });
  if (status === 404) return err('Spotify couldn’t find that.', 404, { reason });
  if (status >= 500) return err('Spotify is having trouble right now. Try again in a minute.', 502);
  return err('Spotify answered ' + status + (said ? ': ' + said : '.'), 400, { reason });
}
const NOT_ADDED = 'This Spotify account isn’t on the app’s list yet. The owner adds it (name and Spotify email) at developer.spotify.com → the app → User Management.';

async function callApi(env, kv, who, { method, path, query, body }) {
  const url = new URL(apiBase(env) + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(String(k).slice(0, 40), String(v).slice(0, 4000));
  // Asked again when Spotify can't be reached or answers with trouble of its
  // own, unless doing it twice would do something twice (skip, add to queue).
  let force = false;
  for (let fails = 0; ;) {
    const a = await accessFor(env, kv, who, force);
    const last = method === 'POST' || fails >= NAPS.length;
    let r;
    try {
      r = await fetch(url.href, { method, headers: { Authorization: 'Bearer ' + a.access, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ASK_MS) });
    } catch (e) { if (last) throw err('Couldn’t reach Spotify. Try again in a minute.', 502); await nap(NAPS[fails++]); continue; }
    if (r.status === 401 && !force) { force = true; continue; }
    if (r.status >= 500 && !last) { await nap(NAPS[fails++]); continue; }
    const text = await r.text();
    let d = null;
    try { d = text ? JSON.parse(text) : null; } catch (e) { /* some player calls answer with plain text */ }
    if (r.status === 401) throw err('Your Spotify sign-in ended. Connect again.', 401, { connect: true });
    if (!r.ok) throw apiProblem(r.status, d, Number(r.headers.get('Retry-After')) || 0, text);
    return d;
  }
}

// ---- Routes for signed-in people ----------------------------------------------------
// `who` is the verified account name (worker.js checks the session, the role,
// the allowed list and blocks before calling this). `inApp`: asked from the
// web app, the only place where connecting starts.
export async function spotifyApi(req, env, url, { who, inApp, json }) {
  const kv = env.TELEMETRY;
  const path = url.pathname;
  const redirect = url.origin + '/spotify/callback';
  try {
    if (path === '/spotify/status' && req.method === 'GET') {
      if (!spotifyReady(env)) return json({ ok: true, ready: false, redirect });
      const a = await readAccount(env, kv, who);
      return json({ ok: true, ready: true, redirect, connected: !!a, name: a ? a.name : '', id: a ? a.id : '', product: a ? a.product : '', at: a ? a.at : 0 });
    }
    if (!spotifyReady(env)) return json({ ok: false, setup: true, redirect, error: 'Spotify isn’t set up on the Worker yet.' }, 503);
    if (path === '/spotify/link' && req.method === 'POST') {
      if (!inApp) return json({ ok: false, useApp: true, error: 'Connect Spotify in the Saints Service web app on your phone.' }, 403);
      const t = await signLink(env, { u: who, n: randomId(18), x: Date.now() + LINK_MS });
      return json({ ok: true, url: url.origin + '/spotify/start?t=' + encodeURIComponent(t) });
    }
    if (path === '/spotify/disconnect' && req.method === 'POST') {
      await kv.delete(userKey(who));
      return json({ ok: true });
    }
    if (path === '/spotify/token' && req.method === 'GET') {
      const a = await accessFor(env, kv, who, url.searchParams.get('fresh') === '1');
      return json({ ok: true, token: a.access, until: a.until });
    }
    if (path === '/spotify/player-link' && req.method === 'GET') {
      const a = await readAccount(env, kv, who);
      if (!a) throw err('Connect your Spotify account first.', 401, { connect: true });
      const until = Date.now() + TICKET_MS;
      const t = await signLink(env, { u: who, n: randomId(12), x: until, k: 'player', at: a.at || 1, ...(inApp ? { app: 1 } : {}) });
      return json({ ok: true, url: url.origin + RELAY + t + '/player', until });
    }
    if (path === '/spotify/lyrics' && req.method === 'GET') {
      const q = (k) => url.searchParams.get(k) || '';
      return json({ ok: true, ...(await findLyrics(env, { title: q('title'), artist: q('artist'), album: q('album'), ms: q('ms') })) });
    }
    if (path === '/spotify/api' && req.method === 'POST') {
      const b = await req.json().catch(() => null);
      const method = String((b && b.method) || 'GET').toUpperCase(), p = String((b && b.path) || '');
      if (!callAllowed(method, p)) return json({ ok: false, error: 'That Spotify call isn’t supported.' }, 400);
      return json({ ok: true, data: await callApi(env, kv, who, { method, path: p, query: b.query, body: b.body }) });
    }
    return json({ ok: false, error: 'Not found' }, 404);
  } catch (e) {
    return json({ ok: false, error: e.status ? e.message : 'Something went wrong with Spotify. Try again.', ...(e.extra || {}) }, e.status || 500);
  }
}

// ---- Routes a browser opens by itself (no session headers) ----------------------------
const page = (env, title, inner, o = {}) => connectPage(title, inner, { ...o, csp: `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${env.SPOTIFY_ACCOUNTS || 'https://accounts.spotify.com https://*.spotify.com'}` });
const cookie = (value, age) => `${COOKIE}=${value}; Path=/spotify; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

const ticketGood = ticketChecker({ readLink }, async (env, who) => { const a = await env.TELEMETRY.get(userKey(who), 'json'); return a ? a.at || 1 : 0; });

// mayUse(name): may this account use Spotify right now? (worker.js)
export async function spotifyPages(req, env, url, { mayUse }) {
  const path = url.pathname;
  if (path.startsWith(RELAY)) {
    const [, ticket, rest] = /^([\w.-]+)\/(.*)$/.exec(path.slice(RELAY.length)) || [];
    const link = ticket && spotifyReady(env) && env.TELEMETRY && (await ticketGood(env, ticket, mayUse));
    if (!link) return new Response('This player link has ended.', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
    const csp = link.app ? APP_CSP : RELAY_CSP;
    if (rest === 'player' && req.method === 'GET') return playerPage(env, { origin: url.origin, ticket, csp });
    return relay(req, env, url, ticket, rest, null, csp);
  }
  if (path === '/spotify/player' && req.method === 'GET') return playerPage(env);
  if (path === '/spotify/img' && req.method === 'GET') return coverArt(url, /(?:^|\.)(?:scdn\.co|spotifycdn\.com)$/, env.SPOTIFY_IMG_TEST);
  if (path !== '/spotify/start' && path !== '/spotify/callback') return null;
  if (!spotifyReady(env) || !env.TELEMETRY) return page(env, 'Spotify', '<h1>Spotify isn’t set up yet</h1><p>The owner needs to add the Spotify app keys to the Worker.</p>', { status: 503 });

  // Names the account being connected before going to Spotify, and ties the
  // rest of the trip to this browser with a cookie (Spotify itself only sees a
  // random state). Otherwise someone could send you their link and have your
  // Spotify land on their account.
  if (path === '/spotify/start') {
    const token = url.searchParams.get('t');
    const link = await readLink(env, token);
    if (!link) return page(env, 'Spotify', '<h1>This link has ended</h1><p>Go back to the Spotify tab in the web app and press Connect again.</p>', { status: 400 });
    // Continue only counts from a page this browser was shown: the form carries
    // the same random value as a cookie. Without it another website could submit
    // the form itself and skip the page that names the account.
    if (req.method === 'POST') {
      const form = await req.formData().catch(() => null);
      const sent = String((form && form.get('page')) || '');
      if (sent && sent === readCookie(req, PAGE_COOKIE)) {
        const to = new URL(accountsBase(env) + '/authorize');
        to.search = new URLSearchParams({ client_id: env.SPOTIFY_CLIENT_ID, response_type: 'code', redirect_uri: url.origin + '/spotify/callback', scope: SCOPES, state: link.n, show_dialog: 'true' }).toString();
        return new Response(null, { status: 303, headers: { Location: to.href, 'Set-Cookie': cookie(token, LINK_MS / 1000), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
      }
    }
    const nonce = randomId(18);
    return page(env, 'Connect Spotify', `<h1>Connect Spotify</h1><p>Your Spotify will be connected to the Saints Service account <b>${esc(link.u)}</b>.</p><p>Not your account? Close this window.</p><form method="post"><input type="hidden" name="page" value="${nonce}"><button>Continue to Spotify</button></form>`,
      { status: req.method === 'POST' ? 403 : 200, headers: { 'Set-Cookie': `${PAGE_COOKIE}=${nonce}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${LINK_MS / 1000}` } });
  }

  // Back from Spotify.
  const done = { headers: { 'Set-Cookie': cookie('', 0) } };
  const link = await readLink(env, readCookie(req, COOKIE));
  if (!link || url.searchParams.get('state') !== link.n) return page(env, 'Spotify', '<h1>That didn’t match</h1><p>Go back to the Spotify tab in the web app and press Connect again, in this same browser.</p>', { ...done, status: 400 });
  if (url.searchParams.get('error')) return page(env, 'Spotify', '<h1>Not connected</h1><p>Spotify wasn’t given permission. You can close this window.</p>', done);
  try {
    const d = await tokenCall(env, { grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: url.origin + '/spotify/callback' });
    if (!d.refresh_token) throw err('Spotify didn’t finish the sign-in. Try again.', 502);
    const r = await fetch(apiBase(env) + '/me', { headers: { Authorization: 'Bearer ' + d.access_token } });
    if (r.status === 403) throw err(NOT_ADDED, 403);
    if (!r.ok) throw err('Spotify answered ' + r.status + '. Try again in a minute.', 502);
    const me = await r.json().catch(() => ({}));
    await writeAccount(env, env.TELEMETRY, link.u, { name: clean(me.display_name || me.id, 80), id: clean(me.id, 80), product: clean(me.product, 20), at: Date.now(), refresh: d.refresh_token, access: d.access_token, until: Date.now() + (Number(d.expires_in) || 3600) * 1000 });
    return page(env, 'Spotify connected', `<h1>Spotify is connected</h1><p>It’s ready for <b>${esc(link.u)}</b> here and in the downloaded file on your computer.</p><p><a href="/console/#tab=spotify">Back to Saints Service</a></p><script>setTimeout(function(){location.replace('/console/#tab=spotify')},1500)</script>`, done);
  } catch (e) {
    return page(env, 'Spotify', `<h1>Not connected</h1><p>${esc(e.status ? e.message : 'Something went wrong. Try again.')}</p>`, { ...done, status: e.status || 500 });
  }
}

// The page the console frames for sound. It holds Spotify's Web Playback SDK
// and nothing else: no session, no token of its own. It asks the page that
// framed it for a token, and reports the device and what's playing. Messages
// back go to '*' because the downloaded file's origin is "null"; they carry
// only what is playing. `via` sends everything through the Worker, and has the
// equalizer (web/spotify-sound.js) and the right time on the lock screen
// (web/spotify-card.js): the file's player, and the web app's. Without it the
// SDK is loaded the usual way, for a web app where that one doesn't work.
function playerPage(env, via) {
  const sdk = (!via && env.SPOTIFY_SDK) || 'https://sdk.scdn.co/spotify-player.js';
  const sdkOrigin = new URL(sdk).origin;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>Spotify player</title>
<style>html,body{margin:0;height:100%;background:transparent}button{width:100%;height:100%;border:0;border-radius:10px;background:#2dd4bf;color:#06201d;font:600 13px system-ui,sans-serif;cursor:pointer}</style>${via ? '<script>' + relayShim(via.origin, via.ticket) + '</script>' : ''}</head>
<body><button id="go" type="button">Tap to start the sound</button>
<script>
(function () {
  'use strict';
  var player = null, waiting = [], volume = 0.6, hub = window.saintsHub || null;
  function tell(type, data) { parent.postMessage({ saintsSpotify: 1, type: type, data: data === undefined ? null : data }, '*'); }
  function slim(s) {
    if (!s) return null;
    var t = s.track_window && s.track_window.current_track;
    return { paused: s.paused, position: s.position, duration: s.duration, shuffle: s.shuffle, repeat: s.repeat_mode, context: s.context && s.context.uri || '', quality: s.playback_quality || '',
      track: t ? { id: t.id, uri: t.uri, linked: t.linked_from && t.linked_from.id || '', name: t.name, duration_ms: s.duration, artists: t.artists, album: t.album } : null };
  }
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.saintsSpotifyDo === undefined) return;
    var d = e.data, a = d.saintsSpotifyDo;
    if (a === 'token') { var w = waiting; waiting = []; w.forEach(function (cb) { cb(d.token || ''); }); return; }
    if (a === 'volume') { volume = d.value; if (player) player.setVolume(d.value); return; }
    if (a === 'eq') { if (hub) hub.set(d.value || null); return; }
    if (!player) return;
    if (a === 'connect') player.connect();
    else if (a === 'toggle') player.togglePlay();
    else if (a === 'start') window.saintsStart();
    else if (a === 'pause') player.pause();
    else if (a === 'next') player.nextTrack();
    else if (a === 'previous') player.previousTrack();
    else if (a === 'seek') player.seek(d.value);
    else if (a === 'state') player.getCurrentState().then(function (s) { tell('state', slim(s)); }, function () {});
  });
  // Spotify's player says where the song is when something changes. In between
  // that would be a guess by the clock, and while the sound waits for the
  // network the guess runs ahead of it. So two things are used that know:
  //   'at'    the player's own 'progress', which comes from the sound itself.
  //           Passed on about once a second.
  //   'beat'  a look at the audio, where it can be seen (hub): does it move, how
  //           many ms did it go on since the last look (ran), and how far has it
  //           fallen behind since the last 'state' or 'at'.
  var song = null, seen = null, from = null, behind = 0, real = 0, odd = 0;
  function clock() { var at = hub ? hub.clock() : null; return at !== null && at >= 0 ? { at: at, now: Date.now() } : null; }
  function put(ms) { song.pos = ms; song.at = Date.now(); behind = 0; from = clock(); }
  function card(what) { if (hub) hub.run(what); }   // the lock screen (web/spotify-card.js)
  if (hub) {
    hub.say = function (what) { tell('eq', what); };
    hub.where = function () { return song ? { pos: Math.max(0, Math.min(song.dur, song.pos + (song.paused ? 0 : Date.now() - song.at - behind))), dur: song.dur, paused: song.paused } : null; };
    setInterval(function () {
      var at = hub.clock(), now = Date.now();
      if (at === null || !song || song.paused) { seen = from = null; return; }
      if (from) {
        var miss = (now - from.now) - (at - from.at);
        if (at >= from.at && miss > 250) behind += Math.min(miss, now - from.now);
      }
      if (seen) tell('beat', { uri: song.uri, moving: at !== seen.at, ran: at >= 0 && seen.at >= 0 ? at - seen.at : 0, behind: behind });
      seen = from = { at: at, now: now };
      card('drift');
    }, 2000);
  }
  function progress(p) {
    var at = p && p.position, now = Date.now();
    if (!song || song.paused || typeof at !== 'number' || !(at >= 0) || now - real < 900) return;
    // Back to the start: that's the next song already, and its 'state' comes in
    // a moment.
    if (at < song.pos - 1500) { odd = odd || now; if (now - odd < 3000) return; }
    odd = 0; real = now; put(at);
    tell('at', { uri: song.uri, position: at });
    card('drift');
  }
  function state(s) {
    var t = slim(s);
    song = t && t.track ? { uri: t.track.uri, paused: t.paused, dur: t.duration || 0 } : null; seen = from = null; real = odd = 0;
    if (song) { put(t.position || 0); if (!song.paused) seen = from; }
    tell('state', t); card('time');
  }
  // On an iPhone: a music player's sound, so the silent switch and a locked
  // screen don't stop it.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  // The web app calls these from a tap of its own (same address).
  window.saintsWake = function () { if (hub) hub.poke(); if (player) player.activateElement(); };
  window.saintsStart = function () {
    if (hub) hub.poke();
    if (!player) return;
    player.activateElement();
    player.resume().then(function () { tell('unblocked'); }, function () {});
  };
  document.getElementById('go').addEventListener('click', window.saintsStart);
  window.onSpotifyWebPlaybackSDKReady = function () {
    player = new Spotify.Player({ name: 'Saints Service', volume: volume, enableMediaSession: true, getOAuthToken: function (cb) { waiting.push(cb); tell('token'); } });
    player.addListener('ready', function (d) { tell('ready', d.device_id); });
    player.addListener('not_ready', function (d) { tell('not_ready', d.device_id); });
    player.addListener('player_state_changed', state);
    player.addListener('progress', progress);
    player.addListener('autoplay_failed', function () { tell('blocked'); });
    ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(function (n) { player.addListener(n, function (e) { tell('error', { kind: n, message: e && e.message || '' }); }); });
    player.connect();
  };
  // Spotify's code may not load the first time: it's asked for until it does.
  function load(n) {
    var s = document.createElement('script');
    s.src = ${JSON.stringify(sdk).replace(/</g, '\\u003c')};
    s.onerror = function () {
      s.remove();
      if (n === 3) tell('error', { kind: 'sdk_blocked', message: '' });
      setTimeout(function () { load(n + 1); }, Math.min(30000, 600 * Math.pow(2, n)));
    };
    document.head.appendChild(s);
  }
  load(0);
})();
</script></body></html>`, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': via ? 'no-store' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': via ? 'no-referrer' : 'strict-origin-when-cross-origin',
    'Content-Security-Policy': via ? via.csp : `default-src 'none'; script-src 'unsafe-inline' ${sdkOrigin}; style-src 'unsafe-inline'; frame-src ${sdkOrigin}; connect-src https://*.spotify.com wss://*.spotify.com https://*.scdn.co https://*.spotifycdn.com; media-src blob: https://*.scdn.co https://*.spotifycdn.com; img-src https: data:; base-uri 'none'; form-action 'none'`
  } });
}
