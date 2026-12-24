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
//   /spotify/player-link the player's address for the downloaded file
//   /spotify/r/…         that player, with everything it needs from Spotify
//                        carried by this Worker (web/spotify-relay.js)
//   /spotify/player      the player for the web app: Spotify's Web Playback SDK
//   /spotify/img         cover art (Spotify's image hosts only)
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
// SPOTIFY_SDK, SPOTIFY_IMG_TEST (one extra image host), SPOTIFY_RELAY_TEST.

import { RELAY, refuse, relay, relayCsp, relayShim } from './spotify-relay.js';

export const SCOPES = [
  'streaming', 'user-read-email', 'user-read-private',                       // the playback SDK
  'user-read-playback-state', 'user-modify-playback-state', 'user-read-currently-playing',
  'user-library-read', 'user-library-modify', 'user-follow-read', 'user-follow-modify',
  'playlist-read-private', 'playlist-read-collaborative', 'playlist-modify-public', 'playlist-modify-private',
  'user-read-recently-played', 'user-top-read'
].join(' ');
const LINK_MS = 10 * 60e3;          // how long a "connect" link works
const TICKET_MS = 24 * 3600e3;      // how long the file's player address works
const TICKET_RPM = 600;             // the player makes a few dozen requests a minute
const EARLY_MS = 2 * 60e3;          // renew the access token this long before it ends
const COOKIE = 'sp_link';
const PAGE_COOKIE = '__Host-sp_page';   // proves Continue was pressed on our own page
const accountsBase = (env) => (env && env.SPOTIFY_ACCOUNTS) || 'https://accounts.spotify.com';
const apiBase = (env) => (env && env.SPOTIFY_API) || 'https://api.spotify.com/v1';
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const err = (message, status, extra) => Object.assign(new Error(message), { status, extra: extra || {} });
export const spotifyReady = (env) => !!(env && env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);
export const userKey = (who) => 'spotify:' + String(who).trim().toLowerCase().slice(0, 40);

