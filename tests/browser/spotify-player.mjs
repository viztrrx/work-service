// The Spotify player itself: the right time (on the page, and on the card the
// phone or computer shows), the song big and in the middle, the mini player,
// and the web app going back to Spotify's own frame where ours doesn't work.
// The stand-in player is built like the real one: a script that opens a second
// page, which holds the sound and fills in the card (navigator.mediaSession),
// with the time in milliseconds, as Spotify's does.
// What reaches the browser for the card is recorded in every frame.
//   node tests/browser/spotify-player.mjs [outDir] [file | app | phone | mute | never]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'spotify-player-out'), PART = process.argv[3] || '', HEADED = !!process.env.HEADED;
fs.mkdirSync(OUT, { recursive: true });
if (!PART) {
  const runs = await Promise.all(['file', 'app', 'phone', 'mute', 'never'].map((p) => new Promise((done) => {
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
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v || Date.now() > end) return v; await nap(50); } };

// ---- Stand-in Spotify -----------------------------------------------------------
const NAMES = ['Streetlight Hum', 'Paper Boats', 'Second Shift', 'Glasshouse', 'Slow Signal', 'Northbound', 'Kitchen Radio', 'Half Awake'], HUE = [258, 205, 160, 12, 48, 300, 95, 335];
const BY = ['The Lanterns', 'Nova', 'Quiet Kid', 'Harbor Line'], DUR = 193000;
let base = '', songs = [], st = null;
const track = (i) => ({ id: 'tr' + i, uri: 'spotify:track:tr' + i, name: NAMES[i], duration_ms: DUR, artists: [{ id: 'ar' + (i % 4), name: BY[i % 4] }], album: { id: 'al1', uri: 'spotify:album:al1', name: 'Window Seat', images: [[640, 'b'], [300, 'm'], [64, 's']].map(([w, k]) => ({ url: `${base}/image/${i}${k}`, width: w, height: w })) } });
const devs = new Map(), calls = [];
const at = () => (st.paused ? st.pos : st.pos + Date.now() - st.at);
const set = (o) => { st = { ...st, pos: st ? at() : 0, ...o, at: Date.now() }; };
const tell = async () => { const d = st && devs.get(st.dev); if (d) await d.frame.evaluate((s) => window.__state(s), { paused: st.paused, position: Math.round(at()), duration: DUR, shuffle: false, repeat_mode: 0, playback_quality: 'VERY_HIGH', context: { uri: '' }, track_window: { current_track: st.list[st.i] } }).catch(() => {}); };
const jump = async (n) => { const i = Math.max(0, Math.min(st.list.length - 1, st.i + n)); set({ i, pos: 0, paused: false }); await tell(); };
const SICK = { mute: 'mute', never: 'never' }[PART] || '';   // what's wrong with the player that comes through the Worker
// sick: 'never' gets ready, or says it plays while nothing moves ('mute').
const outer = (host, sick) => `(function(){var N=0;
  function P(o){var s=this;this.o=o;this.l={};this.id='dev'+Math.random().toString(36).slice(2,9);window.__player=this;
    this.f=document.createElement('iframe');this.f.src='${host}/embedded/index.html';this.f.allow='encrypted-media; autoplay';
    this.up=new Promise(function(r){s.f.onload=r;});document.body.appendChild(this.f);
    window.__state=function(x){s.s=x;s.f.contentWindow.postMessage({state:x,sick:'${sick}',v:o.volume},'*');};
    addEventListener('message',function(e){if(e.source!==s.f.contentWindow)return;var d=e.data;
      if(d.state)s.emit('player_state_changed',d.state);if(d.progress!==undefined)s.emit('progress',{position:d.progress});if(d.act)window.__sp(d.act,s.id,d.ms);});}
  P.prototype={addListener:function(n,f){this.l[n]=f;},emit:function(n,d){this.l[n]&&this.l[n](d);},
    connect:function(){var s=this;this.o.getOAuthToken(function(){s.up.then(function(){if('${sick}'==='never')return;window.__sp('ready',s.id,s.o.name).then(function(){s.emit('ready',{device_id:s.id});});});});return Promise.resolve(true);},
    nextTrack:function(){window.__sp('next',this.id);},previousTrack:function(){window.__sp('previous',this.id);},togglePlay:function(){window.__sp('toggle',this.id);},pause:function(){window.__sp('pause',this.id);},resume:function(){return Promise.resolve();},
    seek:function(ms){window.__sp('seek',this.id,ms);},setVolume:function(){},activateElement:function(){},getCurrentState:function(){return Promise.resolve(this.s||null);}};
  window.Spotify={Player:P};window.onSpotifyWebPlaybackSDKReady();})();`;
const INNER = `(function(){
  function tone(){var n=800000,b=new DataView(new ArrayBuffer(44+n)),w=function(p,s){for(var i=0;i<s.length;i++)b.setUint8(p+i,s.charCodeAt(i));};
    w(0,'RIFF');b.setUint32(4,36+n,true);w(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,4000,true);b.setUint32(28,4000,true);b.setUint16(32,1,true);b.setUint16(34,8,true);w(36,'data');b.setUint32(40,n,true);
    for(var i=0;i<n;i++)b.setUint8(44+i,128+10*Math.sin(2*Math.PI*220*i/4000));return URL.createObjectURL(new Blob([b.buffer],{type:'audio/wav'}));}
  var el=window.__el=document.createElement('video'),uri='',ms=navigator.mediaSession;el.src=tone();
  el.ontimeupdate=function(){if(!el.paused)parent.postMessage({progress:el.currentTime*1000},'*');};
  function act(d){parent.postMessage(d.action==='seekto'?{act:'seek',ms:1000*d.seekTime}:{act:{nexttrack:'next',previoustrack:'previous'}[d.action]||'toggle'},'*');}
  addEventListener('message',function(e){var x=e.data&&e.data.state;if(!x)return;var t=x.track_window.current_track;
    if(e.data.sick!=='mute'){el.volume=.05;if(Math.abs(el.currentTime*1000-x.position)>400||t.uri!==uri)el.currentTime=x.position/1000;if(x.paused)el.pause();else el.play().catch(function(){});}
    ms.playbackState=x.paused?'paused':'playing';
    if(t.uri!==uri){uri=t.uri;ms.metadata=new window.MediaMetadata({title:t.name,artist:t.artists[0].name,album:t.album.name,artwork:t.album.images.map(function(i){return {src:'https://i.scdn.co'+new URL(i.url).pathname,sizes:i.width+'x'+i.height,type:'image/jpeg'};})});}
    ms.setPositionState({position:Math.min(Math.max(0,x.position),x.duration),duration:x.duration});
    ['play','pause','seekto','nexttrack','previoustrack'].forEach(function(a){ms.setActionHandler(a,act);});
    parent.postMessage({state:x},'*');});
})();`;
const onSdk = async ({ frame }, what, id, v) => {
  if (what === 'ready') { devs.set(id, { name: v, frame }); return; }
  if (!st || st.dev !== id) return;
  calls.push({ p: 'sdk:' + what, v });
  if (what === 'next') await jump(1); else if (what === 'previous') await jump(-1);
  else if (what === 'toggle') { set({ paused: !st.paused }); await tell(); } else if (what === 'pause') { set({ paused: true }); await tell(); }
  else if (what === 'seek') { set({ pos: v }); await tell(); }
};
const PNG = [];
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), q = u.searchParams, bits = []; for await (const c of rq) bits.push(c); const body = Buffer.concat(bits).toString();
  const send = (o, status = 200, type = 'application/json') => { rs.writeHead(status, { 'Content-Type': type }); rs.end(o === null ? '' : typeof o === 'string' ? o : JSON.stringify(o)); };
  const inner = '<!DOCTYPE html><html><head><title>Spotify Embedded Player</title></head><body><script src="index.js"></script></body></html>';
  if (u.pathname === '/authorize') return send(`<a id="agree" href="${q.get('redirect_uri')}?code=good&state=${encodeURIComponent(q.get('state'))}">Agree</a>`, 200, 'text/html');
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
  if (u.pathname.startsWith('/image/')) { rs.writeHead(200, { 'Content-Type': 'image/png' }); return rs.end(PNG[Number(u.pathname[7])]); }
  if (u.pathname === '/sdk.js') return send(outer(base, ''), 200, 'text/javascript');
  if (u.pathname === '/h/sdk/spotify-player.js') return send(outer('https://sdk.scdn.co', SICK), 200, 'text/javascript');
  if (/\/embedded\/index\.html$/.test(u.pathname)) return send(inner, 200, 'text/html');
  if (/\/embedded\/index\.js$/.test(u.pathname)) return send(INNER, 200, 'text/javascript');
  const p = u.pathname.replace('/v1', ''), m = rq.method, b = body ? JSON.parse(body) : null;
  calls.push({ m, p, q: Object.fromEntries(q), b });
  const gone = () => send({ error: { status: 404, message: 'Device not found' } }, 404);
  if (p === '/me') return send({ id: 'me1', display_name: 'Ivan', product: 'premium' });
  if (p === '/me/player/devices') return send({ devices: [...devs].map(([id, d]) => ({ id, name: d.name, type: 'Computer' })) });
  if (p === '/me/player' && m === 'GET') return st && devs.has(st.dev) ? send({ device: { id: st.dev, name: 'Saints Service' }, is_playing: !st.paused, progress_ms: at(), shuffle_state: false, repeat_state: 'off', item: st.list[st.i] }) : send(null, 204);
  if (p === '/me/player' && m === 'PUT') { const id = b.device_ids[0]; if (!devs.has(id)) return gone(); if (st) { set({ dev: id, paused: !b.play && st.paused }); await tell(); } return send(null, 204); }
  if (p === '/me/player/queue') return send(st ? { currently_playing: st.list[st.i], queue: st.list.slice(st.i + 1) } : { currently_playing: null, queue: [] });
  if (p === '/me/player/play') { const id = q.get('device_id'); if (!devs.has(id)) return gone(); if (b) { const list = b.uris.map((x) => songs[Number(x.slice(16))]); st = null; set({ dev: id, list, i: 0, pos: b.position_ms || 0, paused: false }); } else set({ paused: false }); send(null, 204); await tell(); return; }
  if (/^\/me\/player\//.test(p) && m !== 'GET') return st ? send(null, 204) : gone();
  if (p === '/me/top/tracks') return send({ items: songs, next: null });
  if (p === '/me/tracks') return send({ items: Array.from({ length: 50 }, (_, i) => ({ track: songs[i % songs.length] })), next: null, total: 50 });
  if (p === '/me/library/contains') return send([false]);
  return send({ items: [] });
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${srv.address().port}`; songs = NAMES.map((_, i) => track(i));

const TOKEN = 'test-admin-token-0123456789abcdef', NAME = 'ply' + PART + Date.now().toString(36).slice(-3);
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_SDK: base + '/sdk.js', SPOTIFY_IMG_TEST: new URL(base).host, LYRICS_API: base + '/lrc', SPOTIFY_RELAY_TEST: 'sdk.scdn.co=' + base + '/h/sdk', CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const browser = await launch({ headless: !HEADED });
{ const pg = await browser.newPage(); for (const h of HUE) PNG.push(Buffer.from((await pg.evaluate((hue) => { const c = document.createElement('canvas'); c.width = c.height = 640; const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 640, 640); g.addColorStop(0, `hsl(${hue} 70% 58%)`); g.addColorStop(1, `hsl(${hue + 50} 62% 22%)`); x.fillStyle = g; x.fillRect(0, 0, 640, 640); x.fillStyle = `hsl(${hue + 20} 85% 84% / .85)`; x.beginPath(); x.arc(430, 230, 108, 0, 7); x.fill(); x.fillStyle = `hsl(${hue + 60} 60% 14% / .7)`; x.beginPath(); x.moveTo(0, 640); x.lineTo(0, 470); x.quadraticCurveTo(220, 350, 420, 480); x.quadraticCurveTo(540, 550, 640, 470); x.lineTo(640, 640); x.fill(); return c.toDataURL('image/png'); }, h)).split(',')[1], 'base64')); await pg.close(); }

const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const admin = (p, b) => fetch(env.workerUrl + p, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
async function signIn(page, create) {
  await page.fill(sr('#gpa-login-user'), NAME); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const file = path.join(OUT, PART + '.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const errors = [], went = [];
let page, ctx;
const ready = () => page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
async function place(o, where) {
  ctx = await browser.newContext(HEADED ? { ...o, viewport: null } : o);
  ctx.setDefaultTimeout(8000);
  await ctx.exposeBinding('__sp', onSdk);
  await ctx.addInitScript((u) => {
    if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* a frame without storage */ }
    const P = MediaSession.prototype, put = P.setPositionState, on = P.setActionHandler; window.__acts = {};
    P.setPositionState = function (s) { if (s) window.__card = { ...s, at: Date.now() }; return put.apply(this, arguments); };
    P.setActionHandler = function (a, f) { window.__acts[a] = f; return on.apply(this, arguments); };
  }, env.workerUrl);
  ctx.on('request', (r) => went.push(r.url()));
  page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(where); await ready();
  await signIn(page);
}
const openSpotify = async () => {
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  if (!(await waitFor(page, (r) => r.querySelectorAll('#gsp-main .gsp-row').length > 3, null, 15000))) throw new Error('no songs: ' + await R(page, (r) => r.querySelector('#gsp').innerText));
};
async function begin(o, where) {
  const first = await browser.newContext(); page = await first.newPage();
  await page.goto(pathToFileURL(file).href); await ready();
  await page.evaluate((u) => localStorage.setItem('gpa_admin_tele_endpoint', u), env.workerUrl);
  await signIn(page, true); await first.close();
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });
  await place({}, env.workerUrl + '/console/');
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  await page.click(sr('#gsp-gate button')); await page.click('form button'); await page.click('#agree');
  await page.waitForURL('**/console/**', { timeout: 10000 });
  await waitFor(page, (r) => r.querySelectorAll('#gsp-main .gsp-row').length > 3, null, 15000);
  await ctx.close(); devs.clear(); st = null; went.length = 0;
  await place(o, where);
  await openSpotify();
}
const player = () => page.frames().find((f) => /\/spotify\/(?:r\/[^/]+\/)?player$/.test(f.url()));
const carried = () => /\/spotify\/r\//.test((player() || { url: () => '' }).url());
const inner = () => page.frames().find((f) => /\/embedded\/index\.html$/.test(f.url()));
const song = (i) => page.click(sr(`#gsp-main .gsp-list .gsp-play >> nth=${i}`));
const playing = (name, ms) => waitFor(page, (r, n) => r.querySelector('#gsp-title').textContent === n && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Pause', name, ms);
const paused = (ms) => waitFor(page, (r) => r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Play', null, ms);
const shot = (name, pg = page) => pg.screenshot({ path: path.join(OUT, `${PART}-${name}.png`) });
const secs = (t) => { const [m, s] = t.split(':'); return m * 60 + Number(s); };
// Where the sound is, what the page says and what the card says, all in seconds.
async function times() {
  const sound = await inner().evaluate(() => window.__el.currentTime), c = await inner().evaluate(() => ({ ...window.__card, now: Date.now(), playing: navigator.mediaSession.playbackState, title: navigator.mediaSession.metadata && navigator.mediaSession.metadata.title, art: navigator.mediaSession.metadata ? navigator.mediaSession.metadata.artwork.map((a) => a.src) : [] }));
  const [cur, dur] = await R(page, (r) => [r.querySelector('#gsp-cur').textContent, r.querySelector('#gsp-dur').textContent]);
  return { sound, page: secs(cur), of: secs(dur), card: c.position + (c.playing === 'playing' ? (c.now - c.at) / 1000 : 0), cardOf: c.duration, title: c.title, art: c.art };
}
const near = (a, b, by) => Math.abs(a - b) <= by;
const box = (sel) => R(page, (r, s) => { const b = r.querySelector(s).getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; }, sel);
// Once nothing on the way there moves any more.
const still = async (sel) => { await until(() => R(page, (r, x) => !r.querySelector(x).closest('#gsp').getAnimations({ subtree: true }).some((n) => n.playState === 'running' && n.effect.getTiming().iterations !== Infinity), sel), 4000); return box(sel); };
const big = () => R(page, (r) => r.querySelector('#gsp').classList.contains('is-big'));

// ---- The checks ------------------------------------------------------------------
async function rightTime() {
  await nap(2500);
  let t = await times();
  check('The card gets the song’s length and time in seconds', t.cardOf === DUR / 1000 && near(t.card, t.sound, 0.6), JSON.stringify(t));
  check('The page shows the same time', t.of === DUR / 1000 && near(t.page, t.sound, 1.1), JSON.stringify(t));
  check('…and the card has the song and its cover, from the Worker', t.title === NAMES[0] && t.art.length === 3 && t.art.every((u) => u.startsWith(env.workerUrl + '/spotify/img?u=https%3A%2F%2Fi.scdn.co%2F')), JSON.stringify(t));
  // The network is slow: the sound waits, and Spotify's player doesn't say so.
  await inner().evaluate(() => { const e = window.__el; e.playbackRate = 0; setTimeout(() => { e.playbackRate = 1; }, 5000); });
  await nap(7500);
  t = await times();
  check('The sound had to wait 5 seconds: the page still has the real time', near(t.page, t.sound, 1.1) && t.sound < 7, JSON.stringify(t));
  check('…and so has the card', near(t.card, t.sound, 0.8), JSON.stringify(t));
  await inner().evaluate(() => window.__acts.seekto({ action: 'seekto', seekTime: 64 }));
  await until(async () => (await times()).page >= 64, 4000);
  t = await times();
  check('Dragging the time on the card goes to that spot', near(t.page, 65, 2) && near(t.sound, 65, 2) && near(t.card, t.sound, 0.6), JSON.stringify(t));
  await inner().evaluate(() => window.__acts.pause({ action: 'pause' })); await paused();
  const a = await times(); await nap(1500); const b = await times();
  check('Paused, the time stands still everywhere', a.page === b.page && near(a.card, b.card, 0.05) && near(b.card, b.sound, 0.6), JSON.stringify([a, b]));
  await inner().evaluate(() => window.__acts.play({ action: 'play' })); await playing(NAMES[0]);
}
async function bigSong(phone) {
  const view = await R(page, (r) => { const b = r.querySelector('#gsp').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  const small = await still('#gsp-art');
  if (!phone) await R(page, (r) => { r.querySelector('#gsp-main').scrollTop = 120; });
  const roll = await R(page, (r) => r.querySelector('#gsp-main').scrollTop);
  await page.click(sr('#gsp-art'));
  await nap(120); await shot('big-moving');
  const c = await still('#gsp-art');
  check('Pressing the cover puts the song big in the middle', (await big()) && c.w >= 200 && c.w === c.h && near(c.x + c.w / 2, view.x + view.w / 2, 2), JSON.stringify({ c, view }));
  const all = await R(page, (r) => ['art', 'title', 'artist', 'seek', 'cur', 'dur', 'shuffle', 'prev', 'pp', 'next', 'repeat', 'lyb', 'sb', 'qb', 'dev', 'less'].map((k) => { const b = r.querySelector('#gsp-' + k).getBoundingClientRect(); return [k, b.width > 0 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight]; }).filter((x) => !x[1]).map((x) => x[0]));
  check('…with everything else still there and on the screen', all.length === 0, all.join());
  const got = await until(() => R(page, (r) => { const i = [...r.querySelectorAll('#gsp-art img')].at(-1); return !!i && i.complete && i.naturalWidth > 0 && decodeURIComponent(i.src).endsWith('b'); }), 4000);
  check('…and a sharp cover', got);
  await nap(500); await shot('big');
  await page.click(sr('#gsp-next'));
  check('The buttons work there', await playing(NAMES[1]) && await big());
  await page.click(sr('#gsp-prev')); await playing(NAMES[0]);
  if (phone) {
    const cdp = await ctx.newCDPSession(page), x = c.x + c.w / 2, y = c.y + 60, touch = (type, dy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + dy }] });
    await touch('touchStart', 0); for (let d = 10; d <= 60; d += 10) await touch('touchMove', d); await touch('touchEnd'); await nap(400);
    check('A short swipe down leaves it', await big());
    await touch('touchStart', 0); for (let d = 20; d <= 200; d += 20) await touch('touchMove', d); await touch('touchEnd');
    check('A swipe down puts it back', await until(async () => !(await big()), 2000));
  } else { await page.click(sr('#gsp-art')); check('Pressing it again puts it back', await until(async () => !(await big()), 2000)); }
  const back = await still('#gsp-art');
  check('…exactly where it was, with the page as it was', JSON.stringify(back) === JSON.stringify(small) && await R(page, (r) => r.querySelector('#gsp-main').scrollTop) === roll, JSON.stringify({ small, back, roll }));
  await page.click(sr('#gsp-art')); await nap(600); await page.click(sr('#gsp-less'));
  check('The arrow does that too', await until(async () => !(await big()), 2000));
  if (!phone) { await page.click(sr('#gsp-art')); await nap(600); await page.keyboard.press('Escape'); check('…and Escape', await until(async () => !(await big()), 2000)); }
  await page.click(sr('#gsp-art')); await nap(600); await page.click(sr('#gsp-lyb'));
  check('Lyrics open at the small size', !(await big()) && await R(page, (r) => !r.querySelector('#gsp-ly').hidden));
  await page.click(sr('#gsp-lyb'));
}
const pip = () => ctx.pages().find((p) => p !== page && !p.isClosed());
const inMini = (fn, arg) => pip().evaluate(fn, arg);
async function miniPlayer(own) {
  if (own) check('The first song opens the mini player by itself', await until(pip, 4000));
  else {
    await nap(400); check('The mini player doesn’t open by itself in the web app', !pip());
    await page.click(sr('#gsp-mini')); check('Its button opens it', await until(pip, 4000));
  }
  if (!pip()) return;
  const t = () => inMini(() => ({ title: document.querySelector('.top b').textContent, by: document.querySelector('.top small').textContent, pp: document.querySelector('.gpb-pp').getAttribute('aria-label'), cur: document.querySelector('.seek span').textContent }));
  const press = (label) => pip().click(`button[aria-label="${label}"]`);
  const is = (name, pp) => until(async () => { const x = await t(); return x.title === name && x.pp === pp; }, 6000);
  check('It shows the song that plays', await is(NAMES[0], 'Pause') && (await t()).by === BY[0], JSON.stringify(await t()));
  await until(() => inMini(() => { const i = document.querySelector('.gsp-art img'); return !!i && i.naturalWidth > 0; }), 3000);
  const c = await inMini(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('.gpb-pp')).backgroundImage.length > 20, document.querySelector('.gsp-art img').naturalWidth > 0]);
  check('…in the console’s own look, with the cover', c[0] !== 'rgba(0, 0, 0, 0)' && c[1] && c[2], JSON.stringify(c));
  await pip().setViewportSize({ width: 348, height: 214 }); await nap(300);
  const fits = await inMini(() => [...document.querySelectorAll('.top, .seek, .gpb-dock')].every((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth; }));
  check('Everything fits in it', fits);
  await shot('mini', pip());
  await press('Pause'); check('Pause works', await is(NAMES[0], 'Play') && await paused());
  await press('Play'); check('Play works', await is(NAMES[0], 'Pause'));
  await press('Next song'); check('Skip works', await is(NAMES[1], 'Pause') && await playing(NAMES[1]));
  await press('Previous song'); check('Back works', await is(NAMES[0], 'Pause'));
  await nap(1200);
  await pip().evaluate(() => { const r = document.querySelector('.seek input'); r.value = 500; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); });
  check('Its slider goes to another spot', await until(async () => near(secs((await t()).cur), 97, 3), 4000) && near((await times()).sound, 97, 3), JSON.stringify([await t(), await times()]));
  await press('Start this song again');
  check('Start again works', await until(async () => secs((await t()).cur) <= 2 && (await times()).sound < 4, 4000), JSON.stringify([await t(), await times()]));
  await press('Up next'); await pip().setViewportSize({ width: 348, height: 446 });
  const next = () => inMini(() => [...document.querySelectorAll('.next b')].map((b) => b.textContent));
  check('Up next lists the songs that follow', await until(async () => (await next()).join() === NAMES.slice(1).join(), 6000), (await next()).join());
  await nap(400); await shot('mini-next', pip());
  await pip().click('.next li:nth-child(2) button');
  check('Pressing one of them plays it', await is(NAMES[2], 'Pause') && await until(async () => (await next())[0] === NAMES[3], 5000), JSON.stringify(await t()));
  // The page is out of sight, as when they're on another tab.
  await pip().close();
  check('Closed once, it stays closed', await until(() => R(page, (r) => r.querySelector('#gsp-mini').getAttribute('aria-pressed') === 'false'), 3000) && await until(() => page.evaluate(() => localStorage.getItem('gpa_mini_player') === '0'), 2000));
  await song(4); await playing(NAMES[4]); await nap(500);
  check('…also when another song is put on', !pip());
  await page.click(sr('#gsp-mini')); check('The button brings it back', await until(pip, 4000) && await is(NAMES[4], 'Pause'));
  await page.click(sr('#gsp-mini')); check('…and closes it', await until(() => !pip(), 3000));
}

