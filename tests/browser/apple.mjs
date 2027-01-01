// The Apple Music tab: an admin signs in with Apple in the web app on an
// (emulated) iPhone, and the downloaded file, opened as file:// in Chromium,
// has it too. worker.js runs in workerd against stand-ins for Apple's servers
// (API, licence, sound, cover art, sign-in window). The player is Apple's REAL
// MusicKit, downloaded from Apple when the test starts, so this also notices
// when Apple changes it. Only the browser's lock on protected audio is played
// by a stand-in: Chromium for tests has none, so the sound here is a plain
// tone (fixtures/apple-music, made with ffmpeg).
// Every connection the file makes is recorded: all of them must go to the
// Worker.
//   node tests/browser/apple.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { launch, serve, ROOT, fakeAI, toolResults } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const { devices } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const OUT = path.resolve(process.argv[2] || 'apple-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ---- Apple's own code ------------------------------------------------------------
const CDN = 'https://js-cdn.music.apple.com';
const code = new Map();
async function sdk(at) {
  if (!code.has(at)) code.set(at, (async () => {
    const kept = path.join(OUT, 'sdk' + at.replace(/[^\w.]/g, '_'));   // kept in outDir between runs
    if (!fs.existsSync(kept)) { const out = execFileSync('curl', ['-sfL', '--max-time', '40', CDN + at], { maxBuffer: 5e7 }); fs.writeFileSync(kept, out); }
    return fs.readFileSync(kept);
  })().catch(() => null));
  return code.get(at);
}
if (!(await sdk('/musickit/v3/musickit.js'))) { console.log('FAIL  Apple’s MusicKit couldn’t be downloaded (this test needs the network).'); process.exit(1); }

