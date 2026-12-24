// Spotify tab, the Worker's half (web/spotify.js), against a stubbed Spotify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import rawWorker from '../worker.js';
import { signedIn } from './signed-in.mjs';
import { callAllowed } from '../web/spotify.js';
import { readPlaylist } from '../web/playlists.js';

const worker = signedIn(rawWorker);
const ctx = { waitUntil() {} };
const ORIGIN = 'https://worker.test';
function makeKV() {
  const store = new Map();
  return { store, async get(k, t) { const v = store.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; } };
}
const makeEnv = (extra) => ({ TELEMETRY: makeKV(), ADMIN_TOKEN: 'admin-token-very-secret-1234', OWNER: 'boss', SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'csecret', ...extra });
const J = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } });

async function withSpotify(handler, run) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String((input && input.url) || input)), rq = { url: u, method: init.method || 'GET', headers: new Headers(init.headers), body: init.body ? String(init.body) : '' };
    seen.push(rq);
    const own = handler && await handler(rq);
    if (own) return own;
    if (u.pathname === '/api/token') return rq.body.includes('authorization_code') ? J({ access_token: 'acc-1', refresh_token: 'refresh-secret', expires_in: 3600 }) : J({ access_token: 'acc-2', expires_in: 3600 });
    if (u.pathname === '/v1/me') return J({ id: 'ana-sp', display_name: 'Ana <b>', product: 'premium' });
    return J({ ok: 'stub', path: u.pathname });
  };
  try { return await run(seen); } finally { globalThis.fetch = real; }
}
const call = (env, path, { user = 'ana', body, headers } = {}) => worker.fetch(new Request(ORIGIN + path + (path.includes('?') ? '&' : '?') + 'user=' + user, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify({ user, ...body }) : undefined }), env, ctx);
// The confirm page as a browser sees it: its hidden field and its cookie.
async function openStart(env, url) {
  const r = await rawWorker.fetch(new Request(url), env, ctx);
  return { page: ((await r.text()).match(/name="page" value="([^"]+)"/) || [])[1] || '', cookie: (r.headers.get('Set-Cookie') || '').split(';')[0] };
}
const press = (env, url, { page = '', cookie = '' } = {}) => rawWorker.fetch(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) }, body: new URLSearchParams({ page }) }), env, ctx);
async function begin(env, user = 'ana') {
  const { url } = await (await call(env, '/spotify/link', { user, body: {} })).json();
  const res = await press(env, url, await openStart(env, url));
  return { url, res, to: new URL(res.headers.get('Location')), cookie: res.headers.get('Set-Cookie').split(';')[0] };
}
const back = (env, q, cookie) => rawWorker.fetch(new Request(ORIGIN + '/spotify/callback?' + new URLSearchParams(q), { headers: cookie ? { Cookie: cookie } : {} }), env, ctx);
async function connect(env, user) { const b = await begin(env, user); const r = await back(env, { code: 'c1', state: b.to.searchParams.get('state') }, b.cookie); assert.equal(r.status, 200); return b; }

test('spotify: nothing without a PIN-checked sign-in', async () => {
  const env = makeEnv();
  for (const p of ['/spotify/status', '/spotify/token']) assert.equal((await call(env, p, { headers: { 'X-Test-Bare': '1' } })).status, 401, p);
  assert.equal((await call(env, '/spotify/api', { body: { path: '/me' }, headers: { 'X-Test-Bare': '1' } })).status, 401);
});

test('spotify: without app keys it says what to set up, with the exact redirect address', async () => {
  const d = await (await call(makeEnv({ SPOTIFY_CLIENT_SECRET: '' }), '/spotify/status')).json();
  assert.equal(d.ready, false);
  assert.equal(d.redirect, ORIGIN + '/spotify/callback');
});

test('spotify: connecting names the account, goes to Spotify, and keeps the sign-in encrypted', async () => {
  const env = makeEnv();
  await withSpotify(null, async (seen) => {
    const b = await begin(env);
    const ask = await (await rawWorker.fetch(new Request(b.url), env, ctx)).text();
    assert.match(ask, /<b>ana<\/b>/);
    assert.equal(b.res.status, 303);
    assert.equal(b.to.origin + b.to.pathname, 'https://accounts.spotify.com/authorize');
    assert.equal(b.to.searchParams.get('redirect_uri'), ORIGIN + '/spotify/callback');
    assert.match(b.to.searchParams.get('scope'), /\bstreaming\b/);
    assert.ok(!b.to.href.includes(btoa('ana').slice(0, 3) + '"') && !/ana/.test(atob(b.to.searchParams.get('state').replace(/-/g, '+').replace(/_/g, '/'))), 'the console name is not sent to Spotify');
    assert.match(b.res.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Lax/);
    const r = await back(env, { code: 'c1', state: b.to.searchParams.get('state') }, b.cookie);
    assert.match(await r.text(), /Spotify is connected/);
    assert.ok(seen.some((x) => x.url.pathname === '/api/token' && x.headers.get('Authorization') === 'Basic ' + btoa('cid:csecret')));
    const saved = env.TELEMETRY.store.get('spotify:ana');
    assert.ok(saved && !saved.includes('refresh-secret') && !saved.includes('acc-1'));
    const s = await (await call(env, '/spotify/status')).json();
    assert.deepEqual([s.connected, s.name, s.product], [true, 'Ana <b>', 'premium']);
    assert.ok(!JSON.stringify(s).includes('refresh-secret'));
  });
});