try {
  if (PART === 'file') {
    await begin({ viewport: { width: 1280, height: 860 } }, pathToFileURL(file).href);
    await song(0); check('A song plays', await playing(NAMES[0], 15000));
    await miniPlayer(true);
    await song(0); await playing(NAMES[0]); await rightTime();
    await bigSong();
    const csp = (await (await fetch(player().url(), { headers: { 'Sec-Fetch-Site': 'same-origin' } })).headers.get('content-security-policy'));
    check('The file’s player may still reach the Worker only', /media-src 'self' blob: data:;/.test(csp) && !/scdn|spotify/.test(csp), csp);
    const out = went.filter((u) => /^(?:https?|wss?):/.test(u) && /spotify|scdn/.test(new URL(u).host));
    check('It never contacted Spotify itself', out.length === 0, out.join());
  } else if (PART === 'app') {
    await begin({ viewport: { width: 1280, height: 860 } }, env.workerUrl + '/console/');
    await song(0); check('A song plays, in the player that has the right time', await playing(NAMES[0], 15000) && carried(), (player() || { url: () => '' }).url());
    await miniPlayer(false);
    await song(0); await playing(NAMES[0]); await rightTime();
    await bigSong();
    check('It knows this player works here', await page.evaluate(() => JSON.parse(localStorage.getItem('gpa_sp_plain')).ok === true));
    await page.setViewportSize({ width: 1100, height: 520 }); await page.click(sr('#gsp-art')); await nap(700); await shot('big-low');
    const low = await R(page, (r) => { const a = r.querySelector('#gsp-art').getBoundingClientRect(), t = r.querySelector('#gsp-title').getBoundingClientRect(), e = r.querySelector('#gsp-end, #gsp-vol').getBoundingClientRect(); return [a.right < t.left, a.top >= 0, a.bottom <= innerHeight, e.bottom <= innerHeight]; });
    check('A low window: the cover beside the rest', low.every(Boolean), low.join());
  } else if (PART === 'phone') {
    await begin(PHONES['iPhone 15'], env.workerUrl + '/console/');
    await song(0); check('A song plays, in the player that has the right time', await playing(NAMES[0], 15000) && carried());
    check('No mini player on a phone', await R(page, (r) => r.querySelector('#gsp-mini').hidden));
    await rightTime();
    await bigSong(true);
    // Held sideways: the cover on the left, and nothing behind anything else.
    await page.click(sr('#gsp-art'));
    for (const [width, height] of [[667, 375], [852, 393]]) {
      await page.setViewportSize({ width, height }); await nap(300); await still('#gsp-art');
      const hit = await R(page, (r) => { const all = ['art', 'less', 'title', 'like', 'seek', 'shuffle', 'prev', 'pp', 'next', 'repeat', 'lyb', 'sb', 'qb', 'dev'].map((k) => [k, r.querySelector('#gsp-' + k).getBoundingClientRect()]), bad = all.filter(([, b]) => !b.width || b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight).map((x) => x[0]); all.forEach(([a, p], i) => all.slice(i + 1).forEach(([c, q]) => { if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) bad.push(a + ' on ' + c); })); return bad; });
      check(`Held sideways (${width} wide): everything in its own place`, hit.length === 0, hit.join()); await shot('side-' + width);
    }
    const csp = (await (await fetch(player().url(), { headers: { 'Sec-Fetch-Site': 'same-origin' } })).headers.get('content-security-policy'));
    check('The web app’s player may get sound from Spotify’s hosts, and only sound', /media-src 'self' https:\/\/\*\.scdn\.co/.test(csp) && !/(?:connect|script|frame|img)-src[^;]*scdn/.test(csp), csp);
  } else {
    await begin({ viewport: { width: 1280, height: 860 } }, env.workerUrl + '/console/');
    check('It starts with the player that comes through the Worker', await until(carried));
    await song(0);
    check(PART === 'mute' ? 'No sound comes: Spotify’s own frame takes over, with the song' : 'It never gets ready: Spotify’s own frame takes over, and the song plays', await until(() => !carried() && !!inner(), 30000) && await playing(NAMES[0], 15000) && await until(async () => (await inner().evaluate(() => window.__el.currentTime)) > 1, 8000));
    const t = await times();
    check('The page has the real time there too', near(t.page, t.sound, 1.2), JSON.stringify(t));
    check('That’s remembered', await until(() => page.evaluate(() => JSON.parse(localStorage.getItem('gpa_sp_plain') || '{}').until > Date.now() + 86400e3), 4000), await page.evaluate(() => localStorage.getItem('gpa_sp_plain')));
    await page.reload(); await ready(); if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 2500))) await signIn(page);
    await openSpotify(); await until(player, 5000);
    check('…so the next visit starts with it', !!player() && !carried());
  }
  check('No page errors', errors.length === 0, errors.join(' | '));
} catch (e) { check('The run finished', false, String(e && e.stack || e)); await shot('failed').catch(() => {}); }
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
if (process.env.HOLD) await nap(Number(process.env.HOLD));
await browser.close(); srv.close(); scriptHost.close(); if (env.close) await env.close(); else if (env.stop) await env.stop();
process.exit(results.every(Boolean) ? 0 : 1);
