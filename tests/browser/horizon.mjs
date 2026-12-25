// The night sky (the Horizon theme): the default for everyone who hasn't
// picked a theme, in the downloaded file and the web app; the loading screens;
// and its stars, which glow in and out and answer the pointer.
//   node tests/browser/horizon.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const OUT = path.resolve(process.argv[2] || 'horizon-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef', HEAD = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const FILE = pathToFileURL(file).href, APP = env.workerUrl + '/console/';
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const up = (page) => page.waitForFunction(() => !!document.getElementById('gpa-root-host') && !document.getElementById('boot'), null, { timeout: 30000 });
const errors = [];
async function open(where, options, store = {}) {
  const ctx = await browser.newContext(options); ctx.setDefaultTimeout(9000);
  await ctx.addInitScript(([url, more]) => {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    try {
      if (localStorage.getItem('gpa_admin_tele_endpoint')) return;
      localStorage.setItem('gpa_admin_tele_endpoint', url); localStorage.setItem('gpa_openai_key_skip', '1');
      Object.entries(more).forEach(([k, v]) => localStorage.setItem(k, v));
    } catch (e) { /* no storage */ }
  }, [env.workerUrl, store]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(where + ': ' + e));
  return { ctx, page };
}
const NAME = 'hori' + Date.now().toString(36).slice(-4);
async function signIn(page, create, name = NAME) {
  await up(page);
  await page.fill(sr('#gpa-login-user'), name); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  await page.waitForFunction(() => document.getElementById('gpa-root-host').shadowRoot.querySelector('#gpa-login').style.display === 'none', null, { timeout: 20000 });
  await page.waitForTimeout(700);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
const config = (body) => fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: HEAD, body: JSON.stringify(body) });
const look = (page) => R(page, (r) => {
  const p = r.querySelector('.gpa-panel'), n = p.querySelector('.gpa-night'), im = n.querySelector('img'), b = n.getBoundingClientRect(), q = p.getBoundingClientRect();
  return { theme: localStorage.getItem('gpa_theme'), night: p.classList.contains('gpx-night'), shown: getComputedStyle(n).display !== 'none', loaded: im.naturalWidth === 1600, fills: b.width >= q.width - 3 && b.height >= q.height - 3 };
});
const isSky = (l) => l.night && l.shown && l.loaded && l.fills;
// How bright the star canvas is, all over and around a point.
const stars = (page, at) => R(page, (r, p) => {
  const c = r.querySelector('.gpa-night .gpa-stars'), k = c.width / c.clientWidth, d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let all = 0, near = 0; const each = [];
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) { const v = d[(y * c.width + x) * 4 + 3]; all += v; each.push(v); if (p && Math.hypot(x / k - p.x, y / k - p.y) < 110) near += v; }
  return { all, near, each };
}, at);
const changed = (a, b) => a.each.reduce((s, v, i) => s + Math.abs(v - b.each[i]), 0) / Math.max(a.all, 1);