test('spotify: a link sent to someone else, a wrong state or a forged link connects nothing', async () => {
  const env = makeEnv();
  await withSpotify(null, async () => {
    const b = await begin(env), state = b.to.searchParams.get('state');
    assert.equal((await back(env, { code: 'c1', state })).status, 400, 'no cookie');
    assert.equal((await back(env, { code: 'c1', state: 'nope' }, b.cookie)).status, 400, 'wrong state');
    const [body, mac] = decodeURIComponent(b.cookie.split('=')[1]).split('.');
    const forged = btoa(atob(body.replace(/-/g, '+').replace(/_/g, '/')).replace('"ana"', '"bob"')).replace(/=+$/, '');
    assert.equal((await back(env, { code: 'c1', state }, 'sp_link=' + forged + '.' + mac)).status, 400, 'forged');
    assert.equal((await rawWorker.fetch(new Request(ORIGIN + '/spotify/start?t=x.y'), env, ctx)).status, 400);
    assert.match(await (await back(env, { error: 'access_denied', state }, b.cookie)).text(), /Not connected/);
    assert.ok(![...env.TELEMETRY.store.keys()].some((k) => k.startsWith('spotify:')));
  });
});

test('spotify: another website can’t press Continue for you', async () => {
  const env = makeEnv();
  await withSpotify(null, async () => {
    // Mallory's own, perfectly valid link, submitted by a page the victim visits.
    const { url } = await (await call(env, '/spotify/link', { user: 'mallory', body: {} })).json();
    const theirs = await openStart(env, url), victim = await openStart(env, url);
    const tries = { 'nothing': {}, 'a field but no cookie': { page: theirs.page }, 'a cookie but no field': { cookie: victim.cookie }, 'someone else’s field': { page: theirs.page, cookie: victim.cookie } };
    for (const [what, sent] of Object.entries(tries)) {
      const r = await press(env, url, sent);
      assert.equal(r.status, 403, what);
      assert.equal(r.headers.get('Location'), null, what);
      assert.ok(!/sp_link=/.test(r.headers.get('Set-Cookie') || ''), what);
      assert.match(await r.text(), /<b>mallory<\/b>/, 'they see whose account it is instead');
    }
    assert.equal((await press(env, url, victim)).status, 303, 'the real button still works');
  });
});

test('spotify: calls go out with the person’s own token, only from the fixed list', async () => {
  const env = makeEnv();
  await withSpotify(null, async (seen) => {
    await connect(env, 'ana');
    const d = await (await call(env, '/spotify/api', { body: { path: '/search', query: { q: 'late night', type: 'track', limit: 10 } } })).json();
    assert.equal(d.data.path, '/v1/search');
    const out = seen.at(-1);
    assert.equal(out.headers.get('Authorization'), 'Bearer acc-1');
    assert.equal(out.url.searchParams.get('q'), 'late night');
    const n = seen.length;
    for (const [method, path] of [['GET', '/users/x'], ['DELETE', '/me/player'], ['GET', '/../api/token'], ['GET', '//evil.test/'], ['GET', '/playlists/a/../b'], ['GET', '/me?x=1'], ['PATCH', '/me']]) {
      assert.equal((await call(env, '/spotify/api', { body: { method, path } })).status, 400, method + ' ' + path);
      assert.equal(callAllowed(method, path), false);
    }
    assert.equal(seen.length, n, 'refused calls never reach Spotify');
    assert.equal((await call(env, '/spotify/api', { user: 'bob', body: { path: '/me' } })).status, 401, 'someone else has no Spotify here');
  });
});

test('spotify: an old token is renewed once; an ended sign-in is forgotten', async () => {
  const env = makeEnv();
  let ended = false;
  await withSpotify((rq) => {
    if (rq.url.pathname === '/v1/me/player' && rq.headers.get('Authorization') === 'Bearer acc-1') return J({ error: { status: 401 } }, 401);
    if (rq.url.pathname === '/v1/me/player') return new Response(null, { status: 204 });
    if (ended && rq.url.pathname === '/api/token') return J({ error: 'invalid_grant' }, 400);
    return null;
  }, async (seen) => {
    await connect(env, 'ana');
    const d = await (await call(env, '/spotify/api', { body: { path: '/me/player' } })).json();
    assert.deepEqual(d, { ok: true, data: null });
    assert.equal(seen.filter((x) => x.body.includes('refresh_token')).length, 1);
    assert.equal((await (await call(env, '/spotify/token')).json()).token, 'acc-2');
    ended = true;
    const r = await call(env, '/spotify/token?fresh=1');
    assert.equal(r.status, 401);
    assert.equal((await r.json()).connect, true);
    assert.equal(env.TELEMETRY.store.has('spotify:ana'), false);
  });
});

