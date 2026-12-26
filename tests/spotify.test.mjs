// Spotify tab, the Worker's half (web/spotify.js), against a stubbed Spotify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import rawWorker from '../worker.js';
import { signedIn } from './signed-in.mjs';
import { callAllowed } from '../web/spotify.js';
import { relayHost } from '../web/spotify-relay.js';
import { readPlaylist } from '../web/playlists.js';
import { WAIT, retryAfter } from '../web/relay.js';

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
    const u = new URL(String((input && input.url) || input)), rq = { url: u, method: init.method || 'GET', headers: new Headers(init.headers), body: init.body ? String(init.body) : '', signal: init.signal };
    seen.push(rq);
    const own = handler && await handler(rq);
    if (own) return own;
    if (u.pathname === '/api/token') return rq.body.includes('authorization_code') ? J({ access_token: 'acc-1', refresh_token: 'refresh-secret', expires_in: 3600 }) : J({ access_token: 'acc-2', expires_in: 3600 });
    if (u.pathname === '/v1/me') return J({ id: 'ana-sp', display_name: 'Ana <b>', product: 'premium' });
    return J({ ok: 'stub', path: u.pathname });
  };
  try { return await run(seen); } finally { globalThis.fetch = real; }
}
// Asked the way the downloaded file asks (Origin: null), by an admin unless
// the test names someone in `plain`.
const plain = new Set(['bob']);
async function call(env, path, o = {}) {
  const user = o.user || 'ana', key = 'acct:' + user;
  if (!plain.has(user) && !(o.headers && o.headers['X-Test-Bare']) && !env.TELEMETRY.store.has(key)) {
    await raw(env, '/spotify/status', o);
    env.TELEMETRY.store.set(key, JSON.stringify({ ...JSON.parse(env.TELEMETRY.store.get(key)), role: 'admin' }));
  }
  return raw(env, path, o);
}
const APP = { headers: { Origin: ORIGIN } };   // … and the way the web app asks
const raw = (env, path, { user = 'ana', body, headers } = {}) => worker.fetch(new Request(ORIGIN + path + (path.includes('?') ? '&' : '?') + 'user=' + user, { method: body ? 'POST' : 'GET', headers: { Origin: 'null', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify({ user, ...body }) : undefined }), env, ctx);
// The confirm page as a browser sees it: its hidden field and its cookie.
async function openStart(env, url) {
  const r = await rawWorker.fetch(new Request(url), env, ctx);
  return { page: ((await r.text()).match(/name="page" value="([^"]+)"/) || [])[1] || '', cookie: (r.headers.get('Set-Cookie') || '').split(';')[0] };
}
const press = (env, url, { page = '', cookie = '' } = {}) => rawWorker.fetch(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) }, body: new URLSearchParams({ page }) }), env, ctx);
async function begin(env, user = 'ana') {
  const { url } = await (await call(env, '/spotify/link', { user, body: {}, ...APP })).json();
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
    const { url } = await (await call(env, '/spotify/link', { user: 'mallory', body: {}, ...APP })).json();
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
    assert.equal((await call(env, '/spotify/api', { user: 'cleo', body: { path: '/me' } })).status, 401, 'someone else has no Spotify here');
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

test('spotify: only for the owner and admins, only in the web app and the file', async () => {
  const env = makeEnv();
  await withSpotify(null, async (seen) => {
    for (const p of ['/spotify/status', '/spotify/token', '/spotify/player-link']) {
      const r = await call(env, p, { user: 'bob' });
      assert.deepEqual([r.status, (await r.json()).staffOnly], [403, true], p);
    }
    assert.equal((await call(env, '/spotify/link', { user: 'bob', body: {}, ...APP })).status, 403);
    const site = await call(env, '/spotify/status', { headers: { Origin: 'https://some-school.test' } });
    assert.equal(site.status, 403, 'the console on another website');
    const fromFile = await call(env, '/spotify/link', { body: {} });
    assert.deepEqual([fromFile.status, (await fromFile.json()).useApp], [403, true], 'connecting starts in the web app only');
    assert.equal((await call(env, '/spotify/link', { body: {}, ...APP })).status, 200);
    assert.equal(seen.length, 0);
  });
});

test('spotify: connected in the web app, the file has it at once', async () => {
  const env = makeEnv();
  await withSpotify(null, async () => {
    assert.equal((await (await call(env, '/spotify/status')).json()).connected, false);
    await connect(env, 'ana');
    assert.equal((await (await call(env, '/spotify/status')).json()).connected, true);
    assert.equal((await (await call(env, '/spotify/token')).json()).token, 'acc-1');
  });
});

test('spotify relay: Spotify’s hosts only, never its websites or sign-in', () => {
  for (const h of ['sdk.scdn.co', 'api.spotify.com', 'gew4-dealer.spotify.com', 'audio-ak.spotifycdn.com', 'audio4-ak-spotify-com.akamaized.net', 'seektables.scdn.co']) assert.ok(relayHost(h), h);
  for (const h of ['accounts.spotify.com', 'open.spotify.com', 'www.spotify.com', 'spotify.com', 'evil.test', 'evilscdn.co', 'sdk.scdn.co.evil.test', 'other-site.akamaized.net', 'audio-x.akamaized.net', '127.0.0.1', 'spotify.com.evil.test']) assert.ok(!relayHost(h), h);
});

test('spotify relay: the file’s player and everything it needs comes through the Worker', async () => {
  const env = makeEnv();
  await withSpotify((rq) => {
    if (rq.url.host === 'sdk.scdn.co' && rq.url.pathname === '/spotify-player.js') return new Response('var home="https://sdk.scdn.co";', { headers: { 'Content-Type': 'application/javascript', 'Set-Cookie': 'a=b' } });
    if (rq.url.host === 'sdk.scdn.co') return new Response('<!doctype html><html><head><script src="index.js"></script></head></html>', { headers: { 'Content-Type': 'text/html', 'Service-Worker-Allowed': '/' } });
    if (rq.url.host === 'audio-ak.spotifycdn.com') return new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { 'Content-Type': 'audio/mp4', 'Content-Range': 'bytes 0-2/9' } });
    if (rq.url.host === 'spclient.spotify.com') return new Response('<script>1</script>', { headers: { 'Content-Type': 'text/html' } });
    if (rq.url.host === 'api.spotify.com' && rq.url.pathname === '/away') return new Response(null, { status: 302, headers: { Location: 'https://evil.test/' } });
    if (rq.url.host === 'api.spotify.com' && rq.url.pathname === '/moved') return new Response(null, { status: 302, headers: { Location: 'https://audio-ak.spotifycdn.com/x?y=1' } });
    return null;
  }, async (seen) => {
    assert.equal((await call(env, '/spotify/player-link')).status, 401, 'connect first');
    await connect(env, 'ana');
    const { url } = await (await call(env, '/spotify/player-link')).json();
    const base = url.replace(/player$/, ''), get = (rest, init) => rawWorker.fetch(new Request(base + rest, init), env, ctx);
    const player = await get('player');
    const csp = player.headers.get('Content-Security-Policy');
    assert.ok(!/https?:|\*|wss?:/.test(csp), 'the page may only reach this Worker: ' + csp);
    assert.ok((await player.text()).indexOf('XMLHttpRequest') > 0);

    const js = await get('sdk.scdn.co/spotify-player.js', { headers: { Cookie: 'sp_link=secret', 'X-GPA-Session': 'secret', Authorization: 'Bearer acc-1', Range: 'bytes=0-1' } });
    assert.equal(await js.text(), 'var home="' + ORIGIN + '";');
    assert.equal(js.headers.get('Set-Cookie'), null);
    const sent = seen.at(-1);
    assert.deepEqual([sent.headers.get('Cookie'), sent.headers.get('X-GPA-Session'), sent.headers.get('Authorization'), sent.headers.get('Range'), sent.headers.get('Origin')], [null, null, 'Bearer acc-1', 'bytes=0-1', 'https://sdk.scdn.co']);

    const page = await get('sdk.scdn.co/embedded/index.html'), html = await page.text();
    assert.ok(html.indexOf('XMLHttpRequest') > 0 && html.indexOf('XMLHttpRequest') < html.indexOf('index.js'), 'the shim runs first');
    assert.equal(page.headers.get('Content-Security-Policy'), csp);
    assert.equal(page.headers.get('Service-Worker-Allowed'), null);

    const sound = await get('audio-ak.spotifycdn.com/audio/abc?token=1', { headers: { Range: 'bytes=0-2' } });
    assert.deepEqual([sound.status, sound.headers.get('Content-Range'), (await sound.arrayBuffer()).byteLength], [206, 'bytes 0-2/9', 3]);
    const notPage = await get('spclient.spotify.com/x');
    assert.match(notPage.headers.get('Content-Type'), /text\/plain/);
    assert.match(notPage.headers.get('Content-Security-Policy'), /sandbox/);
    assert.equal((await get('api.spotify.com/moved')).headers.get('Location'), new URL(base).pathname + 'audio-ak.spotifycdn.com/x?y=1');
    assert.equal((await get('api.spotify.com/away')).status, 502);

    const n = seen.length;
    assert.equal((await get('evil.test/x')).status, 403);
    assert.equal((await get('accounts.spotify.com/login')).status, 403);
    assert.equal((await get('sdk.scdn.co/sw.js', { headers: { 'Service-Worker': 'script' } })).status, 403);
    assert.equal(seen.length, n);
  });
});

