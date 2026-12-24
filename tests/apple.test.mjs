// Apple Music tab, the Worker's half (web/apple.js), against a stubbed Apple.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import rawWorker from '../worker.js';
import { signedIn } from './signed-in.mjs';
import { callAllowed } from '../web/apple.js';
import { relayHost } from '../web/apple-relay.js';

const worker = signedIn(rawWorker);
const ctx = { waitUntil() {} };
const ORIGIN = 'https://worker.test';
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const P8 = privateKey.export({ type: 'pkcs8', format: 'pem' });
const USER = 'music-user-token-very-secret';
function makeKV() {
  const store = new Map();
  return { store, async get(k, t) { const v = store.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; } };
}
const makeEnv = (extra) => ({ TELEMETRY: makeKV(), ADMIN_TOKEN: 'admin-token-very-secret-1234', OWNER: 'boss', APPLE_MUSIC_TEAM_ID: 'TEAM123456', APPLE_MUSIC_KEY_ID: 'KEY1234567', APPLE_MUSIC_PRIVATE_KEY: P8, ...extra });
const J = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const jwt = (t) => t.split('.').slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url')));
const signedRight = (t) => { const [h, b, s] = t.split('.'); return verify('sha256', Buffer.from(h + '.' + b), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')); };

async function withApple(handler, run) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const u = new URL(String((input && input.url) || input)), rq = { url: u, method: init.method || 'GET', headers: new Headers(init.headers), body: init.body ? (typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString()) : '' };
    seen.push(rq);
    const own = handler && await handler(rq);
    if (own) return own;
    if (u.pathname === '/v1/me/storefront') return J({ data: [{ id: 'au', attributes: { name: 'Australia' } }] });
    return J({ data: [], path: u.pathname });
  };
  try { return await run(seen); } finally { globalThis.fetch = real; }
}
const raw = (env, path, { user = 'ana', body, headers } = {}) => worker.fetch(new Request(ORIGIN + path + (path.includes('?') ? '&' : '?') + 'user=' + user, { method: body ? 'POST' : 'GET', headers: { Origin: 'null', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify({ user, ...body }) : undefined }), env, ctx);
// Asked the way the downloaded file asks (Origin: null), by an admin unless
// the test names someone in `plain`.
const plain = new Set(['bob']);
async function call(env, path, o = {}) {
  const user = o.user || 'ana', key = 'acct:' + user;
  if (!plain.has(user) && !(o.headers && o.headers['X-Test-Bare']) && !env.TELEMETRY.store.has(key)) {
    await raw(env, '/apple/status', o);
    env.TELEMETRY.store.set(key, JSON.stringify({ ...JSON.parse(env.TELEMETRY.store.get(key)), role: 'admin' }));
  }
  return raw(env, path, o);
}
const APP = { headers: { Origin: ORIGIN } };   // … and the way the web app asks
// The connect page as a browser sees it: what its script holds, and its cookie.
async function openStart(env, url) {
  const r = await rawWorker.fetch(new Request(url), env, ctx), text = await r.text(), m = /var D = (\{.*?\}), music/.exec(text);
  return { r, text, cookie: (r.headers.get('Set-Cookie') || '').split(';')[0], ...(m ? JSON.parse(m[1]) : {}) };
}
const finish = (env, body, { cookie = '', origin = ORIGIN } = {}) => rawWorker.fetch(new Request(ORIGIN + '/apple/finish', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) }), env, ctx);
async function connect(env, user = 'ana', token = USER) {
  const { url } = await (await call(env, '/apple/link', { user, body: {}, ...APP })).json();
  const s = await openStart(env, url), r = await finish(env, { link: s.link, page: s.proof, token }, s);
  assert.equal(r.status, 200, await r.clone().text());
  return { url, s, r };
}
const api = (env, body, o = {}) => call(env, '/apple/api', { ...o, body });

test('apple: nothing without a PIN-checked sign-in', async () => {
  const env = makeEnv();
  for (const p of ['/apple/status', '/apple/token', '/apple/player-link']) assert.equal((await call(env, p, { headers: { 'X-Test-Bare': '1' } })).status, 401, p);
  assert.equal((await api(env, { path: '/me/library/songs' }, { headers: { 'X-Test-Bare': '1' } })).status, 401);
});

