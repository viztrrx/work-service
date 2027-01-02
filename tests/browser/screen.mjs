// The owner's own Mac on the console ("screen" in the shell), the whole way: the page, worker.js in workerd, the real
// agent as if on a Mac (tests/fixtures/as-mac.py), with tests/fixtures/screen-mac.mjs in place of the program that films the
// screen: it makes moving pictures, and writes down what it's asked to press. A real Mac: tests/mac/real-screen.py.
//   app    the web app: the set-up's steps, PIN, screen key, pictures, mouse, keys, clipboard, lock and unlock, menus, a
//          connection that breaks, a second device, what the relay could see, an admin
//   file   the downloaded file: the same way in, the speed it reaches, JPEG when there's no video, full screen
//   phone  an iPhone: trackpad and direct, scrolling, zoom, the keyboard and its bar of keys
//   docs   (only when named) the README's pictures, with two that a real Mac of GitHub's gave (tests/fixtures/mac-*.jpg)
//   share  the key reaches the other devices with the PIN; a new key; turned off; and the picture put together from pieces
//   speed  (only when named) where the time goes
//   node tests/browser/screen.mjs [outDir] [app | file | phone | speed]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';
void chromium;

const OUT = path.resolve(process.argv[2] || 'screen-out'), PART = process.argv[3] || '';
fs.mkdirSync(OUT, { recursive: true });
if (!PART) {
  const runs = await Promise.all(['app', 'file', 'phone', 'share'].map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ code, text }));
  })));
  runs.forEach((r) => console.log(r.text.trim()));
  process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
}
const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const results = [], errors = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  [${PART}] ${name}${!ok && detail !== '' ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).replace(/\n/g, ' ⏎ ').slice(-700) : ''}`); };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'test-admin-token-0123456789abcdef', OWNER_CODE = 'owner-code-test-0123456789', PIN = '246810', MACPASS = 'pass wörd 1!';
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'); rs.end(PART === 'file' ? code : pointAtWorker(code, W)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, OWNER_CODE, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
var W = env.workerUrl;
const verifier = (user, pin = PIN) => crypto.pbkdf2Sync(`gpa-server|${user}|${pin}`, 'gpa-server-salt|' + user, 210000, 32, 'sha256').toString('hex');
const post = (p, b, headers = {}) => fetch(W + p, { method: b ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Origin: 'null', ...headers }, body: b && JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));
const admin = (p, b) => post(p, b, { Authorization: 'Bearer ' + TOKEN });

// ---- the Mac ----
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-screen-')), fake = path.join(home, 'fake'); fs.mkdirSync(fake);
const setMac = (o) => { const f = path.join(fake, 'state.json'); let s = {}; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* the first */ } fs.writeFileSync(f + '.new', JSON.stringify({ ...s, ...o })); fs.renameSync(f + '.new', f); };
const macState = () => JSON.parse(fs.readFileSync(path.join(fake, 'state.json'), 'utf8'));
const heard = () => { try { return fs.readFileSync(path.join(fake, 'heard.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { return []; } };
const since = async (f, ms = 350) => { const n = heard().length; await f(); await nap(ms); return heard().slice(n).filter((m) => m.do !== 'want' && m.do !== 'key'); };
const menv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:' + process.env.PATH, HOME: home, SHELL: '/bin/bash', LANG: 'C.UTF-8', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', TZ: 'UTC', AS_MAC_TEXTS: '1', SAINTS_FAKE_SCREEN: fake, SAINTS_NODE: process.execPath };
const MACPY = path.join(ROOT, 'tests/fixtures/as-mac.py'), AGENT = path.join(home, 'saints-agent.py'), cfg = ['--config', path.join(home, 'agent.json'), '--name', 'studio'];
let agent = null, agentLog = '';
function startAgent(args) { agent = spawn('python3', [MACPY, AGENT, ...args, ...cfg], { cwd: home, env: menv, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [agent.stdout, agent.stderr]) s.on('data', (d) => { agentLog += d; }); }
const onMac = (...args) => new Promise((done) => { const c = spawn('python3', [MACPY, AGENT, ...args], { cwd: home, env: menv, stdio: ['ignore', 'pipe', 'pipe'] }); let t = ''; c.stdout.on('data', (d) => { t += d; }); c.stderr.on('data', (d) => { t += d; }); c.on('close', () => done(t)); });

// ---- the page ----
// (speed: no graphics card is imitated either, that only slows it down)
const browser = await launch(PART === 'speed' ? { args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'] } : {});
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const DESK = { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 };
async function open(where, user, opts = DESK, init) {
  const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); ctx.setDefaultTimeout(8000);
  await ctx.addInitScript(([u, safari]) => {
    if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    const set = () => { try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } };
    if (location.protocol === 'file:') { const o = new MutationObserver(() => { o.disconnect(); set(); }); o.observe(document, { childList: true }); } else set();
    // What goes over the line to the relay, as it goes.
    const WS = window.WebSocket; window.__wire = { urls: [], out: [], in: 0, msgs: 0, socks: [] };
    window.WebSocket = class extends WS { constructor(a, b) { super(a, b); if (/\/term\/screen/.test(a)) { window.__wire.urls.push(String(a)); window.__wire.socks.push(this); this.addEventListener('message', (e) => { window.__wire.in += e.data.byteLength; window.__wire.msgs++; }); } } send(d) { if (/\/term\/screen/.test(this.url)) window.__wire.out.push(new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0))); super.send(d); } };
    // Safari draws a video picture whole, whatever part of it is asked for (bugs.webkit.org 260459): imitated where it's to be an iPhone, and in "share".
    if (safari) { const P = CanvasRenderingContext2D.prototype, d = P.drawImage; P.drawImage = function (f, ...a) { return f instanceof VideoFrame && a.length === 8 ? d.call(this, f, ...a.slice(4)) : d.call(this, f, ...a); }; }
  }, [W, PART === 'phone' || PART === 'share']);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(user + ': ' + (e.stack || e))); page.on('console', (m) => { if (m.type() === 'warning' && /screen/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.goto(where); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await page.fill(sr('#gpa-login-user'), user); await page.fill(sr('#gpa-login-pin'), PIN); await page.click(sr('#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in ' + user);
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
  return page;
}
async function shell(page) { await R(page, (r) => { if (r.querySelector('#gsh').hidden) r.querySelector('#gpa-shell').click(); }); await waitFor(page, (r) => / · (owner|admin)$/.test(r.querySelector('.gsh-who').textContent), null, 15000); }
async function cmd(page, line) {
  const n = await R(page, (r) => r.querySelector('.gsh-out').childElementCount);
  await page.fill(sr('.gsh-i'), line); await page.press(sr('.gsh-i'), 'Enter');
  await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true', null, 30000);
  return R(page, (r, k) => [...r.querySelectorAll('.gsh-out > *')].slice(k).filter((e) => !e.matches('.cmd')).map((e) => e.innerText).join('\n'), n);
}
const shot = async (page, name) => { await R(page, (r) => r.querySelectorAll('#gpa-toast-wrap > *, #gpa-spop-wrap > *').forEach((e) => e.remove())).catch(() => {}); await page.screenshot({ path: path.join(OUT, `${PART}-${name}.png`) }); };
const card = (page) => R(page, (r) => { const c = r.querySelector('.gsc-card'); return !c || c.hidden ? '' : ['h2', 'p', '.gsc-err'].map((s) => c.querySelector(s).textContent).join(' | '); });
const title = (page, re, ms) => waitFor(page, (r, s) => { const c = r.querySelector('.gsc-card'); return c && !c.hidden && new RegExp(s).test(c.innerText); }, re, ms);
const state = (page) => R(page, (r) => { const e = r.querySelector('.gsc'); return e && e.dataset.state; });
const live = (page, ms = 12000) => waitFor(page, (r) => { const e = r.querySelector('.gsc'); return e && e.dataset.state === 'on' && r.querySelector('.gsc canvas').width > 100 && r.querySelector('.gsc-num').textContent; }, null, ms);
const num = (page) => R(page, (r) => r.querySelector('.gsc-num').textContent);
const fill = async (page, text) => { await page.fill(sr('.gsc-card form > input'), text); await page.click(sr('.gsc-card .yes')); };
const say = (page) => R(page, (r) => { const s = r.querySelector('.gsc-say'); return s.hidden ? '' : s.innerText; });
// Is there a picture, and does it change?
const pixels = (page) => R(page, (r) => { const c = r.querySelector('.gsc canvas'), x = document.createElement('canvas'); x.width = 32; x.height = 18; const g = x.getContext('2d'); g.drawImage(c, 0, 0, 32, 18); return [...g.getImageData(0, 0, 32, 18).data]; });
const differ = (a, b) => a.reduce((n, v, i) => n + (Math.abs(v - b[i]) > 12 ? 1 : 0), 0);
const box = (page) => R(page, (r) => { const b = r.querySelector('.gsc canvas').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
let KEY = '', asked = 0;   // asked: how often the screen key had to be typed
async function enter(page, name = 'studio') {
  await shell(page); await cmd(page, 'screen ' + name); await title(page, 'Your PIN'); await fill(page, PIN);
  if (await waitFor(page, (r) => { const e = r.querySelector('.gsc'), c = r.querySelector('.gsc-card'); return (e && e.dataset.state === 'on') || (!c.hidden && /The screen key/.test(c.innerText)); }) && /The screen key/.test(await card(page))) { asked++; await fill(page, KEY); }
  return live(page);
}

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  const reg = (user, h = {}) => post('/auth/register', { user, verifier: verifier(user), device: crypto.randomBytes(16).toString('hex') }, h);
  const me = (await reg('ivan', { 'X-GPA-Owner': OWNER_CODE })).token; await reg('ada'); await admin('/admin/user/action', { u: 'ada', action: 'setrole', role: 'admin' });
  setMac({ screen: false, control: false, locked: false, password: MACPASS, hz: 120 });
  fs.writeFileSync(AGENT, await (await fetch(W + '/term/agent.py')).text());
  const file = path.join(home, 'Saints.html');
  if (PART === 'file') fs.writeFileSync(file, await (await fetch(W + '/download/saints-service.html', { headers: { 'X-GPA-Session': me } })).text());
  const p = await open(PART === 'file' ? 'file://' + file : W + '/console/', 'ivan', PART === 'phone' ? { ...PHONES['iPhone 15'], defaultBrowserType: undefined } : { ...DESK, permissions: PART === 'app' ? ['clipboard-read', 'clipboard-write'] : [] }, PART === 'speed' ? () => {
    const D = window.VideoDecoder; window.__dec = { out: 0, ms: [], at: new Map() };
    window.VideoDecoder = class extends D { constructor(o) { super({ ...o, output: (f) => { const t = window.__dec.at.get(f.timestamp); window.__dec.at.delete(f.timestamp); window.__dec.out++; window.__dec.ms.push(performance.now() - t); o.output(f); } }); } decode(c) { window.__dec.at.set(c.timestamp, performance.now()); super.decode(c); } };
    // …and a display with 120 pictures a second, imitated (Chromium without one has 60).
    let at = 0; window.requestAnimationFrame = (f) => { const t = performance.now(); at = Math.max(at > t ? at : 0, Math.ceil(t / (1000 / 120)) * 1000 / 120); return setTimeout(() => f(performance.now()), at - t); }; window.cancelAnimationFrame = clearTimeout;
  } : undefined);
  await shell(p);
  const code = (/code ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(await cmd(p, 'pair studio')) || [])[1];
  startAgent(['--pair', code]); await waitFor(p, (r) => /is paired and connected/.test(r.querySelector('.gsh-out').innerText), null, 20000);

  if (PART === 'app') {
    const not = await cmd(p, 'screen');
    check('Not set up: what to do on the Mac', /isn’t set up on studio yet/.test(not) && not.includes('--screen') && /Waiting for it/.test(not), not);
    await shot(p, 'steps');
  }
  setMac({ screen: true, control: true, ...(PART === 'docs' ? { pictures: { desk: path.join(ROOT, 'tests/fixtures/mac-desk.jpg'), locked: path.join(ROOT, 'tests/fixtures/mac-locked.jpg') } } : {}) });
  const set = await onMac('--screen', ...cfg.slice(0, 2)); KEY = (/YOUR SCREEN KEY:\s+([A-Z0-9-]{24})/.exec(set) || [])[1] || '';
  check('The set-up on the Mac gives a screen key', KEY.length === 24, set);

  if (PART === 'app') {
    check('The page notices when it’s set up', await waitFor(p, (r) => /The screen of studio is ready/.test(r.querySelector('.gsh-out').innerText), null, 15000));
    await cmd(p, 'screen');
    check('It asks for the PIN first', /^Your PIN/.test(await card(p)), await card(p)); await shot(p, 'pin');
    await fill(p, '111111'); await title(p, 'Wrong PIN');
    check('A wrong PIN goes nowhere', /Wrong PIN/.test(await card(p)) && !heard().length, await card(p));
    await fill(p, PIN); await title(p, 'The screen key');
    await fill(p, 'ABCD'); check('Half a key is noticed here', /isn’t a whole screen key/.test(await card(p)), await card(p));
    await fill(p, 'ABCD-EFGH-JKLM-NPQR-STUV'); await title(p, 'isn’t the screen key of this Mac', 15000);
    check('A wrong screen key is turned away by the Mac', /isn’t the screen key of this Mac/.test(await card(p)) && !heard().length, await card(p)); await shot(p, 'key');
    await fill(p, KEY.toLowerCase());
  } else { check('screen: PIN, key and there it is', await enter(p), (await card(p)) + agentLog.slice(-600)); }
  check('The screen shows', await live(p), (await card(p)) + ' ' + agentLog.slice(-500));
  await nap(1500);
  const a1 = await pixels(p); await nap(400); const a2 = await pixels(p);
  check('…and moves', PART === 'docs' || differ(a1, a2) > 20, differ(a1, a2)); await shot(p, 'desk');
  const o = heard().find((m) => m.do === 'open');
  check('It asked for as many pictures and pixels as this display can show', o && o.fps === (PART === 'speed' ? 120 : 60) && o.codec === 'h264' && o.w >= 640 && o.w <= 2560, o);

  if (PART === 'app') {
    const wire = await p.evaluate(() => ({ urls: window.__wire.urls, kinds: [...new Set(window.__wire.out.map((d) => d[0]))].sort(), first: window.__wire.out.find((d) => d[0] === 1).length, text: window.__wire.out.map((d) => String.fromCharCode(...d)).join('') }));
    check('The relay sees a greeting, sealed messages and counts, and no ticket or key in an address', wire.urls.every((u) => u === W.replace('http', 'ws') + '/term/screen') && wire.kinds.join() === '1,2,3' && wire.first === 99 && !/"do"|open|h264/.test(wire.text) && !wire.text.includes(KEY.slice(0, 9)), { ...wire, text: 0 });
    const kept = await p.evaluate(() => new Promise((done) => { const q = indexedDB.open('saints-screen', 1); q.onsuccess = () => { const all = q.result.transaction('keys').objectStore('keys').getAll(); all.onsuccess = () => { const k = all.result[0]; crypto.subtle.exportKey('raw', k).then(() => done('readable'), () => done(k.type + ' ' + k.extractable + ' ' + JSON.stringify({ ...localStorage }).includes('pass'))); }; }; }));
    check('The screen key is kept as one that can’t be read out', /^secret false/.test(kept), kept);

    // Mouse
    const b = await box(p), at = (x, y) => [b.x + b.w * x, b.y + b.h * y], near = (m, x, y) => Math.abs(m.x - x) < 0.01 && Math.abs(m.y - y) < 0.01;
    let h = await since(async () => { await p.mouse.move(...at(0.2, 0.3)); await p.mouse.click(...at(0.25, 0.5)); });
    check('Moving and clicking, where it was', h.some((m) => m.do === 'move') && near(h.find((m) => m.do === 'down'), 0.25, 0.5) && h.at(-1).do === 'up' && h.at(-1).b === 0, h);
    h = await since(() => p.mouse.dblclick(...at(0.6, 0.5))); check('A double click counts to two', h.filter((m) => m.do === 'down').map((m) => m.n).join() === '1,2', h);
    h = await since(() => p.mouse.click(...at(0.3, 0.3), { button: 'right' })); check('The right button', h.find((m) => m.do === 'down').b === 1, h);
    h = await since(() => p.mouse.click(...at(0.4, 0.3), { button: 'middle' })); check('The middle button', h.find((m) => m.do === 'down').b === 2, h);
    h = await since(async () => { await p.mouse.move(...at(0.1, 0.1)); await p.mouse.down(); await p.mouse.move(...at(0.5, 0.5), { steps: 8 }); await p.mouse.up(); }); const ks = h.map((m) => m.do); check('Dragging', ks.indexOf('down') >= 0 && ks.lastIndexOf('move') > ks.indexOf('down') && near(h.at(-1), 0.5, 0.5), h);
    h = await since(async () => { await p.mouse.wheel(0, 480); await p.mouse.wheel(60, 0); }); /* (at two pixels a point Chromium halves what Playwright turns) */ check('Scrolling both ways', h.filter((m) => m.do === 'wheel').reduce((n, m) => n + m.dy, 0) === 240 && h.filter((m) => m.do === 'wheel').reduce((n, m) => n + m.dx, 0) === 30, h);
    // Keys. (On this keyboard, without ⌘, Ctrl is ⌘ and the Windows key ⌃.)
    const K = (l) => l.filter((m) => m.do === 'k').map((m) => [m.c, m.on, m.m, m.u || ''].join(':')).join(' ');
    h = await since(async () => { await p.keyboard.press('a'); await p.keyboard.press('Shift+B'); }); check('Letters, with the character they give', K(h) === '0:1:0:a 0:0:0:a 11:1:1:B 11:0:1:B', K(h));
    h = await since(() => p.keyboard.press('Control+s')); check('Ctrl+S is ⌘S there', K(h) === '1:1:8: 1:0:8:', K(h));
    h = await since(() => p.keyboard.press('Meta+ArrowUp')); check('Windows+Up is ⌃Up (Mission Control)', K(h) === '126:1:2: 126:0:2:', K(h));
    h = await since(async () => { for (const k of ['Escape', 'Tab', 'F5', 'ArrowLeft', 'Enter', 'Backspace', 'Delete', 'Home', 'F12']) await p.keyboard.press(k); }); check('Esc, Tab, arrows, function keys', h.filter((m) => m.on).map((m) => m.c).join() === '53,48,96,123,36,51,117,115,111' && await state(p) === 'on', K(h));
    h = await since(() => p.keyboard.press('Control+Backquote')); check('The console’s own shortcut is the Mac’s here', K(h) === '50:1:8: 50:0:8:' && await state(p) === 'on', K(h));
    h = await since(async () => { await p.keyboard.down('Shift'); await p.keyboard.down('x'); await p.evaluate(() => window.dispatchEvent(new Event('blur'))); }); await p.keyboard.up('x'); await p.keyboard.up('Shift'); check('Leaving the window lets go of everything', h.at(-1).do === 'free', h);
    // The clipboard
    fs.writeFileSync(path.join(fake, 'clipboard'), 'from the Mac ✓');
    h = await since(() => p.keyboard.press('Control+c'), 700); check('⌘C: what the Mac copied is on this device', (await p.evaluate(() => navigator.clipboard.readText())) === 'from the Mac ✓', h);
    h = await since(() => p.keyboard.press('Control+v'), 500); check('⌘V right after: the Mac has it already', !h.some((m) => m.do === 'paste') && K(h) === '9:1:8: 9:0:8:', h);
    await p.evaluate(() => navigator.clipboard.writeText('from this device\nline two'));
    h = await since(() => p.keyboard.press('Control+v'), 500); check('⌘V with something from here takes it along', h.filter((m) => m.do === 'paste').length === 1 && h.find((m) => m.do === 'paste').s === 'from this device\nline two' && h.find((m) => m.do === 'paste').press === 1, h);
    h = await since(() => p.click(sr('.gsc [data-do="copy"]')), 500); check('The Copy button', /Copied from the Mac/.test(await say(p)), await say(p));
    // Menus
    await p.click(sr('.gsc [data-do="keys"]')); await shot(p, 'keys');
    h = await since(() => p.click(sr('.gsc-menu button:has-text("Spotlight")'))); check('Spotlight from the menu', K(h) === '49:1:8: 49:0:8:', h);
    await p.click(sr('.gsc [data-do="displays"]')); await shot(p, 'displays'); await p.click(sr('.gsc-menu button:has-text("Studio")')); await nap(700); check('The other display', heard().filter((m) => m.do === 'want').at(-1).display === 2 && await live(p), heard().at(-1));
    await p.click(sr('.gsc [data-do="look"]')); await shot(p, 'look'); await p.click(sr('.gsc-menu button:has-text("Data saver")')); await nap(1800); await p.keyboard.press('Escape');
    const sav = await num(p); check('Data saver: 30 pictures a second', /^(2[6-9]|3[0-3]) fps/.test(sav) && await state(p) === 'on', sav);
    await p.click(sr('.gsc [data-do="look"]')); await p.click(sr('.gsc-menu button:has-text("Automatic")')); await p.keyboard.press('Escape');
    await p.click(sr('.gsc [data-do="sound"]')); await nap(1500); check('Sound is asked for and arrives', heard().some((m) => m.sound === 1) && await R(p, (r) => r.querySelector('.gsc [data-do="sound"]').getAttribute('aria-pressed') === 'true'), ''); await p.click(sr('.gsc [data-do="sound"]'));
    await p.click(sr('.gsc [data-do="hands"]')); h = await since(async () => { await p.mouse.click(...at(0.5, 0.5)); await p.keyboard.press('q'); }); check('Only looking: nothing is pressed', h.length === 0, h); await p.click(sr('.gsc [data-do="hands"]'));
    // Lock and unlock
    await p.click(sr('.gsc [data-do="lock"]')); await title(p, 'studio is locked'); await nap(900);
    check('Locked: the lock screen shows, with a field for the password', macState().locked && await state(p) === 'on' && /studio is locked/.test(await card(p)), await card(p)); await shot(p, 'locked');
    h = await since(async () => { await p.click(sr('.gsc-card .no')); await p.keyboard.press('z'); }); check('Hide: only the card goes, and typing reaches the lock screen', (await card(p)) === '' && await state(p) === 'on' && K(h).includes('6:1:0:z'), h); await p.click(sr('.gsc [data-do="lock"]')); check('The Unlock button brings it back', /studio is locked/.test(await card(p)), await card(p));
    await fill(p, 'nope'); await title(p, 'still locked'); check('A wrong password', macState().locked && /still locked/.test(await card(p)), await card(p));
    await fill(p, MACPASS); await waitFor(p, (r) => r.querySelector('.gsc-card').hidden); check('The Mac’s password unlocks it', !macState().locked && (await card(p)) === '', await card(p));
    const left = await R(p, (r) => r.querySelector('.gsc-card form > input').value); check('…and isn’t kept', left === '' && !(await p.evaluate((s) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(s), MACPASS)), left);
    // The connection breaks: it comes back without the PIN
    await nap(600); await p.evaluate(() => window.__wire.socks.at(-1).close(3001)); await nap(150); const lost = await state(p);
    check('The connection breaks: it comes back by itself, without the PIN', lost !== 'on' && await live(p, 15000) && (await card(p)) === '', [lost, await state(p), await card(p)]);
    check('…still unlocked: it was back within a minute', !macState().locked);
    // A second device takes over
    const p2 = await open(W + '/console/', 'ivan'); asked = 0; check('Another device: only the PIN, and it’s there', await enter(p2) && !asked, [asked, await card(p2)]); await title(p, 'somewhere else'); check('…and the first one says so', /opened somewhere else/.test(await card(p)), await card(p));
    await p.click(sr('.gsc-card .no')); await nap(1200); check('…whose Close doesn’t end the other one’s visit', await state(p2) === 'on' && !macState().locked, await state(p2));
    await p2.click(sr('.gsc [data-do="close"]')); for (let i = 0; i < 40 && !macState().locked; i++) await nap(200);
    check('Closed by hand: the Mac that was unlocked from here is locked again', macState().locked === true && !(await R(p2, (r) => !!r.querySelector('.gsc'))), JSON.stringify(heard().slice(-4)) + fs.readFileSync(path.join(home, '.screen.log'), 'utf8').slice(-500));
    await cmd(p2, 'screen'); await title(p2, 'Your PIN', 8000); check('After that: the PIN again', /^Your PIN/.test(await card(p2)), await card(p2));
    await p2.click(sr('.gsc-card .no')); check('Close leaves the console as it was', !(await R(p2, (r) => !!r.querySelector('.gsc'))) && await R(p2, (r) => !r.querySelector('#gsh').hidden && getComputedStyle(r.querySelector('#gsh')).visibility === 'visible'));
    // An admin; the log
    const q = await open(W + '/console/', 'ada'); await shell(q); check('An admin has no such command', /no command|Only the owner/.test(await cmd(q, 'screen')));
    const log = JSON.stringify(await admin('/admin/audit?limit=200')); check('The Audit log: opened and closed, nothing of what was there', /term_screen"/.test(log) && /term_screen_end/.test(log) && !/from the Mac|pass wörd/.test(log), log.slice(0, 400));
    const mlog = agentLog + fs.readFileSync(path.join(home, '.screen.log'), 'utf8') + fs.readFileSync(path.join(home, 'agent.json'), 'utf8'); check('No password and no key in the Mac’s logs or the agent’s file', !mlog.includes(MACPASS) && !mlog.replace(set, '').includes(KEY));
  }

  if (PART === 'share') {
    const at = (page, x, y) => R(page, (r, q) => { const c = r.querySelector('.gsc canvas'), x = document.createElement('canvas'); x.width = x.height = 1; const g = x.getContext('2d'); g.drawImage(c, c.width * q[0], c.height * q[1], 1, 1, 0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }, [x, y]);
    check('The first device was asked for the key, and says that the others needn’t be', asked === 1 && await waitFor(p, (r) => /don’t need the screen key any more/.test(r.querySelector('.gsc-say').innerText), null, 8000), [asked, await say(p)]);
    check('The Mac was asked for it once', heard().filter((m) => m.do === 'share').length === 1, heard()); await shot(p, 'told');
    // The picture from video and pieces: the left half is video, on the right are pieces as they are.
    setMac({ mix: true }); await nap(2500); const right = []; for (let i = 0; i < 4; i++) right.push(await at(p, 0.95, (64 * i + 32) / 720)); const l1 = await at(p, 0.2, 0.5), all = []; for (let i = 0; i < 12; i++) { await nap(90); all.push(await at(p, 0.95, 96 / 720)); }
    check('Pieces are there to the last bit, and video beside them doesn’t paint over them', right.every((c, i) => c.join() === [200, 30 + i, 90].join()) && all.every((c) => c.join() === '200,31,90'), [right, all.at(-1)]);
    const moved = []; for (let i = 0; i < 8; i++) { await nap(120); moved.push((await pixels(p)).filter((v, j) => (j >> 2) % 32 < 15)); } check('…while the video goes on', moved.some((m) => differ(m, moved[0]) > 4), l1); await shot(p, 'pieces');
    const fps = await num(p); check('…as fast as before', +/^\d+/.exec(fps)[0] >= 45, fps);
    // Bars of colour, always the same: each has to be where it belongs, also while video is only for a part of the picture.
    const bars = [[255, 30, 0], [0, 216, 0], [255, 240, 0]], near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 60), seen = []; for (let i = 0; i < 20; i++) { await nap(60); seen.push(await Promise.all([0.13, 0.3, 0.47].map((x) => at(p, x, 0.06)))); }
    check('Video for a part of the picture is that part, not all of it made small (Safari)', bars.every((c, i) => seen.filter((s) => near(s[i], c)).length >= 16), seen.slice(0, 4));
    setMac({ mix: false });
    const exact = await R(p, (r) => { const c = r.querySelector('.gsc canvas'), b = c.getBoundingClientRect(), d = devicePixelRatio; return { x: b.left * d % 1, y: b.top * d % 1 }; }); check('The picture starts on a whole pixel', [exact.x, exact.y].every((v) => Math.min(v, 1 - v) < 0.02), exact);
    // Other devices: a computer, a phone. (The downloaded file: part "file".)
    await p.click(sr('.gsc [data-do="close"]')); await nap(700);
    asked = 0; const q = await open(W + '/console/', 'ivan'); check('Another computer: only the PIN', await enter(q) && asked === 0, [asked, await card(q)]); await q.click(sr('.gsc [data-do="close"]')); await nap(700);
    const ph = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 15'], defaultBrowserType: undefined }); check('A phone: only the PIN', await enter(ph) && asked === 0, [asked, await card(ph)]);
    check('…and it asks the Mac for nothing', heard().filter((m) => m.do === 'share').length === 1);
    // Zoomed in, it asks for more pixels.
    const want = heard().filter((m) => m.w).at(-1).w; await ph.evaluate(() => { const s = document.getElementById('gpa-root-host').shadowRoot.querySelector('.gsc-stage'), f = (t, l) => l.forEach(([id, x]) => s.dispatchEvent(new PointerEvent(t, { pointerId: id, pointerType: 'touch', clientX: x, clientY: 400, bubbles: true, cancelable: true, isPrimary: id === 10, button: t === 'pointermove' ? -1 : 0, buttons: 1 }))); f('pointerdown', [[10, 180], [11, 210]]); for (let i = 1; i < 12; i++) f('pointermove', [[10, 180 - i * 8], [11, 210 + i * 8]]); f('pointerup', [[10, 92], [11, 298]]); });
    await nap(1100); const more = heard().filter((m) => m.w).at(-1).w; check('Zoomed in, it asks for more of the Mac’s pixels', more > want * 1.3, [want, more]); await ph.click(sr('.gsc [data-do="close"]')); await nap(700);
    // The Mac makes another key: typed into one device, and the others follow.
    KEY = (await onMac('--screen', 'new-key')).trim(); asked = 0; await cmd(q, 'screen'); await title(q, 'Your PIN'); await fill(q, PIN);
    check('Another key on the Mac: it says so', await title(q, 'another screen key now', 8000), await card(q)); await shot(q, 'other-key'); await fill(q, KEY); check('…typed here once', await live(q), await card(q)); await nap(1500); await q.click(sr('.gsc [data-do="close"]')); await nap(700);
    check('…and a device that had the old one follows with the PIN alone', await enter(p) && asked === 0, [asked, await card(p)]); await p.click(sr('.gsc [data-do="close"]')); await nap(700);
    // Another key while a visit is open: typed in there, and next time the copy is found to be the old one and replaced.
    await cmd(p, 'screen'); await title(p, 'Your PIN'); await fill(p, PIN); await live(p); await nap(1200); KEY = (await onMac('--screen', 'new-key')).trim(); await p.evaluate(() => window.__wire.socks.at(-1).close(3001));
    check('Another key in the middle of a visit: it asks for it', await title(p, 'another screen key now', 12000), await card(p)); await fill(p, KEY); await live(p); await p.click(sr('.gsc [data-do="close"]')); await nap(700);
    await cmd(p, 'screen'); await title(p, 'Your PIN'); await fill(p, PIN); await live(p); await waitFor(p, (r) => /don’t need the screen key/.test(r.querySelector('.gsc-say').innerText), null, 8000); await p.click(sr('.gsc [data-do="close"]')); await nap(700);
    asked = 0; check('…and the others follow after this device’s next visit', await enter(q) && asked === 0, [asked, await card(q)]); await q.click(sr('.gsc [data-do="close"]')); await nap(700);
    // Turned off: a new device needs the key itself.
    check('screen share off', /is gone/.test(await cmd(p, 'screen share off'))); const s2 = await open(W + '/console/', 'ivan'); asked = 0; check('…then a new device needs the key', await enter(s2) && asked === 1, asked); await nap(1200);
    await s2.click(sr('.gsc [data-do="close"]')); await nap(600); asked = 0; const s3 = await open(W + '/console/', 'ivan'); check('…and nothing is left in the account', await enter(s3) && asked === 1, asked); await s3.click(sr('.gsc [data-do="close"]')); await nap(600);
    const log = JSON.stringify(await admin('/admin/audit?limit=200')); check('The Audit log says so, without the key', /term_screen_copy/.test(log) && /term_screen_share_off/.test(log) && !log.includes(KEY), log.slice(0, 300));
    // A Mac whose agent is from before this: everything works as it did, and the viewer says what an update brings.
    agent.kill('SIGKILL'); await nap(600); fs.writeFileSync(AGENT, fs.readFileSync(AGENT, 'utf8').replace(/^VERSION = '[^']+'/m, "VERSION = '1.7.0'")); startAgent([]); await nap(2500); const asks = heard().filter((m) => m.do === 'share').length;
    asked = 0; check('An older agent on the Mac: it works', await enter(p) && asked === 0, [asked, await card(p)]); check('…and the viewer offers the update, with the command', await waitFor(p, (r) => /There’s an update for studio/.test(r.querySelector('.gsc-say').innerText), null, 8000) && heard().filter((m) => m.do === 'share').length === asks, await say(p)); await shot(p, 'update');
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write']); await p.click(sr('.gsc-say button')); await nap(300); const got = await p.evaluate(() => navigator.clipboard.readText()); check('…which copies it', /^curl .*\/term\/agent\.py && python3 saints-agent\.py --screen$/.test(got), got); await p.click(sr('.gsc [data-do="close"]')); await nap(500);
    const q2 = await open(W + '/console/', 'ada'), no = await q2.evaluate(async (w) => { const t = JSON.parse(localStorage.getItem('gpa_session_token') || '{}').token, r = await fetch(w + '/term/screen-copy?user=ada', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GPA-Session': t }, body: '{"share":true}' }); return [r.status, (await r.json()).ownerOnly]; }, W); check('An admin can’t touch it', no.join() === '403,true', no);
  }

  if (PART === 'docs') {
    const to = (name) => fs.copyFileSync(path.join(OUT, 'docs-' + name + '.png'), path.join(ROOT, 'docs/screenshots/20-terminal', name + '.png'));
    await nap(2500); await shot(p, '21-screen'); to('21-screen');
    setMac({ locked: true }); await title(p, 'studio is locked'); await nap(2500); await shot(p, '22-screen-locked'); to('22-screen-locked'); setMac({ locked: false });
    const q = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 15'], defaultBrowserType: undefined }); await enter(q); await nap(2500); await q.click(sr('.gsc [data-do="type"]')); await nap(600); await shot(q, '23-screen-phone'); to('23-screen-phone');
  }

  if (PART === 'speed') {
    // Where the time goes, for 5 s each. (No graphics card here: the browser decodes and draws on the processor.)
    const cdp = await p.context().newCDPSession(p); await cdp.send('Performance.enable'); await cdp.send('Profiler.enable');
    const sum = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    for (const [w, h, blank] of [[1200, 800], [640, 480], [1200, 800, 'without painting']]) {
      if (blank) await p.evaluate(() => { const d = CanvasRenderingContext2D.prototype.drawImage; CanvasRenderingContext2D.prototype.drawImage = function (i, ...a) { if (!(i instanceof VideoFrame)) d.call(this, i, ...a); }; });
      await p.setViewportSize({ width: w, height: h }); await nap(2500);
      const a = await sum(), i = await p.evaluate(() => [window.__wire.in, window.__wire.msgs, performance.now(), window.__dec.out]); await cdp.send('Profiler.start'); await nap(5000);
      const { profile } = await cdp.send('Profiler.stop'), b = await sum(), j = await p.evaluate(() => [window.__wire.in, window.__wire.msgs, performance.now(), window.__dec.out, window.__dec.ms.slice(-200).sort((x, y) => x - y)]), s = (j[2] - i[2]) / 1000;
      check(`${w}x${h}${blank ? ' ' + blank : ''}: 120 pictures a second arrive and are decoded`, (j[1] - i[1]) / s > 108 && (j[3] - i[3]) / s > 108, [(j[1] - i[1]) / s, (j[3] - i[3]) / s]);
      const self = new Map(); profile.nodes.forEach((n) => { const k = n.callFrame.functionName + ':' + n.callFrame.lineNumber; self.set(k, (self.get(k) || 0) + n.hitCount); }); const all = profile.nodes.reduce((n, x) => n + x.hitCount, 0);
      console.log(`${w}x${h}${blank ? ' ' + blank : ''}: ${await num(p)} | messages ${((j[1] - i[1]) / s).toFixed(0)}/s, decoded ${((j[3] - i[3]) / s).toFixed(0)}/s, decoding ${j[4][100]?.toFixed(1)} ms (slow ones ${j[4][190]?.toFixed(1)}), main thread ${Math.round((b.TaskDuration - a.TaskDuration) / s * 100)}% of which script ${Math.round((b.ScriptDuration - a.ScriptDuration) / s * 100)}% | ` + [...self].sort((x, y) => y[1] - x[1]).slice(0, 7).map(([k, v]) => `${k} ${(v / all * 100).toFixed(0)}%`).join(', '));
    }
  }

  if (PART === 'file') {
    await nap(2500); const n = await num(p); console.log('speed here: ' + n); check('Many pictures a second', +/^\d+/.exec(n)[0] >= 40, n);
    const t = +(/(\d+) ms/.exec(n) || [])[1]; check('…with a short wait', t < 120, n);
    await p.click(sr('.gsc [data-do="full"]')); await nap(900); const fs1 = await p.evaluate(() => !!document.fullscreenElement); check('Full screen', fs1, await say(p));
    if (fs1) { check('…the bar is out of the way', await R(p, (r) => getComputedStyle(r.querySelector('.gsc-bar')).display === 'none')); await shot(p, 'full'); await p.click(sr('.gsc-tab')); await shot(p, 'full-bar'); await p.click(sr('.gsc [data-do="full"]')); await nap(500); }
    // Hidden: no pictures are sent
    await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }); await nap(500); const n0 = await p.evaluate(() => window.__wire.in); await nap(1000); const n1 = await p.evaluate(() => window.__wire.in); check('Nobody sees the page: no pictures', n1 - n0 < 4000, n1 - n0);
    await p.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); }); await nap(1500); check('…and they’re back with it', differ(await pixels(p), (await nap(300), await pixels(p))) > 20, await num(p));
    // The agent goes and comes back
    agent.kill('SIGKILL'); await nap(1500); check('The Mac is gone: it says so and tries again', /connection broke/i.test(await card(p)), await card(p)); await shot(p, 'lost'); startAgent([]); check('…and is back with it', await live(p, 40000) && await waitFor(p, (r) => r.querySelector('.gsc-card').hidden, null, 30000), await card(p));
    await p.click(sr('.gsc [data-do="close"]')); await nap(600);
    asked = 0; const o2 = await open('file://' + file, 'ivan'); check('The downloaded file on another device: only the PIN', await enter(o2) && asked === 0, [asked, await card(o2)]); await o2.click(sr('.gsc [data-do="close"]')); await nap(600); await o2.context().close();
    check('The next time the key isn’t asked for', await (async () => { await cmd(p, 'screen'); await title(p, 'Your PIN'); await fill(p, PIN); return live(p); })(), await card(p));
    await p.click(sr('.gsc [data-do="close"]')); await nap(300); check('screen forget: the key is off this device', /gone/.test(await cmd(p, 'screen share off')) && /no longer has the screen key/.test(await cmd(p, 'screen forget')) && await (async () => { await cmd(p, 'screen'); await fill(p, PIN); return title(p, 'The screen key'); })(), await card(p));
    await p.context().close();
    const j = await open('file://' + file, 'ivan', DESK, () => { delete window.VideoDecoder; }); check('A browser without video gets pictures', await enter(j) && heard().filter((m) => m.do === 'open').at(-1).codec === 'jpeg' && differ(await pixels(j), (await nap(400), await pixels(j))) > 20, [await card(j), await num(j)]);
  }

  if (PART === 'phone') {
    const row = await R(p, (r) => { const b = r.querySelector('.gsc-bar b'), n = r.querySelector('.gsc-num'), was = [b.textContent, n.textContent], top = (q) => { const o = r.querySelector(q).getBoundingClientRect(); return o.top + o.height / 2; }; b.textContent = 'Somebodys-Mini.home.local'; n.textContent = '120 fps · 126 ms · 22.2 Mb/s'; const t = ['.gsc-bar b', '.gsc [data-do="close"]', '.gsc-btns'].map(top), x = r.querySelector('.gsc [data-do="close"]').getBoundingClientRect().right; [b.textContent, n.textContent] = was; return [...t, innerWidth - x]; });
    check('A Mac with a long name: ✕ stays beside it, in the corner', Math.abs(row[0] - row[1]) < 6 && row[2] > row[1] + 20 && row[3] < 24, row);
    const tap = async (pts, type) => p.evaluate(([t, l]) => { const s = document.getElementById('gpa-root-host').shadowRoot.querySelector('.gsc-stage'); l.forEach(([id, x, y]) => s.dispatchEvent(new PointerEvent(t, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true, isPrimary: id === 10 }))); }, [type, pts]);
    const b = await box(p), X = b.x + b.w / 2, Y = b.y + b.h / 2;
    let h = await since(async () => { await tap([[10, X, Y]], 'pointerdown'); for (let i = 1; i < 9; i++) { await tap([[10, X + i * 8, Y]], 'pointermove'); await nap(18); } await tap([[10, X + 64, Y]], 'pointerup'); });
    check('Trackpad: a finger moves the pointer and presses nothing', h.length > 1 && h.every((m) => m.do === 'move') && h.at(-1).x > 0.55, h);
    h = await since(async () => { await tap([[10, X, Y]], 'pointerdown'); await nap(60); await tap([[10, X, Y]], 'pointerup'); }, 600); check('A tap clicks where the pointer is', h.map((m) => m.do).join() === 'down,up' && h[0].x > 0.55 && h[0].b === 0, h);
    h = await since(async () => { await tap([[10, X, Y]], 'pointerdown'); await nap(700); await tap([[10, X, Y]], 'pointerup'); }); check('A long press is the right button', h.length === 2 && h[0].b === 1, h);
    h = await since(async () => { await tap([[10, X, Y], [11, X + 50, Y]], 'pointerdown'); for (let i = 1; i < 8; i++) { await tap([[10, X, Y - i * 10], [11, X + 50, Y - i * 10]], 'pointermove'); await nap(18); } await tap([[10, X, Y - 70], [11, X + 50, Y - 70]], 'pointerup'); }); check('Two fingers scroll', h.length && h.every((m) => m.do === 'wheel') && h.reduce((n, m) => n + m.dy, 0) > 60, h);
    h = await since(async () => { await tap([[10, X, Y], [11, X + 50, Y]], 'pointerdown'); await nap(50); await tap([[10, X, Y], [11, X + 50, Y]], 'pointerup'); }); check('A tap with two is the right button', h.length === 2 && h[0].b === 1, h);
    h = await since(async () => { await tap([[10, X, Y]], 'pointerdown'); await tap([[10, X, Y]], 'pointerup'); await nap(60); await tap([[10, X, Y]], 'pointerdown'); for (let i = 1; i < 6; i++) { await tap([[10, X + i * 8, Y]], 'pointermove'); await nap(18); } await tap([[10, X + 40, Y]], 'pointerup'); }); const d = h.map((m) => m.do); check('Tap, then hold and move: dragging', d.slice(0, 3).join() === 'down,up,down' && d.includes('move') && d.at(-1) === 'up', h);
    await tap([[10, X - 20, Y], [11, X + 20, Y]], 'pointerdown'); for (let i = 1; i < 9; i++) await tap([[10, X - 20 - i * 8, Y], [11, X + 20 + i * 8, Y]], 'pointermove'); await tap([[10, X - 84, Y], [11, X + 84, Y]], 'pointerup'); const z = await box(p); check('Pinching zooms', z.w > b.w * 2, [b, z]); await shot(p, 'zoom');
    await p.click(sr('.gsc [data-do="touch"]')); h = await since(async () => { const c = await box(p), V = p.viewportSize(); void c; await tap([[10, V.width / 4, Y]], 'pointerdown'); await nap(40); await tap([[10, V.width / 4, Y]], 'pointerup'); }); const c = await box(p); check('Direct: it clicks where it’s touched, zoomed in as well', h[0].do === 'down' && Math.abs(h[0].x - (p.viewportSize().width / 4 - c.x) / c.w) < 0.02, [h, c]); await p.click(sr('.gsc [data-do="touch"]'));
    await p.click(sr('.gsc [data-do="type"]')); await nap(200); h = await since(async () => { await p.keyboard.insertText('hé 👍'); }); check('What the phone’s keyboard writes', h.filter((m) => m.do === 'text').map((m) => m.s).join('') === 'hé 👍', h);
    await shot(p, 'type'); h = await since(async () => { await p.click(sr('.gsc-keys button:has-text("⌘")')); await p.keyboard.insertText('c'); }); check('⌘ on the bar, then C', h.some((m) => m.do === 'k' && m.c === 8 && m.m === 8 && m.on), h);
    h = await since(async () => { await p.click(sr('.gsc-keys button:has-text("esc")')); await p.click(sr('.gsc-keys button:has-text("⌫")')); await p.click(sr('.gsc-keys button:has-text("↑")')); }); check('Esc, delete and arrows on the bar', h.filter((m) => m.do === 'k' && m.on).map((m) => m.c).join() === '53,51,126', h);
    h = await since(() => p.keyboard.press('Backspace')); check('Deleting', h.some((m) => m.c === 51 && m.on), h);
    setMac({ locked: true }); await title(p, 'studio is locked'); await nap(600); await shot(p, 'locked'); await fill(p, MACPASS); await nap(1200); check('Unlocking from the phone', !macState().locked && (await card(p)) === '', await card(p));
  }
  check('No page errors', !errors.length, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, (e && e.stack) || e); console.log(agentLog.slice(-1500));
  try { console.log(fs.readFileSync(path.join(home, '.screen.log'), 'utf8').slice(-1500)); } catch (x) { /* none */ }
  for (const c of browser.contexts()) for (const q of c.pages()) await q.screenshot({ path: path.join(OUT, PART + '-end.png') }).catch(() => {});
} finally {
  if (agent) agent.kill('SIGKILL');
  for (const f of execFileSync('find', [home, '-name', '*.pid'], { encoding: 'utf8' }).split('\n').filter(Boolean)) { try { process.kill(-Number(fs.readFileSync(f, 'utf8')), 'SIGTERM'); } catch (e) { /* gone */ } }
  await browser.close().catch(() => {}); await env.close().catch(() => {}); await scriptHost.close().catch(() => {});
  await nap(300); fs.rmSync(home, { recursive: true, force: true });
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
