// The Spotify tab in the downloaded file: built pointed at worker.js in
// workerd, opened as file:// in Chromium, against a stand-in for Spotify
// (sign-in page, Web API, Web Playback SDK and cover art; the real service
// can't be reached from tests).
//   node tests/browser/spotify.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { launch, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';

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
let phonePlaying = false;
const SDK = `(function(){var ch=new BroadcastChannel('fake-spotify');function P(o){var self=this;this.o=o;this.l={};this.s=null;window.__player=this;
  ch.onmessage=function(e){var d=e.data;if(d.play){self.q=d.play;self.i=d.i||0;self.load(false);}if(d.gone){self.s=null;self.emit('player_state_changed',null);}if(d.shuffle!==undefined&&self.s){self.s.shuffle=d.shuffle;self.push();}};}
  P.prototype={addListener:function(n,f){this.l[n]=f;},emit:function(n,d){this.l[n]&&this.l[n](d);},
  connect:function(){var s=this;this.o.getOAuthToken(function(t){window.__token=t;if(!t){s.emit('authentication_error',{message:'no'});return;}setTimeout(function(){s.emit('ready',{device_id:'tab1'});},50);});return Promise.resolve(true);},
  load:function(p){var t=this.q[this.i];this.s={paused:p,position:0,duration:t.duration_ms,shuffle:false,repeat_mode:0,context:{uri:''},track_window:{current_track:t}};this.push();},push:function(){this.emit('player_state_changed',this.s);},
  togglePlay:function(){this.s.paused=!this.s.paused;this.push();},pause:function(){this.s.paused=true;this.push();},resume:function(){this.s.paused=false;this.push();return Promise.resolve();},nextTrack:function(){this.i=(this.i+1)%this.q.length;this.load(false);},previousTrack:function(){this.i=Math.max(0,this.i-1);this.load(false);},
  seek:function(ms){this.s.position=ms;this.push();},setVolume:function(v){window.__volume=v;},activateElement:function(){},getCurrentState:function(){return Promise.resolve(this.s);}};
  window.Spotify={Player:P};window.onSpotifyWebPlaybackSDKReady();})();`;