test('apple: without the keys, or with a wrong one, it says so', async () => {
  assert.equal((await (await call(makeEnv({ APPLE_MUSIC_KEY_ID: '' }), '/apple/status')).json()).ready, false);
  const d = await (await call(makeEnv({ APPLE_MUSIC_PRIVATE_KEY: 'not a key' }), '/apple/status')).json();
  assert.equal(d.ready, false);
  assert.match(d.problem, /\.p8/);
});

test('apple: the key works however it was pasted', async () => {
  const bare = P8.replace(/-----[^-]+-----/g, '');
  for (const k of [P8, P8.replace(/\n/g, ' '), P8.replace(/\n/g, '\\n'), P8.replace(/\n/g, '\r\n'), bare, bare.replace(/\n/g, '')]) assert.equal((await (await call(makeEnv({ APPLE_MUSIC_PRIVATE_KEY: k }), '/apple/status')).json()).ready, true);
});

test('apple: connecting names the account, checks with Apple, and keeps the sign-in encrypted', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    const { s, r } = await connect(env);
    assert.match(s.text, /<b>ana<\/b>/);
    assert.match(s.r.headers.get('Set-Cookie'), /^__Host-am_page=.*Path=\/; HttpOnly; Secure; SameSite=Strict/);
    assert.match(s.r.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    assert.equal(s.r.headers.get('X-Frame-Options'), 'DENY');
    const [head, claims] = jwt(s.developer);
    assert.deepEqual([head.alg, head.kid, claims.iss, claims.origin], ['ES256', 'KEY1234567', 'TEAM123456', [ORIGIN]]);
    assert.ok(claims.exp - claims.iat < 15 * 60, 'only for as long as the link');
    assert.ok(signedRight(s.developer));
    assert.match(r.headers.get('Set-Cookie'), /Max-Age=0/);
    const ask = seen.find((x) => x.url.pathname === '/v1/me/storefront');
    assert.equal(ask.headers.get('Music-User-Token'), USER);
    assert.ok(!JSON.stringify([...ask.headers]).includes('ana'), 'the console name is not sent to Apple');
    const saved = env.TELEMETRY.store.get('apple:ana');
    assert.ok(saved && !saved.includes(USER));
    const st = await (await call(env, '/apple/status')).json();
    assert.deepEqual([st.connected, st.name, st.store], [true, 'Australia', 'au']);
    assert.ok(!JSON.stringify(st).includes(USER));
  });
});

test('apple: another website can’t connect for you, nor a forged, old or player link', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    const { url } = await (await call(env, '/apple/link', { user: 'mallory', body: {}, ...APP })).json();
    const theirs = await openStart(env, url), mine = await openStart(env, url), good = { link: mine.link, page: mine.proof, token: USER };
    const n = seen.length;
    const no = async (what, body, o, status = 403) => assert.equal((await finish(env, { ...good, ...body }, { cookie: mine.cookie, ...o })).status, status, what);
    await no('no cookie', {}, { cookie: '' });
    await no('no page value', { page: '' });
    await no('an empty value and cookie', { page: '' }, { cookie: '__Host-am_page=' });
    await no('someone else’s page', { page: theirs.proof });
    await no('from another website', {}, { origin: 'https://evil.test' });
    await no('from a file', {}, { origin: 'null' });
    await no('saying nothing about where from', {}, { origin: '' });
    const [body, mac] = mine.link.split('.');
    const forged = Buffer.from(Buffer.from(body, 'base64url').toString().replace('"mallory"', '"ana"')).toString('base64url');
    await no('forged', { link: forged + '.' + mac }, {}, 400);
    await no('no token', { token: '' }, {}, 400);
    await no('a token that would break the request', { token: 'x'.repeat(30) + '\r\nX: y' }, {}, 400);
    assert.equal(seen.length, n, 'Apple was never asked');
    assert.equal((await openStart(env, ORIGIN + '/apple/start?t=' + forged + '.' + mac)).r.status, 400);
    assert.ok(![...env.TELEMETRY.store.keys()].some((k) => k.startsWith('apple:')));
    assert.equal((await finish(env, good, mine)).status, 200, 'the real page still works');
  });
});