test('spotify relay: closed to everyone without a live ticket', async () => {
  const env = makeEnv();
  await withSpotify(null, async (seen) => {
    const { url: linkUrl } = await (await call(env, '/spotify/link', { body: {}, ...APP })).json();
    await connect(env, 'ana');
    const n = seen.length, at = (t) => rawWorker.fetch(new Request(ORIGIN + '/spotify/r/' + t + '/api.spotify.com/v1/me'), env, ctx);
    assert.equal((await at('x.y')).status, 403);
    assert.equal((await at(new URL(linkUrl).searchParams.get('t'))).status, 403, 'a connect link is not a player ticket');
    const ticket = async () => (await (await call(env, '/spotify/player-link')).json()).url.split('/')[5];
    const t1 = await ticket(), t2 = await ticket();
    assert.equal((await rawWorker.fetch(new Request(ORIGIN + '/spotify/start?t=' + t1), env, ctx)).status, 400, 'nor the other way round');
    assert.equal(seen.length, n);
    assert.equal((await at(t1)).status, 200);
    const acct = JSON.parse(env.TELEMETRY.store.get('acct:ana'));
    env.TELEMETRY.store.set('acct:ana', JSON.stringify({ ...acct, role: 'user' }));
    assert.equal((await at(t2)).status, 403, 'no longer an admin');
    env.TELEMETRY.store.set('acct:ana', JSON.stringify(acct));
    const t3 = await ticket();
    env.TELEMETRY.store.delete('spotify:ana');
    assert.equal((await at(t3)).status, 403, 'disconnected');
  });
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

// ---- Trying again ----
test('spotify: trouble at Spotify is asked again, but nothing is done twice', async () => {
  const env = makeEnv(); let bad = 2, plays = 0, adds = 0, looks = 0;
  const api = (e, body) => call(e, '/spotify/api', { body });
  await withSpotify((rq) => {
    if (/\/me\/player\/play$/.test(rq.url.pathname)) { plays++; return bad-- > 0 ? J({ error: { status: 503 } }, 503) : new Response(null, { status: 204 }); }
    if (/\/me\/player\/queue$/.test(rq.url.pathname)) { if (rq.method === 'GET') { looks++; if (looks === 1) throw new Error('network'); return J({ queue: [] }); } adds++; return J({ error: { status: 502 } }, 502); }
  }, async () => {
    await connect(env);
    assert.equal((await api(env, { method: 'PUT', path: '/me/player/play' })).status, 200, 'play is sent until it is taken');
    assert.equal(plays, 3);
    assert.equal((await api(env, { path: '/me/player/queue' })).status, 200);
    assert.equal(looks, 2);
    assert.equal((await api(env, { method: 'POST', path: '/me/player/queue', query: { uri: 'spotify:track:x' } })).status, 502);
    assert.equal(adds, 1, 'adding to the queue is sent once: the console looks before it adds again');
  });
});
test('spotify: renewing the sign-in survives a hiccup, and a race with another request', async () => {
  const env = makeEnv(); let mode = 'down';
  await withSpotify((rq) => {
    if (rq.url.pathname !== '/api/token' || rq.body.includes('authorization_code')) return null;
    if (mode === 'down') { mode = 'up'; return J({}, 503); }
    if (mode === 'race') return other().then(() => J({ error: 'invalid_grant' }, 400));
    return null;
  }, async () => {
    await connect(env);
    const token = () => call(env, '/spotify/token?fresh=1');
    let r = await token(); assert.equal(r.status, 200); assert.equal((await r.json()).token, 'acc-2');
    // Meanwhile another request got a new refresh token: its sign-in is used, not thrown away.
    mode = 'race';
    r = await token(); assert.equal(r.status, 200, 'still signed in'); assert.equal((await r.json()).token, 'acc-3');
    assert.ok(env.TELEMETRY.store.get('spotify:ana'), 'the sign-in is still there');
  });
  async function other() {
    const { vault } = await import('../web/vault.js'), box = vault('spotify', (e) => e.SPOTIFY_CLIENT_SECRET);
    const was = JSON.parse(env.TELEMETRY.store.get('spotify:ana'));
    env.TELEMETRY.store.set('spotify:ana', JSON.stringify({ ...was, sealed: await box.seal(env, { refresh: 'newer', access: 'acc-3', until: Date.now() + 3600e3 }) }));
  }
});
test('spotify relay: asks again, and picks up a song that breaks off halfway', async () => {
  const env = makeEnv(), song = Uint8Array.from({ length: 5000 }, (_, i) => i % 251); let licences = 0, cdn = 0, posts = 0; const ranges = [];
  await withSpotify((rq) => {
    if (/audio-ak/.test(rq.url.host)) {
      cdn++;
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(rq.headers.get('Range')) || []; ranges.push(a + '-' + b);
      if (cdn === 1) return new Response('busy', { status: 503 });
      const part = song.slice(Number(a), Number(b) + 1), cut = cdn < 4 ? 700 : part.length;
      const body = new ReadableStream({ start(c) { c.enqueue(part.slice(0, cut)); if (cut < part.length) setTimeout(() => c.error(new Error('gone')), 5); else c.close(); } });
      return new Response(body, { status: 206, headers: { 'Content-Type': 'audio/mp4', 'Content-Length': String(part.length), 'Content-Range': `bytes ${a}-${b}/5000`, ETag: '"e"' } });
    }
    if (/licen[sc]e/.test(rq.url.pathname)) { licences++; if (licences === 1) throw new Error('network'); return licences === 2 ? new Response('', { status: 502 }) : new Response('key', { headers: { 'Content-Type': 'application/octet-stream' } }); }
    if (/track-playback/.test(rq.url.pathname)) { posts++; return new Response('', { status: 503 }); }
  }, async () => {
    await connect(env);
    const link = (await (await call(env, '/spotify/player-link')).json()).url.replace(/player$/, '');
    const ask = (rest, init) => rawWorker.fetch(new Request(link + rest, init), env, ctx);
    let r = await ask('audio-ak.spotifycdn.com/audio/x', { headers: { Range: 'bytes=1000-3999' } });
    assert.equal(r.status, 206);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), song.slice(1000, 4000), 'every byte once, in order');
    assert.deepEqual(ranges, ['1000-3999', '1000-3999', '1700-3999', '2400-3999']);
    r = await ask('gew4-spclient.spotify.com/widevine-license/v1/audio/license', { method: 'POST', body: 'x' });
    assert.equal(await r.text(), 'key'); assert.equal(licences, 3);
    assert.equal((await ask('gew4-spclient.spotify.com/track-playback/v1/devices', { method: 'POST', body: 'x' })).status, 503);
    assert.equal(posts, 1, 'another POST that was answered isn’t sent twice');
  });
});

