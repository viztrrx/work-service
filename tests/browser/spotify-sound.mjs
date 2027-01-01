// Spotify's extras: lyrics that follow the song, the equalizer, mono, the sleep
// timer, and a player that gets itself going again when a song stops coming.
// The stand-in player plays real sound, so what the Worker's player page says
// about it (does it move? does it come through the filters?) is the real thing.
// In the downloaded file, in the web app on a computer, and on an (emulated)
// iPhone; each on its own Worker, at the same time.
// file-3 is the player's buttons, and the admin shell's music commands.
//   node tests/browser/spotify-sound.mjs [outDir] [file-1 | file-2 | file-3 | app-1 | app-2 | app-3 | phone]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'spotify-sound-out'), [PART, HALF] = (process.argv[3] || '').split('-');
fs.mkdirSync(OUT, { recursive: true });
if (!PART) {
  const runs = await Promise.all(['file-1', 'file-2', 'file-3', 'app-1', 'app-2', 'app-3', 'phone'].map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ p, code, text }));
  })));
  runs.forEach((r) => console.log(r.text.trim()));
  const n = runs.map((r) => /(\d+)\/(\d+) checks passed/.exec(r.text) || [0, 0, 1]);
  console.log(`${n.reduce((s, x) => s + Number(x[1]), 0)}/${n.reduce((s, x) => s + Number(x[2]), 0)} checks passed in all`);
  process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
}
const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${PART}: ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v || Date.now() > end) return v; await new Promise((r) => setTimeout(r, 50)); } };

// ---- Stand-in Spotify -----------------------------------------------------------
const NAMES = ['Streetlight Hum', 'Paper Boats', 'Second Shift', 'Glasshouse', 'Slow Signal', 'Northbound'], DUR = 60000;
const HUE = [258, 205, 160, 12, 48, 300];
const track = (i) => ({ id: 'tr' + i, uri: 'spotify:track:tr' + i, name: NAMES[i], duration_ms: DUR, artists: [{ id: 'ar1', name: 'The Lanterns' }], album: { id: 'al1', uri: 'spotify:album:al1', name: 'Window Seat', images: [{ url: base + '/image/' + i, width: 300, height: 300 }] } });
let base = '', songs = [];
const devs = new Map(), calls = [];
let st = null, phoneOn = false, deaf = 0, refuse = false;   // deaf: how many "play" commands bring no sound; refuse: songs that fail
const last = (m, p) => calls.filter((c) => c.m === m && c.p === p).at(-1), count = (m, p) => calls.filter((c) => c.m === m && c.p === p).length;
const at = () => (st.paused ? st.pos : st.pos + Date.now() - st.at);
const tell = async (still) => { const d = st && devs.get(st.dev); if (d && d.frame) await d.frame.evaluate(([s, q]) => window.__state(s, q), [{ paused: st.paused, position: Math.round(at()), duration: DUR, shuffle: false, repeat_mode: 0, playback_quality: 'VERY_HIGH', context: { uri: '' }, track_window: { current_track: st.cur } }, !!still]).catch(() => {}); };
const set = (o) => { st = { ...st, pos: st ? at() : 0, ...o, at: Date.now() }; };
const go = async () => { if (refuse) { await tell(); set({ paused: true }); await tell(); await devs.get(st.dev).frame.evaluate(() => window.__player.emit('playback_error', { message: 'x' })).catch(() => {}); return; } const still = deaf > 0; if (still) deaf--; await tell(still); };
const next = async () => { set({ i: st.i + 1, cur: st.list[(st.i + 1) % st.list.length], pos: 0, paused: false }); await go(); };
// A quiet tone, 20 s, made in the page.
const SDK = `(function(){
  function tone(){var n=160000,b=new DataView(new ArrayBuffer(44+n*2)),w=function(p,s){for(var i=0;i<s.length;i++)b.setUint8(p+i,s.charCodeAt(i));};
    w(0,'RIFF');b.setUint32(4,36+n*2,true);w(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,8000,true);b.setUint32(28,16000,true);b.setUint16(32,2,true);b.setUint16(34,16,true);w(36,'data');b.setUint32(40,n*2,true);
    for(var i=0;i<n;i++)b.setInt16(44+i*2,6000*Math.sin(2*Math.PI*440*i/8000),true);return URL.createObjectURL(new Blob([b.buffer],{type:'audio/wav'}));}
  function P(o){this.o=o;this.l={};this.v=o.volume;this.id='dev'+Math.random().toString(36).slice(2,9);window.__player=this;var s=this;
    window.__state=function(x,still){s.s=x;s.sound(x,still);s.emit('player_state_changed',x);};}
  P.prototype={addListener:function(n,f){this.l[n]=f;},emit:function(n,d){this.l[n]&&this.l[n](d);},
    sound:function(x,still){var e=this.el;if(!x||x.paused){if(e)e.pause();return;}if(!e){e=this.el=document.createElement('video');e.loop=true;e.src=tone();}
      e.volume=this.v;e.playbackRate=still?0:1;e.currentTime=(x.position/1000)%20;e.play().catch(function(){});},
    connect:function(){var s=this;this.o.getOAuthToken(function(){window.__sp('ready',s.id,s.o.name).then(function(){s.emit('ready',{device_id:s.id});});});return Promise.resolve(true);},
    nextTrack:function(){window.__sp('next',this.id);},previousTrack:function(){},togglePlay:function(){window.__sp('toggle',this.id);},pause:function(){window.__sp('pause',this.id);},resume:function(){return Promise.resolve();},
    seek:function(ms){window.__sp('seek',this.id,ms);},setVolume:function(v){this.v=v;(window.__vols=window.__vols||[]).push(v);if(this.el)this.el.volume=v;},activateElement:function(){},getCurrentState:function(){return Promise.resolve(this.s||null);}};
  window.Spotify={Player:P};window.onSpotifyWebPlaybackSDKReady();})();`;
