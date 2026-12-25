// The spinning planet (made in Blender, web/console/planet/) on Welcome and in
// the header: in the downloaded file with no network at all for it, in the web
// app on an emulated iPhone, and where it can't or shouldn't move.
//   node tests/browser/planet.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const OUT = path.resolve(process.argv[2] || 'planet-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef';
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const NAME = 'plan' + Date.now().toString(36).slice(-4);
async function signIn(page, create) {
  await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await page.fill(sr('#gpa-login-user'), NAME); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in: ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(800);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); r.querySelector('.gpa-dropdown-item[data-tab="welcome"]').click(); });
  await page.waitForTimeout(400);
}
const live = (page, cls, ms) => waitFor(page, (r, c) => r.querySelector('.' + c).classList.contains('is-live'), cls, ms);
// The picture's pixels, as rows of [r,g,b,a] averages over a grid; and how much two of them differ on the planet and on the ring's left end.
const grab = (page, cls) => R(page, (r, c) => { const v = r.querySelector('.' + c + ' canvas'), d = v.getContext('2d').getImageData(0, 0, v.width, v.height).data; return { w: v.width, h: v.height, d: Array.from(d) }; }, cls);
const at = (g, x, y) => { const i = (Math.round(y * (g.h - 1)) * g.w + Math.round(x * (g.w - 1))) * 4; return g.d.slice(i, i + 4); };
const diff = (a, b, x0, x1) => { let s = 0, n = 0; for (let y = 0; y < a.h; y++) for (let x = Math.floor(x0 * a.w); x < x1 * a.w; x++) { const i = (y * a.w + x) * 4; s += Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]); n++; } return s / n; };

