// Spotify tab, the Worker's half (web/spotify.js), against a stubbed Spotify.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import rawWorker from '../worker.js';
import { signedIn } from './signed-in.mjs';
import { callAllowed } from '../web/spotify.js';
import { carryLive, relayHost } from '../web/spotify-relay.js';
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
    const u = new URL(String((input && input.url) || input)), rq = { url: u, method: init.method || 'GET', headers: new Headers(init.headers), body: init.body ? String(init.body) : '', redirect: init.redirect };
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
  for (const h of ['sdk.scdn.co', 'api.spotify.com', 'gew4-dealer.spotify.com', 'audio-ak.spotifycdn.com', 'audio4-ak-spotify-com.akamaized.net', 'seektables.scdn.co',
    'apresolve.spotify.com', 'api-partner.spotify.com', 'dealer.g2.spotify.com', 'spclient.wg.spotify.com', 'exp.wg.spotify.com', 'partners.wg.spotify.com']) assert.ok(relayHost(h), h);
  for (const h of ['accounts.spotify.com', 'open.spotify.com', 'www.spotify.com', 'spotify.com', 'evil.test', 'evilscdn.co', 'sdk.scdn.co.evil.test', 'other-site.akamaized.net', 'audio-x.akamaized.net', '127.0.0.1', 'spotify.com.evil.test',
    'accounts-gew1.spotify.com', 'x.accounts.spotify.com', 'accounts.wg.spotify.com', 'login5.spotify.com', 'play.spotify.com']) assert.ok(!relayHost(h), h);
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
    for (const a of csp.match(/(?:https?|wss?):\S*?(?=;| |$)/g)) assert.ok(a.replace(/^ws/, 'http').startsWith(base), 'only its own ticket’s addresses, not the rest of the Worker: ' + a);
    assert.ok(!/\*|'self'|unsafe-eval/.test(csp), csp);
    assert.match(csp, /; sandbox allow-scripts allow-same-origin$/);
    assert.match(csp, new RegExp('script-src [^;]*/sdk\\.scdn\\.co/;'));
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

// A connected admin's player address, up to the ticket.
async function relayBase(env) { await connect(env, 'ana'); return (await (await call(env, '/spotify/player-link')).json()).url.replace(/player$/, ''); }
let envNow;
const ask = (url, headers, init) => rawWorker.fetch(new Request(url, { headers, ...init }), envNow, ctx);

test('spotify relay: signing out everywhere, muting, the allowed list, private mode and reconnecting all end a ticket', async () => {
  const change = (env, key, fields) => env.TELEMETRY.store.set(key, JSON.stringify({ ...JSON.parse(env.TELEMETRY.store.get(key) || '{}'), ...fields }));
  const ways = {
    'signed out everywhere': (env) => change(env, 'acct:ana', { epoch: 7 }),
    'the owner revoked all sessions': (env) => change(env, 'config', { sessionEpoch: 1 }),
    'account disabled': (env) => change(env, 'acct:ana', { disabled: true }),
    'blocked': (env) => change(env, 'mod:ana', { state: 'blocked' }),
    'muted': (env) => change(env, 'mod:ana', { mutedUntil: Date.now() + 60e3 }),
    'off the allowed list': (env) => change(env, 'config', { allowlist: { on: true, users: ['cleo'] } }),
    'private mode': (env) => change(env, 'config', { privateMode: true }),
    'connected again since': (env) => change(env, 'spotify:ana', { at: 5 })
  };
  for (const [what, how] of Object.entries(ways)) await withSpotify(null, async (seen) => {
    const env = envNow = makeEnv(), base = await relayBase(env);
    how(env);
    const n = seen.length;
    assert.equal((await ask(base + 'api.spotify.com/v1/me')).status, 403, what);
    assert.equal(seen.length, n, what);
  });
  await withSpotify(null, async () => {
    const env = envNow = makeEnv(), base = await relayBase(env);
    change(env, 'config', { allowlist: { on: true, users: ['ana'] } });
    assert.equal((await ask(base + 'api.spotify.com/v1/me')).status, 200, 'on the list');
  });
});