const onSdk = async ({ frame }, what, id, v) => {
  if (what === 'ready') { devs.set(id, { name: v, type: 'Computer', frame }); return; }
  if (!st || st.dev !== id) return;
  if (what === 'next') await next();
  else if (what === 'toggle') { set({ paused: !st.paused }); await tell(); }
  else if (what === 'pause') { set({ paused: true }); await tell(); }
  else if (what === 'seek') { calls.push({ m: 'SDK', p: 'seek', v }); set({ pos: v }); await tell(); }
};
// Lyrics: one line every 3 seconds from 3 s on.
const LINES = ['Porch light on, the river’s high', 'We folded every page we had', 'Paper boats, paper boats', 'Going where the water goes', '', 'I wrote your name along the side', 'The current took it out of sight', 'Paper boats, paper boats', 'Going where the water goes', 'And I’m not asking for them back', 'Just wave them on around the bend', 'Paper boats, paper boats', 'Tell me where the river ends', '', 'Going where the water goes'];
const stamp = (ms) => `[${String(Math.floor(ms / 60000)).padStart(2, '0')}:${((ms % 60000) / 1000).toFixed(2).padStart(5, '0')}]`;
let lyricsDown = false; const lyricsAsked = [];
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), q = u.searchParams, bits = []; for await (const c of rq) bits.push(c); const body = Buffer.concat(bits).toString();
  const send = (o, status = 200, type = 'application/json') => { rs.writeHead(status, { 'Content-Type': type }); rs.end(o === null ? '' : typeof o === 'string' ? o : JSON.stringify(o)); };
  if (u.pathname === '/authorize') return send(`<a id="agree" href="${q.get('redirect_uri')}?code=good&state=${encodeURIComponent(q.get('state'))}">Agree</a>`, 200, 'text/html');
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
  if (u.pathname === '/sdk.js' || u.pathname === '/h/sdk/spotify-player.js') return send(SDK, 200, 'text/javascript');
  if (u.pathname.startsWith('/image/')) { rs.writeHead(200, { 'Content-Type': 'image/png' }); return rs.end(PNG[Number(u.pathname.slice(7))]); }
  if (u.pathname.startsWith('/lrc/')) {
    lyricsAsked.push(rq.url);
    if (lyricsDown) return send('busy', 503, 'text/plain');
    const name = q.get('track_name'), one = { trackName: name, artistName: 'The Lanterns', albumName: 'Window Seat', duration: DUR / 1000, instrumental: false, plainLyrics: null, syncedLyrics: null };
    if (name === NAMES[1]) one.syncedLyrics = LINES.map((l, i) => stamp(3000 + i * 3000) + ' ' + l).join('\n');
    else if (name === NAMES[0]) one.syncedLyrics = stamp(1000) + ' Hum, hum\n' + stamp(4000) + ' <img src=x onerror=window.__xss=1>';
    else if (name === NAMES[2]) one.plainLyrics = 'Clock in, clock out\nThe second shift is mine';
    else if (name === NAMES[3]) one.instrumental = true;
    else return /search/.test(u.pathname) ? send([]) : send({ code: 404 }, 404);
    return send(/search/.test(u.pathname) ? [one] : one);
  }
  const p = u.pathname.replace('/v1', ''), m = rq.method, b = body ? JSON.parse(body) : null;
  calls.push({ m, p, q: Object.fromEntries(q), b, t: Date.now() });
  const gone = () => send({ error: { status: 404, message: 'Device not found' } }, 404);
  if (p === '/me') return send({ id: 'me1', display_name: 'Ivan', product: 'premium' });
  if (p === '/me/player/devices') return send({ devices: [...[...devs].map(([id, d]) => ({ id, name: d.name, type: d.type })), ...(phoneOn ? [{ id: 'phone1', name: 'Ivan’s phone', type: 'Smartphone', is_active: true }] : [])] });
  if (p === '/me/player' && m === 'GET') return phoneOn ? send({ device: { id: 'phone1', name: 'Ivan’s phone', volume_percent: 15 }, is_playing: true, progress_ms: 9000, shuffle_state: false, repeat_state: 'off', item: track(2) }) : st && devs.has(st.dev) ? send({ device: { id: st.dev, name: devs.get(st.dev).name }, is_playing: !st.paused, progress_ms: at(), shuffle_state: false, repeat_state: 'off', item: st.cur }) : send(null, 204);
  if (p === '/me/player' && m === 'PUT') { const id = b.device_ids[0]; if (!devs.has(id)) return gone(); if (st) { set({ dev: id, paused: !b.play && st.paused }); await go(); } return send(null, 204); }
  if (p === '/me/player/queue') return send(st ? { currently_playing: st.cur, queue: st.list.slice(st.i + 1) } : { currently_playing: null, queue: [] });
  if (p === '/me/player/play') { const id = q.get('device_id'); if (!devs.has(id)) return gone(); if (b) { phoneOn = false; const list = b.uris ? b.uris.map((x) => songs[Number(x.slice(16))]) : songs /* its album */, i = b.offset ? list.findIndex((t) => t.uri === b.offset.uri) : 0; st = null; set({ dev: id, list, i, cur: list[i], pos: b.position_ms || 0, paused: false }); } else set({ paused: false }); send(null, 204); await go(); return; }
  if (/^\/me\/player\//.test(p) && m !== 'GET') { if (!st) return gone(); if (/next/.test(p)) await next(); if (/pause/.test(p)) { set({ paused: true }); await tell(); } return send(null, 204); }
  if (p === '/search') { const w = q.get('q').toLowerCase(), hit = songs.filter((t) => w.includes(t.name.toLowerCase())); return send({ tracks: { items: hit }, albums: { items: [] }, playlists: { items: [] }, artists: { items: [] } }); }
  if (p === '/me/top/tracks') return send({ items: songs, next: null });
  if (p === '/me/library/contains') return send([false]);
  return send({ items: [] });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${srv.address().port}`; songs = NAMES.map((_, i) => track(i));

const TOKEN = 'test-admin-token-0123456789abcdef', NAME = 'snd' + PART + (HALF || '') + Date.now().toString(36).slice(-3);
const code = () => { const s = pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl), t = s.replace('const SP_STILL = 10;', 'const SP_STILL = 3;'); if (t === s) throw new Error('SP_STILL has moved'); return t; };   // 6 s without sound instead of 20
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(code()); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_SDK: base + '/sdk.js', SPOTIFY_IMG_TEST: new URL(base).host, LYRICS_API: base + '/lrc', SPOTIFY_RELAY_TEST: 'sdk.scdn.co=' + base + '/h/sdk', CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const browser = await launch(), PNG = [];
{ const pg = await browser.newPage(); for (const h of HUE) PNG.push(Buffer.from((await pg.evaluate((hue) => { const c = document.createElement('canvas'); c.width = c.height = 300; const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 300, 300); g.addColorStop(0, `hsl(${hue} 65% 55%)`); g.addColorStop(1, `hsl(${hue + 50} 60% 25%)`); x.fillStyle = g; x.fillRect(0, 0, 300, 300); return c.toDataURL('image/png'); }, h)).split(',')[1], 'base64')); await pg.close(); }

const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const own = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };
const admin = (p, b) => fetch(env.workerUrl + p, { method: 'POST', headers: own, body: JSON.stringify(b) }).then((r) => r.json());
async function signIn(page, create) {
  await page.fill(sr('#gpa-login-user'), NAME); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const file = path.join(OUT, process.argv[3] + '.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const errors = [];
let page, home;
async function openPlace(opts) {
  // The account is made in the file (the app only lets admins in).
  const first = await browser.newContext(); page = await first.newPage();
  await page.goto(pathToFileURL(file).href); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await page.evaluate((u) => localStorage.setItem('gpa_admin_tele_endpoint', u), env.workerUrl);
  await signIn(page, true); await first.close();
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });
  const place = async (o, where) => {
    const ctx = await browser.newContext(o);
    ctx.setDefaultTimeout(8000);
    await ctx.exposeBinding('__sp', onSdk);
    await ctx.addInitScript((u) => { if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* a frame without storage */ } }, env.workerUrl);
    page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(where); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
    await signIn(page);
  };
  // Spotify is connected in the web app, and is then there everywhere.
  await place({}, env.workerUrl + '/console/');
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  await page.click(sr('#gsp-gate button')); await page.click('form button'); await page.click('#agree');
  await page.waitForURL('**/console/**', { timeout: 10000 });
  await waitFor(page, (r) => r.querySelectorAll('#gsp-main .gsp-row').length > 3, null, 15000).catch(() => {});
  await page.context().close(); devs.clear(); st = null;
  await place(opts, home);
  await again();
}
async function again(lost, arg) {
  await page.reload(); if (lost && await page.evaluate(lost, arg)) { console.log('  (the browser lost what was saved; put back)'); await page.reload(); } await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 2500))) await signIn(page);
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  if (!(await waitFor(page, (r) => r.querySelectorAll('#gsp-main .gsp-row').length > 3, null, 15000))) throw new Error('no songs: ' + await R(page, (r) => r.querySelector('#gsp').innerText));
}
const player = () => page.frames().find((f) => /\/spotify\/(?:r\/[^/]+\/)?player$/.test(f.url()));
const carried = () => /\/spotify\/r\//.test((player() || { url: () => '' }).url());
const song = (i) => page.click(sr(`#gsp-main .gsp-list .gsp-play >> nth=${i}`));
const playing = (name, ms) => waitFor(page, (r, n) => r.querySelector('#gsp-title').textContent === n && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Pause', name, ms);
const paused = (ms) => waitFor(page, (r) => r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Play', null, ms);
const says = () => R(page, (r) => r.querySelector('#gsp-status').textContent);
const sec = () => R(page, (r) => { const [m, s] = r.querySelector('#gsp-cur').textContent.split(':'); return m * 60 + Number(s); });
const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem('gpa_sp_eq') || 'null'));
const lit = () => R(page, (r) => { const b = r.querySelector('#gsp-ly .on'); return b ? b.textContent : ''; });
const shot = (name) => page.screenshot({ path: path.join(OUT, `${PART}-${name}.png`) });
const inPage = (fn, arg) => player().evaluate(fn, arg);
const pick = (sel, v) => R(page, (r, [s, x]) => { const e = r.querySelector(s); e.value = x; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, [sel, v]);

async function lyrics() {
  await song(1); await playing(NAMES[1]);
  await page.click(sr('#gsp-lyb'));
  check('The lyrics open in place of the page', await waitFor(page, (r) => r.querySelectorAll('#gsp-ly .gsp-lys button').length === 15 && !r.querySelector('#gsp-main').offsetParent) && await R(page, (r) => r.querySelector('#gsp-lyb').getAttribute('aria-expanded') === 'true'));
  check('…asked with the song’s name, artist, album and length', /track_name=Paper\+Boats&artist_name=The\+Lanterns&album_name=Window\+Seat&duration=60/.test(lyricsAsked[0].replace(/%20/g, '+')), lyricsAsked[0]);
  await page.evaluate(() => { window.__lit = []; const box = document.getElementById('gpa-root-host').shadowRoot.querySelector('#gsp-ly'); new MutationObserver(() => { const b = box.querySelector('.on'); if (b && __lit.at(-1)?.[0] !== b.textContent) __lit.push([b.textContent, Date.now()]); }).observe(box, { subtree: true, attributes: true, attributeFilter: ['class'] }); });
  // On a busy computer the sound itself starts late, and the lines follow the
  // sound: so not before their time, and not after they're heard.
  const t0 = st.at - st.pos;
  await inPage(() => { window.__heard = []; setInterval(() => { const e = window.__player.el; if (e) __heard.push([Date.now(), e.currentTime * 1000]); }, 25); });
  await until(async () => (await page.evaluate(() => __lit.length)) >= 3, 13000);
  const got = (await page.evaluate(() => __lit)).slice(0, 3), heard = await inPage(() => __heard);
  const off = got.map(([w, t]) => { const due = 3000 + LINES.indexOf(w) * 3000, h = heard.find((x) => x[0] >= t) || heard.at(-1); return [t - t0 - due, Math.round(h[1] - due)]; });
  check('Each line lights up when it’s sung (within a third of a second)', got.map((x) => x[0]).join() === LINES.slice(0, 3).join() && off.every(([clock, sound]) => clock > -350 && sound < 330), JSON.stringify([got.map((x) => x[0]), off]));
  await page.waitForTimeout(700);
  await shot('lyrics');
  const mid = () => R(page, (r) => { const b = r.querySelector('#gsp-ly .on').getBoundingClientRect(), x = r.querySelector('#gsp-ly .gsp-lyw').getBoundingClientRect(); return (b.top + b.height / 2 - x.top) / x.height; });
  await page.click(sr('#gsp-ly .gsp-lys button >> nth=9'));
  check('Pressing a line goes there in the song', await until(() => calls.at(-1) && last('SDK', 'seek')?.v === 30000) && await until(async () => await lit() === LINES[9]) && await sec() >= 29);
  await page.waitForTimeout(900);
  const m = await mid();
  check('…and it’s kept in view', m > 0.2 && m < 0.6, String(m));
  await R(page, (r) => { const b = r.querySelector('#gsp-ly .gsp-lyw'); b.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); b.scrollTop = 0; });
  const next = LINES[10]; await until(async () => await lit() === next, 5000);
  check('Someone who scrolls is left alone…', await R(page, (r) => r.querySelector('#gsp-ly .gsp-lyw').scrollTop) < 5);
  check('…and brought back after a few seconds', await until(async () => { const x = await mid(); return x > 0.2 && x < 0.6; }, 5500), String(await mid()));
  await page.click(sr('#gsp-next')); await playing(NAMES[2]);
  check('The next song has its own; without times they’re shown as text', await waitFor(page, (r) => /no times/.test(r.querySelector('#gsp-ly').innerText) && /The second shift is mine/.test(r.querySelector('#gsp-ly .gsp-lyt').textContent)));
  await page.click(sr('#gsp-next')); await playing(NAMES[3]);
  check('An instrumental says so', await waitFor(page, (r) => /instrumental/.test(r.querySelector('#gsp-ly').innerText)));
  await page.click(sr('#gsp-next')); await playing(NAMES[4]);
  check('None found says so', await waitFor(page, (r) => /No lyrics found/.test(r.querySelector('#gsp-ly').innerText)));
  await page.click(sr('.gsp-nav[data-sp="home"]'));
  check('Going to a page closes them', await waitFor(page, (r) => r.querySelector('#gsp-ly').hidden && r.querySelectorAll('#gsp-main .gsp-row').length > 3 && !!r.querySelector('#gsp-main').offsetParent));
  lyricsDown = true;
  await song(0); await playing(NAMES[0]); await page.click(sr('#gsp-lyb'));
  const tryAgain = await waitFor(page, (r) => !!r.querySelector('#gsp-ly .gsp-note button'), null, 25000);
  lyricsDown = false; if (tryAgain) await page.click(sr('#gsp-ly .gsp-note button'));
  check('When they can’t be fetched there’s a way to try again', tryAgain && await waitFor(page, (r) => r.querySelectorAll('#gsp-ly .gsp-lys button').length === 2, null, 15000));
  check('What’s in them is only ever text', await R(page, (r) => !r.querySelector('#gsp-ly img') && /<img/.test(r.querySelector('#gsp-ly').innerText)) && !(await page.evaluate(() => window.__xss)));
  await page.click(sr('#gsp-ly .gsp-lyh button'));
}
// As on a device where the player that comes through the Worker never worked.
async function plain() {
  const v = await until(() => page.evaluate(() => (JSON.parse(localStorage.getItem('gpa_sp_plain')) || {}).v), 12000);
  await page.evaluate((x) => { localStorage.setItem('gpa_sp_plain', JSON.stringify({ v: x, until: Date.now() + 86400e3 })); localStorage.removeItem('gpa_sp_eq'); }, v);
  st = null; await again();
}
async function sound() {
  await song(1); await playing(NAMES[1]);
  await page.click(sr('#gsp-sb'));
  check('The Sound panel shows what quality Spotify really plays in', await waitFor(page, (r) => /very high quality/.test(r.querySelector('#gsp-snd').innerText)));
  check('Everything is off to begin with', await R(page, (r) => [...r.querySelectorAll('#gsp-snd [role=switch]')].map((b) => b.getAttribute('aria-checked')).join() === 'false,false' && r.querySelector('#gsp-snd select').value === 'Flat') && !(await kept()));
  const before = await sec(), was = player();
  await R(page, (r) => { const s = r.querySelector('#gsp-snd select'); s.value = 'Bass booster'; s.dispatchEvent(new Event('change')); });
  check('A preset turns it on; the sound really goes through it', await until(async () => ((await kept()) || {}).sure === true, 15000) && await inPage(() => JSON.stringify(window.saintsHub.want.gains)) === '[6,4,1.5,0,0,0]', JSON.stringify(await kept()));
  if (PART === 'app') check('The web app changed to the player that has the equalizer, and the music went on where it was', carried() && player() !== was && await playing(NAMES[1]) && Math.abs(st.pos - before * 1000) < 9000 && st.cur.name === NAMES[1], JSON.stringify([before, st.pos]));
  else check('Without stopping the music', carried() && player() === was && !st.paused);
  await waitFor(page, (r) => !r.querySelector('#gsp-snd p[role=status]').textContent, null, 9000);
  await shot('sound');
  if (PART === 'app') {   // an Android phone
    await page.setViewportSize({ width: 390, height: 780 }); await page.waitForTimeout(700); await shot('sound-small');
    const small = await R(page, (r) => { const b = r.querySelector('#gsp-snd').getBoundingClientRect(), eq = [...r.querySelectorAll('#gsp-snd .gsp-eq label')].map((e) => e.getBoundingClientRect()); return { fits: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight, apart: eq.every((e, i) => !i || e.left >= eq[i - 1].right - 1) }; });
    check('It fits a phone’s screen too', small.fits && small.apart, JSON.stringify(small));
    await page.setViewportSize({ width: 1200, height: 820 }); await page.waitForTimeout(500);
  }
  await R(page, (r) => { const s = r.querySelectorAll('#gsp-snd .gsp-eq input')[5]; s.value = 4; s.dispatchEvent(new Event('input')); });
  check('Moving a slider makes it their own', await R(page, (r) => r.querySelector('#gsp-snd select').value === '' && r.querySelectorAll('#gsp-snd output')[5].textContent === '+4') && await until(async () => (await inPage(() => window.saintsHub.want.gains[5])) === 4));
  await page.click(sr('#gsp-snd [aria-label="Mono sound"]'));
  check('Mono', await until(() => inPage(() => window.saintsHub.want.mono === true)));
  await page.keyboard.press('Escape');
  check('Escape closes the panel, and its button is where the keyboard goes back to', await R(page, (r) => r.querySelector('#gsp-snd').hidden && r.activeElement.id === 'gsp-sb'));
  // (Under load, Chromium can lose what a page saved just before it's reloaded;
  // a key written by this test, without the app, was lost along with it.)
  const saved = await page.evaluate(() => localStorage.getItem('gpa_sp_eq')); await page.waitForTimeout(1500);
  st = null; await again((v) => { if (!localStorage.getItem('gpa_sp_eq')) { localStorage.setItem('gpa_sp_eq', v); return true; } return false; }, saved); await song(1); await playing(NAMES[1]);
  check('It’s all still there the next time', carried() && await until(() => inPage(() => { const w = window.saintsHub.want; return w && w.on && w.mono && w.gains.join() === '6,4,1.5,0,0,4'; })), JSON.stringify([await kept(), carried(), await inPage(() => window.saintsHub && window.saintsHub.want), page.frames().map((f) => f.url().slice(-40))]));
}
// Songs that stop coming, or can't be played.
async function stuck() {
  // Sound that was never seen to run says nothing about the music.
  await song(0); await playing(NAMES[0]); const quiet = player(), k0 = calls.length;
  await inPage(() => { window.__player.el.playbackRate = 0; }); await page.waitForTimeout(9000);
  check('A player whose sound can’t be followed is left alone', player() === quiet && !calls.slice(k0).some((c) => /play$/.test(c.p) && c.m === 'PUT') && await sec() > 7 && (await says()) === '', await says());
  await song(0); await page.waitForTimeout(6500);
  const first = player(), n0 = count('PUT', '/me/player/play');
  await inPage(() => { window.__player.el.playbackRate = 0; }); const stop = at() / 1000;
  await page.waitForTimeout(4600);
  const a = await sec(); await page.waitForTimeout(700);
  check('The sound waits for the network: the clock waits too, and doesn’t run ahead', Math.abs(a - stop) <= 3 && Math.abs(await sec() - a) <= 1, JSON.stringify([stop, a, await sec()]));
  check('It stays quiet that long: a new player goes on with the song, and the list', await until(() => player() && player() !== first && devs.get(st.dev)?.frame === player(), 12000) && await playing(NAMES[0]) && await until(async () => (await says()) === '') && st.list.length === 6 && count('PUT', '/me/player/play') === n0, await says());

  // No sound with the new player, nor when the song is started again: the next song.
  await page.waitForTimeout(16000);   // it went well for a while, so the count starts over
  deaf = 2; const frame = player(); set({ pos: 21000 }); await tell(); await page.waitForTimeout(500); await inPage(() => { window.__player.el.playbackRate = 0; });
  check('Another time it doesn’t help: the song is started again from there, with all of its list', await until(() => count('PUT', '/me/player/play') > n0, 40000) && player() !== frame && ((b) => b.uris.length === 6 && b.offset.uri === 'spotify:track:tr0' && b.position_ms > 20000 && b.position_ms < 45000)(last('PUT', '/me/player/play').b), JSON.stringify(last('PUT', '/me/player/play').b));
  check('If that doesn’t either, the next song', await playing(NAMES[1], 40000), await says());
}
async function refused() {
  await song(2); await playing(NAMES[2]); await page.waitForTimeout(1200);
  await page.evaluate(() => { const n = Date.now; Date.now = () => n() + 61000; });   // it was pressed long ago
  await inPage(() => {}); await tell();
  set({ paused: true }); await tell(); await inPage(() => window.__player.emit('playback_error', { message: 'x' }));
  check('Spotify gives up on a song in the middle of a list: it goes on by itself, in the same place', await until(() => st && !st.paused, 12000) && await playing(NAMES[2]) && at() < 20000 && st.list.length === 4, await says());
  // Spotify's own frame, which can't be looked at, does the same.
  if (PART === 'app') {
    await plain(); await song(2); await playing(NAMES[2]); await page.waitForTimeout(1200);
    await page.evaluate(() => { const n = Date.now; Date.now = () => n() + 61000; }); await tell();
    const f = player(), k = count('PUT', '/me/player/play');
    set({ paused: true }); await tell(); await inPage(() => window.__player.emit('playback_error', { message: 'x' }));
    check('…and so does Spotify’s own frame, without needing a new one', !carried() && await until(() => count('PUT', '/me/player/play') > k, 8000) && await playing(NAMES[2]) && player() === f && last('PUT', '/me/player/play').b.uris.length === 4, await says());
  }
  // Pausing isn't giving up.
  const n = count('PUT', '/me/player/play'); await page.click(sr('#gsp-pp')); await paused(); await page.waitForTimeout(3500);
  check('A pause stays a pause', st.paused && count('PUT', '/me/player/play') === n);
}
async function sleep() {
  if (await R(page, (r) => r.querySelector('#gsp-snd').hidden)) await page.click(sr('#gsp-sb'));
  await song(1); await playing(NAMES[1]);
  if (await R(page, (r) => r.querySelector('#gsp-snd').hidden)) await page.click(sr('#gsp-sb'));
  await pick('#gsp-snd [aria-label="Sleep timer"]', 'song');
  check('Sleep timer: after this song', await waitFor(page, (r) => /stops after this song/.test(r.querySelector('#gsp-snd').innerText)));
  await page.keyboard.press('Escape');
  await page.click(sr('#gsp-next')); await playing(NAMES[2]); await page.waitForTimeout(1500);
  check('Skipping a song doesn’t set it off', !st.paused);
  set({ pos: DUR - 3000 }); await tell();
  check('At the end of the song the music stops, before the next begins', await until(() => st.paused, 6000) && st.cur.name === NAMES[2] && at() > DUR - 1500, JSON.stringify([st.cur.name, at()]));
  if (await R(page, (r) => r.querySelector('#gsp-snd').hidden)) await page.click(sr('#gsp-sb'));
  check('…and the timer is off again', await R(page, (r) => r.querySelector('#gsp-snd [aria-label="Sleep timer"]').value === '0'));
  await song(1); await playing(NAMES[1]);
  if (await R(page, (r) => r.querySelector('#gsp-snd').hidden)) await page.click(sr('#gsp-sb'));
  await pick('#gsp-snd [aria-label="Sleep timer"]', '15');
  check('…or after some minutes', await waitFor(page, (r) => /stops in 15 min/.test(r.querySelector('#gsp-snd').innerText)));
  await inPage(() => { window.__vols = []; });
  await page.evaluate(() => { const n = Date.now; Date.now = () => n() + 15 * 60000 - 4500; });
  await tell();
  check('It gets quieter, then stops', await until(() => st.paused, 9000) && await inPage(() => { const v = window.__vols; return v.length > 6 && Math.min(...v) < 0.1; }), JSON.stringify(await inPage(() => window.__vols)));
  check('The next time it’s as loud as before', await until(() => inPage(() => window.__player.v === 0.6), 3000));
}
// The buttons: coloured by the theme, and the ring is the song.
async function buttons() {
  const ring = () => R(page, (r) => parseFloat(getComputedStyle(r.querySelector('#gsp-pp')).getPropertyValue('--p')) || 0), dress = () => R(page, (r) => getComputedStyle(r.querySelector('#gsp-pp .gpb-moon')).backgroundImage + getComputedStyle(r.querySelector('#gsp-pp .gpb-ring')).backgroundImage);
  await song(1); await playing(NAMES[1]);
  set({ pos: DUR / 2 }); await tell(); await page.waitForTimeout(1300);
  const half = await ring(); check('The ring round the play button is how far the song is', half > 0.48 && half < 0.6, String(half));
  await page.click(sr('#gsp-pp')); await paused(); await page.waitForTimeout(400); const still = await ring(); await page.waitForTimeout(1500);
  check('…and it waits while the music does', Math.abs(await ring() - still) < 0.002);
  const was = await dress();
  await shell.open(); await shell.cmd('theme aurora'); await shell.shut(); await page.waitForTimeout(500);
  check('Another theme, other colours', await dress() !== was && was.length > 20);
  await page.click(sr('#gsp-pp')); await playing(NAMES[1]);
  await page.click(sr('#gsp-next')); check('Next', await playing(NAMES[2]));
}
// The admin shell's music commands, with a song playing.
async function shell() {
  const { cmd } = shell; await shell.open();
  const a = await cmd('play paper boats'); check('Shell: play', /Paper Boats/.test(a) && await playing(NAMES[1]), a);
  const n = await cmd('now'); check('Shell: now', /▶ Paper Boats — The Lanterns/.test(n) && /0:\d\d ━*●─+ 1:00/.test(n), n);
  const p1 = await cmd('pause'); check('Shell: pause', /Paused Paper Boats/.test(p1) && st.paused, p1);
  const p2 = await cmd('resume'); check('Shell: resume', /Now playing/.test(p2) && !st.paused, p2);
  const s1 = await cmd('seek 0:30'); check('Shell: seek to a time', /0:30 of 1:00/.test(s1) && await until(() => Math.abs(at() - 30000) < 3000), s1);
  await page.waitForTimeout(1200); const s2 = await cmd('seek -15'); check('Shell: seek back', await until(() => at() > 14000 && at() < 21000), s2 + at());
  const v = await cmd('vol 30'); check('Shell: vol', /30%/.test(v) && await until(() => inPage(() => window.__player.v === 0.3)), v);
  check('Shell: a volume that isn’t one', /Like: vol 40/.test(await cmd('vol 300')));
  const sh = await cmd('shuffle on'); check('Shell: shuffle', /Shuffle is on/.test(sh) && last('PUT', '/me/player/shuffle')?.q.state === 'true', sh);
  const q = await cmd('queue ' + NAMES[3]); check('Shell: queue', /queue/.test(q) && calls.some((c) => c.m === 'POST' && c.p === '/me/player/queue'), q);
  const e = await cmd('eq bass booster'); check('Shell: eq', /Bass booster/.test(e) && await until(async () => ((await kept()) || {}).on === true) && await until(() => inPage(() => window.saintsHub.want.gains[0] === 6)), e);
  const e2 = await cmd('eq off'); check('Shell: eq off', /is off/.test(e2) && await until(async () => (await kept()).on === false), e2);
  const l = await cmd('lyrics on'); check('Shell: lyrics', /open in Spotify/.test(l) && await waitFor(page, (r) => r.querySelectorAll('#gsp-ly .gsp-lys button').length > 3), l);
  await page.waitForTimeout(500); await shot('shell');
  await cmd('lyrics off'); const z = await cmd('sleep song'); check('Shell: sleep', /after this song/.test(z), z); await cmd('sleep off');
  const k = await cmd('theme horizon && skip'); check('Shell: two in a row', /Now playing|Skipped/.test(k) && !(await playing(NAMES[1], 600)), k);
  const none = await cmd('play zzz nothing at all'); check('Shell: a song that isn’t there', !/Now playing/.test(none), none);
  await shell.shut();
}
shell.open = async () => { await R(page, (r) => { if (r.querySelector('#gsh').hidden) r.querySelector('#gpa-shell').click(); }); await waitFor(page, (r) => / · admin$/.test(r.querySelector('.gsh-who').textContent)); };
shell.shut = () => page.click(sr('.gsh-x'));
shell.cmd = async (line) => {
  await page.fill(sr('.gsh-i'), line); await page.press(sr('.gsh-i'), 'Enter'); await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true', null, 30000);
  return R(page, (r) => { const all = [...r.querySelectorAll('.gsh-out > *')]; return all.slice(all.findLastIndex((e) => e.matches('.cmd')) + 1).map((e) => e.innerText).join('\n'); });
};
async function volume() {
  await song(1); await playing(NAMES[1]);
  await pick('#gsp-vol', 80);
  check('The volume here', await until(() => inPage(() => window.__player.v === 0.8)));
  set({ paused: true }); await tell(); await paused();
  phoneOn = true;
  const shown = await waitFor(page, (r) => /Ivan’s phone/.test(r.querySelector('#gsp-artist').textContent) && r.querySelector('#gsp-vol').value === '15', null, 15000);
  await page.click(sr('#gsp-dev')); await page.click(sr('#gsp-pop >> text=This'));
  phoneOn = false; await tell(); await song(1); await playing(NAMES[1]);
  check('Music on the phone shows the phone’s volume; back here it’s this one’s own again', shown && await R(page, (r) => r.querySelector('#gsp-vol').value) === '80' && await inPage(() => window.__player.v === 0.8), JSON.stringify([shown, await R(page, (r) => r.querySelector('#gsp-vol').value), await inPage(() => window.__player.v)]));
}
async function ticket() {
  // The player's address: it's time for a new one (20 minutes before it ends)
  // in the middle of this song.
  await page.route('**/spotify/player-link**', async (route) => { const r = await route.fetch(), d = await r.json(); d.until = Date.now() + 21 * 60000 + 16000; await route.fulfill({ response: r, json: d }); }, { times: 1 });
  st = null; await again(); await song(1); await playing(NAMES[1]); await page.waitForTimeout(1500);
  const old = player(); set({ pos: 20000 }); await tell(); await page.waitForTimeout(18000);
  const during = player() === old;
  await page.click(sr('#gsp-pp'));
  check('A player whose address soon ends is replaced while nothing plays, not in the middle of a song', during && await until(() => player() && player() !== old, 9000));
  await until(() => devs.has(st.dev) && devs.get(st.dev).frame === player(), 9000);
  await page.waitForTimeout(800); await page.click(sr('#gsp-pp'));
  check('…and the music goes on from there', await playing(NAMES[1]) && at() >= 19000, String(at()));
}
async function noSound() {
  await R(page, (r) => { if (r.querySelector('#gsp-snd').hidden) r.querySelector('#gsp-sb').click(); });
  await plain();
  await page.context().addInitScript(() => { if (/\/spotify\/r\//.test(location.pathname)) AnalyserNode.prototype.getFloatTimeDomainData = function (a) { a.fill(0); }; });
  await song(1); await playing(NAMES[1]);
  check('Where only Spotify’s own frame works, that’s used while the equalizer is off', !carried());
  await page.click(sr('#gsp-sb')); await page.click(sr('#gsp-snd [aria-label="Equalizer"]'));
  await until(() => carried(), 9000);
  check('A browser that gives no sound with it: back to the one before, and it says so', await until(() => player() && !carried(), 25000) && await playing(NAMES[1]) && await waitFor(page, (r) => /doesn’t let an equalizer/.test(r.querySelector('#gsp-snd').innerText)) && (await kept()).no === true && (await kept()).on === false, JSON.stringify(await kept()));
}

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  if (PART === 'file') {
    home = pathToFileURL(file).href;
    await openPlace({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 });
    const went = []; page.context().on('request', (q) => went.push(q.url()));
    if (HALF === '1') { await lyrics(); await sleep(); } else if (HALF === '2') { await sound(); await ticket(); } else { await buttons(); await shell(); }
    check('The file asked neither Spotify nor the lyrics library itself, only the Worker', went.length > 10 && went.every((u) => !/spotify|scdn|lrclib/.test(new URL(u).host) && !u.startsWith(base)), went.filter((u) => u.startsWith(base) || /spotify|scdn|lrclib/.test(u)).slice(0, 3).join());
  } else if (PART === 'app') {
    home = env.workerUrl + '/console/';
    await openPlace({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 });
    if (HALF === '1') { await volume(); check('The web app starts with the player that comes through the Worker', carried()); await song(0); await playing(NAMES[0]); await plain(); await sound(); await noSound(); } else { await R(page, (r) => { r.querySelector('#gsp-sb').click(); r.querySelector('#gsp-snd [aria-label="Equalizer"]').click(); r.querySelector('#gsp-sb').click(); }); await until(() => carried()); await (HALF === '2' ? stuck() : refused()); }
  } else {
    home = env.workerUrl + '/console/';
    const { defaultBrowserType: _b, ...dev } = PHONES['iPhone 15'] || PHONES['iPhone 14'];
    await openPlace(dev);
    await lyrics();
    await song(1); await playing(NAMES[1]); await page.tap(sr('#gsp-sb'));
    check('An iPhone: no equalizer, and it says why and where there is one', await R(page, (r) => !r.querySelector('#gsp-snd .gsp-eq') && /Settings → Playback → Equalizer/.test(r.querySelector('#gsp-snd').innerText)));
    await page.waitForTimeout(400); await shot('sound');
    const fit = await R(page, (r) => { const w = r.querySelector('#gsp').getBoundingClientRect(); return [...r.querySelectorAll('#gsp-bar button, #gsp-snd, #gsp-snd *')].filter((e) => e.offsetParent).every((e) => { const b = e.getBoundingClientRect(); return b.left >= w.left - 1 && b.right <= w.right + 1 && b.bottom <= innerHeight + 1; }); });
    check('Everything fits on the screen', fit);
    await sleep();
  }
  check('No errors', !errors.length, errors.join(' | ').slice(0, 500));
} catch (e) { check('ran to the end', false, String(e && e.stack).slice(0, 900) + ' | status: ' + await says().catch(() => '?')); await shot('failed').catch(() => {}); }
finally { await browser.close(); srv.close(); await scriptHost.close(); await env.close(); }
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
