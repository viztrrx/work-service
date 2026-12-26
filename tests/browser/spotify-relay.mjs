// The Spotify player carried by the Worker, under a bad connection, and its
// equalizer. The real Worker (workerd) and a real browser, with a stand-in
// Spotify whose sound server drops, stalls and breaks off on request. The
// stand-in player asks for sound the way Spotify's does (XMLHttpRequest with a
// Range) and plays a really encrypted song (ClearKey instead of Widevine).
//   node tests/browser/spotify-relay.mjs
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { launch, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';

const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await new Promise((r) => setTimeout(r, 50)); } };

// ---- Sound to play ----------------------------------------------------------------
// One tone per band of the equalizer in both ears, and one (700 Hz) only left.
const BANDS = [60, 150, 400, 1000, 2400, 15000], RATE = 48000, SECS = 40;
const wav = (() => {
  const n = RATE * SECS, b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  const loop = RATE;   // every tone fits a second, so one second repeats
  const one = Buffer.alloc(loop * 4);
  for (let i = 0; i < loop; i++) {
    const t = (2 * Math.PI * i) / RATE, both = BANDS.reduce((s, f, k) => s + 0.12 * Math.sin(f * t + k), 0);
    one.writeInt16LE(Math.round((both + 0.12 * Math.sin(700 * t)) * 32767), i * 4); one.writeInt16LE(Math.round(both * 32767), i * 4 + 2);
  }
  for (let s = 0; s < SECS; s++) one.copy(b, 44 + s * loop * 4);
  return b;
})();
const locked = fs.readFileSync(path.join(ROOT, 'tests/browser/fixtures/protected-tone.webm'));   // 16 s of 1 kHz, encrypted
const KEY = '76a6c65c5ea762046bd749a2e632ccbb', KID = 'a7e61c373e219033c21091fa607bf3b8';
const bytes = Buffer.from(Uint8Array.from({ length: 200000 }, (_, i) => (i * 31) % 253));
const FILES = { tones: ['audio/wav', wav], locked: ['audio/webm', locked], bytes: ['audio/mp4', bytes] };

// ---- Stand-in Spotify -----------------------------------------------------------
const OUTER = `(function(){function P(o){this.o=o;this.l={};window.__player=this;}
  P.prototype={addListener:function(n,f){this.l[n]=f;},connect:function(){return Promise.resolve(true);},setVolume:function(){},activateElement:function(){},getCurrentState:function(){return Promise.resolve(null);}};
  window.Spotify={Player:P};
  var f=document.createElement('iframe');f.src='https://sdk.scdn.co/embedded/index.html';f.allow='encrypted-media; autoplay';f.onload=function(){window.onSpotifyWebPlaybackSDKReady();window.__up=true;};document.body.appendChild(f);})();`;
