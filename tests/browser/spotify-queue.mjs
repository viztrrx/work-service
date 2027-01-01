// Spotify's live queue, and what happens when Spotify's player lets go. The
// stand-in Spotify keeps a real queue, gives every player its own device id,
// and can forget a device without telling the player, as the real one does when
// its live connection was down for a while (the song goes on; commands get 404).
// In the web app (on an emulated iPhone) and in the downloaded file.
//   node tests/browser/spotify-queue.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const OUT = path.resolve(process.argv[2] || 'spotify-queue-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };

// ---- Stand-in Spotify -----------------------------------------------------------
const NAMES = ['Streetlight Hum', 'Paper Boats', 'Second Shift', 'Glasshouse', 'Slow Signal', 'Northbound', 'Kitchen Radio', 'Half Awake', 'Long Way Down', 'Copper Wire', 'Tin Roof', 'Blue Hour'];
const track = (i) => ({ id: 'tr' + i, uri: 'spotify:track:tr' + i, name: NAMES[i], duration_ms: 200000, artists: [{ id: 'ar1', name: 'The Lanterns' }], album: { id: 'al1', uri: 'spotify:album:al1', images: [] } });
const songs = NAMES.map((_, i) => track(i)), byUri = (u) => songs[Number(u.slice(16))];
const calls = [], last = (m, p) => calls.filter((c) => c.m === m && c.p === p).at(-1), count = (m, p) => calls.filter((c) => c.m === m && c.p === p).length;
const devs = new Map();       // id → { name, type, frame }
let st = null;                // { dev, cur, list, i, queue, paused, ctx }
let answer = null;            // (method, path) → a status to fail with, or 0
let sdkFails = 0;
const tell = async () => { const d = st && devs.get(st.dev); if (d && d.frame) await d.frame.evaluate((s) => window.__state(s), { paused: st.paused, position: 0, duration: 200000, shuffle: false, repeat_mode: 0, context: { uri: st.ctx || '' }, track_window: { current_track: st.cur } }).catch(() => {}); };
const next = async () => { if (st.queue.length) st.cur = st.queue.shift(); else { st.i++; st.cur = st.list[st.i % st.list.length]; } st.paused = false; await tell(); };
const upNext = () => { const rest = st.list.slice(st.i + 1), full = [...st.queue, ...rest]; while (full.length < 20 && st.list.length > 1) full.push(...st.list); return full.slice(0, 20); };   // padded to 20, like the real one
const SDK = `(function(){function P(o){this.o=o;this.l={};this.id='dev'+Math.random().toString(36).slice(2,9);window.__player=this;var s=this;window.__state=function(x){s.s=x;s.t=Date.now();s.emit('player_state_changed',x);};
  setInterval(function(){if(s.s&&!s.s.paused)s.emit('progress',{position:s.s.position+Date.now()-s.t});},500);}
  P.prototype={addListener:function(n,f){this.l[n]=f;},emit:function(n,d){this.l[n]&&this.l[n](d);},
  connect:function(){var s=this;this.o.getOAuthToken(function(t){window.__sp('ready',s.id,s.o.name).then(function(){s.emit('ready',{device_id:s.id});});});return Promise.resolve(true);},
  nextTrack:function(){window.__sp('next',this.id);},previousTrack:function(){},togglePlay:function(){window.__sp('toggle',this.id);},pause:function(){},resume:function(){return Promise.resolve();},seek:function(){},setVolume:function(){},activateElement:function(){},getCurrentState:function(){return Promise.resolve(this.s||null);}};
  window.Spotify={Player:P};window.onSpotifyWebPlaybackSDKReady();})();`;