test('spotify relay: only the player’s own pages may use it', async () => {
  await withSpotify(null, async (seen) => {
    const base = await relayBase(envNow = makeEnv()), api = base + 'api.spotify.com/v1/me', n = seen.length;
    assert.equal((await ask(base + 'player', { 'Sec-Fetch-Dest': 'document' })).status, 403, 'the player as a tab of its own');
    assert.equal((await ask(base + 'player', { 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site' })).status, 200, 'framed by the file');
    assert.equal((await ask(base + 'player', {}, { method: 'POST' })).status, 405);
    for (const h of [{ 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'document' }, { Origin: 'https://evil.test' }, { Origin: 'null', Upgrade: 'websocket' }]) assert.equal((await ask(api, h)).status, 403, JSON.stringify(h));
    assert.equal(seen.length, n);
    for (const h of [{ 'Sec-Fetch-Site': 'same-origin', Origin: ORIGIN }, { Origin: 'null' }]) assert.equal((await ask(api, h)).status, 200, JSON.stringify(h));
  });
});

test('spotify relay: limits on size, methods and how much one ticket may ask', async () => {
  await withSpotify(null, async (seen) => {
    const base = await relayBase(envNow = makeEnv()), log = base + 'spclient.wg.spotify.com/log', n = seen.length;
    assert.equal((await ask(log, {}, { method: 'POST', body: new Uint8Array(3 * 1024 * 1024) })).status, 413);
    const drip = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(512 * 1024)); } });
    assert.equal((await ask(log, {}, { method: 'POST', body: drip, duplex: 'half' })).status, 413, 'no length given');
    assert.equal((await ask(log, {}, { method: 'PROPFIND' })).status, 405);
    assert.equal(seen.length, n);
    assert.equal((await ask(log, {}, { method: 'POST', body: 'ok' })).status, 200);
    let r; for (let i = 0; i < 600; i++) r = await ask(log);
    assert.deepEqual([r.status, r.headers.get('Retry-After')], [429, '60']);
  });
});

test('spotify relay: redirects are never followed blindly, code only comes from the SDK, and failures don’t give the ticket away', async () => {
  let to = '', fail = false;
  await withSpotify((rq) => {
    if (rq.url.pathname === '/go') return new Response(null, { status: 302, headers: { Location: to } });
    if (rq.url.pathname === '/x.js') return new Response('alert(1)', { headers: { 'Content-Type': 'text/javascript', 'WWW-Authenticate': 'Basic realm="x"', 'SourceMap': 'https://evil.test/x' } });
    if (fail) return new Response(new ReadableStream({ start(c) { c.error(new Error('cut off at ' + fail)); } }), { headers: { 'Content-Type': 'text/javascript' } });
    return null;
  }, async (seen) => {
    const env = envNow = makeEnv(), base = await relayBase(env);
    for (to of ['http://api.spotify.com/x', 'https://api.spotify.com:8443/x', 'https://u:p@api.spotify.com/x', 'https://accounts.spotify.com/login', 'https://evil.test/']) assert.equal((await ask(base + 'api.spotify.com/go')).status, 502, to);
    to = 'https://evil.test/';
    assert.equal((await ask(base + 'gew4-dealer.spotify.com/go', { Upgrade: 'websocket', Origin: ORIGIN })).status, 502);
    assert.ok(seen.filter((x) => x.url.pathname === '/go').every((x) => x.redirect === 'manual'), 'live connections too');
    const js = await ask(base + 'i.scdn.co/x.js');
    assert.deepEqual([js.headers.get('Content-Type'), js.headers.get('WWW-Authenticate'), js.headers.get('SourceMap'), js.headers.get('Cross-Origin-Resource-Policy')], ['text/plain; charset=utf-8', null, null, 'same-origin']);
    const ticket = base.split('/')[5], said = [], real = console.error;
    fail = ticket;
    console.error = (...a) => said.push(a.join(' '));
    try { assert.equal((await ask(base + 'sdk.scdn.co/spotify-player.js')).status, 502); } finally { console.error = real; }
    assert.ok(said.length && !said.join().includes(ticket), said.join());
    assert.ok(![...env.TELEMETRY.store.entries()].join().includes(ticket), 'nor in a notification to the owner');
  });
});

test('spotify relay: an open live connection closes when its ticket ends', async () => {
  class Sock { constructor() { this.on = {}; this.sent = []; } accept() {} addEventListener(n, f) { this.on[n] = f; } send(d) { this.sent.push(d); } close(code) { this.closed ??= code; } }
  const pair = { 0: new Sock(), 1: new Sock() };
  globalThis.WebSocketPair = function () { return pair; };
  try {
    let good = true;
    const up = new Sock();
    assert.equal(carryLive(up, async () => { if (good === null) throw new Error('storage'); return good; }), pair[0]);
    await pair[1].on.message({ data: 'ping' });
    await up.on.message({ data: 'pong' });
    good = null;   // storage failing for a moment cuts nobody off
    await up.on.message({ data: 'more' });
    assert.deepEqual([up.sent, pair[1].sent, up.closed, pair[1].closed], [['ping'], ['pong', 'more'], undefined, undefined]);
    good = false;
    await pair[1].on.message({ data: 'ping' });
    assert.deepEqual([up.closed, pair[1].closed], [1008, 1008]);
    const up2 = new Sock(); pair[1] = new Sock();
    carryLive(up2, async () => true);
    up2.on.close({ code: 1006, reason: '' });
    assert.equal(pair[1].closed, 1000, 'a code that can’t be sent');
  } finally { delete globalThis.WebSocketPair; }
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