// ---- Small crypto helpers ----------------------------------------------------
// Both keys come from the app's secret: a new secret makes every saved sign-in
// useless at Spotify anyway, so there is nothing to migrate.
const utf8 = (s) => new TextEncoder().encode(s);
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const rawKey = (env, use) => crypto.subtle.digest('SHA-256', utf8('saints-spotify|' + use + '|' + env.SPOTIFY_CLIENT_SECRET));
async function seal(env, value) {
  const key = await crypto.subtle.importKey('raw', await rawKey(env, 'store'), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return toB64(iv) + '.' + toB64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(JSON.stringify(value))));
}
async function unseal(env, text) {
  try {
    const [iv, data] = String(text).split('.');
    const key = await crypto.subtle.importKey('raw', await rawKey(env, 'store'), 'AES-GCM', false, ['decrypt']);
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(data))));
  } catch (e) { return null; }
}
const macKey = async (env) => crypto.subtle.importKey('raw', await rawKey(env, 'link'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
async function signLink(env, payload) {
  const body = toB64(utf8(JSON.stringify(payload)));
  return body + '.' + toB64(await crypto.subtle.sign('HMAC', await macKey(env), utf8(body)));
}
// `kind` keeps the two uses apart: a player ticket is no connect link.
async function readLink(env, text, kind = 'link') {
  try {
    const [body, mac] = String(text || '').split('.');
    if (!(await crypto.subtle.verify('HMAC', await macKey(env), fromB64(mac), utf8(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64(body)));
    return p && p.u && p.n && (p.k || 'link') === kind && p.x > Date.now() ? p : null;
  } catch (e) { return null; }
}

// ---- Spotify sign-in -----------------------------------------------------------
async function tokenCall(env, form) {
  let r;
  try {
    r = await fetch(accountsBase(env) + '/api/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + btoa(env.SPOTIFY_CLIENT_ID + ':' + env.SPOTIFY_CLIENT_SECRET), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString()
    });
  } catch (e) { throw err('Couldn’t reach Spotify. Try again in a minute.', 502); }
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
    if (e.extra && e.extra.expired) await kv.delete(userKey(who));
    throw e;
  }
  a.access = d.access_token;
  a.until = Date.now() + (Number(d.expires_in) || 3600) * 1000;
  if (d.refresh_token) a.refresh = d.refresh_token;   // Spotify may hand out a new one
  await writeAccount(env, kv, who, a);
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
  for (let attempt = 0; ; attempt++) {
    const a = await accessFor(env, kv, who, attempt > 0);
    let r;
    try {
      r = await fetch(url.href, { method, headers: { Authorization: 'Bearer ' + a.access, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) { throw err('Couldn’t reach Spotify. Try again in a minute.', 502); }
    if (r.status === 401 && attempt === 0) continue;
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
// web app, the only place where connecting starts. `stamp`: what mayUse()
// (below) says about them now; a player ticket only works while it's the same.
export async function spotifyApi(req, env, url, { who, inApp, stamp, json }) {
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
      const t = await signLink(env, { u: who, n: toB64(crypto.getRandomValues(new Uint8Array(18))), x: Date.now() + LINK_MS });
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
      if (!stamp) return json({ ok: false, error: 'Spotify is only for the owner and admins.' }, 403);
      const until = Date.now() + TICKET_MS;
      const t = await signLink(env, { u: who, n: toB64(crypto.getRandomValues(new Uint8Array(12))), x: until, k: 'player', c: a.at, s: stamp });
      return json({ ok: true, url: url.origin + RELAY + t + '/player', until });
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
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function page(env, title, inner, { status = 200, headers = {} } = {}) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:#0b0c0f;color:#e8eaed;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{min-height:100%;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center}
h1{margin:0;font-size:22px;font-weight:650;letter-spacing:-.02em}p{margin:0;color:#9aa3ad;max-width:46ch}b{color:#e8eaed}a{color:#2dd4bf}
button{margin-top:8px;padding:11px 20px;border-radius:12px;border:0;background:#2dd4bf;color:#06201d;font:inherit;font-weight:650;cursor:pointer}
button:focus-visible{outline:2px solid #e8eaed;outline-offset:2px}</style></head><body><main>${inner}</main></body></html>`, { status, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${env.SPOTIFY_ACCOUNTS || 'https://accounts.spotify.com https://*.spotify.com'}`,
    ...headers
  } });
}
const readCookie = (req, name) => { const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(req.headers.get('Cookie') || ''); return m ? m[1] : ''; };
const cookie = (value, age) => `${COOKIE}=${value}; Path=/spotify; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;

// The player ticket's owner still has to be allowed in, with the sign-ins and
// the Spotify connection it was made under: signing out everywhere or
// disconnecting ends it for good, even if they come back. Asked for every piece
// of a song, so the answer is kept for a minute. The answer also counts that
// minute's requests, so a ticket that got out can't use up the Worker.
const ticketMemo = new Map();
async function ticketGood(env, text, mayUse) {
  if (!spotifyReady(env) || !env.TELEMETRY) return { ok: false };
  const hit = ticketMemo.get(text);
  if (hit && hit.until > Date.now()) return hit;
  const t = await readLink(env, text, 'player');
  if (!t) return { ok: false };
  const [a, stamp] = await Promise.all([env.TELEMETRY.get(userKey(t.u), 'json'), mayUse(t.u)]);
  const now = { ok: !!a && (a.at || 0) === t.c && !!stamp && stamp === t.s, until: Math.min(Date.now() + 60e3, t.x), asked: 0 };
  if (ticketMemo.size > 200) ticketMemo.clear();
  ticketMemo.set(text, now);
  return now;
}

// The player for the downloaded file, and what it asks Spotify for.
async function relayed(req, env, url, mayUse) {
  const [, ticket, rest] = /^([\w.-]+)\/(.*)$/.exec(url.pathname.slice(RELAY.length)) || [];
  let t;
  try { t = ticket ? await ticketGood(env, ticket, mayUse) : { ok: false }; } catch (e) { return refuse(503, 'Try again in a moment.', { 'Retry-After': '5' }); }
  if (!t.ok) return refuse(403, 'This player link has ended.');
  if (++t.asked > TICKET_RPM) return refuse(429, 'Too many requests at once.', { 'Retry-After': '60' });
  if (rest !== 'player') return relay(req, env, url, ticket, rest, async () => (await ticketGood(env, ticket, mayUse)).ok);
  if (req.method !== 'GET') return refuse(405, 'Not here.', { Allow: 'GET' });
  // Only as a frame. As a tab of its own it would share the web app's storage.
  if (!['iframe', null].includes(req.headers.get('Sec-Fetch-Dest'))) return refuse(403, 'The player only opens inside the downloaded file.');
  return playerPage(env, { origin: url.origin, ticket });
}

// mayUse(name): '' if this account may not use Spotify right now, otherwise a
// stamp that changes when it is signed out everywhere (worker.js)
export async function spotifyPages(req, env, url, { mayUse }) {
  const path = url.pathname;
  if (path.startsWith(RELAY)) return relayed(req, env, url, mayUse);
  if (path === '/spotify/player' && req.method === 'GET') return playerPage(env);
  if (path === '/spotify/img' && req.method === 'GET') return image(env, url);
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
    const nonce = toB64(crypto.getRandomValues(new Uint8Array(18)));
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

// Cover art, only from Spotify's own image hosts and only pictures.
async function image(env, url) {
  const no = (status) => new Response(null, { status, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
  let u;
  try { u = new URL(url.searchParams.get('u') || ''); } catch (e) { return no(400); }
  const real = u.protocol === 'https:' && !u.port && !u.username && /(?:^|\.)(?:scdn\.co|spotifycdn\.com)$/.test(u.hostname);
  if (!real && !(env.SPOTIFY_IMG_TEST && u.host === env.SPOTIFY_IMG_TEST)) return no(400);
  let r;
  try { r = await fetch(u.href, { redirect: 'manual', cf: { cacheTtl: 86400, cacheEverything: true } }); } catch (e) { return no(502); }
  const type = r.headers.get('Content-Type') || '';
  if (!r.ok || !/^image\/(?:jpeg|png|webp|gif|avif)\b/i.test(type)) return no(502);
  return new Response(r.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
}

// The page the console frames for sound. It holds Spotify's Web Playback SDK
// and nothing else: no session, no token of its own. It asks the page that
// framed it for a token, and reports the device and what's playing. Messages
// back go to '*' because the downloaded file's origin is "null"; they carry
// only what is playing. `via` (the file's player) sends everything through the
// Worker; the web app's loads the SDK the usual way.
function playerPage(env, via) {
  const sdk = (!via && env.SPOTIFY_SDK) || 'https://sdk.scdn.co/spotify-player.js';
  const sdkOrigin = new URL(sdk).origin;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>Spotify player</title>
<style>html,body{margin:0;height:100%;background:transparent}button{width:100%;height:100%;border:0;border-radius:10px;background:#2dd4bf;color:#06201d;font:600 13px system-ui,sans-serif;cursor:pointer}</style>${via ? '<script>' + relayShim(via.origin, via.ticket) + '</script>' : ''}</head>
<body><button id="go" type="button">Tap to start the sound</button>
<script>
(function () {
  'use strict';
  var player = null, waiting = [], volume = 0.6;
  function tell(type, data) { parent.postMessage({ saintsSpotify: 1, type: type, data: data === undefined ? null : data }, '*'); }
  function slim(s) {
    if (!s) return null;
    var t = s.track_window && s.track_window.current_track;
    return { paused: s.paused, position: s.position, duration: s.duration, shuffle: s.shuffle, repeat: s.repeat_mode, context: s.context && s.context.uri || '',
      track: t ? { id: t.id, uri: t.uri, linked: t.linked_from && t.linked_from.id || '', name: t.name, duration_ms: s.duration, artists: t.artists, album: t.album } : null };
  }
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || e.data.saintsSpotifyDo === undefined) return;
    var d = e.data, a = d.saintsSpotifyDo;
    if (a === 'token') { var w = waiting; waiting = []; w.forEach(function (cb) { cb(d.token || ''); }); return; }
    if (a === 'volume') { volume = d.value; if (player) player.setVolume(d.value); return; }
    if (!player) return;
    if (a === 'connect') player.connect();
    else if (a === 'toggle') player.togglePlay();
    else if (a === 'pause') player.pause();
    else if (a === 'next') player.nextTrack();
    else if (a === 'previous') player.previousTrack();
    else if (a === 'seek') player.seek(d.value);
    else if (a === 'state') player.getCurrentState().then(function (s) { tell('state', slim(s)); });
  });
  document.getElementById('go').addEventListener('click', function () {
    if (!player) return;
    player.activateElement();
    player.resume().then(function () { tell('unblocked'); });
  });
  window.onSpotifyWebPlaybackSDKReady = function () {
    player = new Spotify.Player({ name: 'Saints Service', volume: volume, enableMediaSession: true, getOAuthToken: function (cb) { waiting.push(cb); tell('token'); } });
    player.addListener('ready', function (d) { tell('ready', d.device_id); });
    player.addListener('not_ready', function (d) { tell('not_ready', d.device_id); });
    player.addListener('player_state_changed', function (s) { tell('state', slim(s)); });
    player.addListener('autoplay_failed', function () { tell('blocked'); });
    ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(function (n) { player.addListener(n, function (e) { tell('error', { kind: n, message: e && e.message || '' }); }); });
    player.connect();
  };
  var s = document.createElement('script');
  s.src = ${JSON.stringify(sdk).replace(/</g, '\\u003c')};
  s.onerror = function () { tell('error', { kind: 'sdk_blocked', message: '' }); };
  document.head.appendChild(s);
})();
</script></body></html>`, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': via ? 'no-store' : 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': via ? 'no-referrer' : 'strict-origin-when-cross-origin',
    'Content-Security-Policy': via ? relayCsp(via.origin, via.ticket) : `default-src 'none'; script-src 'unsafe-inline' ${sdkOrigin}; style-src 'unsafe-inline'; frame-src ${sdkOrigin}; connect-src https://*.spotify.com wss://*.spotify.com https://*.scdn.co https://*.spotifycdn.com; media-src blob: https://*.scdn.co https://*.spotifycdn.com; img-src https: data:; base-uri 'none'; form-action 'none'`
  } });
}