// ---- Sound that must not stop ----
// A CDN that plays tricks: `act(n, from, to)` says what the n-th request gets.
const SONG = Uint8Array.from({ length: 6000 }, (_, i) => (i * 7) % 251);
async function sound(act, run) {
  const env = makeEnv(), asked = [];
  await withSpotify((rq) => {
    if (!/audio-ak/.test(rq.url.host)) return null;
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(rq.headers.get('Range')).map(Number);
    asked.push(a + '-' + b);
    return act(asked.length, a, b);
  }, async () => {
    await connect(env);
    const link = (await (await call(env, '/spotify/player-link')).json()).url.replace(/player$/, '');
    await run((range, init) => rawWorker.fetch(new Request(link + 'audio-ak.spotifycdn.com/audio/x', { headers: { Range: 'bytes=' + range }, ...init }), env, ctx), asked);
  });
}
// The bytes from a to b, of which only `send` arrive; then it ends as `how` says.
const piece = (a, b, { send = b - a + 1, how = 'close', headers = {}, total = 6000, gone } = {}) => new Response(new ReadableStream({
  start(c) { c.enqueue(SONG.slice(a, a + send)); if (how === 'close') c.close(); else if (how === 'break') setTimeout(() => c.error(new Error('gone')), 2); /* 'hang': nothing more, ever */ },
  cancel() { if (gone) gone(); }
}), { status: 206, headers: { 'Content-Type': 'audio/mp4', 'Content-Length': String(b - a + 1), 'Content-Range': `bytes ${a}-${b}/${total}`, ...headers } });
const quick = async (run) => {
  const was = { ...WAIT };
  Object.assign(WAIT, { naps: [5, 5, 5], head: 400, soundNaps: [2, 4, 6], soundHead: [60, 60, 60, 60], stall: 60 });
  try { await run(); } finally { Object.assign(WAIT, was); }
};
const same = async (r, a, b) => assert.deepEqual(new Uint8Array(await r.arrayBuffer()), SONG.slice(a, b + 1), 'every byte once, in order');

