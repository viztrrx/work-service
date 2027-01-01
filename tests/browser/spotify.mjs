// The Spotify tab: an admin signs in to Spotify in the web app on an (emulated)
// iPhone, and the downloaded file, opened as file:// in Chromium, has it too.
// worker.js runs in workerd against a stand-in for Spotify (sign-in page, Web
// API, cover art, and the Web Playback SDK in the same two parts as the real
// one, with its live connection, licence and sound requests). Every connection
// the file makes is recorded: all of them must go to the Worker.
//   node tests/browser/spotify.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { launch, serve, ROOT, fakeAI, toolResults } from './harness.mjs';
import { createRequire } from 'node:module';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const { devices } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const { WebSocketServer } = createRequire(path.join(ROOT, 'package.json'))('ws');
const OUT = path.resolve(process.argv[2] || 'spotify-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ---- Stand-in Spotify -----------------------------------------------------------
let base = '';
const HUES = [12, 48, 95, 160, 205, 255, 300, 335];
const art = (n) => [{ url: `${base}/image/${n}`, width: 300, height: 300 }];
const artist = (i) => ({ id: 'ar' + i, name: ['Nova', 'The Lanterns', 'Quiet Kid', 'Harbor Line'][i % 4], images: art(i + 3) });
const album = (i) => ({ id: 'al' + i, uri: 'spotify:album:al' + i, name: ['Midnight Drive', 'Window Seat', 'Late Bus Home', 'Low Tide'][i % 4], images: art(i), artists: [artist(i)], release_date: '2024-05-01', total_tracks: 6 });
const track = (i) => ({ id: 'tr' + i, uri: 'spotify:track:tr' + i, name: ['Streetlight Hum', 'Paper Boats', 'Second Shift', 'Glasshouse', 'Slow Signal', 'Northbound', 'Kitchen Radio', 'Half Awake'][i % 8] + (i > 7 ? ' ' + (i + 1) : ''), duration_ms: 180000 + i * 7000, artists: [artist(i)], album: album(i) });
let playlists = [], many = [];   // made once the stand-in has an address (cover art)
const makeLists = () => { playlists = [0, 1, 2, 3].map((i) => ({ id: 'pl' + i, uri: 'spotify:playlist:pl' + i, name: ['Homework', 'Gym', 'Rainy bus <img src=x onerror=window.__xss=1>', 'Someone else’s list'][i], images: art(i + 4), owner: { id: i < 3 ? 'me1' : 'other', display_name: i < 3 ? 'Ivan' : 'Other' }, items: { total: 60 } })); many = Array.from({ length: 60 }, (_, i) => track(i)); };
const page = (items, q, total = items.length) => { const o = Number(q.get('offset')) || 0, l = Number(q.get('limit')) || 20; return { items: items.slice(o, o + l), next: o + l < total ? 'more' : null, total }; };
const calls = [];
const saved = new Set(['spotify:track:tr1']);
let phonePlaying = false, phoneApp = true;   // is the phone's own Spotify app open?
const SDK = `(function(){var ch=new BroadcastChannel('fake-spotify');function P(o){var self=this;this.o=o;this.l={};this.s=null;window.__player=this;
  ch.onmessage=function(e){var d=e.data;if(d.play){self.q=d.play;self.i=d.i||0;self.load(false);}if(d.gone){self.s=null;self.emit('player_state_changed',null);}if(d.shuffle!==undefined&&self.s){self.s.shuffle=d.shuffle;self.push();}};
  setInterval(function(){if(self.s&&!self.s.paused)self.emit('progress',{position:self.s.position+Date.now()-self.t});},500);}
  P.prototype={addListener:function(n,f){this.l[n]=f;},emit:function(n,d){this.l[n]&&this.l[n](d);},
  connect:function(){var s=this;this.o.getOAuthToken(function(t){window.__token=t;if(!t){s.emit('authentication_error',{message:'no'});return;}setTimeout(function(){s.emit('ready',{device_id:'tab1'});},50);});return Promise.resolve(true);},
  load:function(p){var t=this.q[this.i];this.s={paused:p,position:0,duration:t.duration_ms,shuffle:false,repeat_mode:0,context:{uri:''},track_window:{current_track:t}};this.push();},push:function(){this.t=Date.now();this.emit('player_state_changed',this.s);},
  togglePlay:function(){this.s.paused=!this.s.paused;this.push();},pause:function(){this.s.paused=true;this.push();},resume:function(){this.s.paused=false;this.push();return Promise.resolve();},nextTrack:function(){this.i=(this.i+1)%this.q.length;this.load(false);},previousTrack:function(){this.i=Math.max(0,this.i-1);this.load(false);},
  seek:function(ms){this.s.position=ms;this.push();},setVolume:function(v){window.__volume=v;},activateElement:function(){},getCurrentState:function(){return Promise.resolve(this.s);}};
  window.Spotify={Player:P};window.onSpotifyWebPlaybackSDKReady();})();`;
// The file's player: like the real one, a script that opens a second page on
// sdk.scdn.co, which talks to Spotify's other hosts. "ready" only comes once
// all of them answered.
const SDK_OUTER = SDK.replace("setTimeout(function(){s.emit('ready',{device_id:'tab1'});},50);", `
  var f=document.createElement('iframe');f.src='https://sdk.scdn.co/embedded/index.html';f.allow='encrypted-media; autoplay';
  addEventListener('message',function(e){if(e.source!==f.contentWindow)return;window.__inner=e.data;window.__innerOrigin=e.origin==='https://sdk.scdn.co';if(e.data.ok)s.emit('ready',{device_id:'tab1'});});
  f.onload=function(){f.contentWindow.postMessage({token:t},'https://sdk.scdn.co');};document.body.appendChild(f);`);
const INNER = `addEventListener('message',async function(e){
  if(e.origin!=='https://sdk.scdn.co')return;
  var out={ok:false};
  try{
    var ap=await (await fetch('https://apresolve.spotify.com/?type=dealer')).json();
    out.ws=await new Promise(function(res,rej){var w=new WebSocket('wss://'+ap.dealer[0]+'/?access_token='+e.data.token);w.onmessage=function(m){res(m.data);};w.onopen=function(){w.send('ping');};w.onerror=function(){rej(new Error('ws'));};});
    out.licence=[].slice.call(new Uint8Array(await (await fetch(new Request('https://gew4-spclient.spotify.com/widevine-license/v1/audio/license',{method:'POST',body:new Uint8Array([1,2,250]),headers:{authorization:'Bearer '+e.data.token}}))).arrayBuffer()));
    out.sound=await new Promise(function(res,rej){var x=new XMLHttpRequest();x.open('GET','https://audio-ak.spotifycdn.com/audio/abc?__token__=1');x.responseType='arraybuffer';x.setRequestHeader('Range','bytes=0-99');x.onload=function(){res([x.status,x.response.byteLength,x.getResponseHeader('content-range')]);};x.onerror=function(){rej(new Error('xhr'));};x.send();});
    out.beacon=navigator.sendBeacon('https://gew4-spclient.spotify.com/log','x');
    out.elsewhere=await fetch('https://tracker.example/x').then(function(){return 'got out';},function(){return 'refused';});
    out.ok=true;
  }catch(err){out.error=String(err);}
  e.source.postMessage(out,'https://sdk.scdn.co');
});`;
const upstream = [];   // what Spotify's hosts were asked, by the Worker
let onPlay = () => {};
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), q = u.searchParams;
  const bits = []; for await (const c of rq) bits.push(c); const raw = Buffer.concat(bits), body = raw.toString();
  const send = (o, status = 200, type = 'application/json') => { rs.writeHead(status, { 'Content-Type': type }); rs.end(o === null ? '' : typeof o === 'string' ? o : JSON.stringify(o)); };
  if (u.pathname === '/authorize') return send(`<h1>Fake Spotify</h1><a id="agree" href="${q.get('redirect_uri')}?code=good&state=${encodeURIComponent(q.get('state'))}">Agree</a>`, 200, 'text/html');
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
  if (u.pathname.startsWith('/h/')) {
    const [, , host, ...more] = u.pathname.split('/'), at = '/' + more.join('/');
    upstream.push({ host, at, m: rq.method, cookie: rq.headers.cookie || '', origin: rq.headers.origin, auth: rq.headers.authorization || '' });
    if (host === 'sdk' && at === '/spotify-player.js') return send(SDK_OUTER, 200, 'text/javascript');
    if (host === 'sdk' && at === '/embedded/index.html') return send('<!DOCTYPE html><html><head><title>x</title></head><body><script src="index.js"></script></body></html>', 200, 'text/html');
    if (host === 'sdk' && at === '/embedded/index.js') return send(INNER, 200, 'text/javascript');
    if (host === 'ap') return send({ dealer: ['gew4-dealer.spotify.com:443'] });
    if (host === 'spc' && at.startsWith('/widevine')) { rs.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return rs.end(raw); }
    if (host === 'spc') return send(null, 204);
    if (host === 'cdn') { rs.writeHead(206, { 'Content-Type': 'audio/mp4', 'Content-Range': 'bytes 0-99/5000', 'Accept-Ranges': 'bytes' }); return rs.end(Buffer.alloc(100, 7)); }
    return send(null, 404);
  }
  if (u.pathname === '/sdk.js') return send(SDK, 200, 'text/javascript');
  if (u.pathname.startsWith('/image/')) { const h = HUES[Number(u.pathname.slice(7)) % 8]; rs.writeHead(200, { 'Content-Type': 'image/png' }); return rs.end(PNG[h]); }
  const p = u.pathname.replace('/v1', '');
  calls.push({ m: rq.method, p, q: Object.fromEntries(q), b: body ? JSON.parse(body) : null, auth: rq.headers.authorization });
  if (rq.headers.authorization !== 'Bearer acc') return send({ error: { status: 401 } }, 401);
  if (p === '/me') return send({ id: 'me1', display_name: 'Ivan', product: 'premium' });
  if (p === '/me/playlists') return send(page(playlists, q));
  if (p === '/me/player/recently-played') return send({ items: [5, 2, 5, 7].map((i) => ({ track: track(i) })) });
  if (p === '/me/top/tracks') return send(page(many.slice(0, 8), q));
  if (p === '/me/top/artists') return send(page([0, 1, 2, 3].map(artist), q));
  if (p === '/me/tracks') return send(page(many.map((t) => ({ track: t })), q, 60));
  if (p === '/me/albums') return send({ items: [0, 1].map((i) => ({ album: album(i) })) });
  if (p === '/me/following') return send({ artists: { items: [artist(1)] } });
  if (p === '/me/library/contains') return send([saved.has(q.get('uris'))]);
  if (p === '/me/library') { rq.method === 'PUT' ? saved.add(q.get('uris')) : saved.delete(q.get('uris')); return send(null); }
  if (p === '/me/player' && rq.method === 'GET') return phonePlaying ? send({ device: { id: 'phone1', name: 'Ivan’s phone', volume_percent: 40 }, is_playing: true, progress_ms: 30000, shuffle_state: false, repeat_state: 'off', item: track(3) }) : send(null, 204);
  if (p === '/me/player' && rq.method === 'PUT') { phonePlaying = JSON.parse(body).device_ids[0] === 'phone1'; if (phonePlaying) await onPlay({ gone: true }); return send(null, 204); }
  if (p === '/me/player/devices') return send({ devices: [{ id: 'tab1', name: 'Saints Service' }, ...(phoneApp ? [{ id: 'phone1', name: 'Ivan’s phone', type: 'Smartphone' }] : [])] });
  if (p === '/me/player/queue' && rq.method === 'GET') return send({ currently_playing: track(0), queue: [track(1), track(2)] });
  if (p === '/me/player/play') { const b = body ? JSON.parse(body) : {}; if (q.get('device_id') === 'tab1') { const list = b.uris ? b.uris.map((x) => many[Number(x.slice(16))]) : many; await onPlay({ play: list, i: b.offset ? Number(b.offset.uri.slice(16)) : 0 }); } return send(null, 204); }
  if (p === '/me/player/shuffle') { await onPlay({ shuffle: q.get('state') === 'true' }); return send(null, 204); }
  if (p.startsWith('/me/player/')) return send(null, 204);
  if (p === '/search') { const none = q.get('q') === 'zzz', T = q.get('type'); return send({ tracks: none ? { items: [], next: null } : page(many.slice(0, 20), q, 20), ...(T.includes('album') ? { artists: { items: none ? [] : [artist(0), null] }, albums: { items: none ? [] : [album(0), album(1)] }, playlists: { items: none ? [] : [null, playlists[0]] } } : {}) }); }
  let m;
  if ((m = /^\/playlists\/(pl\d)\/items$/.exec(p))) return m[1] === 'pl3' ? send({ error: { status: 403, message: 'Forbidden' } }, 403) : rq.method === 'POST' ? send({ snapshot_id: 'x' }, 201) : send(page(many.map((t) => ({ item: t })), q, 60));
  if ((m = /^\/playlists\/pl(\d)$/.exec(p))) return send(playlists[m[1]]);
  if ((m = /^\/albums\/al(\d+)$/.exec(p))) return send({ ...album(+m[1]), tracks: { items: many.slice(0, 6).map(({ album: _a, ...t }) => t), next: null } });
  if ((m = /^\/artists\/ar(\d+)\/albums$/.exec(p))) return send({ items: [album(0), album(1)] });
  if ((m = /^\/artists\/ar(\d+)$/.exec(p))) return send({ ...artist(+m[1]), uri: 'spotify:artist:ar' + m[1] });
  send({ error: { status: 404 } }, 404);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${srv.address().port}`;
const dealer = new WebSocketServer({ noServer: true });
srv.on('upgrade', (rq, sock, head) => { upstream.push({ host: 'dealer', at: rq.url, cookie: rq.headers.cookie || '', origin: rq.headers.origin }); dealer.handleUpgrade(rq, sock, head, (ws) => ws.on('message', (m) => ws.send('pong:' + m))); });
makeLists();

// Real PNG covers, drawn once by the browser.
const PNG = {};
const browser = await launch();
{
  const pg = await browser.newPage();
  for (const h of HUES) PNG[h] = Buffer.from((await pg.evaluate((hue) => { const c = document.createElement('canvas'); c.width = c.height = 300; const x = c.getContext('2d'); const g = x.createLinearGradient(0, 0, 300, 300); g.addColorStop(0, `hsl(${hue} 65% 55%)`); g.addColorStop(1, `hsl(${(hue + 60) % 360} 60% 22%)`); x.fillStyle = g; x.fillRect(0, 0, 300, 300); x.fillStyle = `hsl(${hue} 80% 82% / .8)`; x.beginPath(); x.arc(200, 110, 52, 0, 7); x.fill(); return c.toDataURL('image/png').split(',')[1]; }, h)), 'base64');
  await pg.close();
}

const TOKEN = 'test-admin-token-0123456789abcdef';
const extraEnv = { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_SDK: base + '/sdk.js', SPOTIFY_IMG_TEST: new URL(base).host,
  SPOTIFY_RELAY_TEST: Object.entries({ 'sdk.scdn.co': 'sdk', 'apresolve.spotify.com': 'ap', 'gew4-dealer.spotify.com': 'dealer', 'gew4-spclient.spotify.com': 'spc', 'audio-ak.spotifycdn.com': 'cdn' }).map(([h, d]) => `${h}=${base}/h/${d}`).join(',') };
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
extraEnv.CONSOLE_SCRIPT_URL = `http://127.0.0.1:${scriptHost.port}/script.js`;
const env = await startEnv({ appGate: true, extraEnv });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'inherit' });
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const last = (m, p) => calls.filter((c) => c.m === m && c.p === p).at(-1);
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