const errors = [], wanted = [];
async function open(where, options, init) {
  const ctx = await browser.newContext(options); ctx.setDefaultTimeout(8000);
  if (init) await ctx.addInitScript(init);
  ctx.on('request', (q) => { if (/three|jsdelivr|\.glb/i.test(q.url())) wanted.push(q.url()); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(where + ': ' + e));
  return { ctx, page };
}
const fileInit = `try { localStorage.setItem('gpa_admin_tele_endpoint', ${JSON.stringify(env.workerUrl)}); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) {}`;

try {
  await fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlist: { on: false, users: [] } }) });
  // ---- The downloaded file ----
  const { ctx, page } = await open('file', { viewport: { width: 1280, height: 820 }, deviceScaleFactor: 2 }, fileInit);
  await page.goto(pathToFileURL(file).href);
  await signIn(page, true);
  check('file: the planet runs on Welcome and in the header', await live(page, 'gpa-planet-big') && await live(page, 'gpa-planet-mark'));
  await page.mouse.move(5, 5); await page.waitForTimeout(700);   // it leans towards the pointer
  const a = await grab(page, 'gpa-planet-big'), a2 = await grab(page, 'gpa-planet-mark');
  await page.waitForTimeout(1500);
  const b = await grab(page, 'gpa-planet-big'), b2 = await grab(page, 'gpa-planet-mark');
  check('file: it turns on its axis, and the ring with it', diff(a, b, 0.35, 0.65) > 4 && diff(a, b, 0, 0.2) > 1, diff(a, b, 0.35, 0.65) + ' / ' + diff(a, b, 0, 0.2));
  check('file: so does the small one', diff(a2, b2, 0.35, 0.65) > 1, String(diff(a2, b2, 0.35, 0.65)));
  const left = at(a, 0.06, 0.354), right = at(a, 0.93, 0.719), corner = at(a, 0.01, 0.01);
  check('file: the icon’s colours: ring teal on the left, violet on the right, nothing behind it', left[1] > left[0] * 1.5 && right[2] > right[1] * 1.3 && corner[3] === 0, JSON.stringify({ left, right, corner }));
  check('file: the box and the hex shape are gone', await R(page, (r) => getComputedStyle(r.querySelector('.gpa-title'), '::before').content === 'none' && !r.querySelector('#gpa-welcome-3d, .gv-orb')));
  await page.screenshot({ path: path.join(OUT, 'file-welcome.png') });
  await (await page.$(sr('.gpa-planet-big'))).screenshot({ path: path.join(OUT, 'file-planet.png') });
  const box = await R(page, (r) => { const p = r.querySelector('.gpa-planet-mark').getBoundingClientRect(), h = r.querySelector('.gpa-header').getBoundingClientRect(), t = r.querySelector('.gpa-title').getBoundingClientRect(); return { in: p.top >= h.top && p.bottom <= h.bottom, before: p.right <= t.left + 1, h: h.height }; });
  check('file: the small one fits the header, before the name', box.in && box.before && box.h < 56, JSON.stringify(box));
  const room = await R(page, (r) => { const p = r.querySelector('.gpa-planet-big').getBoundingClientRect(), v = r.querySelector('.gpx-hero-welcome .gpx-visual').getBoundingClientRect(); return p.left >= v.left && p.right <= v.right && p.top >= v.top && p.bottom <= v.bottom; });
  check('file: the whole planet, ring and all, is inside its picture', room);
  const sky = await R(page, (r) => { const h = r.querySelector('.gpx-hero-welcome'), s = h.querySelector('.gpa-sky').getBoundingClientRect(), b = h.getBoundingClientRect(), im = h.querySelector('.gpa-sky img'); return { covers: Math.abs(s.width - b.width) < 3 && Math.abs(s.height - b.height) < 3, loaded: im.naturalWidth === 1280, stars: [...h.querySelectorAll('.gpa-sky i')].every((i) => /^url\("data:image\/webp/.test(getComputedStyle(i).backgroundImage)) }; });
  check('file: the horizon and the stars fill the whole banner', sky.covers && sky.loaded && sky.stars, JSON.stringify(sky));
  // By day and by night: the lit side is far brighter than the far side, and the planet's shadow lies on the ring.
  const lum = (p) => p[0] + p[1] + p[2];
  const across = [0.36, 0.40, 0.44].map((x) => lum(at(a, x, 0.32))), night = [0.60, 0.64, 0.68].map((x) => lum(at(a, x, 0.62)));
  check('file: light from one side: day at the upper left, dark at the lower right', Math.min(...across) > Math.max(...night) * 1.15, JSON.stringify({ across, night }));
  // (Several places each: clumps and gaps go around with the ring.)
  const over = (list) => { const p = list.map(([x, y]) => at(a, x, y)); return [0, 1, 2].map((i) => p.reduce((s, c) => s + c[i] * c[3] / 255, 0) / p.length); };
  const shadowed = over([[0.85, 0.57], [0.86, 0.60], [0.87, 0.62], [0.88, 0.64], [0.885, 0.66]]), sunny = over([[0.86, 0.74], [0.87, 0.73], [0.88, 0.74], [0.89, 0.73], [0.90, 0.72]]);
  check('file: the planet’s shadow lies across the ring', lum(shadowed) < lum(sunny) * 0.6, JSON.stringify({ shadowed, sunny }));
  // By hand: it follows the drag, runs on, and settles back to its own pace.
  const spot = await (await page.$(sr('.gpa-planet-big'))).boundingBox(), mx = spot.x + spot.width / 2, my = spot.y + spot.height / 2;
  const pace = async () => { const g = await grab(page, 'gpa-planet-big'); await page.waitForTimeout(90); return diff(g, await grab(page, 'gpa-planet-big'), 0.35, 0.65); };
  const usual = await pace();
  await page.mouse.move(mx - 40, my); await page.mouse.down();
  const held = await R(page, (r) => r.querySelector('.gpa-planet-big').classList.contains('is-held'));
  for (let i = 1; i <= 8; i++) await page.mouse.move(mx - 40 + i * 10, my);
  await page.mouse.up();
  const fast = await pace(), free = await R(page, (r) => !r.querySelector('.gpa-planet-big').classList.contains('is-held'));
  await page.mouse.move(5, 5); await page.waitForTimeout(6500);
  const after = await pace();
  check('file: a drag spins it, and it goes back to its own pace', held && free && fast > usual * 1.2 && after < fast * 0.9, JSON.stringify({ held, free, usual, fast, after }));
  // Another tab: only the small one keeps going.
  const beats = () => page.evaluate(() => new Promise((ok) => { const r = document.getElementById('gpa-root-host').shadowRoot, n = { big: 0, mark: 0 }, real = CanvasRenderingContext2D.prototype.drawImage; CanvasRenderingContext2D.prototype.drawImage = function (...x) { const p = this.canvas.closest && this.canvas.closest('.gpa-planet'); if (p && r.contains(p)) n[p.classList.contains('gpa-planet-big') ? 'big' : 'mark']++; return real.apply(this, x); }; setTimeout(() => { CanvasRenderingContext2D.prototype.drawImage = real; ok(n); }, 1000); }));
  const home = await beats();
  await R(page, (r) => r.querySelector('.gpa-dropdown-item[data-tab="notes"]').click()); await page.waitForTimeout(300);
  const away = await beats();
  check('file: drawn at most 30 times a second, and Welcome’s not at all on another tab', home.big > 5 && home.big <= 34 && home.mark <= 14 && away.big === 0 && away.mark > 3 && away.mark <= 14, JSON.stringify({ home, away }));
  await R(page, (r) => r.querySelector('#gpa-min').click()); await page.waitForTimeout(700);
  const shut = await R(page, (r) => { const p = r.querySelector('.gpa-planet-mark'); return !!p.offsetParent && getComputedStyle(r.querySelector('.gpa-header')).display !== 'none'; });
  check('file: collapsed: nothing is drawn that can’t be seen', shut || (await beats()).mark === 0);
  // The graphics are taken away (phones do this) and given back.
  await ctx.close();

  const lost = await open('lost', { viewport: { width: 1000, height: 760 } }, fileInit + `
    (() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, o) { const g = real.call(this, k, o); if (k === 'webgl' && o && o.antialias && !window.__gl) window.__gl = g; return g; }; })();`);
  await lost.page.goto(pathToFileURL(file).href); await signIn(lost.page);
  await live(lost.page, 'gpa-planet-big');
  await lost.page.evaluate(() => { window.__x = window.__gl.getExtension('WEBGL_lose_context'); window.__x.loseContext(); });
  const paused = await waitFor(lost.page, (r) => !r.querySelector('.gpa-planet-big').classList.contains('is-live'));
  await lost.page.evaluate(() => window.__x.restoreContext());
  check('graphics taken away: the still shows, then it runs again', paused && await live(lost.page, 'gpa-planet-big'));
  await lost.ctx.close();

  const none = await open('no WebGL', { viewport: { width: 1000, height: 760 } }, fileInit + `
    (() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (k, o) { return /webgl/.test(k) ? null : real.call(this, k, o); }; })();`);
  await none.page.goto(pathToFileURL(file).href); await signIn(none.page); await none.page.waitForTimeout(800);
  check('no 3D graphics: Blender’s still picture in both places', await R(none.page, (r) => [...r.querySelectorAll('.gpa-planet')].every((p) => !p.classList.contains('is-live') && p.querySelector('img').naturalWidth === 368 && getComputedStyle(p.querySelector('img')).visibility === 'visible')));
  await (await none.page.$(sr('.gpa-planet-big'))).screenshot({ path: path.join(OUT, 'still.png') });
  await none.ctx.close();

  const calm = await open('calm', { viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' }, fileInit);
  await calm.page.goto(pathToFileURL(file).href); await signIn(calm.page); await live(calm.page, 'gpa-planet-big');
  const c1 = await grab(calm.page, 'gpa-planet-big'); await calm.page.waitForTimeout(700); const c2 = await grab(calm.page, 'gpa-planet-big');
  check('“Reduce motion” on: it stands still', diff(c1, c2, 0, 1) === 0);
  await calm.page.emulateMedia({ reducedMotion: 'no-preference' }); await calm.page.waitForTimeout(900);
  check('…and starts when that’s turned off', diff(c1, await grab(calm.page, 'gpa-planet-big'), 0.35, 0.65) > 2);
  await calm.ctx.close();

  // ---- The web app on an iPhone ----
  await fetch(env.workerUrl + '/admin/user/action', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ u: NAME, action: 'setrole', role: 'admin' }) });
  const app = await open('app', { ...(PHONES['iPhone 15'] || PHONES['iPhone 14']) }, `Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); ` + fileInit);
  await app.page.goto(env.workerUrl + '/console/'); await signIn(app.page);
  check('app: the planet runs in both places', await live(app.page, 'gpa-planet-big') && await live(app.page, 'gpa-planet-mark'));
  const p1 = await grab(app.page, 'gpa-planet-big'); await app.page.waitForTimeout(1200);
  check('app: and turns', diff(p1, await grab(app.page, 'gpa-planet-big'), 0.35, 0.65) > 3);
  check('app: the whole planet is inside its picture', await R(app.page, (r) => { const p = r.querySelector('.gpa-planet-big').getBoundingClientRect(), v = r.querySelector('.gpx-hero-welcome .gpx-visual').getBoundingClientRect(); return p.left >= v.left && p.right <= v.right && p.top >= v.top && p.bottom <= v.bottom; }));
  check('app: nothing sticks out', await R(app.page, (r) => { const h = r.querySelector('.gpa-header'); return h.scrollWidth <= h.clientWidth + 1; }));
  await app.page.screenshot({ path: path.join(OUT, 'app-welcome.png') });
  await app.ctx.close();
  check('Nothing was fetched for it', wanted.length === 0, wanted.slice(0, 2).join(' '));
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 700)); }
finally { await browser.close(); await env.close(); scriptHost.close?.(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