test('spotify relay: a song that stalls without ending is picked up where it stopped', () => quick(() => sound(
  (n, a, b) => (n === 1 ? piece(a, b, { send: 900, how: 'hang' }) : piece(a, b)),
  async (ask, asked) => { await same(await ask('1000-4999'), 1000, 4999); assert.deepEqual(asked, ['1000-4999', '1900-4999']); })));

test('spotify relay: many breaks in one song are all mended, but not without end', () => quick(async () => {
  await sound((n, a, b) => (n <= 9 ? piece(a, b, { send: 500, how: 'break' }) : piece(a, b)), async (ask, asked) => { await same(await ask('0-5999'), 0, 5999); assert.equal(asked.length, 10); });
  await sound((n, a, b) => piece(a, b, { send: 1, how: 'break' }), async (ask, asked) => {
    await assert.rejects(ask('0-5999').then((r) => r.arrayBuffer()));
    assert.ok(asked.length > 4 && asked.length <= 13, asked.length + ' requests');
  });
}));

test('spotify relay: never glues two different songs together, and stops when the address has ended', () => quick(async () => {
  await sound((n, a, b) => (n === 1 ? piece(a, b, { send: 900, how: 'break' }) : piece(a, b, { total: 7000 })), async (ask) => { await assert.rejects(ask('0-5999').then((r) => r.arrayBuffer())); });
  await sound((n, a, b) => (n === 1 ? piece(a, b, { send: 900, how: 'break' }) : new Response('ended', { status: 403 })), async (ask, asked) => { await assert.rejects(ask('0-5999').then((r) => r.arrayBuffer())); assert.equal(asked.length, 2, 'asked once more, not four times'); });
}));

