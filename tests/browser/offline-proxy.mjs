// The Proxy tab of the downloaded file (web/offline.js): Saints Search from
// viztrrx/frontend's local engine (local/), running in the file itself on the
// user's computer and connecting through a Wisp server, with no web origin.
//
// Starts worker.js in workerd, a Wisp server (wisp-js) and a small test site
// on 127.0.0.1, builds the file with the engine in it, opens it from disk in
// Chromium, signs up and checks:
//   1. the Worker's download carries the engine (when the proxy is built)
//   2. Proxy is in the sidebar of the file; its lede says it runs here
//   3. the Wisp server can be changed in the launcher (Wisp server, Change)
//   4. Launch: Saints Search's start page, from the file, without fullscreen
//   5. a site typed in the bar opens through the Wisp server: its scripts,
//      styles, images, fetch, cookies and WebSocket work; the bar shows it
//   6. links, Back and Forward, forms; script navigation (location.href)
//   7. AI sites are blocked; "Use Saints Service AI" opens Ask AI
//   8. a proxied page can't drive the console or read it
//   9. Close Proxy unloads everything
//
//   npm i --no-save @mercuryworkshop/wisp-js@0.4.1     (once)
//   node tests/browser/offline-proxy.mjs [outDir] [--local <saints-local.js>]
// The engine is proxy-dist/px/local/saints-local.js (npm run build:proxy), or
// --local, e.g. ../frontend/dist/local/saints-local.js after its pnpm build.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launch, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };
const OUT = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))) || 'offline-proxy-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const LOCAL = path.resolve(opt('local') || path.join(ROOT, 'proxy-dist/px/local/saints-local.js'));
if (!fs.existsSync(LOCAL)) { console.error('No local engine at ' + LOCAL + '. Run npm run build:proxy, or pass --local <file>.'); process.exit(2); }

// ---- A Wisp server and a test site ----
const req = createRequire(path.join(ROOT, 'package.json'));
let wisp;
let wispLogging;
try { ({ server: wisp, logging: wispLogging } = await import('@mercuryworkshop/wisp-js/server')); } catch (e) {
  console.error('Needs @mercuryworkshop/wisp-js: npm i --no-save @mercuryworkshop/wisp-js@0.4.1');
  process.exit(2);
}
const { WebSocketServer } = req('ws');
wispLogging.set_level(wispLogging.NONE);
Object.assign(wisp.options, { allow_loopback_ips: true, allow_private_ips: true });
const wispHits = [];
const wispServer = http.createServer((q, r) => r.end('ok'));
wispServer.on('upgrade', (rq, sock, head) => { wispHits.push(rq.headers.origin || ''); wisp.routeRequest(rq, sock, head); });
await new Promise((r) => wispServer.listen(0, '127.0.0.1', r));
const WISP = `ws://127.0.0.1:${wispServer.address().port}/`;