// ---- Stand-in Apple ----------------------------------------------------------------
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const USER = 'the-real-music-user-token-0123456789';
const signedRight = (t) => { try { const [h, b, s] = t.split('.'); return verify('sha256', Buffer.from(h + '.' + b), { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')); } catch (e) { return false; } };
const HUES = [12, 48, 95, 160, 205, 255, 300, 335], PNG = {};
const tone = (f) => fs.readFileSync(path.join(ROOT, 'tests/browser/fixtures/apple-music', f));
let base = '';
const art = (n) => ({ url: `${base}/is1-ssl.mzstatic.com/image/${n % 8}/{w}x{h}bb.jpg`, width: 3000, height: 3000 });
const NAMES = ['Night Buses', 'Paper Boats', 'Second Shift', 'Glasshouse', 'Porch Light', 'Northbound', 'Static', 'Long Weekend'], WHO = ['Nova', 'The Lanterns', 'Quiet Kid', 'Harbor Line'], ALB = ['Midnight Drive', 'Window Seat', 'Late Bus Home', 'Low Tide'];
const song = (i, lib) => ({ id: lib ? 'i.song' + i : String(1000 + i), type: lib ? 'library-songs' : 'songs', attributes: { name: NAMES[i % 8] + (i > 7 ? ' ' + (1 + Math.floor(i / 8)) : ''), artistName: WHO[i % 4], albumName: ALB[i % 4], artwork: art(i), durationInMillis: 30000, previews: [{ url: 'https://aod-ssl.itunes.apple.com/preview/tone.mp4' }], playParams: lib ? { id: 'i.song' + i, kind: 'song', isLibrary: true, catalogId: String(1000 + i) } : { id: String(1000 + i), kind: 'song' } },
  relationships: { artists: { data: [{ id: String(7000 + i % 4), type: 'artists' }] }, albums: { data: [{ id: String(5000 + i % 4), type: 'albums' }] } } });
const album = (i) => ({ id: String(5000 + i), type: 'albums', attributes: { name: ALB[i % 4], artistName: WHO[i % 4], artwork: art(i), releaseDate: '2024-05-01', trackCount: 6, playParams: { id: String(5000 + i), kind: 'album' } } });
const artist = (i) => ({ id: String(7000 + i), type: 'artists', attributes: { name: WHO[i % 4], artwork: art(i + 3) } });
const LISTS = ['Study hall', 'Morning run', 'Shared with me', '<img src=x onerror=window.__xss=1>'];
const list = (i) => ({ id: 'p.list' + i, type: 'library-playlists', attributes: { name: LISTS[i], artwork: art(i + 2), canEdit: i !== 2, playParams: { id: 'p.list' + i, kind: 'playlist', isLibrary: true } } });
const songsOf = (n, lib) => Array.from({ length: n }, (_, i) => song(i, lib));
const paged = (items, q, d = 25) => { const o = +q.get('offset') || 0, l = +q.get('limit') || d; return { data: items.slice(o, o + l), ...(o + l < items.length ? { next: 'x?offset=' + (o + l) } : {}) }; };
const idsOf = (q) => q.getAll('ids').flatMap((x) => x.split(','));   // MusicKit repeats ids=
const calls = [], loved = new Set(['songs/1001']);
let gone = '';   // a song Apple no longer has

// One answer of Apple's. Both ways in (carried by the Worker, or straight from
// the web app on the phone) end up here.
async function apple(host, at, q, m, h, body) {
  const J = (o, status = 200) => ({ status, type: 'application/json', body: o === null ? '' : JSON.stringify(o) });
  const user = h['music-user-token'] || h['x-apple-music-user-token'] || h['media-user-token'] || '', dev = String(h.authorization || '').replace('Bearer ', '');
  calls.push({ host, at, q: Object.fromEntries(q), m, user, dev: signedRight(dev), any: !!(user || dev), cookie: h.cookie || '', origin: h.origin || '', body: body.toString().slice(0, 3000), via: h['x-test-direct'] ? 'browser' : 'worker' });
  if (host === 'js-cdn.music.apple.com') { const b = await sdk(at); return b ? { status: 200, type: 'application/javascript', body: b } : J({}, 404); }
  if (host.endsWith('mzstatic.com')) return { status: 200, type: 'image/jpeg', body: PNG[HUES[Number(at.split('/')[2]) % 8]] };
  if (host === 'aod-ssl.itunes.apple.com') {
    if (at.endsWith('.m3u8')) return { status: 200, type: 'application/vnd.apple.mpegurl', body: tone('tone.m3u8') };
    const all = tone('tone.mp4'), r = /bytes=(\d+)-(\d*)/.exec(h.range || '');
    if (!r) return { status: 200, type: 'audio/mp4', body: all };
    const a = +r[1], b = Math.min(all.length - 1, r[2] ? +r[2] : all.length - 1);
    return { status: 206, type: 'audio/mp4', body: all.subarray(a, b + 1), headers: { 'Content-Range': `bytes ${a}-${b}/${all.length}`, 'Accept-Ranges': 'bytes' } };
  }
  if (host === 's.mzstatic.com' || at === '/cert') return { status: 200, type: 'application/octet-stream', body: Buffer.alloc(32, 1) };
  if (host === 'xp.apple.com') return J({});
  if (!signedRight(dev)) return J({ errors: [{ status: '401' }] }, 401);
  if (user !== USER) return J({ errors: [{ status: '403' }] }, 403);
  if (host === 'play.itunes.apple.com' && /webPlayback$/.test(at)) {
    const id = JSON.parse(body).salableAdamId || JSON.parse(body).universalLibraryId || 'x', K = 'https://play.itunes.apple.com/WebObjects/MZPlay.woa/wa/';
    return J({ status: 0, songList: [{ songId: String(id), 'hls-key-cert-url': K + 'cert', 'hls-key-server-url': K + 'acquireWebPlaybackLicense', 'widevine-cert-url': 'https://play.itunes.apple.com/cert', assets: [28, 37].map((f) => ({ flavor: f + ':ctrp' + (f === 28 ? 256 : 64), URL: `https://aod-ssl.itunes.apple.com/itunes-assets/${id}/tone.m3u8?a=${f}`, metadata: { duration: 30000 } })) }] });
  }
  if (/acquireWebPlaybackLicense$/.test(at)) return J({ license: 'AQID', status: 0 });
  if (host !== 'api.music.apple.com') return J({});
  const p = at.replace('/v1', '').replace(/(.)\/$/, '$1');   // MusicKit ends some with a slash
  if (p === '/me/storefront') return J({ data: [{ id: 'au', type: 'storefronts', attributes: { name: 'Australia' } }] });
  if (p === '/me/account') return J({ data: [], meta: { subscription: { active: true, storefront: 'au' } } });
  if (p === '/me/recent/played/tracks') return J({ data: [5, 2, 5, 7].map((i) => song(i)) });
  if (p === '/me/history/heavy-rotation') return J({ data: [album(0), album(1)] });
  if (p === '/me/recommendations') return J({ data: [{ id: 'r1', type: 'personal-recommendation', attributes: { title: { stringForDisplay: 'Made for you' } }, relationships: { contents: { data: [album(2), album(3)] } } }] });
  if (p === '/me/library/playlists') return J(paged([0, 1, 2, 3].map(list), q));
  if (p === '/me/library/songs') { const ids = idsOf(q); return J(ids.length ? { data: ids.map((x) => song(+x.slice(6), true)) } : paged(songsOf(130, true), q)); }
  if (p === '/me/library/albums') return J({ data: [album(0), album(1)] });
  if (p === '/me/library/artists') return J({ data: [{ id: 'r.a1', type: 'library-artists', attributes: { name: 'The Lanterns' }, relationships: { catalog: { data: [artist(1)] } } }] });
  if (p === '/me/library' && m === 'POST') return { status: 202, type: 'application/json', body: '' };
  let x;
  if ((x = /^\/me\/ratings\/((?:library-)?songs\/.+)$/.exec(p))) {
    if (m === 'PUT') { loved.add(x[1]); return J({ data: [{ id: 'r', attributes: { value: 1 } }] }); }
    if (m === 'DELETE') { loved.delete(x[1]); return J(null, 204); }
    return loved.has(x[1]) ? J({ data: [{ id: 'r', attributes: { value: 1 } }] }) : J({ errors: [{ status: '404' }] }, 404);
  }
  if ((x = /^\/me\/library\/playlists\/p\.list(\d)(\/tracks)?$/.exec(p))) {
    if (m === 'POST') return J(null, 204);
    const tracks = x[1] === '3' ? [] : songsOf(120, true);
    if (x[2]) return tracks.length ? J(paged(tracks, q, 100)) : J({ errors: [{ status: '404' }] }, 404);
    return J({ data: [{ ...list(+x[1]), relationships: { tracks: { data: tracks.slice(0, 100), ...(tracks.length > 100 ? { next: `/v1/me/library/playlists/p.list${x[1]}/tracks?offset=100` } : {}) } } }] });
  }
  if (!p.startsWith('/catalog/au/')) return J({ errors: [{ status: '404', title: 'No such place' }] }, 404);
  const c = p.replace('/catalog/au', '');
  if (c === '/search') { const none = q.get('term') === 'zzz', t = q.get('types').split(','), all = { songs: songsOf(40), artists: [artist(0)], albums: [album(0), album(1)], playlists: [{ id: 'pl.abc', type: 'playlists', attributes: { name: 'Late night', curatorName: 'Apple Music', artwork: art(4) } }] }; return J({ results: none ? {} : Object.fromEntries(t.map((k) => [k, paged(all[k], q, 20)])) }); }
  if (c === '/songs') return J({ data: idsOf(q).filter((id) => id !== gone).map((id) => song(+id - 1000)) });
  if (c === '/albums') return J({ data: idsOf(q).map((id) => ({ ...album(+id - 5000), relationships: { tracks: { data: songsOf(6) } } })) });
  if ((x = /^\/albums\/(\d+)(\/tracks)?$/.exec(c))) return J(x[2] ? { data: songsOf(6) } : { data: [album(+x[1] - 5000)] });
  if ((x = /^\/artists\/(\d+)(\/albums|\/view\/top-songs)?$/.exec(c))) return J({ data: !x[2] ? [artist(+x[1] - 7000)] : x[2] === '/albums' ? [album(0), album(1)] : [song(2), song(6)] });
  return J({ errors: [{ status: '404' }] }, 404);
}
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), [, host, ...more] = u.pathname.split('/');
  const bits = []; for await (const c of rq) bits.push(c);
  const a = await apple(host, '/' + more.join('/'), u.searchParams, rq.method, rq.headers, Buffer.concat(bits)).catch((e) => ({ status: 500, type: 'text/plain', body: String(e.stack) }));
  if (a.status === 500) console.log('stand-in:', a.body);
  rs.writeHead(a.status, { 'Content-Type': a.type, ...a.headers }); rs.end(a.body);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${srv.address().port}`;

const browser = await launch();
{
  const pg = await browser.newPage();
  for (const h of HUES) PNG[h] = Buffer.from((await pg.evaluate((hue) => { const c = document.createElement('canvas'); c.width = c.height = 300; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 300, 300); g.addColorStop(0, `hsl(${hue} 65% 55%)`); g.addColorStop(1, `hsl(${(hue + 60) % 360} 60% 22%)`); x.fillStyle = g; x.fillRect(0, 0, 300, 300); x.fillStyle = `hsl(${hue} 80% 82% / .8)`; x.beginPath(); x.arc(200, 110, 52, 0, 7); x.fill(); return c.toDataURL('image/jpeg').split(',')[1]; }, h)), 'base64');
  await pg.close();
}
// The browser's lock on protected audio, played: it asks for a licence and
// takes whatever comes back.
const fakeLock = () => {
  navigator.requestMediaKeySystemAccess = async (name) => {
    if (!/widevine/.test(name) || window.__noLock) throw new DOMException('no', 'NotSupportedError');
    return { keySystem: name, getConfiguration: () => ({}), createMediaKeys: async () => ({ setServerCertificate: async () => true, createSession() {
      const s = new EventTarget();
      return Object.assign(s, { sessionId: String(Math.random()), keyStatuses: new Map(), expiration: NaN, closed: new Promise(() => {}), async generateRequest() { setTimeout(() => s.dispatchEvent(Object.assign(new Event('message'), { messageType: 'license-request', message: new Uint8Array([9, 9]).buffer })), 5); }, async update(d) { (window.__licences = window.__licences || []).push([...new Uint8Array(d)].join()); }, async close() {}, async remove() {}, async load() { return false; } });
    } }) };
  };
  HTMLMediaElement.prototype.setMediaKeys = async function () {};
  const n = window.open; window.__opened = []; window.open = function (...a) { window.__opened.push(String(a[0])); return n.apply(window, a); };
};

const TOKEN = 'test-admin-token-0123456789abcdef';
const HOSTS = ['js-cdn.music.apple.com', 'api.music.apple.com', 'play.itunes.apple.com', 'play-edge.itunes.apple.com', 'buy.itunes.apple.com', 'aod-ssl.itunes.apple.com', 'universal-activity-service.itunes.apple.com', 'xp.apple.com', 's.mzstatic.com'];
const extraEnv = { ADMIN_TOKEN: TOKEN, APPLE_MUSIC_TEAM_ID: 'TEAM123456', APPLE_MUSIC_KEY_ID: 'KEY1234567', APPLE_MUSIC_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }), APPLE_API: base + '/api.music.apple.com/v1', APPLE_IMG_TEST: new URL(base).host,
  APPLE_RELAY_TEST: HOSTS.map((h) => `${h}=${base}/${h}`).join(',') };
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
extraEnv.CONSOLE_SCRIPT_URL = `http://127.0.0.1:${scriptHost.port}/script.js`;
const env = await startEnv({ appGate: true, extraEnv });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'inherit' });

const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const last = (m, at) => calls.filter((c) => c.m === m && c.at === at).at(-1);
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
const admin = (p, body) => fetch(env.workerUrl + p, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const NAME = 'appl' + Date.now().toString(36).slice(-4);
async function signIn(page, user, create) {
  await page.fill(sr('#gpa-login-user'), user);
  await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(1200);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const inNav = (page) => R(page, (r) => getComputedStyle(r.querySelector('.gpa-dropdown-item[data-tab="applemusic"]')).display !== 'none');
const openTab = (page) => R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="applemusic"]').click());
const titled = (page, t, ms) => waitFor(page, (r, x) => r.querySelector('#gam-title').textContent === x && r.querySelector('#gam-pp').getAttribute('aria-label') === 'Pause', t, ms);
// Is sound really coming out of the player's audio element?
const sounding = (frame) => until(() => frame().evaluate(async () => { const a = [...document.querySelectorAll('audio')].find((x) => !x.paused && x.readyState > 2); if (!a) return false; const t = a.currentTime; await new Promise((r) => setTimeout(r, 300)); return a.currentTime > t; }).catch(() => false), 8000);

// Ask AI, with a stand-in for OpenAI: "play …" → the model calls play_music with
// these arguments, then answers with exactly what the tool told it.
const askFor = async (page, words, tap) => {
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click());
  const n = await R(page, (r) => r.querySelectorAll('#gpa-chat .gpa-msg.ai').length);
  await page.click(sr('#gpa-ask-input'));
  await page.keyboard.type(words);
  await page.waitForTimeout(200);
  if (tap) await page.tap(sr('#gpa-ask-btn')); else await page.keyboard.press('Enter');
  await waitFor(page, (r, k) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')]; return m.length > k && !m.at(-1).hidden && !r.querySelector('#gpa-chat .gpx-think.is-live') && !!m.at(-1).textContent.trim(); }, n, 25000);
  await page.waitForTimeout(250);
  return R(page, (r) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1), c = m.querySelector('.gpx-song'); return { text: m.innerText, card: c && c.innerText.replace(/\n+/g, ' | '), state: c && c.dataset.state, links: [...m.querySelectorAll('.gpx-song a')].map((a) => a.href) }; });
};
const ONLY = (a, line) => a.text.split('\n')[0] === line && !/RESULT/.test(a.text);   // the whole answer; under it the card and the model's name
let playArgs = {};
const musicAI = (context) => fakeAI(context, env.workerUrl, (body) => { const got = toolResults(body); return got.length ? { say: 'RESULT ' + got.at(-1) } : { calls: Array.isArray(playArgs) ? playArgs : [['play_music', playArgs]] }; });

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 });
  ctx.setDefaultTimeout(8000);
  await ctx.addInitScript(fakeLock);
  const errors = [], went = [];   // went: every connection the file made
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(String(e)));
  if (process.env.DEBUG) pg.on('console', (m) => console.log('[file]', m.text().slice(0, 300)));
  ctx.on('request', (q) => went.push(q.url()));
  pg.on('websocket', (w) => went.push(w.url()));
  await pg.goto(pathToFileURL(file).href);
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await pg.evaluate((u) => { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); }, env.workerUrl);

  // ---- 1: who gets it ----
  await signIn(pg, NAME, true);
  check('Someone who isn’t an admin has no Apple Music tab', !(await inNav(pg)));
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });
  await pg.reload();
  await waitFor(pg, (r) => r.querySelector('#gpa-login').style.display !== 'none', null, 25000);
  await signIn(pg, NAME);
  check('An admin has it in the downloaded file’s sidebar', await inNav(pg) && pg.url().startsWith('file://'));

  // ---- 2: the file sends them to their phone, never to Apple ----
  await openTab(pg);
  check('The file says to connect on the phone', await waitFor(pg, (r) => /Connect Apple Music on your phone/.test(r.querySelector('#gam-gate').innerText)));
  const gate = await R(pg, (r) => ({ links: r.querySelectorAll('#gam a').length, buttons: r.querySelectorAll('#gam-gate button').length, text: r.querySelector('#gam-gate').innerText }));
  check('…with the web app’s address, whose account, and no links', gate.links === 0 && gate.buttons === 0 && gate.text.includes('/console/') && gate.text.includes(NAME), JSON.stringify(gate));
  await pg.screenshot({ path: path.join(OUT, '01-file-waiting.png') });

  // The phone talks to Apple itself, as any website using Apple Music does.
  const phone = await browser.newContext({ ...(devices['iPhone 15'] || devices['iPhone 14']) });
  phone.setDefaultTimeout(8000);
  await phone.addInitScript(fakeLock);
  await phone.addInitScript((u) => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, env.workerUrl);
  let signInAsked = '';
  await phone.route(/^https:\/\/(?:[\w.-]+\.)?(?:apple|mzstatic)\.com\//, async (route) => {
    const rq = route.request(), u = new URL(rq.url());
    if (u.host === 'authorize.music.apple.com') { signInAsked = u.href; return route.fulfill({ contentType: 'text/html', body: `<h1>Fake Apple</h1><button id="agree" onclick="opener.postMessage({jsonrpc:'2.0',id:1,method:'authorize',params:['${USER}','0','cid']},'*');setTimeout(close,300)">Agree</button>` }); }
    const cors = { 'Access-Control-Allow-Origin': rq.headers().origin || '*', 'Access-Control-Allow-Headers': 'authorization,music-user-token,media-user-token,x-apple-music-user-token,x-apple-renewal,content-type,range', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Expose-Headers': 'Content-Range' };
    if (rq.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    const a = await apple(u.host, u.pathname, u.searchParams, rq.method(), { ...rq.headers(), 'x-test-direct': '1' }, rq.postDataBuffer() || Buffer.alloc(0));
    return route.fulfill({ status: a.status, contentType: a.type, headers: { 'content-type': a.type, ...cors, ...a.headers }, body: a.body });
  });
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push('phone: ' + e));
  const refused = []; ph.on('console', (m) => { if (/Content Security Policy/.test(m.text()) && !m.text().includes(base)) refused.push(m.text().slice(0, 300)); if (process.env.DEBUG) console.log('[phone]', m.text().slice(0, 300)); });
  await ph.goto(env.workerUrl + '/console/');
  await ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await signIn(ph, NAME);
  check('The web app has the Apple Music tab too', await until(() => inNav(ph)));
  await openTab(ph);
  await waitFor(ph, (r) => /Connect your Apple Music/.test(r.querySelector('#gam-gate').innerText));
  await ph.screenshot({ path: path.join(OUT, '02-phone-connect.png') });
  await ph.click(sr('#gam-gate button'));
  await ph.waitForSelector('#go:not([disabled])', { timeout: 15000 });
  check('On the phone, a page names the account being connected', (await ph.innerText('main')).includes(NAME));
  await ph.screenshot({ path: path.join(OUT, '02b-phone-account.png') });
  const popup = ph.waitForEvent('popup');
  await ph.click('#go');
  const win = await popup;
  await win.waitForSelector('#agree');
  check('Apple’s window isn’t told the connect link', signInAsked && !/t=|start%3F/.test(decodeURIComponent(new URL(signInAsked).searchParams.get('referrer') || '')), new URL(signInAsked).searchParams.get('referrer'));
  await win.click('#agree');
  await ph.waitForFunction(() => /is connected/.test(document.querySelector('h1')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
  const left = await ph.evaluate(() => Object.keys(localStorage).filter((k) => /^music\./.test(k)));
  check('The sign-in isn’t left behind in the phone’s browser', left.length === 0, left.join());
  const home = (r) => !r.querySelector('#gam-app').hidden && /In heavy rotation/.test(r.querySelector('#gam-main').innerText);
  check('Afterwards the phone is back in the web app with the player open', await ph.waitForURL('**/console/**', { timeout: 10000 }).then(() => ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 })).then(() => waitFor(ph, home, null, 15000), () => false), ph.url());
  check('The file notices and opens the player by itself', await waitFor(pg, home, null, 15000));

  // ---- 3: the web app plays ----
  const phPlayer = () => ph.frames().find((f) => /\/apple\/player$/.test(f.url()));
  await ph.waitForTimeout(800);
  await ph.screenshot({ path: path.join(OUT, '03-phone-home.png') });
  await ph.click(sr('#gam-main .gsp-card >> nth=1'));
  const phOn = await titled(ph, 'Second Shift', 12000);
  check('The web app plays a song', phOn && await sounding(phPlayer), await R(ph, (r) => [r.querySelector('#gam-title').textContent, r.querySelector('#gam-status').textContent].join(' / ')));
  await ph.screenshot({ path: path.join(OUT, '03b-phone-playing.png') });
  check('Nothing the web app’s player needs is refused by its own rules', refused.length === 0, refused.slice(0, 3).join(' | '));
  await musicAI(phone);
  playArgs = { title: 'paper boat', artist: 'the lantern', kind: 'song' };
  const phSaid = await askFor(ph, 'play paper boat', true);
  check('Ask AI on the iPhone plays on Apple Music, with a link to Apple’s app', phSaid.state === 'playing' && ONLY(phSaid, 'Now playing Paper Boats by The Lanterns on Apple Music') && phSaid.links[0] === 'https://music.apple.com/au/song/1001' && await sounding(phPlayer), JSON.stringify(phSaid));
  check('The iPhone treats it as a music player’s sound', await phPlayer().evaluate(() => typeof window.saintsWake === 'function' && typeof window.saintsStart === 'function'));
  await ph.screenshot({ path: path.join(OUT, '03c-phone-ask.png') });
  await phone.close();
  calls.length = 0;

  // ---- 4: the file's player, carried by the Worker ----
  const player = () => pg.frames().find((f) => /\/apple\/r\/[^/]+\/player$/.test(f.url()));
  await pg.waitForTimeout(600);
  await pg.screenshot({ path: path.join(OUT, '04-home.png') });
  check('Playlist names are shown as text, never run', await pg.evaluate(() => !window.__xss) && await R(pg, (r) => /<img/.test(r.querySelector('#gam-pls').innerText)));
  await pg.click(sr('.gsp-nav[data-sp="search"] >> visible=true'));
  await pg.keyboard.type('street');
  check('Search shows songs, artists, albums and playlists', await waitFor(pg, (r) => { const t = r.querySelector('#gam-main').innerText; return /Songs/.test(t) && /Artists/.test(t) && /Albums/.test(t) && /Playlists/.test(t); }));
  await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(OUT, '05-search.png') });
  await pg.click(sr('#gam .gsp-more'));
  check('“Show more” adds the next 20 songs', await waitFor(pg, (r) => r.querySelectorAll('#gam .gsp-list .gsp-row').length === 40));
  gone = '1003';
  await pg.click(sr('#gam .gsp-list .gsp-play >> nth=1'));
  const on = await titled(pg, 'Paper Boats', 15000);
  check('Pressing a song plays it in the file', on && await sounding(player), await R(pg, (r) => [r.querySelector('#gam-title').textContent, r.querySelector('#gam-status').textContent].join(' / ')));
  check('The licence came through the Worker', await until(() => player().evaluate(() => (window.__licences || []).includes('1,2,3'))));
  check('The playing row is marked and the heart shows it’s a favorite', await waitFor(pg, (r) => r.querySelector('#gam .gsp-row.now')?.dataset.id === '1001' && r.querySelector('#gam-like').getAttribute('aria-pressed') === 'true'));
  await pg.waitForTimeout(400);
  await pg.screenshot({ path: path.join(OUT, '06-playing.png') });
  // The same bar as Spotify's (tests/browser/spotify-player.mjs has the rest).
  const mini = () => ctx.pages().find((p) => p !== pg && !p.isClosed() && p.url() === 'about:blank');
  for (let i = 0; i < 40 && !mini(); i++) await pg.waitForTimeout(100);
  check('The mini player opened with the song', !!mini() && await mini().evaluate(() => document.querySelector('.top b').textContent) === await R(pg, (r) => r.querySelector('#gam-title').textContent));
  if (mini()) await mini().close();
  const art = () => R(pg, (r) => { const b = r.querySelector('#gam-art').getBoundingClientRect(); return [b.x, b.width].map(Math.round).join(); }), artWas = await art();
  await pg.click(sr('#gam-art')); await pg.waitForTimeout(900);
  check('Pressing the cover puts the song big in the middle', await R(pg, (r) => r.querySelector('#gam').classList.contains('is-big') && r.querySelector('#gam-art').getBoundingClientRect().width >= 200));
  await pg.screenshot({ path: path.join(OUT, '06c-big.png') });
  await pg.click(sr('#gam-art')); await pg.waitForTimeout(900);
  check('…and pressing it again puts it back', await art() === artWas, artWas + ' → ' + await art());
  await pg.click(sr('#gam-like'));
  check('The heart removes it from favorites', await until(() => !loved.has('songs/1001')));
  await pg.waitForTimeout(1300);
  check('The time moves, and the length is right', await R(pg, (r) => r.querySelector('#gam-cur').textContent !== '0:00' && r.querySelector('#gam-dur').textContent === '0:30'), await R(pg, (r) => r.querySelector('#gam-cur').textContent + ' of ' + r.querySelector('#gam-dur').textContent));
  await pg.click(sr('#gam-next'));
  check('Next', await titled(pg, 'Second Shift') && await sounding(player));
  await pg.click(sr('#gam-next'));
  check('A song Apple no longer has is left out, not the whole list', await titled(pg, 'Porch Light'));
  await pg.click(sr('#gam-prev'));
  check('Previous', await titled(pg, 'Second Shift'));
  await pg.click(sr('#gam-pp'));
  check('Pause', await waitFor(pg, (r) => r.querySelector('#gam-pp').getAttribute('aria-label') === 'Play') && await player().evaluate(() => [...document.querySelectorAll('audio')].every((a) => a.paused)));
  await pg.click(sr('#gam-pp'));
  check('…and play again', await titled(pg, 'Second Shift') && await sounding(player));
  await R(pg, (r) => { for (const [id, v] of [['#gam-seek', 800], ['#gam-vol', 25]]) { const e = r.querySelector(id); e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); } });
  check('Seek and volume reach the player', await until(() => player().evaluate(() => { const m = MusicKit.getInstance(); return m.currentPlaybackTime >= 23 && m.volume === 0.25; })), await player().evaluate(() => { const m = MusicKit.getInstance(); return m.currentPlaybackTime + ' ' + m.volume; }));
  check('The next song starts by itself', await titled(pg, 'Porch Light', 15000) && await sounding(player));
  await pg.click(sr('#gam-shuffle'));
  check('Shuffle keeps the playing song and mixes the rest', await waitFor(pg, (r) => r.querySelector('#gam-shuffle').getAttribute('aria-pressed') === 'true') && await until(() => player().evaluate(() => { const m = MusicKit.getInstance(); return m.shuffleMode === 1 && m.nowPlayingItem.id === '1004'; })));
  await pg.click(sr('#gam .gsp-list .gsp-play >> nth=5'));
  check('With shuffle on, the song you press is still the one that plays', await titled(pg, 'Northbound') && await until(() => player().evaluate(() => { const m = MusicKit.getInstance(); return m.shuffleMode === 1 && m.queue.items.length === 39 && m.nowPlayingItem.id === '1005' && String(m.queue.items.map((i) => +i.id)) !== String(m.queue.items.map((i) => +i.id).sort((a, b) => a - b)); })));
  await pg.click(sr('#gam-shuffle')); await pg.click(sr('#gam-repeat'));
  check('Repeat', await waitFor(pg, (r) => /Repeat: all/.test(r.querySelector('#gam-repeat').title)) && await until(() => player().evaluate(() => MusicKit.getInstance().repeatMode === 2)));

  // ---- 5: the queue ----
  await pg.click(sr('#gam .gsp-row .gsp-ib >> nth=0'));
  await pg.click(sr('#gam-pop >> text=Play next'));
  await pg.waitForTimeout(900);
  await pg.click(sr('.gsp-nav[data-sp="queue"] >> visible=true'));
  check('“Play next” puts it right after this one', await waitFor(pg, (r) => /Next up/.test(r.querySelector('#gam-main').innerText) && [...r.querySelectorAll('#gam-main .gsp-row')].slice(0, 2).map((x) => x.dataset.id).join() === '1005,1000'), await R(pg, (r) => [...r.querySelectorAll('#gam-main .gsp-row')].slice(0, 4).map((x) => x.dataset.id).join()));
  await pg.waitForTimeout(400);
  await pg.screenshot({ path: path.join(OUT, '07-queue.png') });
  await pg.click(sr('#gam-main .gsp-list >> nth=1 >> .gsp-play >> nth=2'));
  check('Pressing one in the queue jumps to it', await titled(pg, 'Long Weekend'), await R(pg, (r) => r.querySelector('#gam-title').textContent));

  // ---- 6: library, playlist, album, artist ----
  await pg.fill(sr('#gam-vol'), '30').catch(() => {});
  await pg.click(sr('.gsp-nav[data-sp="search"] >> visible=true'));
  await pg.fill(sr('#gam .gsp-search input'), 'zzz');
  check('Nothing found says so', await waitFor(pg, (r) => /Nothing on Apple Music matches “zzz”/.test(r.querySelector('#gam-main').innerText)));
  await pg.click(sr('#gam .gsp-pl >> nth=0'));
  await waitFor(pg, (r) => r.querySelectorAll('#gam .gsp-row').length === 100);
  await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(OUT, '08-playlist.png') });
  await pg.click(sr('#gam .gsp-list .gsp-play >> nth=4'));
  check('A song in your own playlist plays', await titled(pg, 'Porch Light') && await sounding(player) && await waitFor(pg, (r) => r.querySelector('#gam .gsp-row.now')?.dataset.id === 'i.song4'));
  await pg.click(sr('#gam .gsp-acts .primary'));
  check('Play on a playlist plays all of it, not only the first 100', await titled(pg, 'Night Buses') && await until(() => player().evaluate(() => MusicKit.getInstance().queue.items.length === 120)), await player().evaluate(() => MusicKit.getInstance().queue.items.length) + ' songs');
  await pg.click(sr('#gam .gsp-row .gsp-ib >> nth=2'));
  await pg.screenshot({ path: path.join(OUT, '09-song-menu.png') });
  check('No links to Apple anywhere in the file’s tab', await R(pg, (r) => r.querySelectorAll('#gam a').length === 0));
  await pg.click(sr('#gam-pop >> text=Add to a playlist…'));
  const offered = await R(pg, (r) => [...r.querySelectorAll('#gam-pop button')].map((b) => b.textContent));
  await pg.click(sr('#gam-pop button >> nth=1'));
  check('Add to a playlist (only ones you can change are offered)', offered.length === 3 && await until(() => /"i\.song2"/.test(last('POST', '/v1/me/library/playlists/p.list1/tracks')?.body || '')), offered.join(' | '));
  await pg.click(sr('#gam .gsp-pl >> nth=3'));
  check('An empty playlist says so', await waitFor(pg, (r) => /This playlist is empty/.test(r.querySelector('#gam-main').innerText)));
  await pg.click(sr('.gsp-nav[data-sp="search"] >> visible=true'));
  await pg.fill(sr('#gam .gsp-search input'), 'street');
  await waitFor(pg, (r) => r.querySelectorAll('#gam .gsp-row').length === 20);
  await pg.click(sr('#gam .gsp-row .gsp-ib >> nth=2'));
  await pg.click(sr('#gam-pop >> text=Go to artist'));
  check('Artist: top songs and albums', await waitFor(pg, (r) => /Quiet Kid/.test(r.querySelector('#gam .gsp-head')?.innerText || '') && /Top songs/.test(r.querySelector('#gam-main').innerText) && /Albums and singles/.test(r.querySelector('#gam-main').innerText)));
  await pg.click(sr('#gam .gsp-card >> nth=0'));
  check('Album opens from the artist', await waitFor(pg, (r) => /Midnight Drive/.test(r.querySelector('#gam .gsp-head')?.innerText || '') && r.querySelectorAll('#gam .gsp-row').length === 6));
  await pg.click(sr('#gam .gsp-acts .primary'));
  check('Play on an album', await titled(pg, 'Night Buses') && await until(() => player().evaluate(() => MusicKit.getInstance().queue.items.length === 6)));
  await pg.click(sr('#gam .gsp-back'));
  check('Back returns to the artist', await waitFor(pg, (r) => /Quiet Kid/.test(r.querySelector('#gam .gsp-head')?.innerText || '')));
  for (const [v, re] of [['songs', 'Songs'], ['library', 'Albums'], ['home', 'Made for you']]) {
    await pg.click(sr(`#gam .gsp-nav[data-sp="${v}"]`));
    check(v + ' opens', await waitFor(pg, (r, t) => r.querySelector('#gam-main').innerText.includes(t) && !/didn’t|Loading/.test(r.querySelector('#gam-main').innerText), re));
  }
  await pg.click(sr('#gam .gsp-nav[data-sp="songs"]'));
  await waitFor(pg, (r) => r.querySelectorAll('#gam .gsp-row').length === 100);
  await pg.click(sr('#gam .gsp-more'));
  await waitFor(pg, (r) => r.querySelectorAll('#gam .gsp-row').length === 130);
  await pg.click(sr('#gam .gsp-list .gsp-play >> nth=120'));
  check('A song far down your library plays, with its neighbours around it', await titled(pg, 'Night Buses 16') && await sounding(player), await R(pg, (r) => [r.querySelector('#gam-title').textContent, r.querySelector('#gam-status').textContent].join(' / ')));
  await pg.click(sr('#gam .gsp-row .gsp-ib >> nth=2'));
  await pg.click(sr('#gam-pop >> text=Add to queue'));
  check('“Add to queue” puts it at the end', await until(() => player().evaluate(() => MusicKit.getInstance().queue.items.at(-1).id === 'i.song2')));
  await pg.click(sr('#gam .gsp-nav[data-sp="home"]'));
  await pg.waitForTimeout(600);

  // ---- 7: small window, other tabs ----
  await pg.setViewportSize({ width: 390, height: 780 });
  await pg.waitForTimeout(700);
  await pg.screenshot({ path: path.join(OUT, '10-phone-size.png') });
  const fit = await R(pg, (r) => { const g = r.querySelector('#gam'), m = r.querySelector('#gam-main'); return { over: Math.max(g.scrollWidth - g.clientWidth, m.scrollWidth - m.clientWidth), main: m.clientHeight, bar: Math.round(r.querySelector('#gam-bar').getBoundingClientRect().bottom), vh: innerHeight }; });
  check('Fits a phone-size window', fit.over <= 1 && fit.main > 250 && fit.bar <= fit.vh, JSON.stringify(fit));
  await pg.setViewportSize({ width: 1200, height: 820 });
  await R(pg, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click());
  check('The music keeps playing on other tabs', await sounding(player));

  // ---- 7b: Ask AI plays it, in the file, with the phone's web app closed ----
  await musicAI(ctx);
  playArgs = { title: 'second shift', kind: 'song' };
  let f = await askFor(pg, 'play second shift');
  check('Ask AI in the file plays a song, no matter that the phone’s app is closed', f.state === 'playing' && ONLY(f, 'Now playing Second Shift by Quiet Kid on Apple Music') && f.links.length === 0 && await titled(pg, 'Second Shift') && await sounding(player), JSON.stringify(f));
  playArgs = { title: 'Window Seat', kind: 'album' };
  f = await askFor(pg, 'play the album window seat');
  check('…and an album', f.state === 'playing' && ONLY(f, 'Now playing Window Seat by The Lanterns on Apple Music') && await sounding(player), JSON.stringify(f));
  await pg.screenshot({ path: path.join(OUT, '06b-ask.png') });
  playArgs = { title: 'Paper Boats', kind: 'song', service: 'spotify' };
  f = await askFor(pg, 'play paper boats on spotify');
  check('Asked for Spotify, which isn’t set up: Apple Music, and the answer names Apple Music', f.state === 'playing' && ONLY(f, 'Now playing Paper Boats by The Lanterns on Apple Music'), f.text);
  // The queue and the buttons, asked for in words, on Apple's real player.
  const asked = async (words, ...calls_) => { playArgs = calls_; const r = await askFor(pg, words); return r.text.split('\ngpt-')[0].trim(); };
  const upNext = () => player().evaluate(() => { const m = MusicKit.getInstance(); return m.queue.items.slice(m.nowPlayingItemIndex, m.nowPlayingItemIndex + 5).map((i) => i.attributes.name); });
  const Q = (title, more) => ['queue_music', { title, kind: 'song', ...more }];
  const was = await upNext();
  let line = await asked('queue porch light', Q('Porch Light'));
  let up = await upNext();
  check('“Add … to the queue” on Apple Music: after this song, one line', up[0] === was[0] && up[1] === 'Porch Light' && up[2] === was[1] && line === 'Added Porch Light by Nova to the queue on Apple Music' && await sounding(player), JSON.stringify([was, up, line]));
  line = await asked('queue static and northbound', Q('Static'), Q('Northbound'));
  up = await upNext();
  check('More of them line up behind it, in order', up.slice(1, 4).join() === 'Porch Light,Static,Northbound' && up[4] === was[1] && /^Added Static .*\s+Added Northbound .* on Apple Music$/.test(line), JSON.stringify([up, line]));
  line = await asked('play long weekend next', Q('Long Weekend', { next: true }));
  up = await upNext();
  check('“Play … next” goes in front of them', up[1] === 'Long Weekend' && up[2] === 'Porch Light' && line === 'Long Weekend by Harbor Line plays next on Apple Music', JSON.stringify([up, line]));
  line = await asked('skip', ['music_control', { action: 'next' }]);
  check('Skip goes to it, and names it', line === 'Now playing Long Weekend by Harbor Line on Apple Music', line);
  line = await asked('queue night buses', Q('Night Buses'));
  up = await upNext();
  check('The line-up is still in order after a skip', up.slice(1, 5).join() === 'Porch Light,Static,Northbound,Night Buses', JSON.stringify([up, line]));
  line = await asked('queue glasshouse', Q('Glasshouse'));
  check('A song Apple no longer has: it says nothing was added', /Nothing was added to the queue: Apple Music couldn’t add it/.test(line) && !/^Added/.test(line), line);
  line = await asked('shuffle on', ['music_control', { action: 'shuffle_on' }]);
  check('Shuffle on', line === 'Shuffle is on in Apple Music' && await player().evaluate(() => MusicKit.getInstance().shuffleMode === 1), line);
  line = await asked('shuffle off, repeat this one', ['music_control', { action: 'shuffle_off' }], ['music_control', { action: 'repeat_one' }]);
  check('Shuffle off and repeat this song', /^Shuffle is off in Apple Music\s+Repeating Long Weekend by Harbor Line on Apple Music$/.test(line) && await player().evaluate(() => { const m = MusicKit.getInstance(); return m.shuffleMode === 0 && m.repeatMode === 1; }), line);
  line = await asked('repeat off', ['music_control', { action: 'repeat_off' }]);
  check('Repeat off', line === 'Repeat is off in Apple Music' && await player().evaluate(() => MusicKit.getInstance().repeatMode === 0), line);
  line = await asked('pause', ['music_control', { action: 'pause' }]);
  check('Pause', line === 'Paused Long Weekend by Harbor Line on Apple Music' && !(await sounding(player)), line);
  line = await asked('resume', ['music_control', { action: 'resume' }]);
  check('Resume', line === 'Now playing Long Weekend by Harbor Line on Apple Music' && await sounding(player), line);
  await openTab(pg);

  // ---- 8: what the file knows and where it went ----
  const seen = await player().evaluate(() => { const m = MusicKit.getInstance(); return { user: m.musicUserToken, dev: m.developerToken, ls: (() => { try { return JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }); } catch (e) { return ''; } })(), opened: window.__opened, code: document.documentElement.outerHTML }; });
  check('The file’s player never holds a key', seen.user === 'kept-on-the-worker' && !signedRight(seen.dev) && !(seen.ls + seen.code).includes(USER));
  const fromPlayer = calls.filter((c) => c.host !== 'js-cdn.music.apple.com');
  check('Apple’s servers got the real ones, from the Worker', ['api.music.apple.com', 'play.itunes.apple.com'].every((h) => fromPlayer.some((c) => c.host === h && c.user === USER && c.dev)) && calls.every((c) => !/kept-on-the-worker/.test(c.user) && c.via === 'worker'), calls.length + ' requests');
  check('The servers the songs come from got no key and no cookie', calls.filter((c) => c.host === 'aod-ssl.itunes.apple.com').length > 5 && calls.every((c) => !c.cookie && !(c.any && c.host === 'aod-ssl.itunes.apple.com')));
  const out = await player().evaluate(() => Promise.all(['https://api.music.apple.com.evil.example/', 'https://tracker.example/x'].map((u) => fetch(u).then(() => 'got out', () => 'refused'))));
  check('Anything that isn’t Apple’s music servers is refused inside the player', out.every((x) => x === 'refused'), out.join());
  await player().evaluate(() => MusicKit.getInstance().unauthorize().catch(() => {}));
  check('The player can’t sign the person out at Apple', !calls.some((c) => /webPlayerLogout/i.test(c.at)));
  // A browser that can't play protected audio says so, and doesn't pass off
  // Apple's half-minute previews as the songs.
  await ctx.addInitScript(() => { window.__noLock = 1; });
  await pg.reload();
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await until(() => inNav(pg), 10000);   // still signed in
  await openTab(pg);
  await waitFor(pg, (r) => r.querySelectorAll('#gam-main .gsp-card').length > 3, null, 15000);
  await pg.click(sr('#gam-main .gsp-card >> nth=1'));
  check('Without protected audio it says so, instead of playing previews', await waitFor(pg, (r) => /can’t play Apple Music/.test(r.querySelector('#gam-status').textContent), null, 12000) && await player().evaluate(() => [...document.querySelectorAll('audio')].every((a) => a.paused)), await R(pg, (r) => r.querySelector('#gam-status').textContent));
  pg.once('dialog', (d) => d.accept());
  await pg.click(sr('#gam-off'));
  check('Disconnect forgets the sign-in and stops the player', await waitFor(pg, (r) => /Connect Apple Music on your phone/.test(r.querySelector('#gam-gate').innerText)) && await until(() => !player()));
  const direct = went.filter((u) => /^(?:https?|wss?):/.test(u) && /apple|mzstatic|itunes/.test(new URL(u).host)), carried = went.filter((u) => /\/apple\//.test(new URL(u).pathname));
  check('The file never contacted Apple itself: all of it went through the Worker', carried.length > 50 && direct.length === 0 && carried.every((u) => new URL(u).host === new URL(env.workerUrl).host), carried.length + ' requests through the Worker, ' + direct.length + ' direct' + direct.slice(0, 3).join(' '));
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: path.join(OUT, 'stopped-here.png') }).catch(() => {}); check('Ran to the end', false, String(e.stack || e).slice(0, 700)); }
finally { await browser.close(); await env.close(); scriptHost.close?.(); srv.close(); srv.closeAllConnections?.(); }
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