const INNER = `
  // What reaches the speakers, per ear: read next to every way out.
  var connect=AudioNode.prototype.connect;window.__ears=[];
  AudioNode.prototype.connect=function(to){
    if(to instanceof AudioDestinationNode){var c=to.context,s=c.createChannelSplitter(2),m=c.createGain();m.channelCount=2;m.channelCountMode='explicit';connect.call(this,m);connect.call(m,s);
      window.__ears=[0,1].map(function(i){var a=c.createAnalyser();a.fftSize=32768;connect.call(s,a,i);return a;});}
    return connect.apply(this,arguments);
  };
  window.level=function(hz){return window.__ears.map(function(a){var d=new Float32Array(a.fftSize);a.getFloatTimeDomainData(d);var re=0,im=0,n=d.length,w=0;for(var i=0;i<n;i++){var h=.5-.5*Math.cos(2*Math.PI*i/n),p=2*Math.PI*hz*i/a.context.sampleRate;w+=h;re+=d[i]*h*Math.cos(p);im+=d[i]*h*Math.sin(p);}return 2*Math.sqrt(re*re+im*im)/w;});};
  window.peak=function(){return Math.max.apply(null,window.__ears.map(function(a){var d=new Float32Array(a.fftSize);a.getFloatTimeDomainData(d);return d.reduce(function(m,x){return Math.max(m,Math.abs(x));},0);}));};
  // One request for sound, as Spotify's player makes it, with everything it hears written down.
  window.ask=function(url,o){o=o||{};return new Promise(function(done){
    var x=new XMLHttpRequest(),log=[];window.__x=x;
    x.open(o.method||'GET',url,true);
    ['error','abort','timeout','load','loadstart'].forEach(function(t){x['on'+t]=function(){log.push(t);};});
    x.onreadystatechange=function(){log.push('rs'+x.readyState);};
    x.onloadend=function(){log.push('loadend');var b=x.response?new Uint8Array(x.response):null;setTimeout(function(){done({log:log.filter(function(t,i){return t!==log[i-1];}).join(' '),status:x.status,size:b?b.length:0,sum:b?b.reduce(function(s,v,i){return (s+v*(i%97+1))%1000003;},0):0,text:b&&b.length<200?String.fromCharCode.apply(null,b):''});},50);};
    x.responseType='arraybuffer';if(o.timeout)x.timeout=o.timeout;
    if(o.range)x.setRequestHeader('Range','bytes='+o.range);if(o.head)x.setRequestHeader('X-Client',o.head);
    x.send(o.body);if(o.abort)setTimeout(function(){x.abort();},o.abort);
  });};
  var b64=function(h){return btoa(String.fromCharCode.apply(null,h.match(/../g).map(function(x){return parseInt(x,16);}))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');};
  window.play=async function(what){
    if(window.el)window.el.pause();
    var el=window.el=document.createElement('video');
    if(what==='tones'){el.src=URL.createObjectURL(await (await fetch('https://audio-ak.spotifycdn.com/audio/tones')).blob());await el.play();return;}
    var kid=b64('${KID}'),mime='audio/webm; codecs="opus"';
    var keys=await(await navigator.requestMediaKeySystemAccess('org.w3.clearkey',[{initDataTypes:['webm','keyids'],audioCapabilities:[{contentType:mime}]}])).createMediaKeys();
    await el.setMediaKeys(keys);var s=keys.createSession();
    s.addEventListener('message',function(){s.update(new TextEncoder().encode(JSON.stringify({keys:[{kty:'oct',k:b64('${KEY}'),kid:kid}],type:'temporary'})));});
    await s.generateRequest('keyids',new TextEncoder().encode(JSON.stringify({kids:[kid]})));
    var ms=new MediaSource();el.src=URL.createObjectURL(ms);await new Promise(function(r){ms.onsourceopen=r;});
    var sb=ms.addSourceBuffer(mime),x=new XMLHttpRequest();
    x.open('GET','https://audio-ak.spotifycdn.com/audio/locked');x.responseType='arraybuffer';x.setRequestHeader('Range','bytes=0-${locked.length - 1}');
    await new Promise(function(r){x.onload=r;x.send();});
    sb.appendBuffer(x.response);await new Promise(function(r){sb.onupdateend=r;});if(what==='locked')ms.endOfStream();   // 'dry': it runs out and waits for more
    await el.play();
  };`;