test('apple: a sign-in Apple doesn’t take is not kept', async () => {
  const env = makeEnv();
  await withApple(() => J({ errors: [{}] }, 403), async () => {
    const { url } = await (await call(env, '/apple/link', { body: {}, ...APP })).json(), s = await openStart(env, url);
    assert.equal((await finish(env, { link: s.link, page: s.proof, token: USER }, s)).status, 403);
    assert.equal(env.TELEMETRY.store.has('apple:ana'), false);
  });
});

test('apple: calls go out with the person’s own token and country, only from the fixed list', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    await connect(env);
    const d = await (await api(env, { path: '/catalog/search', query: { term: 'late night', types: 'songs', limit: 10, evil: '1', l: 'x' } })).json();
    assert.equal(d.data.path, '/v1/catalog/au/search');
    const out = seen.at(-1);
    assert.equal(out.url.search, '?term=late+night&types=songs&limit=10');
    assert.equal(out.headers.get('Music-User-Token'), USER);
    const dev = out.headers.get('Authorization').replace('Bearer ', '');
    assert.ok(signedRight(dev));
    assert.equal(jwt(dev)[1].origin, undefined, 'the Worker’s own is not tied to a website');
    const n = seen.length;
    for (const [method, path] of [['GET', '/me/account'], ['GET', '/me/storefront'], ['POST', '/me/library/playlists'], ['DELETE', '/me/library/songs/i.abc'], ['GET', '/catalog/../me/storefront'], ['GET', '//evil.test/'], ['GET', '/catalog/albums/1/../2'], ['GET', '/me/library/songs?x=1'], ['GET', '/me/library/songs\n'], ['PATCH', '/me/library/songs'], ['constructor', '/me/library'], ['GET', '/catalog/us/albums/1']]) {
      assert.equal((await api(env, { method, path })).status, 400, method + ' ' + path);
      assert.equal(callAllowed(method, path), false);
    }
    assert.equal(seen.length, n, 'refused calls never reach Apple');
    assert.equal((await api(env, { path: '/me/library/songs' }, { user: 'cleo' })).status, 401, 'someone else has no Apple Music here');
  });
});

test('apple: what is sent along is made here', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    await connect(env);
    await api(env, { method: 'PUT', path: '/me/ratings/songs/123', body: { anything: 1 } });
    assert.deepEqual(JSON.parse(seen.at(-1).body), { type: 'rating', attributes: { value: 1 } });
    await api(env, { method: 'POST', path: '/me/library/playlists/p.abc/tracks', body: { data: [{ id: 'i.x1', type: 'library-songs', more: 1 }, { id: '../', type: 'songs' }, { id: '55', type: 'songs' }] } });
    assert.deepEqual(JSON.parse(seen.at(-1).body), { data: [{ id: 'i.x1', type: 'library-songs' }, { id: '55', type: 'songs' }] });
    assert.equal((await api(env, { method: 'POST', path: '/me/library/playlists/p.abc/tracks', body: { data: 'x' } })).status, 400);
  });
});

test('apple: its refusals come back in plain words, and an ended sign-in is forgotten', async () => {
  const env = makeEnv();
  let answer, ended = false;
  await withApple((rq) => (rq.url.pathname === '/v1/me/library/songs' ? answer() : ended ? J({}, 403) : null), async () => {
    await connect(env);
    const say = async (fn) => { answer = fn; const r = await api(env, { path: '/me/library/songs' }); return { status: r.status, ...(await r.json()) }; };
    assert.equal((await say(() => J({ errors: [{}] }, 403))).reason, 'NOT_ALLOWED');
    assert.ok(env.TELEMETRY.store.has('apple:ana'), 'one “no” does not end the sign-in');
    const slow = await say(() => J({}, 429, { 'Retry-After': '7' }));
    assert.deepEqual([slow.status, slow.retryAfter], [429, 7]);
    const key = await say(() => new Response('', { status: 401 }));
    assert.equal(key.status, 502, 'not a 401: that would read as signed out of Saints Service');
    assert.match(key.error, /APPLE_MUSIC_KEY_ID/);
    assert.equal((await say(() => J({}, 404))).status, 404);
    ended = true;
    const over = await say(() => J({ errors: [{}] }, 403));
    assert.deepEqual([over.status, over.connect], [401, true]);
    assert.equal(env.TELEMETRY.store.has('apple:ana'), false);
  });
});