test('spotify relay: a server that doesn’t answer is left for another try, much sooner for sound', () => quick(async () => {
  const silent = (rq) => new Promise((_, no) => rq.signal.addEventListener('abort', () => no(new Error('aborted'))));
  const env = makeEnv(); let songs = 0, others = 0;
  await withSpotify((rq) => {
    if (/audio-ak/.test(rq.url.host)) return ++songs < 3 ? silent(rq) : piece(0, 99);
    if (/seektables/.test(rq.url.host)) return ++others < 2 ? silent(rq) : new Response('ok');
  }, async () => {
    await connect(env);
    const link = (await (await call(env, '/spotify/player-link')).json()).url.replace(/player$/, ''), ask = (rest, init) => rawWorker.fetch(new Request(link + rest, init), env, ctx);
    let t = Date.now();
    await same(await ask('audio-ak.spotifycdn.com/audio/x', { headers: { Range: 'bytes=0-99' } }), 0, 99);
    assert.ok(Date.now() - t < 350, 'sound waited ' + (Date.now() - t));
    t = Date.now();
    assert.equal(await (await ask('seektables.scdn.co/x')).text(), 'ok');
    assert.ok(Date.now() - t >= 390, 'the rest gets its time: ' + (Date.now() - t));
  });
}));

test('spotify relay: when the player stops listening, the song isn’t fetched any further', () => quick(async () => {
  let left = 0;
  await sound((n, a, b) => piece(a, b, { send: 900, how: 'hang', gone: () => { left++; } }), async (ask, asked) => {
    const r = await ask('0-5999'), reader = r.body.getReader();
    await reader.read(); await reader.cancel();
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(left, 1); assert.equal(asked.length, 1, 'nobody asks for the rest');
  });
}));