const seen = [];
let trick = null;   // (name, n, from, to, response) → true when it dealt with the answer
const srv = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x'), m = /^\/h\/(\w+)(\/.*)$/.exec(u.pathname), bits = []; for await (const c of rq) bits.push(c);
  const send = (o, status = 200, type = 'application/json', more = {}) => { rs.writeHead(status, { 'Content-Type': type, ...more }); rs.end(typeof o === 'string' || Buffer.isBuffer(o) ? o : JSON.stringify(o)); };
  if (u.pathname === '/api/token') return send({ access_token: 'acc', refresh_token: 'ref', expires_in: 3600 });
  if (u.pathname === '/v1/me') return send({ id: 'me1', display_name: 'Ivan', product: 'premium' });
  if (!m) return send('?', 404, 'text/plain');
  const [, host, at] = m;
  seen.push({ host, at, method: rq.method, range: rq.headers.range || '', head: rq.headers['x-client'] || '', body: Buffer.concat(bits).toString() });
  if (host === 'sdk') return at === '/spotify-player.js' ? send(OUTER, 200, 'text/javascript') : at === '/embedded/index.js' ? send(INNER, 200, 'text/javascript') : send('<!DOCTYPE html><html><head><title>x</title></head><body><script src="index.js"></script></body></html>', 200, 'text/html');
  if (host === 'api') return send(Buffer.concat(bits).toString() || 'none', 200, 'application/octet-stream');
  const name = at.split('/').pop(), [type, all] = FILES[name] || FILES.bytes, r = /bytes=(\d+)-(\d*)/.exec(rq.headers.range || '');
  const from = r ? Number(r[1]) : 0, to = r && r[2] ? Math.min(Number(r[2]), all.length - 1) : all.length - 1, n = seen.filter((x) => x.at === at).length;
  const head = { 'Content-Length': to - from + 1, 'Accept-Ranges': 'bytes', ETag: '"' + name + '"', ...(r ? { 'Content-Range': `bytes ${from}-${to}/${all.length}` } : {}) };
  if (trick && trick(name, n, () => rs.writeHead(r ? 206 : 200, { 'Content-Type': type, ...head }), all.subarray(from, to + 1), rs)) return;
  send(all.subarray(from, to + 1), r ? 206 : 200, type, head);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`, TOKEN = 'test-admin-token-0123456789abcdef';
const env = await startEnv({ extraEnv: { ADMIN_TOKEN: TOKEN, SPOTIFY_CLIENT_ID: 'cid', SPOTIFY_CLIENT_SECRET: 'sec', SPOTIFY_API: base + '/v1', SPOTIFY_ACCOUNTS: base, SPOTIFY_RELAY_TEST: ['sdk.scdn.co=/h/sdk', 'audio-ak.spotifycdn.com=/h/cdn', 'api.spotify.com=/h/api'].map((x) => x.replace('=', '=' + base)).join(',') } });
const W = env.workerUrl;

// Connect the owner's account, and get the player's address.
const own = { Authorization: 'Bearer ' + TOKEN, Origin: W };
const { url: startUrl } = await (await fetch(W + '/spotify/link?user=ivan', { method: 'POST', headers: { ...own, 'Content-Type': 'application/json' }, body: '{}' })).json();
let r = await fetch(startUrl), page0 = await r.text();
const nonce = /name="page" value="([^"]+)"/.exec(page0)[1];
r = await fetch(startUrl, { method: 'POST', redirect: 'manual', headers: { Cookie: '__Host-sp_page=' + nonce, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'page=' + nonce });
await fetch(W + '/spotify/callback?code=good&state=' + new URL(r.headers.get('Location')).searchParams.get('state'), { headers: { Cookie: r.headers.get('Set-Cookie').split(';')[0] } });
const link = async () => (await (await fetch(W + '/spotify/player-link?user=ivan', { headers: own })).json()).url;

const browser = await launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
// The player page by itself; what it would tell the console ends up in __told.
async function player() {
  const ctx = await browser.newContext(), pg = await ctx.newPage();
  pg.errors = []; pg.on('pageerror', (e) => pg.errors.push(String(e)));
  await pg.addInitScript(() => { window.__told = []; addEventListener('message', (e) => { if (e.data && e.data.saintsSpotify) __told.push(e.data); }); });
  await pg.goto(await link());
  await pg.waitForFunction(() => window.__up === true, null, { timeout: 15000 });
  pg.inner = pg.frames().find((f) => /embedded\/index\.html/.test(f.url()));
  pg.tell = (what, value) => pg.evaluate(([w, v]) => window.postMessage({ saintsSpotifyDo: w, value: v }, '*'), [what, value]);
  pg.told = (type) => pg.evaluate((t) => window.__told.filter((x) => x.type === t).map((x) => x.data), type);
  pg.state = (o) => pg.evaluate((s) => window.__player.l.player_state_changed(s), { paused: false, position: 0, duration: 60000, shuffle: false, repeat_mode: 0, playback_quality: 'HIGH', track_window: { current_track: { id: 'a', uri: 'spotify:track:a', name: 'A' } }, ...o });
  return pg;
}
const SOUND = 'https://audio-ak.spotifycdn.com/audio/';
const sum = (b) => b.reduce((s, v, i) => (s + v * (i % 97 + 1)) % 1000003, 0);
const GOOD = 'loadstart rs2 rs3 rs4 load loadend';

async function connection() {
  const pg = await player(), ask = (url, o) => pg.inner.evaluate(([u, x]) => window.ask(u, x), [url, o]);
  let hits = 0, left = 0;
  await pg.route(/\/audio\/|\/h2\//, (route) => { hits++; if (left > 0) { left--; return route.abort('connectionreset'); } return route.continue(); });
  let a = await ask(SOUND + 'a1', { range: '100-50099' });
  check('Sound arrives through the Worker, byte for byte', a.status === 206 && a.size === 50000 && a.sum === sum(bytes.subarray(100, 50100)) && a.log === GOOD, JSON.stringify(a));

  left = 2; hits = 0;
  a = await ask(SOUND + 'a2', { range: '100-50099', head: 'kept' });
  check('A dropped connection: asked again without the player noticing', a.log === GOOD && a.sum === sum(bytes.subarray(100, 50100)) && hits === 3, JSON.stringify([a.log, hits]));
  check('…the same request, with its headers', seen.some((x) => /a2$/.test(x.at) && x.range === 'bytes=100-50099' && x.head === 'kept'));

  left = 99; hits = 0;
  a = await ask(SOUND + 'a3', { range: '0-99' });
  check('Really no connection: after four tries the player is told, once', a.log === 'loadstart rs4 error loadend' && a.status === 0 && hits === 4, JSON.stringify([a.log, hits]));

  hits = 0;
  a = await ask(SOUND + 'a4', { range: '0-99', abort: 150 });
  await pg.waitForTimeout(1600);
  check('The player changes its mind between two tries: told right away, and nothing more is asked', a.log === 'loadstart rs4 abort loadend' && hits === 1, JSON.stringify([a.log, hits]));
  left = 0;
  a = await pg.inner.evaluate(async (u) => { const first = window.ask(u, { range: '0-99' }); await first; const x = window.__x; return new Promise((res) => { x.open('GET', u); x.onload = () => res([x.status, x.response.byteLength]); x.setRequestHeader('Range', 'bytes=0-9'); x.send(); }); }, SOUND + 'a5');
  check('A request object used twice still works', a[0] === 206 && a[1] === 10, String(a));

  left = 1; hits = 0;
  a = await ask('https://api.spotify.com/h2/state', { method: 'POST', body: 'once' });
  check('Something that isn’t safe to send twice is not', /error/.test(a.log) && hits === 1, JSON.stringify([a.log, hits]));
  left = 1; hits = 0;
  a = await ask('https://api.spotify.com/h2/widevine-license', { method: 'POST', body: 'challenge' });
  check('A licence is, with what was in it', a.text === 'challenge' && hits === 2 && a.log === GOOD, JSON.stringify([a, hits]));
  const slow = await pg.inner.evaluate(() => [navigator.connection && navigator.connection.downlink, !!(navigator.connection && Object.getOwnPropertyDescriptor(NetworkInformation.prototype, 'downlink'))]);
  check('The first song doesn’t start in low quality because the browser guesses low', slow[0] === null || slow[0] >= 1.5, String(slow));
  check('No errors in the player’s page', !pg.errors.length, pg.errors.join(' | '));
  await pg.context().close();
}

async function timeouts() {
  const pg = await player(), ask = (url, o) => pg.inner.evaluate(([u, x]) => window.ask(u, x), [url, o]);
  let hits = 0;
  await pg.route(/\/audio\/t1/, () => { hits++; });   // never answered
  let a = await ask(SOUND + 't1', { range: '0-99', timeout: 400 });
  check('The player’s own time limit still counts', a.log === 'loadstart rs4 timeout loadend' && hits === 1, JSON.stringify([a.log, hits]));
  let quiet = 0;
  await pg.route(/\/audio\/t2/, (route) => { if (++quiet === 1) return; return route.continue(); });
  const t = Date.now();
  a = await ask(SOUND + 't2', { range: '0-49999' });
  const took = Date.now() - t;
  check('A connection that went dead without a word is given up after 11 s, and the sound still comes', a.log === GOOD && a.sum === sum(bytes.subarray(0, 50000)) && quiet === 2 && took > 10000 && took < 15000, JSON.stringify([a.log, quiet, took]));
  await pg.context().close();
}

async function broken() {
  const pg = await player(), ask = (url, o) => pg.inner.evaluate(([u, x]) => window.ask(u, x), [url, o]);
  trick = (name, n, head, part, rs) => {
    if (name === 'cut' && n <= 5) { head(); rs.write(part.subarray(0, 20000)); setTimeout(() => rs.destroy(), 60); return true; }   // breaks off
    if (name === 'stall' && n === 1) { head(); rs.write(part.subarray(0, 30000)); return true; }   // goes quiet
    if (name === 'mute' && n === 1) return true;   // never answers
    if (name === 'busy' && n <= 2) { rs.writeHead(503); rs.end('busy'); return true; }
    return false;
  };
  const whole = sum(bytes), all = '0-' + (bytes.length - 1);
  const [cut, stall, mute, busy] = await Promise.all(['cut', 'stall', 'mute', 'busy'].map(async (n) => { const t = Date.now(), a = await ask(SOUND + n, { range: all }); return { ...a, ms: Date.now() - t, asked: seen.filter((x) => x.at === '/audio/' + n).map((x) => x.range) }; }));
  check('Spotify’s server breaks off five times in one piece: mended on the way, every byte once', cut.sum === whole && cut.log === GOOD && cut.asked.length === 6 && /^bytes=20000-/.test(cut.asked[1]), JSON.stringify(cut));
  check('It goes quiet halfway: the rest is there within 6 s', stall.sum === whole && stall.ms < 6000 && stall.asked.length === 2 && /^bytes=30000-/.test(stall.asked[1]), JSON.stringify(stall));
  check('It doesn’t answer: asked again after 4 s, before the player runs dry', mute.sum === whole && mute.ms < 6000 && mute.asked.length === 2, JSON.stringify(mute));
  check('It’s busy for a moment: asked again at once', busy.sum === whole && busy.ms < 2500, JSON.stringify(busy));
  trick = null;
  await pg.context().close();
}

const db = (a, b) => 20 * Math.log10(a / b);
async function equalizer() {
  const pg = await player();
  await pg.inner.evaluate(() => window.play('tones'));
  await pg.waitForTimeout(400);
  check('Equalizer off: the sound isn’t touched at all', await pg.inner.evaluate(() => window.__ears.length) === 0 && (await pg.told('eq')).length === 0);
  const levels = async () => { await pg.waitForTimeout(1200); return pg.inner.evaluate((b) => ({ l: b.map((f) => window.level(f)[0]), r: window.level(700)[1], left: window.level(700)[0], peak: window.peak() }), BANDS); };
  await pg.tell('eq', { on: true, gains: [0, 0, 0, 0, 0, 0], mono: false });
  check('Turned on while a song plays: the sound goes through it, without a stop', await until(async () => (await pg.told('eq')).includes('on')) && await pg.inner.evaluate(() => !window.el.paused));
  const flat = await levels();
  check('Flat changes nothing', flat.l.every((v) => Math.abs(db(v, 0.12)) < 0.2) && flat.r < 0.002 && Math.abs(db(flat.left, 0.12)) < 0.2, JSON.stringify(flat));
  const bad = [];
  for (let i = 0; i < 6; i++) {
    await pg.tell('eq', { on: true, gains: BANDS.map((_, k) => (k === i ? -8 : 0)), mono: false });
    const now = await levels(), got = db(now.l[i], flat.l[i]), far = now.l.map((v, k) => db(v, flat.l[k])).filter((_, k) => Math.abs(k - i) > 1);
    if (got > -6.4 || got < -9 || far.some((x) => Math.abs(x) > 1.6)) bad.push([BANDS[i], got.toFixed(1), far.map((x) => x.toFixed(1))]);
  }
  check('Each slider moves its own band by what it says, and leaves the far ones alone', !bad.length, JSON.stringify(bad));
  await pg.tell('eq', { on: true, gains: [12, 6, 0, 0, 6, 12], mono: false });
  const loud = await levels();
  check('Raised to the top: more bass and treble next to the middle, and never louder than the song (no crackling)', db(loud.l[0], loud.l[3]) > 9 && db(loud.l[5], loud.l[3]) > 9 && loud.peak <= flat.peak * 1.02 && loud.l.every((v) => v <= 0.125), JSON.stringify([flat.peak, loud]));
  await pg.tell('eq', { on: false, gains: [12, 6, 0, 0, 6, 12], mono: true });
  const mono = await levels();
  check('Mono: both ears get both sides, with the equalizer off', Math.abs(db(mono.r, mono.left)) < 0.1 && Math.abs(db(mono.r, 0.06)) < 0.3 && mono.l.every((v) => Math.abs(db(v, 0.12)) < 0.3), JSON.stringify(mono));
  await pg.tell('eq', { on: false, gains: [12, 6, 0, 0, 6, 12], mono: false });
  const back = await levels();
  check('Off again: as it was', back.l.every((v, i) => Math.abs(db(v, flat.l[i])) < 0.2) && back.r < 0.002, JSON.stringify(back));
  await pg.tell('eq', { on: true, gains: [99, 'x', null, -99], mono: false });
  const odd = await levels();
  check('Nonsense settings do no harm', odd.peak > 0 && odd.peak <= flat.peak * 1.02 && !pg.errors.length, JSON.stringify([odd, pg.errors]));
  await pg.context().close();
}

async function guarded() {
  const pg = await player();
  await pg.tell('eq', { on: true, gains: [0, 0, 0, 0, 0, 0], mono: false });
  await pg.inner.evaluate(() => window.play('locked'));
  const on = await until(async () => (await pg.told('eq')).includes('on'));
  await pg.waitForTimeout(900);
  const before = await pg.inner.evaluate(() => window.level(1000)[0]);
  await pg.tell('eq', { on: true, gains: [0, 0, 0, -12, 0, 0], mono: false });
  await pg.waitForTimeout(1200);
  const after = await pg.inner.evaluate(() => [window.level(1000)[0], !!window.el.mediaKeys, window.el.error && window.el.error.message]);
  check('A protected song goes through the equalizer too, and stays protected', on && before > 0.02 && db(after[0], before) < -10 && db(after[0], before) > -13 && after[1] && !after[2], JSON.stringify([on, before, after]));
  await pg.context().close();
}

async function silent() {
  const pg = await player();
  await pg.inner.evaluate(() => { AnalyserNode.prototype.getFloatTimeDomainData = function (a) { a.fill(0); }; });   // a browser that gives nothing out
  await pg.tell('eq', { on: true, gains: [3, 0, 0, 0, 0, 0], mono: false });
  await pg.inner.evaluate(() => window.play('tones'));
  check('A browser that gives out no protected sound is found out within 8 s', await until(async () => (await pg.told('eq')).includes('silent'), 8500), JSON.stringify(await pg.told('eq')));
  await pg.context().close();
}

async function moving() {
  const pg = await player();
  await pg.inner.evaluate(() => window.play('dry'));   // 16 s, then nothing more comes
  await pg.state({});
  check('The quality Spotify plays in is passed on', (await until(async () => (await pg.told('state')).at(-1))).quality === 'HIGH');
  await pg.waitForTimeout(6500);
  let b = await pg.told('beat');
  check('While the sound moves, it says so and nothing is behind', b.length >= 2 && b.every((x) => x.moving && x.behind < 300 && x.uri === 'spotify:track:a'), JSON.stringify(b));
  await pg.waitForTimeout(16000);
  b = await pg.told('beat');
  check('Once the sound has run dry, it says that too, and how far the clock is ahead', b.at(-1).moving === false && b.at(-1).behind > 3000, JSON.stringify(b.slice(-3)));
  await pg.state({ position: 5000 });
  await pg.waitForTimeout(2500);
  check('A new position from Spotify starts the count again', (await pg.told('beat')).at(-1).behind < 3000);
  await pg.state({ paused: true });
  const n = (await pg.told('beat')).length; await pg.waitForTimeout(4200);
  check('Paused: nothing to report', (await pg.told('beat')).length === n);
  await pg.context().close();
}

const parts = { connection, timeouts, broken, equalizer, guarded, silent, moving };
try { await Promise.all(Object.entries(parts).map(([n, f]) => f().catch((e) => check(n + ' ran to the end', false, String(e && e.stack).slice(0, 600))))); }
finally { await browser.close(); srv.close(); await env.close(); }
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