test('apple: deleting or releasing an account drops its Apple Music too', async () => {
  for (const action of ['release', 'delete']) {
    const env = makeEnv();
    await withApple(null, async () => {
      await connect(env);
      const r = await rawWorker.fetch(new Request(ORIGIN + '/admin/user/action', { method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ user: 'ana', u: 'ana', action, confirm: 'ana' }) }), env, ctx);
      assert.equal(r.status, 200, action);
      assert.equal(env.TELEMETRY.store.has('apple:ana'), false, action);
    });
  }
});

test('apple: only for the owner and admins, only in the web app and the file', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    for (const p of ['/apple/status', '/apple/token', '/apple/player-link']) {
      const r = await call(env, p, { user: 'bob' });
      assert.deepEqual([r.status, (await r.json()).staffOnly], [403, true], p);
    }
    assert.equal((await call(env, '/apple/link', { user: 'bob', body: {}, ...APP })).status, 403);
    assert.equal((await call(env, '/apple/status', { headers: { Origin: 'https://some-school.test' } })).status, 403, 'the console on another website');
    const fromFile = await call(env, '/apple/link', { body: {} });
    assert.deepEqual([fromFile.status, (await fromFile.json()).useApp], [403, true], 'connecting starts in the web app only');
    assert.equal(seen.length, 0);
  });
});

test('apple: the web app’s player gets short-lived keys; the file gets none', async () => {
  const env = makeEnv();
  await withApple(null, async () => {
    await connect(env);
    const d = await (await call(env, '/apple/token', APP)).json();
    assert.deepEqual([d.user, d.store, jwt(d.developer)[1].origin], [USER, 'au', [ORIGIN]]);
    assert.ok(jwt(d.developer)[1].exp - Date.now() / 1000 <= 12 * 3600);
    const file = await call(env, '/apple/token');
    assert.equal(file.status, 403);
    assert.ok(!(await file.text()).includes(USER));
  });
});

test('apple relay: Apple’s music hosts only, never its websites or sign-in', () => {
  for (const h of ['js-cdn.music.apple.com', 'api.music.apple.com', 'play.itunes.apple.com', 'play-edge.itunes.apple.com', 'aod-ssl.itunes.apple.com', 's.mzstatic.com', 'is1-ssl.mzstatic.com', 'xp.apple.com']) assert.ok(relayHost(h), h);
  for (const h of ['music.apple.com', 'authorize.music.apple.com', 'auth.music.apple.com', 'itunes.apple.com', 'idmsa.apple.com', 'appleid.apple.com', 'www.apple.com', 'apple.com', 'mzstatic.com', 'evilmzstatic.com', 'api.music.apple.com.evil.test', 'evil.test', '127.0.0.1']) assert.ok(!relayHost(h), h);
});