test('spotify relay: “wait” as a number of seconds or as a date', async () => {
  const at = (v) => retryAfter(new Headers(v === null ? {} : { 'Retry-After': v }));
  assert.equal(at('2'), 2000); assert.equal(at('0'), 0); assert.equal(at(null), 1000); assert.equal(at('soon'), 1000);
  const ms = at(new Date(Date.now() + 5000).toUTCString()); assert.ok(ms > 3000 && ms <= 5000, String(ms));
  assert.equal(at(new Date(Date.now() - 5000).toUTCString()), 0);
});

test('spotify: lyrics are for the same people as the rest of the tab', async () => {
  const env = makeEnv(), path = '/spotify/lyrics?title=Paper%20Boats&artist=The%20Lanterns&ms=200000';
  await withSpotify((rq) => (rq.url.host === 'lrclib.net' ? J({ trackName: 'Paper Boats', artistName: 'The Lanterns', duration: 200, syncedLyrics: '[00:01.00]a\n[00:02.00]b' }) : null), async (seen) => {
    plain.add('lena');
    assert.equal((await call(env, path, { user: 'lena' })).status, 403);
    assert.equal(seen.filter((x) => x.url.host === 'lrclib.net').length, 0);
    const d = await (await call(env, path)).json();
    assert.deepEqual([d.ok, d.found, d.lines], [true, true, [[1000, 'a'], [2000, 'b']]]);
    const sent = seen.find((x) => x.url.host === 'lrclib.net');
    assert.ok(!/ana|session|bearer/i.test(sent.url.href.replace('The%20Lanterns', '').replace('The+Lanterns', '') + JSON.stringify([...sent.headers])), 'nothing about the person goes along');
  });
});