// The loading screen, held where it is: the console isn't allowed to start.
async function loading(where, url, options, pic) {
  const { ctx, page } = await open('loading ' + where, options);
  await page.addInitScript(() => { const real = window.setTimeout; window.setTimeout = (f, ...a) => (f && f.name === 'start' ? 0 : real(f, ...a)); window.requestAnimationFrame = ((r) => (f) => (/setTimeout\(start/.test(String(f)) ? 0 : r(f)))(window.requestAnimationFrame); });
  await page.route('**/console/script.js', () => {});
  await page.goto(url, { waitUntil: 'commit' }); await page.waitForTimeout(900);
  const s = await page.evaluate(() => {
    const im = document.querySelector('main img'), root = getComputedStyle(document.documentElement), st = getComputedStyle(document.querySelector('main'), '::before');
    return { up: !document.getElementById('gpa-root-host'), planet: im && im.naturalWidth, sky: /night\.webp|data:image\/webp/.test(root.backgroundImage), stars: /stars\.webp|data:image\/webp/.test(st.backgroundImage), glow: st.animationName !== 'none' };
  });
  check(`${where}: the loading screen is the night sky, with the planet and glowing stars`, s.up && s.planet === 368 && s.sky && s.stars && s.glow, JSON.stringify(s));
  await page.screenshot({ path: path.join(OUT, pic) });
  await ctx.close();
}

try {
  await config({ allowlist: { on: false, users: [] } });
  const desk = { viewport: { width: 1180, height: 760 } }, phone = { ...(PHONES['iPhone 15'] || PHONES['iPhone 14']) };
  await Promise.all([loading('file', FILE, desk, 'loading-file.png'), loading('app', APP, phone, 'loading-app.png'), loading('download page', env.workerUrl + '/', desk, 'loading-download.png')]);

  const { ctx, page } = await open('file', desk);
  await page.goto(FILE); await up(page); await page.waitForTimeout(600);
  let l = await look(page);
  check('file: someone new gets the night sky', isSky(l), JSON.stringify(l));
  const gate = await R(page, (r) => ({ login: getComputedStyle(r.querySelector('#gpa-login')).backgroundColor, head: getComputedStyle(r.querySelector('.gpa-planet-mark canvas')).visibility, card: getComputedStyle(r.querySelector('.gpa-login-card')).backgroundColor }));
  check('file: signing in happens under it, with nothing else showing', gate.login === 'rgba(0, 0, 0, 0)' && gate.head === 'hidden' && /^rgb\(/.test(gate.card), JSON.stringify(gate));
  await signIn(page, true); await page.waitForTimeout(500);
  l = await look(page);
  check('file: and it stays after signing in', isSky(l) && l.theme === 'horizon', JSON.stringify(l));
  await page.screenshot({ path: path.join(OUT, 'file.png') });
  // The stars. (Notes: a tab with room between its cards.)
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click()); await page.mouse.move(590, 5); await page.waitForTimeout(900);
  const s1 = await stars(page); await page.waitForTimeout(1500); const s2 = await stars(page);
  check('the stars glow in and out, each at its own pace', s1.all > 0 && changed(s1, s2) > 0.15 && Math.abs(s1.all - s2.all) / s1.all < 0.5, `${changed(s1, s2)} ${s1.all} ${s2.all}`);
  const at = { x: 700, y: 330 }, before = await stars(page, at);
  await page.mouse.move(at.x - 20, at.y); await page.mouse.move(at.x, at.y); await page.waitForTimeout(900);
  const lit = await stars(page, at);
  check('they brighten near the pointer', lit.near > before.near * 1.3, `${before.near} → ${lit.near}`);
  const rate = () => page.evaluate(() => new Promise((ok) => { let n = 0; const real = CanvasRenderingContext2D.prototype.clearRect; CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (this.canvas.classList.contains('gpa-stars')) n++; return real.apply(this, a); }; setTimeout(() => { CanvasRenderingContext2D.prototype.clearRect = real; ok(n); }, 1000); }));
  await page.waitForTimeout(1000);
  const calmRate = await rate();
  check('at most 20 frames a second while nothing moves', calmRate > 4 && calmRate <= 20, String(calmRate));
  await R(page, (r) => { const f = document.createElement('iframe'); f.id = 'busy-test'; r.querySelector('.gpa-panel').appendChild(f); f.focus(); }); await page.waitForTimeout(900);
  const busyRate = await rate();
  await R(page, (r) => r.querySelector('#busy-test').remove());
  check('none while a page or game inside is in use', busyRate === 0, String(busyRate));
  // A theme they pick stays, and the sky goes away with it; Settings has both.
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="theme"]').click()); await page.waitForTimeout(500);
  const first = await R(page, (r) => r.querySelector('#gps-gallery-signature .gps-tile').dataset.theme);
  await R(page, (r) => r.querySelector('.gps-tile[data-theme="matte"]').click()); await page.waitForTimeout(700);
  l = await look(page);
  check('Horizon is first in the gallery; picking Matte Black gives plain Matte Black', first === 'horizon' && l.theme === 'matte' && !l.night && !l.shown, first + JSON.stringify(l));
  const offRate = await rate();
  check('…and draws no hidden sky', offRate === 0, String(offRate));
  await page.reload(); await up(page); await page.waitForTimeout(800);
  l = await look(page);
  check('…still there after opening the file again', l.theme === 'matte' && !l.night, JSON.stringify(l));
  await ctx.close();

  // Before this, Matte Black was saved for everyone without being picked.
  const old = await open('old', desk, { gpa_theme: 'matte' });
  await old.page.goto(FILE); await up(old.page); l = await look(old.page);
  check('a Matte Black nobody picked moves to the night sky', isSky(l), JSON.stringify(l));
  await old.ctx.close();
  const other = await open('other', desk, { gpa_theme: 'solar', gpa_theme_user_set: '1' });
  await other.page.goto(FILE); await up(other.page); l = await look(other.page);
  check('a theme someone picked stays', l.theme === 'solar' && !l.night, JSON.stringify(l));
  await other.ctx.close();

  const calm = await open('calm', { ...desk, reducedMotion: 'reduce' });
  await calm.page.goto(FILE); await up(calm.page); await calm.page.waitForTimeout(700);
  const c1 = await stars(calm.page); await calm.page.waitForTimeout(900);
  check('“Reduce motion” on: the stars are there and stand still', c1.all > 0 && changed(c1, await stars(calm.page)) === 0);
  await calm.ctx.close();

  // ---- The web app on an iPhone ----
  const app = await open('app', phone);
  await fetch(env.workerUrl + '/admin/user/action', { method: 'POST', headers: HEAD, body: JSON.stringify({ u: NAME, action: 'setrole', role: 'admin' }) });   // the web app asks students for more first
  await app.page.goto(APP); await signIn(app.page); await app.page.waitForTimeout(500);
  l = await look(app.page);
  check('app: the night sky is behind it too', isSky(l) && l.theme === 'horizon', JSON.stringify(l));
  await R(app.page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click()); await app.page.waitForTimeout(900);
  // (Several of each: every star is also breathing at its own pace.)
  const spot = { x: 196, y: 250 }, near = async () => (await stars(app.page, spot)).near, mean = (l) => l.reduce((a, b) => a + b, 0) / l.length, quiet = [], lit2 = [];
  for (let i = 0; i < 5; i++) {
    quiet.push(await near());
    await app.page.touchscreen.tap(spot.x, spot.y); await app.page.waitForTimeout(110); lit2.push(await near());
    await app.page.waitForTimeout(1250);
  }
  check('app: a tap sends a ripple of light through the stars', mean(lit2) > mean(quiet) * 1.15, `${quiet} → ${lit2}`);
  await app.page.screenshot({ path: path.join(OUT, 'app.png') });
  await app.ctx.close();

  // The owner's default theme still wins for people who didn't pick one.
  await config({ defaultTheme: 'aurora' });
  const led = await open('owner default', desk);
  await led.page.goto(FILE); await signIn(led.page, true, NAME + 'c');
  const got = await led.page.waitForFunction(() => localStorage.getItem('gpa_theme') === 'aurora', null, { timeout: 25000 }).then(() => true, () => false);
  check('a default theme set in Admin still wins for those who didn’t pick', got);
  await led.ctx.close();
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 700)); }
finally { await browser.close(); await env.close(); scriptHost.close?.(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