test('apple relay: the file’s player holds no key; the Worker puts them in, for Apple’s servers only', async () => {
  const env = makeEnv();
  await withApple((rq) => {
    if (rq.url.host === 'js-cdn.music.apple.com') return new Response('var home="https://js-cdn.music.apple.com";', { headers: { 'Content-Type': 'application/javascript', 'Set-Cookie': 'a=b' } });
    if (rq.url.host === 'aod-ssl.itunes.apple.com' && rq.url.pathname.endsWith('.m3u8')) return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://itunes.apple.com/p1/c23"\n#EXT-X-MAP:URI="https://aod-ssl.itunes.apple.com/a/init.mp4"\nhttps://aod-ssl.itunes.apple.com/a/1.mp4\nhttps://evil.test/2.mp4\n/a/3.mp4\n4.mp4\n', { headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': '9' } });
    if (rq.url.host === 'aod-ssl.itunes.apple.com') return new Response(new Uint8Array([1, 2, 3]), { status: 206, headers: { 'Content-Type': 'audio/mp4', 'Content-Range': 'bytes 0-2/9' } });
    if (rq.url.pathname === '/away') return new Response(null, { status: 302, headers: { Location: 'https://evil.test/' } });
    return null;
  }, async (seen) => {
    assert.equal((await call(env, '/apple/player-link')).status, 401, 'connect first');
    await connect(env);
    const { url } = await (await call(env, '/apple/player-link')).json();
    const base = url.replace(/player$/, ''), get = (rest, init) => rawWorker.fetch(new Request(base + rest, init), env, ctx);
    const player = await get('player'), html = await player.text();
    const csp = player.headers.get('Content-Security-Policy');
    assert.ok(!/https?:|\*|wss?:/.test(csp), 'the page may only reach this Worker: ' + csp);
    assert.equal(player.headers.get('Cache-Control'), 'no-store');
    assert.ok(!html.includes(USER));
    const fake = JSON.parse(/var D = (\{.*?\}), music/.exec(html)[1]).tokens;
    assert.equal(signedRight(fake.developer), false, 'a placeholder, not a key');
    assert.ok(jwt(fake.developer)[1].exp > Date.now() / 1000);

    const tokens = { Authorization: 'Bearer ' + fake.developer, 'Music-User-Token': fake.user, 'X-Apple-Music-User-Token': fake.user };
    await get('api.music.apple.com/v1/me/account?meta=subscription', { headers: { ...tokens, Cookie: 'x=secret', 'X-GPA-Session': 'secret' } });
    let sent = seen.at(-1);
    assert.equal(sent.url.href, 'https://api.music.apple.com/v1/me/account?meta=subscription');
    assert.deepEqual([sent.headers.get('Music-User-Token'), sent.headers.get('X-Apple-Music-User-Token'), sent.headers.get('Cookie'), sent.headers.get('X-GPA-Session'), sent.headers.get('Origin')], [USER, USER, null, null, ORIGIN]);
    assert.ok(signedRight(sent.headers.get('Authorization').replace('Bearer ', '')));
    // The song files' servers have no use for them.
    await get('aod-ssl.itunes.apple.com/a/1.mp4', { headers: tokens });
    sent = seen.at(-1);
    assert.deepEqual([sent.headers.get('Authorization'), sent.headers.get('Music-User-Token'), sent.headers.get('X-Apple-Music-User-Token')], [null, null, null]);

    const js = await get('js-cdn.music.apple.com/musickit/v3/musickit.js');
    assert.equal(await js.text(), 'var home="https://js-cdn.music.apple.com";', 'left as Apple wrote it');
    assert.equal(js.headers.get('Set-Cookie'), null);

    const list = await (await get('aod-ssl.itunes.apple.com/a/x.m3u8')).text(), p = new URL(base).pathname + 'aod-ssl.itunes.apple.com';
    assert.deepEqual(list.trim().split('\n').slice(1), ['#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://itunes.apple.com/p1/c23"', `#EXT-X-MAP:URI="${p}/a/init.mp4"`, p + '/a/1.mp4', 'https://evil.test/2.mp4', p + '/a/3.mp4', '4.mp4']);
    const sound = await get('aod-ssl.itunes.apple.com/a/1.mp4', { headers: { Range: 'bytes=0-2' } });
    assert.deepEqual([sound.status, sound.headers.get('Content-Range'), (await sound.arrayBuffer()).byteLength], [206, 'bytes 0-2/9', 3]);
    assert.equal((await get('api.music.apple.com/away')).status, 502);

    const n = seen.length;
    for (const [what, rest, init] of [['another host', 'evil.test/x'], ['Apple’s sign-in', 'authorize.music.apple.com/woa'], ['signing out', 'play.itunes.apple.com/WebObjects/MZPlay.woa/wa/webPlayerLogout', { method: 'POST' }], ['a service worker', 'js-cdn.music.apple.com/sw.js', { headers: { 'Service-Worker': 'script' } }]]) assert.equal((await get(rest, init)).status, 403, what);
    assert.equal(seen.length, n);
  });
});