const echo = http.createServer((q, r) => r.end('echo'));
const wss = new WebSocketServer({ noServer: true });
echo.on('upgrade', (rq, sock, head) => wss.handleUpgrade(rq, sock, head, (c) => c.on('message', (m) => c.send('pong:' + m))));
await new Promise((r) => echo.listen(0, '127.0.0.1', r));
const ECHO = `ws://127.0.0.1:${echo.address().port}/`;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const siteHits = [];
const site = http.createServer(async (rq, rs) => {
  const u = new URL(rq.url, 'http://x');
  let body = '';
  for await (const c of rq) body += c;
  siteHits.push({ path: u.pathname, ua: rq.headers['user-agent'] || '', origin: rq.headers.origin || '' });
  const send = (type, data, extra = {}) => { rs.writeHead(200, { 'content-type': type, ...extra }); rs.end(data); };
  if (u.pathname === '/') {
    return send('text/html; charset=utf-8', `<!doctype html><html><head><title>Test Home</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'"><link rel="stylesheet" href="/style.css"><script src="/app.js"></script></head>
<body><h1 id="h">Hello through Wisp</h1><img id="img" src="/pic.png"><p id="js">no js</p><p id="fetch">no fetch</p><p id="ws">no ws</p><p id="cookie"></p>
<a id="link" href="/two">two</a> <button id="jsnav" onclick="location.href='/echo?via=script'">go</button>
<form id="f" action="/echo" method="post"><input name="a" value="1&2"><button id="send">send</button></form>
<script>
fetch('/api').then(r => r.json()).then(j => document.getElementById('fetch').textContent = 'fetch ' + j.cookie);
const w = new WebSocket(${JSON.stringify(ECHO)}); w.onopen = () => w.send('ping'); w.onmessage = e => document.getElementById('ws').textContent = 'ws ' + e.data;
document.getElementById('cookie').textContent = document.cookie;
try { parent.parent.document.title; document.title += ' (parent readable!)'; } catch (e) {}
top.postMessage({ saintsProxy: 1, type: 'close' }, '*');
</script></body></html>`, { 'set-cookie': ['sid=abc; Path=/; HttpOnly', 'seen=1; Path=/'] });
  }
  if (u.pathname === '/style.css') return send('text/css', 'h1 { color: rgb(1, 2, 3); background: url(/pic.png); }');
  if (u.pathname === '/app.js') return send('text/javascript', "document.addEventListener('DOMContentLoaded', () => { document.getElementById('js').textContent = 'js ran'; });");
  if (u.pathname === '/pic.png') return send('image/png', PNG);
  if (u.pathname === '/api') return send('application/json', JSON.stringify({ cookie: rq.headers.cookie || '' }));
  if (u.pathname === '/two') return send('text/html', '<!doctype html><title>Two</title><p id="two">page two</p>');
  if (u.pathname === '/echo') return send('text/html', `<!doctype html><title>Echo</title><pre id="echo">${rq.method} ${u.search} ${body}</pre>`);
  rs.writeHead(404); rs.end('nope');
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}/`;

// The Worker serves the engine from its proxy assets (proxy-dist/px/local/);
// put it there for this run if the proxy isn't built.
const assetPath = path.join(ROOT, 'proxy-dist/px/local/saints-local.js');
const placed = !fs.existsSync(assetPath);
if (placed) { fs.mkdirSync(path.dirname(assetPath), { recursive: true }); fs.copyFileSync(LOCAL, assetPath); }

const env = await startEnv({ extraEnv: { ADMIN_TOKEN: 'test-admin-token-0123456789abcdef' } });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl, '--local', LOCAL], { stdio: 'inherit' });
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 15000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const run = Date.now().toString(36).slice(-4);
// The proxied page: the frame inside the console's frame (its wrapper).
const pageFrame = (pg) => pg.frames().find((f) => f.parentFrame() && f.parentFrame().parentFrame() === pg.mainFrame() && f.name() === 'lx-page');
async function inPage(pg, fn, ms = 15000) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < ms) {
    const f = pageFrame(pg);
    if (f) { try { last = await f.evaluate(fn); if (last) return last; } catch (e) { last = String(e.message).split('\n')[0]; } }
    await pg.waitForTimeout(150);
  }
  return '';
}
const bar = (pg) => R(pg, (r) => ({
  addr: r.querySelector('#gpa-proxy-addr').value,
  back: !r.querySelector('[data-pxc="back"]').disabled,
  forward: !r.querySelector('[data-pxc="forward"]').disabled,
  status: r.querySelector('#gpa-proxy-status').textContent,
  games: !!r.querySelector('[data-pxc="games"]'),
}));
const typeAddr = async (pg, text) => { await pg.fill(sr('#gpa-proxy-addr'), text); await pg.press(sr('#gpa-proxy-addr'), 'Enter'); };

try {
  await fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: { Authorization: 'Bearer test-admin-token-0123456789abcdef', 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlist: { on: false, users: [] } }) });

  // ---- 1: the Worker's download ----
  const dl = await fetch(env.workerUrl + '/download/saints-service.html').then((r) => r.text()).catch(() => '');
  check('The Worker\u2019s download carries the local proxy engine', dl.includes('id="saints-local-code"') && dl.includes('id="saints-service-code"'), (dl.length / 1048576).toFixed(1) + ' MB');

  const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 });
  const pg = await ctx.newPage();
  const errors = [];
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(pathToFileURL(file).href);
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host') && !document.getElementById('boot'), null, { timeout: 20000 });
  await pg.evaluate((u) => { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); }, env.workerUrl);
  await pg.fill(sr('#gpa-login-user'), 'px' + run);
  await pg.fill(sr('#gpa-login-pin'), '246810');
  await pg.click(sr('#gpa-signup-btn'));
  await waitFor(pg, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 15000);
  await R(pg, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
  await pg.waitForTimeout(800);

  // ---- 2: Proxy in the sidebar ----
  const nav = await R(pg, (r) => { const b = r.querySelector('.gpa-dropdown-item[data-tab="browser"]'); return { shown: !!b && !b.hasAttribute('data-nav-hidden') && getComputedStyle(b).display !== 'none', engine: typeof window.SaintsLocalProxy }; });
  check('Proxy is in the file\u2019s sidebar (the engine is in the file)', nav.shown && nav.engine === 'object', JSON.stringify(nav));
  await R(pg, (r) => r.querySelector('.gpa-dropdown-item[data-tab="browser"]').click());
  await pg.waitForTimeout(400);
  const lede = await R(pg, (r) => r.querySelector('.gpx-pl-lede').textContent);
  check('The launcher says it runs on this computer through the Wisp server', /this computer/.test(lede) && /Wisp/.test(lede), lede);

  // ---- 3: the Wisp server ----
  const note = (re) => waitFor(pg, (r, src) => new RegExp(src).test(r.querySelector('#gpa-proxy-wisp-note').textContent), re.source).then(() => R(pg, (r) => r.querySelector('#gpa-proxy-wisp-note').textContent));
  await pg.click(sr('#gpa-proxy-wisp-open'));
  await pg.fill(sr('#gpa-proxy-wisp'), 'ftp://not-a-socket.example');
  await pg.click(sr('#gpa-proxy-wisp-form button'));
  const bad = await note(/address the proxy can use/);
  await pg.fill(sr('#gpa-proxy-wisp'), WISP);
  await pg.click(sr('#gpa-proxy-wisp-form button'));
  const good = await note(/Saved\. .*It works/);
  check('The Wisp server can be set in the launcher (only ws:// or wss://), and is tried at once', /wss:\/\//.test(bad) && /It works \(\d+ ms\)/.test(good) && (await pg.evaluate(() => SaintsLocalProxy.wispUrl)) === WISP, bad + ' | ' + good);
  await pg.click(sr('[data-wisp="close"]'));
  await pg.screenshot({ path: path.join(OUT, '01-launcher.png') });

  // ---- 4: launch ----
  await waitFor(pg, (r) => { const b = r.querySelector('#gpa-proxy-launch-here'); return b && b.offsetParent && !b.disabled; }, null, 6000);
  await pg.click(sr('#gpa-proxy-launch-here'));
  const home = await inPage(pg, () => document.body && /Saints Search/.test(document.body.innerText) && document.title);
  const b0 = await bar(pg);
  check('Launch: Saints Search\u2019s start page, made by the file (no web page loaded)', home === 'Saints Search' && b0.addr === '' && !b0.back && !b0.games, JSON.stringify({ home, ...b0 }));
  await pg.screenshot({ path: path.join(OUT, '02-start.png') });

  // ---- 5: a site through the Wisp server ----
  await typeAddr(pg, SITE);
  const loaded = await inPage(pg, () => {
    const t = (id) => (document.getElementById(id) || {}).textContent || '';
    return /js ran/.test(t('js')) && /fetch/.test(t('fetch')) && /pong/.test(t('ws')) && document.getElementById('img').naturalWidth === 1
      ? { js: t('js'), fetch: t('fetch'), ws: t('ws'), cookie: t('cookie'), color: getComputedStyle(document.getElementById('h')).color, title: document.title } : null;
  }, 20000);
  check('A site opens through the Wisp server: scripts, styles, images, fetch and WebSocket work', loaded && loaded.color === 'rgb(1, 2, 3)' && wispHits.length > 0, JSON.stringify(loaded));
  check('…cookies are kept (HttpOnly ones sent, not shown to the page\u2019s scripts)', loaded && /sid=abc/.test(loaded.fetch) && /seen=1/.test(loaded.cookie) && !/sid=/.test(loaded.cookie));
  check('…the site sees the browser\u2019s user agent; the connection is the Wisp server\u2019s, not the browser\u2019s', siteHits.length > 0 && siteHits.every((h) => /Chrome/.test(h.ua)), siteHits.length + ' requests');
  await pg.waitForTimeout(500);
  const b1 = await bar(pg);
  check('…the bar shows the site, and Back is on', b1.addr === SITE && b1.back && /Browsing/.test(b1.status), JSON.stringify(b1));
  await pg.screenshot({ path: path.join(OUT, '03-site.png') });

  // ---- 8: a proxied page can't reach the console ----
  const stillOpen = await R(pg, (r) => r.querySelector('#gpa-proxy-stage').style.display !== 'none');
  check('A proxied page can\u2019t read the console, and its messages don\u2019t drive it', stillOpen && !/parent readable/.test(loaded ? loaded.title : ''), JSON.stringify({ stillOpen, title: loaded && loaded.title }));

  // ---- 6: links, Back/Forward, forms, script navigation ----
  await pageFrame(pg).click('#link');
  const two = await inPage(pg, () => (document.getElementById('two') || {}).textContent);
  await pg.waitForTimeout(300);
  const b2 = await bar(pg);
  await pg.click(sr('[data-pxc="back"]'));
  const backHome = await inPage(pg, () => /Hello/.test((document.getElementById('h') || {}).textContent || '') && 'home');
  await pg.waitForTimeout(300);
  const b3 = await bar(pg);
  check('A link opens through the proxy; Back comes back and Forward lights up', two === 'page two' && b2.addr === SITE + 'two' && backHome === 'home' && b3.forward, JSON.stringify({ two, b2: b2.addr, b3 }));
  await pageFrame(pg).click('#send');
  const posted = await inPage(pg, () => (document.getElementById('echo') || {}).textContent);
  check('A form posts through the proxy', /^POST\s+a=1%262/.test(posted || ''), posted);
  await pg.click(sr('[data-pxc="back"]'));
  await inPage(pg, () => document.getElementById('jsnav') && 'ok');
  await pageFrame(pg).click('#jsnav');
  const scripted = await inPage(pg, () => (document.getElementById('echo') || {}).textContent);
  check('A script\u2019s location.href goes through the proxy too', /via=script/.test(scripted || ''), scripted);

  // ---- 7: AI sites ----
  await typeAddr(pg, 'chatgpt.com');
  const blocked = await inPage(pg, () => /unsafe and inaccurate/.test(document.body ? document.body.innerText : '') && 'blocked');
  check('AI sites are blocked with the Saints message', blocked === 'blocked');
  await pg.screenshot({ path: path.join(OUT, '04-blocked.png') });
  await pageFrame(pg).click('[data-lx-action="open-ai"]');
  const ask = await waitFor(pg, (r) => r.querySelector('#gpa-proxy-stage').style.display === 'none' && r.querySelector('.gpa-pane[data-pane="ask"]').offsetParent !== null, null, 6000);
  check('\u201cUse Saints Service AI\u201d closes the proxy and opens Ask AI', ask);

  // ---- 9: closed ----
  const closed = await R(pg, (r) => { const f = r.querySelector('#gpa-proxy-frame'); return { srcdoc: f.hasAttribute('srcdoc'), status: r.querySelector('#gpa-proxy-status').textContent }; });
  check('Closing unloads the proxy', !closed.srcdoc && !pageFrame(pg) && /Not connected/.test(closed.status), JSON.stringify(closed));

  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  await env.close();
  wispServer.close();
  echo.close();
  site.close();
  if (placed) fs.rmSync(path.join(ROOT, 'proxy-dist/px'), { recursive: true, force: true });
}
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