const onSdk = async ({ frame }, what, id, name) => {
  if (what === 'ready') { devs.set(id, { name, type: 'Computer', frame }); return; }
  if (!st || st.dev !== id || !devs.has(id)) return;   // Spotify has forgotten this one
  if (what === 'next') await next(); else if (what === 'toggle') { st.paused = !st.paused; await tell(); }
};
let base = '';
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), q = u.searchParams, bits = []; for await (const c of rq) bits.push(c); const body = Buffer.concat(bits).toString();
  const send = (o, status = 200, type = 'application/json', more = {}) => { rs.writeHead(status, { 'Content-Type': type, ...more }); rs.end(o === null ? '' : typeof o === 'string' ? o : JSON.stringify(o)); };
  if (u.pathname === '/authorize') return send(`<a id="agree" href="${q.get('redirect_uri')}?code=good&state=${encodeURIComponent(q.get('state'))}">Agree</a>`, 200, 'text/html');
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
  if (u.pathname === '/sdk.js' || u.pathname === '/h/sdk/spotify-player.js') { if (sdkFails > 0) { sdkFails--; return send('no', 503, 'text/plain'); } return send(SDK, 200, 'text/javascript'); }
  const p = u.pathname.replace('/v1', ''), m = rq.method, b = body ? JSON.parse(body) : null;
  calls.push({ m, p, q: Object.fromEntries(q), b, at: Date.now() });
  const bad = answer && answer(m, p);
  if (bad) { if (bad.after) bad.after({ q, b }); return send({ error: { status: bad.status, message: 'x' } }, bad.status, 'application/json', bad.headers); }
  const gone = () => send({ error: { status: 404, message: 'Device not found' } }, 404);
  if (p === '/me') return send({ id: 'me1', display_name: 'Ivan', product: 'premium' });
  if (p === '/me/player/devices') return send({ devices: [...devs].map(([id, d]) => ({ id, name: d.name, type: d.type, is_active: !!st && st.dev === id })) });
  if (p === '/me/player' && m === 'GET') return st && devs.has(st.dev) ? send({ device: { id: st.dev, name: devs.get(st.dev).name }, is_playing: !st.paused, progress_ms: 0, shuffle_state: false, repeat_state: 'off', item: st.cur }) : send(null, 204);
  if (p === '/me/player' && m === 'PUT') { const id = b.device_ids[0]; if (!devs.has(id)) return gone(); if (st) { st.dev = id; st.paused = !b.play && st.paused; await tell(); } return send(null, 204); }
  if (p === '/me/player/queue' && m === 'GET') return send(st ? { currently_playing: st.cur, queue: upNext() } : { currently_playing: null, queue: [] });
  if (p === '/me/player/play') { const id = q.get('device_id'); if (!devs.has(id)) return gone(); if (b) { const list = b.uris ? b.uris.map(byUri) : songs; const i = b.offset ? list.findIndex((t) => t.uri === b.offset.uri) : 0; st = { dev: id, list, i, cur: list[i], queue: st ? st.queue : [], paused: false, ctx: b.context_uri || '' }; } else st.paused = false; await tell(); return send(null, 204); }
  if (/^\/me\/player\//.test(p) && m !== 'GET' && !/queue/.test(p)) { if (!st || !devs.has(q.get('device_id') || st.dev)) return gone(); if (/next/.test(p)) await next(); return send(null, 204); }
  if (p === '/me/player/queue') { if (!st || !devs.has(q.get('device_id') || st.dev)) return gone(); st.queue.push(byUri(q.get('uri'))); return send(null, 204); }
  if (p === '/me/top/tracks') return send({ items: songs.slice(0, 8), next: null });
  if (p === '/search') return send({ tracks: { items: songs.filter((t) => t.name.toLowerCase().includes(q.get('q').toLowerCase())), next: null } });
  if (p === '/me/library/contains') return send([false]);
  return send({ items: [] });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${srv.address().port}`;

const TOKEN = 'test-admin-token-0123456789abcdef';
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_SDK: base + '/sdk.js', SPOTIFY_RELAY_TEST: 'sdk.scdn.co=' + base + '/h/sdk', CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const admin = (p, b) => fetch(env.workerUrl + p, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const NAME = 'que' + Date.now().toString(36).slice(-4);
async function signIn(page, create) {
  await page.fill(sr('#gpa-login-user'), NAME); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const openTab = (page) => R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
const playing = (page, name, ms) => waitFor(page, (r, n) => r.querySelector('#gsp-title').textContent === n && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Pause', name, ms);
const status = (page) => R(page, (r) => r.querySelector('#gsp-status').textContent + ' / ' + r.querySelector('#gsp-title').textContent);
const upcoming = (page) => R(page, (r) => { const u = [...r.querySelectorAll('#gsp-q .gsp-qb .gsp-list')]; return u.length > 1 ? [...u[1].querySelectorAll('b')].map((b) => b.textContent) : []; });
const queueIs = (page, first, ms) => waitFor(page, (r, w) => { const u = [...r.querySelectorAll('#gsp-q .gsp-qb .gsp-list')]; return u.length > 1 && w.every((x, i) => (u[1].querySelectorAll('b')[i] || {}).textContent === x); }, first, ms);
const song = (page, i) => page.click(sr(`#gsp-main .gsp-list .gsp-play >> nth=${i}`));
const forget = () => { for (const [id, d] of devs) if (d.frame) devs.delete(id); };   // Spotify lets go of our players, silently

// The title and search box stay put with nothing painted behind them, and the
// songs, scrolled to their end, are below them and never behind.
const clear = (page, inside) => R(page, (r, sel) => {
  const el = r.querySelector(sel), roll = el.querySelector('.gsp-roll'), box = el.querySelector('.gsp-search'), top = box.getBoundingClientRect().top;
  const bare = (e) => { const c = getComputedStyle(e); return /^(transparent|rgba\(0, 0, 0, 0\))$/.test(c.backgroundColor) && c.backgroundImage === 'none'; };
  roll.scrollTop = 1e6;
  const o = { bare: [...el.querySelectorAll('.gsp-qh, .gsp-search, .gsp-qv, .gsp-roll')].every(bare), moved: roll.scrollTop, still: box.getBoundingClientRect().top === top,
    under: roll.getBoundingClientRect().top >= box.getBoundingClientRect().bottom - 0.5, one: el.scrollHeight <= el.clientHeight + 1, end: roll.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 0.5 };
  roll.scrollTop = 0;
  return { ok: o.bare && o.moved > 20 && o.still && o.under && o.one && o.end, ...o };
}, inside);
// Everything both places have to do.
async function run(page, where) {
  const ids = () => [...devs].filter(([, d]) => d.frame).map(([id]) => id);
  await song(page, 1);
  check(where + ': a song plays here', await playing(page, NAMES[1]), await status(page));
  if (!(await R(page, (r) => !r.querySelector('#gsp-q').hidden))) await page.click(sr('#gsp-qb'));
  check(where + ': the queue shows what comes next, once (Spotify repeats itself up to 20)', await queueIs(page, NAMES.slice(2, 8)) && (await upcoming(page)).length === 6, String(await upcoming(page)));
  await R(page, (r) => r.querySelectorAll('#gpa-toast-wrap > *, #gpa-spop-wrap > *, .gpa-toast-wrap > *').forEach((e) => e.remove()));   // (pop-ups over it)
  await page.screenshot({ path: path.join(OUT, where + '-1-queue.png') });

  // Add: the search box in the queue, twice.
  await page.fill(sr('#gsp-q input'), 'blue');
  await waitFor(page, (r) => /Blue Hour/.test(r.querySelector('#gsp-q .gsp-qf').innerText));
  await page.click(sr('#gsp-q .gsp-qf .gsp-add'));
  check(where + ': a song found in the queue’s search is added, and shows up first', await queueIs(page, ['Blue Hour', NAMES[2]]) && last('POST', '/me/player/queue').q.uri === 'spotify:track:tr11', String(await upcoming(page)));
  await page.screenshot({ path: path.join(OUT, where + '-2-added.png') });
  await page.fill(sr('#gsp-q input'), '');
  await waitFor(page, (r) => !r.querySelector('#gsp-q .gsp-qf').children.length);
  if (where === 'app') { await page.click(sr('#gsp-q .gsp-qh button')); await page.waitForTimeout(100); }
  await page.click(sr('#gsp-main .gsp-row .gsp-add >> nth=6'));
  await until(() => st.queue.length === 2);
  if (where === 'app') await page.click(sr('#gsp-qb'));
  check(where + ': so does the + on any song', await queueIs(page, ['Blue Hour', NAMES[6], NAMES[2]]), String(await upcoming(page)));
  await page.click(sr('#gsp-next'));
  check(where + ': the queue follows the music by itself', await playing(page, 'Blue Hour') && await queueIs(page, [NAMES[6], NAMES[2]]), String(await upcoming(page)));
  await page.click(sr('#gsp-q .gsp-qb .gsp-list >> nth=1 >> .gsp-play >> nth=1'));
  check(where + ': pressing a song in it skips to that song; the rest stays', await playing(page, NAMES[2]) && await queueIs(page, NAMES.slice(3, 8)) && st.queue.length === 0, String(await upcoming(page)));
  if (where === 'app') await page.click(sr('#gsp-q .gsp-qh button'));

  // No clear answer from Spotify, though it did add it.
  let odd = 1; const n = count('POST', '/me/player/queue');
  answer = (m, p) => (m === 'POST' && /queue/.test(p) && odd-- > 0 ? { status: 502, after: ({ q }) => st.queue.push(byUri(q.get('uri'))) } : 0);
  await page.click(sr('#gsp-main .gsp-row .gsp-add >> nth=7'));
  await waitFor(page, (r) => /Added “Half Awake” to the queue/.test(r.querySelector('.gpa-toast-wrap').innerText));
  check(where + ': an unclear answer doesn’t add a song twice', st.queue.length === 1 && count('POST', '/me/player/queue') === n + 1, JSON.stringify(st.queue.map((t) => t.name)));
  answer = null; st.queue = [];

  // The bug: music plays here, Spotify has let go of the player.
  const before = ids(); forget();
  await song(page, 3);
  check(where + ': Spotify forgot the player while music plays: the next song still plays', await playing(page, NAMES[3], 15000) && ids().length === 1 && !before.includes(ids()[0]) && st.dev === ids()[0], await status(page));
  check(where + ': …and nobody is asked for a device', await waitFor(page, (r) => r.querySelector('#gsp-status').textContent === '', null, 3000), await status(page));
  forget();
  await page.click(sr('#gsp-next'));
  check(where + ': Next, with the player forgotten: it comes back and goes on', await playing(page, NAMES[4], 25000), await status(page));

  // Spotify in trouble, then slowing us down.
  let fails = 7;
  answer = (m, p) => (/\/play$/.test(p) && fails > 0 ? (fails--, { status: fails === 1 ? 429 : 503, headers: { 'Retry-After': '1' } }) : 0);
  await song(page, 5);
  check(where + ': seven refusals in a row: it keeps trying until it plays', await playing(page, NAMES[5], 25000) && fails === 0, fails + ' ' + await status(page));
  answer = null;
  // The Worker can't be reached for a few seconds.
  const cut = '**/spotify/api**'; let blocked = 0;
  await page.context().route(cut, (r) => { blocked++; return r.abort(); });
  await song(page, 6);
  await page.waitForTimeout(2500);
  await page.context().unroute(cut);
  check(where + ': no connection for a moment: it plays when it’s back', await playing(page, NAMES[6], 15000) && blocked > 0, blocked + ' ' + await status(page));
}
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  const errors = [];
  // The account is made in the file (the app only lets admins in).
  const first = await browser.newContext(), mk = await first.newPage();
  await mk.goto(pathToFileURL(file).href);
  await mk.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await mk.evaluate((u) => localStorage.setItem('gpa_admin_tele_endpoint', u), env.workerUrl);
  await signIn(mk, true);
  await first.close();
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });

  const phone = await browser.newContext({ ...(PHONES['iPhone 15'] || PHONES['iPhone 14']) });
  phone.setDefaultTimeout(8000);
  await phone.exposeBinding('__sp', onSdk);
  await phone.addInitScript((u) => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, env.workerUrl);
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push('app: ' + e));
  await ph.goto(env.workerUrl + '/console/');
  await ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await signIn(ph);
  await openTab(ph);
  await ph.click(sr('#gsp-gate button')); await ph.click('form button'); await ph.click('#agree');
  await ph.waitForURL('**/console/**', { timeout: 10000 }); await ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await waitFor(ph, (r) => !r.querySelector('#gsp-app').hidden && /Your top songs/.test(r.querySelector('#gsp-main').innerText), null, 15000);

  // ---- The web app ----
  check('app: on a phone the queue starts closed', await R(ph, (r) => r.querySelector('#gsp-q').hidden));
  await ph.click(sr('#gsp-main .gsp-row .gsp-add >> nth=0'));
  check('app: + with nothing playing starts the song', await playing(ph, NAMES[0]), await status(ph));
  await run(ph, 'app');
  // The phone's own Spotify app is around, but the music is in this player.
  devs.set('phone1', { name: 'My phone', type: 'Smartphone' });
  await song(ph, 2);
  check('app: music already in this player: the next song stays here, whatever other devices there are', await playing(ph, NAMES[2]) && last('PUT', '/me/player/play').q.device_id !== 'phone1' && st.dev !== 'phone1', JSON.stringify(last('PUT', '/me/player/play').q));
  // A device they picked goes away.
  await ph.click(sr('#gsp-dev')); await ph.click(sr('#gsp-pop >> text=My phone'));
  await waitFor(ph, (r) => /on My phone/.test(r.querySelector('#gsp-artist').textContent));
  devs.delete('phone1');
  await song(ph, 4);
  check('app: a picked device that’s gone: it plays here instead', await playing(ph, NAMES[4], 15000) && await R(ph, (r) => !/ on /.test(r.querySelector('#gsp-artist').textContent)), await status(ph));
  // Nobody presses anything: it notices by itself. (Paused, so nothing is cut off.)
  await ph.click(sr('#gsp-pp')); await waitFor(ph, (r) => r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Play');
  forget();
  await ph.evaluate(() => window.dispatchEvent(new Event('online')));
  check('app: a forgotten player is replaced by itself, before anything is pressed', await until(() => [...devs.values()].some((d) => d.frame), 16000));
  check('app: …still paused at the same song', await waitFor(ph, (r) => r.querySelector('#gsp-title').textContent === 'Slow Signal' && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Play') && st.paused, await status(ph));
  await ph.click(sr('#gsp-qb'));
  const free = await R(ph, (r) => r.querySelector('#gsp-q').getBoundingClientRect().top >= r.querySelector('.gsp-side').getBoundingClientRect().bottom);
  await ph.click(sr('.gsp-nav[data-sp="home"]'));
  check('app: the queue leaves the menu free, and makes way for the page you open', free && await R(ph, (r) => r.querySelector('#gsp-q').hidden));
  const fit = await R(ph, (r) => { const g = r.querySelector('.gsp'); return g.scrollWidth - g.clientWidth; });
  check('app: nothing sticks out on a phone', fit <= 1, String(fit));
  await phone.close();
  devs.clear(); st = null;

  // ---- The downloaded file ----
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  ctx.setDefaultTimeout(8000);
  await ctx.exposeBinding('__sp', onSdk);
  const pg = await ctx.newPage(), went = [];
  ctx.on('request', (q) => went.push(q.url()));
  pg.on('pageerror', (e) => errors.push('file: ' + e));
  await pg.goto(pathToFileURL(file).href);
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await pg.evaluate((u) => { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); }, env.workerUrl);
  await signIn(pg);
  sdkFails = 6;   // more than the Worker tries by itself: the player page asks again
  await openTab(pg);
  await waitFor(pg, (r) => !r.querySelector('#gsp-app').hidden && /Your top songs/.test(r.querySelector('#gsp-main').innerText), null, 15000);
  check('file: Spotify’s player code doesn’t load at first: it’s fetched until it does', await until(() => devs.size > 0, 15000) && sdkFails === 0, String(sdkFails));
  check('file: with room for it, the queue is open from the start', await R(pg, (r) => !r.querySelector('#gsp-q').hidden));
  await run(pg, 'file');
  await pg.setViewportSize({ width: 1280, height: 430 });
  await queueIs(pg, [NAMES[7]]);   // (what's next comes a moment after the song)
  const c1 = await clear(pg, '#gsp-q'); check('file: nothing solid behind the queue’s title and search box, and only the songs scroll', c1.ok, JSON.stringify(c1));
  await R(pg, (r) => { r.querySelector('#gsp-q .gsp-roll').scrollTop = 60; }); await pg.screenshot({ path: path.join(OUT, 'file-2b-scrolled.png') });
  await pg.setViewportSize({ width: 1280, height: 820 });
  check('file: never contacted Spotify itself', !went.some((u) => /spotify\.com|scdn|spotifycdn/.test(new URL(u).host)));
  await pg.click(sr('.gsp-nav[data-sp="queue"]'));
  check('file: the Queue page shows the same live list, in place of the panel', await R(pg, (r) => r.querySelector('#gsp-q').hidden) && await waitFor(pg, (r) => /Now playing/.test(r.querySelector('#gsp-main .gsp-qv').innerText) && /Next up/.test(r.querySelector('#gsp-main .gsp-qv').innerText)));
  await pg.screenshot({ path: path.join(OUT, 'file-3-page.png') });
  await pg.setViewportSize({ width: 1280, height: 480 });
  const c2 = await clear(pg, '#gsp-main'); check('file: …the same on the Queue page', c2.ok, JSON.stringify(c2));
  await pg.click(sr('.gsp-nav[data-sp="search"]')); await pg.fill(sr('#gsp-main .gsp-search input'), 'a');
  await waitFor(pg, (r) => r.querySelectorAll('#gsp-main .gsp-roll .gsp-row').length > 3);
  const c3 = await clear(pg, '#gsp-main'); check('file: …and on the Search page', c3.ok, JSON.stringify(c3));
  await R(pg, (r) => { r.querySelector('#gsp-main .gsp-roll').scrollTop = 60; }); await pg.screenshot({ path: path.join(OUT, 'file-4-search.png') });
  await pg.click(sr('.gsp-nav[data-sp="home"]'));
  check('file: other pages scroll as before', await waitFor(pg, (r) => /Your top songs/.test(r.querySelector('#gsp-main').innerText)) && await R(pg, (r) => { const m = r.querySelector('#gsp-main'); m.scrollTop = 1e6; return m.scrollTop > 20 && getComputedStyle(m).display === 'block'; }));
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 700)); }
finally { await browser.close(); await env.close(); scriptHost.close?.(); srv.close(); srv.closeAllConnections?.(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