test('music relays: not for another website, odd methods or big uploads', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    await connect(env);
    const { url } = await (await call(env, '/apple/player-link')).json(), n = seen.length;
    const ask = async (init) => (await rawWorker.fetch(new Request(url.replace(/player$/, 'api.music.apple.com/v1/me'), init), env, ctx)).status;
    for (const site of ['cross-site', 'same-site', 'none']) assert.equal(await ask({ headers: { 'Sec-Fetch-Site': site } }), 403, site);
    assert.equal(await ask({ method: 'PROPFIND' }), 405);
    assert.equal(await ask({ method: 'POST', body: new Uint8Array(5 * 1024 * 1024) }), 413);
    assert.equal(seen.length, n);
    const ok = await rawWorker.fetch(new Request(url.replace(/player$/, 'api.music.apple.com/v1/me'), { headers: { 'Sec-Fetch-Site': 'same-origin' } }), env, ctx);
    assert.deepEqual([ok.status, ok.headers.get('Cross-Origin-Resource-Policy'), ok.headers.get('Access-Control-Allow-Origin')], [200, 'same-origin', null]);
  });
});

test('apple relay: closed to everyone without a live ticket', async () => {
  const env = makeEnv();
  await withApple(null, async (seen) => {
    const { url: linkUrl } = await (await call(env, '/apple/link', { body: {}, ...APP })).json();
    await connect(env);
    const at = (t) => rawWorker.fetch(new Request(ORIGIN + '/apple/r/' + t + '/api.music.apple.com/v1/me'), env, ctx);
    const ticket = async () => (await (await call(env, '/apple/player-link')).json()).url.split('/')[5];
    const n = seen.length;
    assert.equal((await at('x.y')).status, 403);
    assert.equal((await at(new URL(linkUrl).searchParams.get('t'))).status, 403, 'a connect link is not a player ticket');
    const t1 = await ticket(), t2 = await ticket();
    assert.equal((await openStart(env, ORIGIN + '/apple/start?t=' + t1)).r.status, 400, 'nor the other way round');
    assert.equal((await rawWorker.fetch(new Request(ORIGIN + '/spotify/r/' + t1 + '/api.spotify.com/v1/me'), { ...env, SPOTIFY_CLIENT_ID: 'c', SPOTIFY_CLIENT_SECRET: 's' }, ctx)).status, 403, 'nor good for Spotify');
    assert.equal(seen.length, n);
    assert.equal((await at(t1)).status, 200);
    const acct = JSON.parse(env.TELEMETRY.store.get('acct:ana'));
    env.TELEMETRY.store.set('acct:ana', JSON.stringify({ ...acct, role: 'user' }));
    assert.equal((await at(t2)).status, 403, 'no longer an admin');
    env.TELEMETRY.store.set('acct:ana', JSON.stringify(acct));
    const t3 = await ticket();
    await new Promise((r) => setTimeout(r, 5));
    await connect(env);
    assert.equal((await at(t3)).status, 403, 'connecting again ends older links');
    const t4 = await ticket();
    await call(env, '/apple/disconnect', { body: {} });
    assert.equal((await at(t4)).status, 403, 'disconnected');
  });
});

test('apple: cover art only from Apple’s image hosts, only pictures', async () => {
  const env = makeEnv(), img = (u) => rawWorker.fetch(new Request(ORIGIN + '/apple/img?u=' + encodeURIComponent(u)), env, ctx);
  await withApple((rq) => new Response('x', { headers: { 'Content-Type': rq.url.pathname === '/svg' ? 'image/svg+xml' : 'image/jpeg' } }), async (seen) => {
    assert.equal((await img('https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg')).status, 200);
    assert.equal((await img('https://is1-ssl.mzstatic.com/svg')).status, 502);
    const n = seen.length;
    for (const u of ['https://evil.test/a.jpg', 'https://evilmzstatic.com/a.jpg', 'https://a.mzstatic.com.evil.test/a', 'http://a.mzstatic.com/a', 'https://x@a.mzstatic.com:444/', 'https://a.blobstore.apple.com/x', 'nope']) assert.equal((await img(u)).status, 400, u);
    assert.equal(seen.length, n);
  });
});

test('apple: the web app’s player holds nothing by itself and only the web app may frame it', async () => {
  const r = await rawWorker.fetch(new Request(ORIGIN + '/apple/player'), makeEnv(), ctx);
  assert.match(r.headers.get('Content-Security-Policy'), /frame-ancestors 'self'/);
  const text = await r.text();
  assert.match(text, /https:\/\/js-cdn\.music\.apple\.com\/musickit\/v3\/musickit\.js/);
  assert.match(text, /"tokens":null/);
});