test('spotify: its refusals come back in plain words', async () => {
  const env = makeEnv();
  let answer;
  await withSpotify((rq) => (rq.url.pathname.startsWith('/v1/me/player') ? answer() : null), async () => {
    await connect(env, 'ana');
    const say = async (fn) => { answer = fn; const r = await call(env, '/spotify/api', { body: { method: 'PUT', path: '/me/player/play' } }); return { status: r.status, ...(await r.json()) }; };
    assert.equal((await say(() => J({ error: { status: 403, reason: 'PREMIUM_REQUIRED' } }, 403))).reason, 'PREMIUM_REQUIRED');
    assert.equal((await say(() => J({ error: { status: 404, reason: 'NO_ACTIVE_DEVICE' } }, 404))).reason, 'NO_ACTIVE_DEVICE');
    const slow = await say(() => J({}, 429, { 'Retry-After': '7' }));
    assert.deepEqual([slow.status, slow.retryAfter], [429, 7]);
    assert.equal((await say(() => new Response('User not registered in the Developer Dashboard', { status: 403 }))).reason, 'NOT_ADDED');
  });
});

test('spotify: deleting or releasing an account drops its Spotify too', async () => {
  for (const action of ['release', 'delete']) {
    const env = makeEnv();
    await withSpotify(null, async () => {
      await connect(env, 'ana');
      const r = await rawWorker.fetch(new Request(ORIGIN + '/admin/user/action', { method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ user: 'ana', u: 'ana', action, confirm: 'ana' }) }), env, ctx);
      assert.equal(r.status, 200, action + ' ' + await r.clone().text());
      assert.equal(env.TELEMETRY.store.has('spotify:ana'), false, action);
    });
  }
});

test('spotify: cover art only from Spotify’s image hosts, only pictures', async () => {
  const env = makeEnv();
  const img = (u) => rawWorker.fetch(new Request(ORIGIN + '/spotify/img?u=' + encodeURIComponent(u)), env, ctx);
  await withSpotify((rq) => (rq.url.pathname === '/image/ok' ? new Response('x', { headers: { 'Content-Type': 'image/jpeg' } }) : rq.url.pathname === '/image/html' ? new Response('x', { headers: { 'Content-Type': 'text/html' } }) : null), async (seen) => {
    assert.equal((await img('https://i.scdn.co/image/ok')).status, 200);
    assert.equal((await img('https://i.scdn.co/image/html')).status, 502);
    const n = seen.length;
    for (const u of ['https://evil.test/a.jpg', 'https://evilscdn.co/a.jpg', 'https://i.scdn.co.evil.test/a', 'http://i.scdn.co/image/ok', 'https://x@i.scdn.co:444/', 'nope']) assert.equal((await img(u)).status, 400, u);
    assert.equal(seen.length, n);
  });
});

test('spotify: the player page loads Spotify’s SDK and may be framed by the file', async () => {
  const r = await rawWorker.fetch(new Request(ORIGIN + '/spotify/player'), makeEnv(), ctx);
  assert.equal(r.headers.get('X-Frame-Options'), null);
  assert.ok(!/frame-ancestors/.test(r.headers.get('Content-Security-Policy')));
  assert.match(await r.text(), /https:\/\/sdk\.scdn\.co\/spotify-player\.js/);
});

test('playlists: with the Spotify keys it reads /items, and falls back to the public page', async () => {
  const env = makeEnv(), link = 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M';
  const embed = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { name: 'Public', trackList: [{ title: 'From the page', subtitle: 'Band', duration: 1000 }] } } } } } })}</script>`;
  let refuse = false;
  await withSpotify((rq) => {
    if (rq.url.hostname === 'open.spotify.com') return new Response(embed);
    if (rq.url.pathname.endsWith('/tracks')) return J({}, 403);
    if (rq.url.pathname.endsWith('/items')) return refuse ? J({}, 403) : J({ items: [{ item: { name: 'From the API', artists: [{ name: 'Band' }], duration_ms: 1000 } }], next: null });
    if (rq.url.pathname.startsWith('/v1/playlists/')) return J({ name: 'API list' });
    return null;
  }, async () => {
    assert.equal((await readPlaylist(env, link)).tracks[0].t, 'From the API');
    refuse = true;
    assert.equal((await readPlaylist(env, link)).tracks[0].t, 'From the page');
  });
});