let onPlay = () => {};
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), q = u.searchParams;
  let body = ''; for await (const c of rq) body += c;
  const send = (o, status = 200, type = 'application/json') => { rs.writeHead(status, { 'Content-Type': type }); rs.end(o === null ? '' : typeof o === 'string' ? o : JSON.stringify(o)); };
  if (u.pathname === '/authorize') return send(`<h1>Fake Spotify</h1><a id="agree" href="${q.get('redirect_uri')}?code=good&state=${encodeURIComponent(q.get('state'))}">Agree</a>`, 200, 'text/html');
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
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
  if (p === '/me/player/devices') return send({ devices: [{ id: 'tab1', name: 'Saints Service' }, { id: 'phone1', name: 'Ivan’s phone' }] });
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
const extraEnv = { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_SDK: base + '/sdk.js', SPOTIFY_IMG_TEST: new URL(base).host };
const env = await startEnv({ extraEnv });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'inherit' });
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const last = (m, p) => calls.filter((c) => c.m === m && c.p === p).at(-1);
const until = async (fn, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

try {
  await fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlist: { on: false, users: [] } }) });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 });
  ctx.setDefaultTimeout(8000);
  const errors = [];
  const pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(pathToFileURL(file).href);
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 20000 });
  await pg.evaluate((u) => { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); }, env.workerUrl);
  await pg.fill(sr('#gpa-login-user'), 'spot' + Date.now().toString(36).slice(-4));
  await pg.fill(sr('#gpa-login-pin'), '246810');
  await pg.click(sr('#gpa-signup-btn'));
  await waitFor(pg, (r) => r.querySelector('#gpa-login').style.display === 'none');
  await pg.waitForTimeout(1200);
  await R(pg, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });

  // ---- 1: connect ----
  const nav = await R(pg, (r) => { const b = r.querySelector('.gpa-dropdown-item[data-tab="spotify"]'); return getComputedStyle(b).display !== 'none'; });
  check('Spotify is in the downloaded file’s sidebar', nav && pg.url().startsWith('file://'));
  await R(pg, (r) => r.querySelector('.gpa-dropdown-item[data-tab="spotify"]').click());
  check('It asks to connect first', await waitFor(pg, (r) => /Connect your Spotify/.test(r.querySelector('#gsp-gate').innerText)));
  await pg.screenshot({ path: path.join(OUT, '01-connect.png') });
  const [popup] = await Promise.all([ctx.waitForEvent('page'), pg.click(sr('#gsp-gate button'))]);
  await popup.waitForSelector('form button');
  check('The window names the account being connected', /spot/.test(await popup.innerText('main')));
  await popup.click('form button');
  await popup.click('#agree');
  check('The file notices and opens the player by itself', await waitFor(pg, (r) => !r.querySelector('#gsp-app').hidden && /Your top songs/.test(r.querySelector('#gsp-main').innerText), null, 15000));
  const player = () => pg.frames().find((f) => f.url().includes('/spotify/player'));
  onPlay = async (d) => { await player().evaluate((x) => { new BroadcastChannel('fake-spotify').postMessage(x); }, d); };
  const info = await player().evaluate(async () => ({ secure: isSecureContext, eme: typeof navigator.requestMediaKeySystemAccess, autoplay: document.featurePolicy ? document.featurePolicy.allowsFeature('autoplay') && document.featurePolicy.allowsFeature('encrypted-media') : null, key: await navigator.requestMediaKeySystemAccess('org.w3.clearkey', [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/webm; codecs="opus"' }] }]).then(() => 'ok', (e) => e.name) }));
  check('Inside the file, the player frame may use protected audio (secure, EME, autoplay)', info.secure && info.eme === 'function' && info.autoplay !== false && info.key === 'ok', JSON.stringify(info));
  await pg.waitForTimeout(900);
  await pg.screenshot({ path: path.join(OUT, '02-home.png') });
  const arts = await R(pg, (r) => [...r.querySelectorAll('#gsp-main img')].filter((i) => i.complete).map((i) => [i.naturalWidth, i.src.includes('/spotify/img?u=')]));
  check('Cover art loads through the Worker', arts.length >= 9 && arts.every(([w, via]) => w === 300 && via), arts.length + ' covers');
  check('Playlist names are shown as text, never run', await pg.evaluate(() => !window.__xss) && await R(pg, (r) => /<img/.test(r.querySelector('#gsp-pls').innerText)));

  // ---- 2: play here ----
  await pg.click(sr('.gsp-list .gsp-play >> nth=1'));
  const playing = await waitFor(pg, (r) => r.querySelector('#gsp-title').textContent === 'Paper Boats' && r.querySelector('#gsp-pp').getAttribute('aria-label') === 'Pause');
  const pc = last('PUT', '/me/player/play');
  check('Pressing a song plays it in this tab, with the rest of the list after it', playing && pc.q.device_id === 'tab1' && pc.b.uris.length === 7 && pc.b.uris[0] === 'spotify:track:tr1', JSON.stringify(pc));
  check('The playing row is marked and the heart shows it’s saved', await waitFor(pg, (r) => r.querySelector('.gsp-row.now')?.dataset.id === 'tr1' && r.querySelector('#gsp-like').getAttribute('aria-pressed') === 'true'));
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
  check('“Show more” adds the next 10 songs', await waitFor(pg, (r) => r.querySelectorAll('.gsp-list .gsp-row').length === 20 && !r.querySelector('.gsp-more')));
  await pg.fill(sr('.gsp-search input'), 'zzz');
  check('Nothing found says so', await waitFor(pg, (r) => /Nothing on Spotify matches “zzz”/.test(r.querySelector('#gsp-main').innerText)));
  await pg.click(sr('.gsp-pl >> nth=0'));
  await waitFor(pg, (r) => r.querySelectorAll('.gsp-row').length === 50);
  await pg.click(sr('.gsp-list .gsp-play >> nth=4'));
  check('A playlist plays as itself, from the song you press', await until(() => { const c = last('PUT', '/me/player/play'); return c.b.context_uri === 'spotify:playlist:pl0' && c.b.offset.uri === 'spotify:track:tr4'; }));
  await pg.waitForTimeout(500);
  await pg.screenshot({ path: path.join(OUT, '04-playlist.png') });
  await pg.click(sr('.gsp-row .gsp-ib >> nth=2'));
  await pg.screenshot({ path: path.join(OUT, '05-song-menu.png') });
  await pg.click(sr('#gsp-pop >> text=Add to a playlist…'));
  const offered = await R(pg, (r) => [...r.querySelectorAll('#gsp-pop button')].map((b) => b.textContent));
  await pg.click(sr('#gsp-pop button >> nth=1'));
  check('Add to a playlist (only your own are offered)', offered.length === 3 && await until(() => last('POST', '/playlists/pl1/items')?.b.uris[0] === 'spotify:track:tr2'), offered.join(' | '));
  await pg.click(sr('.gsp-row .gsp-ib >> nth=2'));
  await pg.click(sr('#gsp-pop >> text=Go to artist'));
  check('Artist: songs by them and their albums', await waitFor(pg, (r) => /Quiet Kid/.test((r.querySelector('.gsp-head')?.innerText || '')) && /Albums and singles/.test(r.querySelector('#gsp-main').innerText) && r.querySelectorAll('.gsp-row').length > 0));
  await pg.click(sr('.gsp-card >> nth=0'));
  check('Album opens from the artist', await waitFor(pg, (r) => /Midnight Drive/.test((r.querySelector('.gsp-head')?.innerText || '')) && r.querySelectorAll('.gsp-row').length === 6));
  await pg.click(sr('.gsp-back'));
  check('Back returns to the artist', await waitFor(pg, (r) => /Quiet Kid/.test(r.querySelector('.gsp-head')?.innerText || '')));
  await pg.click(sr('.gsp-pl >> nth=3'));
  check('A playlist Spotify won’t list explains itself and can still play', await waitFor(pg, (r) => /doesn’t let other apps list/.test(r.querySelector('#gsp-main').innerText) && !!r.querySelector('.gsp-acts .primary')));
  for (const [v, re] of [['liked', 'Liked Songs'], ['library', 'Albums'], ['queue', 'Next up']]) {
    await pg.click(sr(`.gsp-nav[data-sp="${v}"]`));
    check(v + ' opens', await waitFor(pg, (r, t) => r.querySelector('#gsp-main').innerText.includes(t), re));
  }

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
  check('Disconnect forgets the sign-in and stops the player', await waitFor(pg, (r) => /Connect your Spotify/.test(r.querySelector('#gsp-gate').innerText)) && await until(() => !player()));
  check('Every Spotify call used the account’s own token', calls.every((c) => c.auth === 'Bearer acc'), calls.length + ' calls');
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 600)); }
finally { await browser.close(); await env.close(); srv.close(); srv.closeAllConnections?.(); }
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