const admin = (p, body) => fetch(env.workerUrl + p, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const NAME = 'spot' + Date.now().toString(36).slice(-4);
async function signIn(page, user, create) {
  await page.fill(sr('#gpa-login-user'), user);
  await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(1200);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const inNav = (page) => R(page, (r) => getComputedStyle(r.querySelector('.gpa-dropdown-item[data-tab="spotify"]')).display !== 'none');
const openTab = (page) => R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());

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
  const errors = [], went = [];   // went: every connection the file made
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(String(e)));
  ctx.on('request', (q) => went.push(q.url()));
  pg.on('websocket', (w) => went.push(w.url()));
  await pg.goto(pathToFileURL(file).href);
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await pg.evaluate((u) => { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); }, env.workerUrl);

  // ---- 1: who gets it ----
  await signIn(pg, NAME, true);
  check('Someone who isn’t an admin has no Spotify tab', !(await inNav(pg)));
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });
  await pg.reload();
  await waitFor(pg, (r) => r.querySelector('#gpa-login').style.display !== 'none', null, 25000);
  await signIn(pg, NAME);
  check('An admin has it in the downloaded file’s sidebar', await inNav(pg) && pg.url().startsWith('file://'));

  // ---- 2: the file sends them to their phone, never to Spotify ----
  await openTab(pg);
  check('The file says to connect on the phone', await waitFor(pg, (r) => /Connect Spotify on your phone/.test(r.querySelector('#gsp-gate').innerText)));
  const gate = await R(pg, (r) => ({ links: r.querySelectorAll('#gsp a').length, buttons: r.querySelectorAll('#gsp-gate button').length, text: r.querySelector('#gsp-gate').innerText }));
  check('…with the web app’s address, whose account, and no links', gate.links === 0 && gate.buttons === 0 && gate.text.includes('/console/') && gate.text.includes(NAME), JSON.stringify(gate));
  await pg.screenshot({ path: path.join(OUT, '01-file-waiting.png') });

  const phone = await browser.newContext({ ...(devices['iPhone 15'] || devices['iPhone 14']) });
  phone.setDefaultTimeout(8000);
  await phone.addInitScript((u) => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, env.workerUrl);
  const ph = await phone.newPage();
  ph.on('pageerror', (e) => errors.push('phone: ' + e));
  await ph.goto(env.workerUrl + '/console/');
  await ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await signIn(ph, NAME);
  check('The web app has the Spotify tab too', await waitFor(ph, (r) => getComputedStyle(r.querySelector('.gpa-dropdown-item[data-tab="spotify"]')).display !== 'none'));
  await openTab(ph);
  await waitFor(ph, (r) => /Connect your Spotify/.test(r.querySelector('#gsp-gate').innerText));
  await ph.screenshot({ path: path.join(OUT, '02-phone-connect.png') });
  await ph.click(sr('#gsp-gate button'));
  await ph.waitForSelector('form button');
  check('On the phone, a page names the account being connected', (await ph.innerText('main')).includes(NAME));
  await ph.click('form button');
  await ph.click('#agree');
  check('After Spotify, the phone is back in the web app with the player open', await ph.waitForURL('**/console/**', { timeout: 10000 }).then(() => ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 })).then(() => waitFor(ph, (r) => !r.querySelector('#gsp-app').hidden && /Your top songs/.test(r.querySelector('#gsp-main').innerText), null, 15000), () => false), ph.url());
  await ph.waitForTimeout(900);
  await ph.screenshot({ path: path.join(OUT, '03-phone-home.png') });
  check('The file notices and opens the player by itself', await waitFor(pg, (r) => !r.querySelector('#gsp-app').hidden && /Your top songs/.test(r.querySelector('#gsp-main').innerText), null, 15000));

  // Ask AI on the iPhone. The phone's own Spotify app is open: that plays, as it
  // goes on when this app is closed.
  await musicAI(phone);
  playArgs = { title: 'paper boats', kind: 'song' };
  let said = await askFor(ph, 'play paper boats', true);
  let cmd = last('PUT', '/me/player/play');
  check('Ask AI on the iPhone plays through the phone’s own Spotify app', cmd && cmd.q.device_id === 'phone1' && cmd.b.offset.uri === 'spotify:track:tr1' && ONLY(said, 'Now playing Paper Boats by The Lanterns on Spotify') && /on Ivan’s phone/.test(said.card), JSON.stringify([cmd, said]));
  await ph.screenshot({ path: path.join(OUT, '03c-phone-ask.png') });
  // No Spotify app around: it plays in the web app. The iPhone wants a tap first.
  phoneApp = false;
  const phPlayer = () => ph.frames().find((f) => /\/spotify\/r\/[^/]+\/player$/.test(f.url()));
  onPlay = async (d) => { await phPlayer().evaluate((x) => { const q = window.__player; if (x.play) { q.q = x.play; q.i = x.i || 0; q.load(true); q.emit('autoplay_failed'); } }, d); };
  await phone.addInitScript(() => { if (/\/spotify\/r\/[^/]+\/player$/.test(location.pathname)) { let P; Object.defineProperty(window, 'Spotify', { configurable: true, get: () => P, set: (v) => { P = v; v.Player.prototype.activateElement = () => { window.__woken = true; }; } }); } });
  await ph.reload(); await ph.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await ph.waitForTimeout(1500);
  if (!(await waitFor(ph, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 6000))) await signIn(ph, NAME);
  said = await askFor(ph, 'play paper boats', true);
  check('Without it, it plays in the web app: held back at first, it starts by itself', last('PUT', '/me/player/play').q.device_id === 'tab1' && said.state === 'playing' && ONLY(said, 'Now playing Paper Boats by The Lanterns on Spotify'), JSON.stringify(said));
  check('…with no play button', await R(ph, (r) => ![...r.querySelectorAll('.gpx-song button')].some((b) => /play\b/i.test(b.textContent))), said.card);
  check('A tap on Send reaches the player in the web app', await phPlayer().evaluate(() => window.__woken === true));
  // An iPhone that won't start any sound without a new touch.
  await phPlayer().evaluate(() => { const p = window.__player; p.pause(); p.resume = function () { if (window.__locked) { this.emit('autoplay_failed'); return new Promise(() => {}); } this.s.paused = false; this.push(); return Promise.resolve(); }; window.__locked = true; });
  playArgs = { title: 'glasshouse', kind: 'song' };
  said = await askFor(ph, 'play glasshouse', true);
  check('A phone that insists on a touch: it says it starts at the next one', said.state === 'touch' && ONLY(said, 'Glasshouse by Harbor Line on Spotify starts at your next touch') && /Starts at your next touch/.test(said.card), JSON.stringify(said));
  await ph.screenshot({ path: path.join(OUT, '03d-phone-touch.png') });
  await phPlayer().evaluate(() => { window.__locked = false; });
  await ph.tap(sr('#gpa-chat'));
  check('…and any touch starts it', await waitFor(ph, (r) => /Playing on Spotify/.test([...r.querySelectorAll('.gpx-song')].at(-1).innerText)));
  onPlay = () => {}; phoneApp = true;
  await phone.close();

  // ---- 3: the file's player, carried by the Worker ----
  const player = () => pg.frames().find((f) => /\/spotify\/r\/[^/]+\/player$/.test(f.url()));
  check('The file’s player starts', await until(async () => player() && await player().evaluate(() => !!(window.__inner && window.__inner.ok)).catch(() => false), 10000), JSON.stringify(player() ? await player().evaluate(() => window.__inner || null).catch(String) : 'no frame'));
  const inner = await player().evaluate(() => ({ ...window.__inner, origin: window.__innerOrigin }));
  check('Its live connection, licence and sound all came through the Worker', inner.ws === 'pong:ping' && String(inner.licence) === '1,2,250' && String(inner.sound) === '206,100,bytes 0-99/5000' && inner.beacon === true, JSON.stringify(inner));
  check('Anything that isn’t Spotify is refused inside the player', inner.elsewhere === 'refused');
  check('Spotify’s hosts got the player’s requests from the Worker, without our cookies', ['sdk', 'ap', 'dealer', 'spc', 'cdn'].every((h) => upstream.some((x) => x.host === h)) && upstream.every((x) => !x.cookie && x.origin === 'https://sdk.scdn.co'), upstream.length + ' requests');
  onPlay = async (d) => { await player().evaluate((x) => { new BroadcastChannel('fake-spotify').postMessage(x); }, d); };
  const info = await player().evaluate(async () => ({ secure: isSecureContext, eme: typeof navigator.requestMediaKeySystemAccess, autoplay: document.featurePolicy ? document.featurePolicy.allowsFeature('autoplay') && document.featurePolicy.allowsFeature('encrypted-media') : null, key: await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }] }]).then(() => 'ok', (e) => e.name) }));
  check('Inside the file, the player frame may use protected audio (secure, EME, autoplay)', info.secure && info.eme === 'function' && info.autoplay !== false && info.key === 'ok', JSON.stringify(info));
  await pg.waitForTimeout(900);
  await pg.screenshot({ path: path.join(OUT, '04-home.png') });
  const arts = await R(pg, (r) => [...r.querySelectorAll('#gsp-main img')].filter((i) => i.complete).map((i) => [i.naturalWidth, i.src.includes('/spotify/img?u=')]));
  check('Cover art loads through the Worker', arts.length >= 9 && arts.every(([w, via]) => w === 300 && via), arts.length + ' covers');
  check('Playlist names are shown as text, never run', await pg.evaluate(() => !window.__xss) && await R(pg, (r) => /<img/.test(r.querySelector('#gsp-pls').innerText)));

  // ---- 2: play here ----
  await pg.click(sr('#gsp-main .gsp-list .gsp-play >> nth=1'));
  const playing = await waitFor(pg, (r) => r.querySelector('#gsp-title').textContent === 'Paper Boats' && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Pause');
  const pc = last('PUT', '/me/player/play');
  check('Pressing a song plays it in this tab, with the rest of the list after it', playing && pc.q.device_id === 'tab1' && pc.b.uris.length === 7 && pc.b.uris[0] === 'spotify:track:tr1', JSON.stringify(pc));
  check('The playing row is marked and the heart shows it’s saved', await waitFor(pg, (r) => r.querySelector('#gsp-main .gsp-row.now')?.dataset.id === 'tr1' && r.querySelector('#gsp-like').getAttribute('aria-pressed') === 'true'));
  await pg.click(sr('#gsp-like'));
  check('The heart removes it from Liked Songs', await until(() => !saved.has('spotify:track:tr1')));
  await pg.waitForTimeout(1300);
  check('The time moves', await R(pg, (r) => r.querySelector('#gsp-cur').textContent !== '0:00'));
  await pg.click(sr('#gsp-next'));
  check('Next', await waitFor(pg, (r) => r.querySelector('#gsp-title').textContent === 'Second Shift'));
  await pg.click(sr('#gsp-pp'));
  check('Pause', await waitFor(pg, (r) => r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Play'));
  await pg.click(sr('#gsp-pp'));
  await pg.click(sr('#gsp-shuffle'));
  check('Shuffle', await waitFor(pg, (r) => r.querySelector('#gsp-shuffle').getAttribute('aria-pressed') === 'true') && last('PUT', '/me/player/shuffle').q.state === 'true');
  await R(pg, (r) => { for (const [id, v] of [['#gsp-seek', 500], ['#gsp-vol', 25]]) { const e = r.querySelector(id); e.value = v; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); } });
  check('Seek and volume reach the player', await until(() => player().evaluate(() => window.__player.s.position > 90000 && window.__volume === 0.25)));

  // ---- 3: search, playlist, album, artist ----
  await pg.click(sr('.gsp-nav[data-sp="search"]'));
  await pg.keyboard.type('street');
  check('Search shows songs, artists, albums and playlists', await waitFor(pg, (r) => { const t = r.querySelector('#gsp-main').innerText; return /Songs/.test(t) && /Artists/.test(t) && /Albums/.test(t) && /Playlists/.test(t); }));
  check('It asks for 10 at a time (Spotify’s limit)', last('GET', '/search').q.limit === '10');
  await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(OUT, '03-search.png') });
  await pg.click(sr('.gsp-more'));
  check('“Show more” adds the next 10 songs', await waitFor(pg, (r) => r.querySelectorAll('#gsp-main .gsp-list .gsp-row').length === 20 && !r.querySelector('.gsp-more')));
  await pg.fill(sr('#gsp-main .gsp-search input'), 'zzz');
  check('Nothing found says so', await waitFor(pg, (r) => /Nothing on Spotify matches “zzz”/.test(r.querySelector('#gsp-main').innerText)));
  await pg.click(sr('.gsp-pl >> nth=0'));
  await waitFor(pg, (r) => r.querySelectorAll('#gsp-main .gsp-row').length === 50);
  await pg.click(sr('#gsp-main .gsp-list .gsp-play >> nth=4'));
  check('A playlist plays as itself, from the song you press', await until(() => { const c = last('PUT', '/me/player/play'); return c.b.context_uri === 'spotify:playlist:pl0' && c.b.offset.uri === 'spotify:track:tr4'; }));
  await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(OUT, '04-playlist.png') });
  await pg.click(sr('#gsp-main .gsp-row [aria-haspopup] >> nth=2'));
  await pg.screenshot({ path: path.join(OUT, '05-song-menu.png') });
  check('No links to Spotify anywhere in the file’s tab', await R(pg, (r) => r.querySelectorAll('#gsp a').length === 0));
  await pg.click(sr('#gsp-pop >> text=Add to a playlist…'));
  const offered = await R(pg, (r) => [...r.querySelectorAll('#gsp-pop button')].map((b) => b.textContent));
  await pg.click(sr('#gsp-pop button >> nth=1'));
  check('Add to a playlist (only your own are offered)', offered.length === 3 && await until(() => last('POST', '/playlists/pl1/items')?.b.uris[0] === 'spotify:track:tr2'), offered.join(' | '));
  await pg.click(sr('#gsp-main .gsp-row [aria-haspopup] >> nth=2'));
  await pg.click(sr('#gsp-pop >> text=Go to artist'));
  check('Artist: songs by them and their albums', await waitFor(pg, (r) => /Quiet Kid/.test((r.querySelector('.gsp-head')?.innerText || '')) && /Albums and singles/.test(r.querySelector('#gsp-main').innerText) && r.querySelectorAll('#gsp-main .gsp-row').length > 0));
  await pg.click(sr('.gsp-card >> nth=0'));
  check('Album opens from the artist', await waitFor(pg, (r) => /Midnight Drive/.test((r.querySelector('.gsp-head')?.innerText || '')) && r.querySelectorAll('#gsp-main .gsp-row').length === 6));
  await pg.click(sr('.gsp-back'));
  check('Back returns to the artist', await waitFor(pg, (r) => /Quiet Kid/.test(r.querySelector('.gsp-head')?.innerText || '')));
  await pg.click(sr('.gsp-pl >> nth=3'));
  check('A playlist Spotify won’t list explains itself and can still play', await waitFor(pg, (r) => /doesn’t let other apps list/.test(r.querySelector('#gsp-main').innerText) && !!r.querySelector('.gsp-acts .primary')));
  for (const [v, re] of [['liked', 'Liked Songs'], ['library', 'Albums'], ['queue', 'Next up']]) {
    await pg.click(sr(`.gsp-nav[data-sp="${v}"]`));
    check(v + ' opens', await waitFor(pg, (r, t) => r.querySelector('#gsp-main').innerText.includes(t), re));
  }

  // ---- 3b: Ask AI plays it, in the file, with the phone's web app closed ----
  const askSent = await musicAI(ctx);
  playArgs = { title: 'glass house', artist: '', kind: 'song' };
  let f = await askFor(pg, 'play glass house');
  let put = last('PUT', '/me/player/play');
  check('Ask AI in the file plays the closest song, then the rest of its album', put.q.device_id === 'tab1' && put.b.offset && put.b.offset.uri === 'spotify:track:tr3' && put.b.context_uri.startsWith('spotify:album:') && f.state === 'playing' && ONLY(f, 'Now playing Glasshouse by Harbor Line on Spotify'), JSON.stringify([put, f]));
  check('…with no link to Spotify in the file', f.links.length === 0);
  check('The model was offered the tool; its one call is enough', askSent[0].tools.some((t) => t.name === 'play_music') && /MUSIC —/.test(askSent[0].instructions) && askSent.length === 1);
  await pg.screenshot({ path: path.join(OUT, '09-ask.png') });
  playArgs = { title: 'glasshouse', kind: 'song', more: true };
  f = await askFor(pg, 'play glasshouse and tell me about it');
  check('When they asked for more than music, the AI goes on to answer', askSent.length === 3 && /^RESULT Now playing “Glasshouse”/.test(f.text), f.text);
  playArgs = { title: 'window seats', kind: 'album' };
  f = await askFor(pg, 'play the album window seats');
  put = last('PUT', '/me/player/play');
  check('An album', put.b.context_uri === 'spotify:album:al1' && !put.b.offset, JSON.stringify([put, f.text]));
  playArgs = { title: playlists[1].name, kind: 'playlist' };
  await askFor(pg, 'play my playlist');
  check('One of their own playlists', last('PUT', '/me/player/play').b.context_uri === playlists[1].uri);
  playArgs = { title: 'glasshouse', kind: 'song', service: 'apple_music' };
  f = await askFor(pg, 'play glasshouse on apple music');
  check('Asked for Apple Music, which isn’t connected: Spotify, and the answer names Spotify', f.state === 'playing' && ONLY(f, 'Now playing Glasshouse by Harbor Line on Spotify'), f.text);
  // Both connected (Apple's status is played here): Spotify is the default.
  const both = env.workerUrl + '/apple/status**';
  let appleAsked = 0;
  await ctx.route(both, (r) => { appleAsked++; return r.fulfill({ headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, contentType: 'application/json', body: JSON.stringify({ ready: true, connected: true, name: 'x', store: 'us' }) }); });
  playArgs = { title: 'paper boats', kind: 'song' };
  f = await askFor(pg, 'play paper boats');
  check('With both connected it goes to Spotify, without asking', appleAsked > 0 && f.state === 'playing' && ONLY(f, 'Now playing Paper Boats by The Lanterns on Spotify'), appleAsked + ' ' + f.text);
  await ctx.unroute(both);
  // The queue and the buttons, asked for in words: one plain line each.
  const asked = async (words, ...calls_) => { playArgs = calls_; const n = askSent.length, r = await askFor(pg, words); return { ...r, line: r.text.split('\n\n')[0].split('\ngpt-')[0], sent: askSent.length - n }; };
  const playsBefore = calls.filter((c) => c.p === '/me/player/play').length;
  f = await asked('add glass house to the queue', ['queue_music', { title: 'glass house', kind: 'song' }]);
  put = last('POST', '/me/player/queue');
  check('“Add … to the queue”: queued on Spotify, nothing stops, one line, no card', put.q.uri === 'spotify:track:tr3' && put.q.device_id === 'tab1' && calls.filter((c) => c.p === '/me/player/play').length === playsBefore && f.line === 'Added Glasshouse by Harbor Line to the queue on Spotify' && !f.card && f.sent === 1, JSON.stringify([put, f]));
  await pg.screenshot({ path: path.join(OUT, '09b-queue.png') });
  f = await asked('queue paper boats and glasshouse', ['queue_music', { title: 'paper boats', kind: 'song' }], ['queue_music', { title: 'glasshouse', kind: 'song' }]);
  check('Two at once: a line for each', /^Added Paper Boats by The Lanterns to the queue on Spotify\s+Added Glasshouse by Harbor Line to the queue on Spotify/.test(f.text) && f.sent === 1, f.text);
  f = await asked('queue the album window seat', ['queue_music', { title: 'window seats', kind: 'album' }]);
  check('An album goes in song by song', calls.filter((c) => c.p === '/me/player/queue' && c.m === 'POST').length === 9 && /^Added Window Seat/.test(f.line), f.line);
  f = await asked('add zzz to the queue', ['queue_music', { title: 'zzz', kind: 'song' }]);
  check('Nothing like it: nothing is added, and it says so', /Nothing was added to the queue: Spotify has nothing like “zzz”/.test(f.text), f.text);
  f = await asked('turn on shuffle', ['music_control', { action: 'shuffle_on' }]);
  check('Shuffle on', last('PUT', '/me/player/shuffle').q.state === 'true' && f.line === 'Shuffle is on in Spotify' && f.sent === 1, f.text);
  f = await asked('shuffle off and repeat', ['music_control', { action: 'shuffle_off' }], ['music_control', { action: 'repeat_all' }]);
  check('Shuffle off and repeat on together', last('PUT', '/me/player/shuffle').q.state === 'false' && last('PUT', '/me/player/repeat').q.state === 'context' && /^Shuffle is off in Spotify\s+Repeat is on in Spotify/.test(f.text), f.text);
  f = await asked('repeat this song', ['music_control', { action: 'repeat_one' }]);
  check('Repeat this song', last('PUT', '/me/player/repeat').q.state === 'track' && f.line === 'Repeating Paper Boats by The Lanterns on Spotify', f.text);
  f = await asked('repeat off', ['music_control', { action: 'repeat_off' }]);
  check('Repeat off', last('PUT', '/me/player/repeat').q.state === 'off' && f.line === 'Repeat is off in Spotify', f.text);
  f = await asked('volume 40', ['music_control', { action: 'volume', volume: 40 }]);
  check('Volume', f.line === 'Spotify volume is 40%' && await R(pg, (r) => r.querySelector('#gsp-vol').value) === '40', f.text);
  f = await asked('pause', ['music_control', { action: 'pause' }]);
  check('Pause', f.line === 'Paused Paper Boats by The Lanterns on Spotify' && await R(pg, (r) => /Play/.test(r.querySelector('#gsp-pp').getAttribute('aria-label') || r.querySelector('#gsp-pp').title)), f.text);
  f = await asked('keep going', ['music_control', { action: 'resume' }]);
  check('Resume', f.line === 'Now playing Paper Boats by The Lanterns on Spotify', f.text);
  f = await asked('skip', ['music_control', { action: 'next' }]);
  check('Skip names the song that plays now', /^Now playing (?!Paper Boats).+ on Spotify$/.test(f.line), f.text);
  f = await asked('shuffle, and what is a haiku?', ['music_control', { action: 'shuffle_on', more: true }]);
  check('Asked for more than music: the AI goes on', f.sent === 2 && /^RESULT Shuffle is on in Spotify/.test(f.text), f.text);
  playArgs = { title: 'glasshouse', kind: 'song', device: 'my phone' };
  f = await askFor(pg, 'play glasshouse on my phone');
  check('On a device they name', last('PUT', '/me/player/play').q.device_id === 'phone1' && /on Ivan’s phone/.test(f.card), f.card);
  await pg.waitForTimeout(1200);
  f = await asked('add paper boats to the queue', ['queue_music', { title: 'paper boats', kind: 'song' }]);
  check('Playing on the phone, the queue is the phone’s', last('POST', '/me/player/queue').q.device_id === 'phone1' && f.line === 'Added Paper Boats by The Lanterns to the queue on Spotify', JSON.stringify([last('POST', '/me/player/queue').q, f.text]));
  playArgs = { title: 'glasshouse', kind: 'song', device: 'here' };
  await askFor(pg, 'play it here');
  check('…and back here', last('PUT', '/me/player/play').q.device_id === 'tab1');
  playArgs = { title: 'zzz', kind: 'song' };
  const before = calls.filter((c) => c.p === '/me/player/play').length;
  f = await askFor(pg, 'play zzz');
  check('Nothing like it: nothing plays, and it says so', /has nothing like “zzz”/.test(f.text) && !f.card && calls.filter((c) => c.p === '/me/player/play').length === before, f.text);
  await openTab(pg);

  // ---- 4: another device ----
  await pg.click(sr('#gsp-dev'));
  await waitFor(pg, (r) => /phone/.test(r.querySelector('#gsp-pop').innerText));
  await pg.screenshot({ path: path.join(OUT, '06-devices.png') });
  await pg.click(sr('#gsp-pop >> text=Ivan’s phone'));
  check('Playback moves to the phone and the bar follows it', await waitFor(pg, (r) => /on Ivan’s phone/.test(r.querySelector('#gsp-artist').textContent) && r.querySelector('#gsp-title').textContent === 'Glasshouse' && r.querySelector('#gsp-status').textContent === ''), await R(pg, (r) => r.querySelector('#gsp-status').textContent));
  await pg.click(sr('#gsp-pp'));
  check('Buttons then control the phone', await until(() => last('PUT', '/me/player/pause')?.q.device_id === 'phone1'));

  await R(pg, (r) => { if (r.querySelector('.gpa-panel').classList.contains('gpa-sidebar-hidden')) r.querySelector('#gpa-sidebar-toggle').click(); });
  await pg.waitForTimeout(400);
  await pg.screenshot({ path: path.join(OUT, '08-sidebar.png') });
  await R(pg, (r) => r.querySelector('#gpa-sidebar-toggle').click());

  // ---- 5: small window, other tabs, disconnect ----
  await pg.setViewportSize({ width: 390, height: 780 });
  await pg.click(sr('.gsp-nav[data-sp="home"]'));
  await waitFor(pg, (r) => /Your playlists/.test(r.querySelector('#gsp-main').innerText));
  await pg.waitForTimeout(700);
  await pg.screenshot({ path: path.join(OUT, '07-phone-size.png') });
  const fit = await R(pg, (r) => { const g = r.querySelector('.gsp'), m = r.querySelector('#gsp-main'); return { over: Math.max(g.scrollWidth - g.clientWidth, m.scrollWidth - m.clientWidth), main: m.clientHeight, bar: Math.round(r.querySelector('#gsp-bar').getBoundingClientRect().bottom), vh: innerHeight }; });
  check('Fits a phone-size window', fit.over <= 1 && fit.main > 250 && fit.bar <= fit.vh, JSON.stringify(fit));
  await pg.setViewportSize({ width: 1200, height: 820 });
  await R(pg, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click());
  check('The player stays alive on other tabs', !!player());
  await R(pg, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  pg.once('dialog', (d) => d.accept());
  await pg.click(sr('#gsp-off'));
  check('Disconnect forgets the sign-in and stops the player', await waitFor(pg, (r) => /Connect Spotify on your phone/.test(r.querySelector('#gsp-gate').innerText)) && await until(() => !player()));
  check('Every Spotify call used the account’s own token', calls.every((c) => c.auth === 'Bearer acc'), calls.length + ' calls');
  // The console's own fonts and weather come from elsewhere; Spotify never does.
  const direct = went.filter((u) => /^(?:https?|wss?):/.test(u) && /spotify|scdn|akamaized/.test(new URL(u).host)), carried = went.filter((u) => /\/spotify\//.test(new URL(u).pathname));
  check('The file never contacted Spotify itself: all of it went through the Worker', carried.length > 50 && direct.length === 0 && carried.every((u) => new URL(u).host === new URL(env.workerUrl).host), carried.length + ' Spotify requests through the Worker, ' + direct.length + ' direct');
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 600)); }
finally { await browser.close(); await env.close(); scriptHost.close?.(); dealer.close(); srv.close(); srv.closeAllConnections?.(); }
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
