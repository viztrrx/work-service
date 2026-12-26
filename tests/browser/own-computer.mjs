// The terminal on your own computer (ssh in the admin shell), the home
// network scan and device requests, the Worker's own commands, and the
// downloaded file's update banner. Against worker.js in workerd and the real
// agent (agent/saints-agent.py, downloaded from the Worker as a person would),
// with a stand-in ESP32 on 127.0.0.1. Each part has its own Worker:
//   app    the web app: pair, ssh, vim, Ctrl+C, leave and come back, the agent
//          restarting, claude, scan, lan, where, who may
//   file   the downloaded file: ssh from it, the update banner (saved in place,
//          and the download when the browser can't save in place)
//   phone  an iPhone: the key bar (Esc, Ctrl, arrows, ^C)
//   copy   selecting, copying and pasting with a mouse and a keyboard
//   touch  the same with a finger: press and hold, the handles, Copy and Paste
//   cloud  the cloud computer: cloud/worker.js in Node, with a stand-in for
//          Cloudflare's container that runs the agent (--cloud) as a process
//          (its disk a folder; a save copies it). start, tools, get, save,
//          stop, start again with the files, reset, stopping when idle.
//          CLOUD_DOCKER=<image> uses real containers of that image instead
//          (built from cloud/Dockerfile; saves are docker commit).
//   wifi   scan and lan are about the Wi-Fi the file is open on: two homes with
//          the same addresses and different devices (lan-lab.py: Linux, root and
//          pyroute2; left out without them, LAB_PYTHON names another python3).
//          From the file alone, by a paired computer on that Wi-Fi, and never by
//          one that's elsewhere.
//   node tests/browser/own-computer.mjs [outDir] [app | file | phone | copy | touch | cloud | wifi]
// AGENT_PYTHON=python3.15 runs the paired computer's agent with that Python.
// AGENT_MAC=1 runs it as if on a Mac (tests/fixtures/as-mac.py), started the way
// a Mac does at login: with a bare PATH.
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'own-computer-out'), PART = process.argv[3] || '';
fs.mkdirSync(OUT, { recursive: true });
const MAC = !!process.env.AGENT_MAC, AGENT_RUN = [process.env.AGENT_PYTHON || 'python3', ...(MAC ? [path.join(ROOT, 'tests/fixtures/as-mac.py')] : [])];
const AGENT_PATH = MAC ? '/usr/bin:/bin:/usr/sbin:/sbin' : process.env.PATH;
const LAB_PY = process.env.LAB_PYTHON || 'python3', LAB = path.join(ROOT, 'tests/browser/lan-lab.py');
const canLab = () => { try { execFileSync(LAB_PY, ['-c', 'import os, pyroute2; assert os.getuid() == 0'], { stdio: 'ignore' }); return process.platform === 'linux'; } catch (e) { return false; } };
if (!PART) {
  if (!canLab()) console.log('SKIP  [wifi] needs Linux, root and pyroute2 (LAB_PYTHON=<a python3 that has it>)');
  const runs = await Promise.all(['app', 'file', 'phone', 'copy', 'touch', 'cloud', ...(canLab() ? ['wifi'] : [])].map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ code, text }));
  })));
  runs.forEach((r) => console.log(r.text.trim()));
  const n = runs.map((r) => /(\d+)\/(\d+) checks passed/.exec(r.text) || [0, 0, 1]);
  console.log(`${n.reduce((s, x) => s + Number(x[1]), 0)}/${n.reduce((s, x) => s + Number(x[2]), 0)} checks passed in all`);
  process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
}
const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const results = [], errors = [], lab = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  [${PART}] ${name}${!ok && detail ? '  — ' + String(detail).replace(/\n/g, ' ⏎ ').slice(-700) : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef', OWNER_CODE = 'owner-code-test-0123456789', PIN = '246810', run = Date.now().toString(36).slice(-4);
const ADA = 'ada' + run, SAM = 'sam' + run;
// The script as the Worker fetches it (CONSOLE_SCRIPT_URL). The file part
// gets it as it is in the repo, so the Worker can make files from it itself.
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'); rs.end(['file', 'wifi'].includes(PART) ? code : pointAtWorker(code, env.workerUrl)); });
// The cloud computer's Worker (part "cloud"), at an address of its own.
const cloudBox = { ns: null, boxes: new Map(), snaps: new Map(), made: [], log: '' };
const cloudHost = PART === 'cloud' ? await startCloud() : null;
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, OWNER_CODE, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js`, ...(cloudHost ? { CLOUD_URL: cloudHost.url } : PART === 'app' ? { CLOUD_URL: 'http://127.0.0.1:9' } : {}) } });
const W = env.workerUrl;
if (cloudHost) cloudHost.env.SERVER = W;
const admin = (p, b) => fetch(W + p, { method: b ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const register = async (user, headers = {}) => {
  const verifier = crypto.pbkdf2Sync(`gpa-server|${user}|${PIN}`, 'gpa-server-salt|' + user, 210000, 32, 'sha256').toString('hex');
  const r = await fetch(W + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body: JSON.stringify({ user, verifier, device: crypto.randomBytes(16).toString('hex') }) });
  if (!r.ok) throw new Error('register ' + user + ' ' + r.status + ' ' + await r.text());
  return (await r.json()).token;
};
// A sign-in of its own (a role change ends the sessions an account had).
const login = async (user) => {
  const verifier = crypto.pbkdf2Sync(`gpa-server|${user}|${PIN}`, 'gpa-server-salt|' + user, 210000, 32, 'sha256').toString('hex');
  const d = await (await fetch(W + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ user, verifier, device: crypto.randomBytes(16).toString('hex') }) })).json();
  if (!d.token) throw new Error('login ' + user + ': ' + JSON.stringify(d));
  return d.token;
};
// The Worker as the console asks it (the file's requests say Origin: null).
const term = (session, p, b, origin = 'null') => fetch(W + p, { method: b ? 'POST' : 'GET', headers: { 'X-GPA-Session': session, 'Content-Type': 'application/json', Origin: origin }, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) }));

// A stand-in ESP32: its own page, a state, and an LED to switch.
let led = false;
const esp = http.createServer((rq, rs) => {
  let body = ''; rq.on('data', (d) => { body += d; });
  rq.on('end', () => {
    if (rq.url === '/') { rs.setHeader('Content-Type', 'text/html'); rs.setHeader('Server', 'esp32-arduino'); rs.end('<!doctype html><title>ESP32 Kitchen Light</title><h1>LED</h1>'); return; }
    if (rq.url === '/state') { rs.setHeader('Content-Type', 'application/json'); rs.end(JSON.stringify({ led, uptime: 1234 })); return; }
    if (rq.url === '/led' && rq.method === 'POST') { try { led = !!JSON.parse(body).on; } catch (e) { rs.statusCode = 400; } rs.setHeader('Content-Type', 'application/json'); rs.end(JSON.stringify({ led })); return; }
    rs.statusCode = 404; rs.end('not here');
  });
});
await new Promise((r) => esp.listen(0, '127.0.0.1', r));
const ESP = 'http://127.0.0.1:' + esp.address().port;

// The agent as a person runs it: downloaded from the Worker, no --server.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-agent-' + PART + '-'));
fs.writeFileSync(path.join(home, '.bashrc'), "PS1='me@homepc:\\w\\$ '\n");
fs.writeFileSync(path.join(home, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n' + (MAC ? 'export PATH="$PATH:' + process.env.PATH + '"\n' : ''));
let agent = null, agentLog = '';
async function startAgent(args) {
  const py = path.join(home, 'saints-agent.py');
  if (!fs.existsSync(py)) fs.writeFileSync(py, await (await fetch(W + '/term/agent.py')).text());
  agent = spawn(AGENT_RUN[0], [...AGENT_RUN.slice(1), py, ...args, '--config', path.join(home, 'agent.json'), '--name', 'homepc'], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: AGENT_PATH, HOME: home, SHELL: '/bin/bash', LANG: 'C.UTF-8', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', TZ: 'UTC' } });
  agent.exited = new Promise((r) => agent.on('exit', (code) => r(code)));
  agent.stdout.on('data', (d) => { agentLog += d; }); agent.stderr.on('data', (d) => { agentLog += d; });
  return agent;
}

// ---- The cloud computer, here ----
async function startCloud() {
  const { default: worker, CloudBox } = await import(pathToFileURL(path.join(ROOT, 'cloud/worker.js')).href);
  const DOCKER = process.env.CLOUD_DOCKER || '';
  const NO_PROXY = '127.0.0.1,localhost';
  class Storage { constructor() { this.m = new Map(); } async get(k) { return structuredClone(this.m.get(k)); } async put(k, v) { this.m.set(k, structuredClone(v)); } async delete(k) { return this.m.delete(k); } }
  // A container: the agent as a process, its home folder the disk.
  class ProcContainer {
    constructor() { this.images = { box: 'saints-cloud-box:test' }; this.proc = null; this.running = false; }
    start(o) {
      const disk = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-cloud-disk-'));
      cloudBox.made.push(disk);
      if (o.containerSnapshot) fs.cpSync(cloudBox.snaps.get(o.containerSnapshot.id), disk, { recursive: true });
      else {
        // A fresh disk: a prompt, and a stand-in apt-get that "installs" a package as a little script.
        fs.mkdirSync(path.join(disk, '.fakebin'));
        fs.writeFileSync(path.join(disk, '.bashrc'), "PS1='root@cloud:\\w\\$ '\nexport PATH=\"$HOME/.fakebin:$PATH\"\n");
        fs.writeFileSync(path.join(disk, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
        fs.writeFileSync(path.join(disk, '.fakebin/apt-get'), '#!/bin/sh\ncase "$1" in\n  update) echo "Reading package lists... Done" ;;\n  install) shift; for p in "$@"; do case "$p" in -*) ;; *) echo "Setting up $p (3.03) ..."; printf \'#!/bin/sh\\necho "< $* > said the cow"\\n\' > "$HOME/.fakebin/$p"; chmod +x "$HOME/.fakebin/$p" ;; esac; done ;;\nesac\n', { mode: 0o755 });
      }
      this.disk = disk; this.running = true;
      (async () => {
        const py = path.join(disk, '.saints-agent.py');
        fs.writeFileSync(py, await (await fetch(o.env.SAINTS_SERVER + '/term/agent.py')).text());
        const proc = this.proc = spawn('python3', [py, '--cloud'], { cwd: disk, stdio: ['ignore', 'pipe', 'pipe'],
          env: { PATH: path.join(disk, '.fakebin') + ':' + process.env.PATH, HOME: disk, SHELL: '/bin/bash', LANG: 'C.UTF-8', TZ: 'UTC', NO_PROXY, no_proxy: NO_PROXY, SAINTS_CLOUD_PING: '2', ...o.env } });
        proc.stdout.on('data', (d) => { cloudBox.log += d; }); proc.stderr.on('data', (d) => { cloudBox.log += d; });
        proc.on('exit', () => { if (this.proc === proc) this.running = false; });
      })().catch((e) => { cloudBox.log += 'start: ' + e + '\n'; this.running = false; });
    }
    async destroy() { const p = this.proc; this.proc = null; this.running = false; if (p) p.kill('SIGKILL'); }
    async setInactivityTimeout(ms) { this.keep = ms; }
    async snapshotContainer() {
      const id = 'snap-' + (cloudBox.snaps.size + 1), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-cloud-snap-'));
      cloudBox.made.push(dir); fs.cpSync(this.disk, dir, { recursive: true }); cloudBox.snaps.set(id, dir);
      return { id, size: fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0) };
    }
  }
  // …or a real one (CLOUD_DOCKER=<image>): docker run, docker commit for a save.
  class DockerContainer {
    constructor() { this.images = { box: DOCKER }; this.cid = ''; }
    get running() { if (!this.cid) return false; try { return execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', this.cid], { encoding: 'utf8' }).trim() === 'true'; } catch (e) { return false; } }
    start(o) {
      const image = o.containerSnapshot ? o.containerSnapshot.id : DOCKER;
      const vars = { ...o.env, NO_PROXY, no_proxy: NO_PROXY, SAINTS_CLOUD_PING: '2' };
      this.cid = execFileSync('docker', ['run', '-d', '--network', 'host', ...Object.entries(vars).flatMap(([k, v]) => ['-e', k + '=' + v]), image], { encoding: 'utf8' }).trim();
      cloudBox.made.push('docker:' + this.cid);
    }
    async destroy() { if (this.cid) { try { cloudBox.log += execFileSync('docker', ['logs', this.cid], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); execFileSync('docker', ['rm', '-f', this.cid], { stdio: 'ignore' }); } catch (e) { /* gone */ } } }
    async setInactivityTimeout(ms) { this.keep = ms; }
    async snapshotContainer() {
      const id = 'saints-cloud-snap:' + run + '-' + (cloudBox.snaps.size + 1);
      await new Promise((ok, no) => execFile('docker', ['commit', this.cid, id], (e) => (e ? no(e) : ok())));   // (takes 10 s: don't block the browser's messages)
      cloudBox.snaps.set(id, id); cloudBox.made.push('image:' + id);
      return { id, size: Number(execFileSync('docker', ['image', 'inspect', '-f', '{{.Size}}', id], { encoding: 'utf8' }).trim()) };
    }
  }
  cloudBox.ns = {
    idFromName: (n) => n,
    get: (n) => {
      if (!cloudBox.boxes.has(n)) { const ctx = { storage: new Storage(), container: DOCKER ? new DockerContainer() : new ProcContainer(), blockConcurrencyWhile: (f) => f() }; cloudBox.boxes.set(n, { ctx, obj: new CloudBox(ctx, {}) }); }
      const b = cloudBox.boxes.get(n); return { fetch: (u, init) => b.obj.fetch(new Request(u, init)) };
    }
  };
  const cenv = { BOX: cloudBox.ns, SERVER: '', INSTANCE: 'standard-1', IDLE_MINUTES: '0.75' };
  const srv = http.createServer((rq, rs) => {
    const chunks = []; rq.on('data', (d) => chunks.push(d));
    rq.on('end', async () => {
      try {
        const body = ['GET', 'HEAD', 'OPTIONS'].includes(rq.method) ? undefined : Buffer.concat(chunks);
        const r = await worker.fetch(new Request('http://127.0.0.1:' + srv.address().port + rq.url, { method: rq.method, headers: rq.headers, body }), cenv);
        rs.writeHead(r.status, Object.fromEntries(r.headers)); rs.end(Buffer.from(await r.arrayBuffer()));
      } catch (e) { cloudBox.log += 'cloud worker: ' + (e.stack || e) + '\n'; rs.statusCode = 500; rs.end(String(e)); }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: 'http://127.0.0.1:' + srv.address().port, env: cenv, srv, container: () => { const b = [...cloudBox.boxes.values()][0]; return b && b.ctx.container; } };
}
// A WebSocket handshake by hand: only its HTTP status matters here.
const wsStatus = (url) => new Promise((done) => {
  const rq = http.get(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64') } });
  rq.on('upgrade', (res, sock) => { sock.destroy(); done(101); }); rq.on('response', (res) => { res.resume(); done(res.statusCode); }); rq.on('error', () => done(0));
});

const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
async function signIn(page, user) {
  await page.fill(sr('#gpa-login-user'), user); await page.fill(sr('#gpa-login-pin'), PIN); await page.click(sr('#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in ' + user + ': ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
async function open(where, user, opts = DESK, init) {
  const ctx = await browser.newContext({ acceptDownloads: true, ...opts }); ctx.setDefaultTimeout(8000);
  await ctx.addInitScript((u) => { if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, W);
  if (init) await ctx.addInitScript(init);
  if (process.env.WSLOG) await ctx.addInitScript(() => {   // WSLOG=1: the terminal's last messages, in terminal-messages.log
    const L = window.__ws = [], t0 = Date.now(), snd = WebSocket.prototype.send;
    const rec = (dir, d) => { if (!/"t":"(in|out|opened|hello|agent|exit|gone|err|size|open|attach)"/.test(d)) return; L.push(((Date.now() - t0) / 1000).toFixed(2) + ' ' + dir + ' ' + d.replace(/"(c|sid)":"\w+",/g, '')); if (L.length > 400) L.shift(); };
    WebSocket.prototype.send = function (d) { if (/\/term\//.test(this.url)) rec('>', String(d)); return snd.call(this, d); };
    const Orig = window.WebSocket;
    window.WebSocket = function (u, pr) { const ws = new Orig(u, pr); if (/\/term\//.test(u)) ws.addEventListener('message', (e) => rec('<', String(e.data))); ws.addEventListener('close', (e) => L.push('close ' + e.code)); return ws; };
    window.WebSocket.prototype = Orig.prototype; Object.assign(window.WebSocket, { OPEN: 1, CLOSED: 3, CONNECTING: 0, CLOSING: 2 });
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(user + ': ' + e));
  await page.goto(where); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  if (user) await signIn(page, user);
  return page;
}
const text = (page) => R(page, (r) => r.querySelector('.gsh-out').innerText);
const ready = (page) => waitFor(page, (r) => / · (owner|admin)$/.test(r.querySelector('.gsh-who').textContent), null, 15000);
async function cmd(page, line, { ask, ms = 20000 } = {}) {
  const n = await R(page, (r) => r.querySelector('.gsh-out').childElementCount);
  await page.fill(sr('.gsh-i'), line); await page.press(sr('.gsh-i'), 'Enter');
  if (ask) return (await waitFor(page, (r) => /yes or no/.test(r.querySelector('.gsh-ps').textContent))) ? R(page, (r) => r.querySelector('.gsh-l.ask:last-child').textContent) : 'no question: ' + await text(page);
  await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true', null, ms);
  return R(page, (r, k) => [...r.querySelectorAll('.gsh-out > *')].slice(k).filter((e) => !e.matches('.cmd')).map((e) => e.innerText).join('\n'), n);
}
const answer = async (page, a) => { await page.fill(sr('.gsh-i'), a); await page.press(sr('.gsh-i'), 'Enter'); await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true' && r.querySelector('.gsh-ps').textContent === '$', null, 20000); return R(page, (r) => r.querySelector('.gsh-out').lastElementChild.innerText); };
// The terminal's screen as text, and waiting for something on it
const screen = (page) => R(page, (r) => [...r.querySelectorAll('.gtm-scr .gtm-r')].map((e) => e.textContent).join('\n'));
const allText = (page) => R(page, (r) => [...r.querySelectorAll('.gtm-lines .gtm-r')].map((e) => e.textContent).join('\n'));
const onScreen = (page, re, ms = 10000) => waitFor(page, (r, [src, fl]) => new RegExp(src, fl).test([...r.querySelectorAll('.gtm-scr .gtm-r')].map((e) => e.textContent).join('\n')), [re.source, re.flags], ms);
const inTerm = (page) => R(page, (r) => r.querySelector('#gsh').classList.contains('term') && !r.querySelector('.gtm').hidden);
const typeIn = async (page, s) => { await page.keyboard.type(s, { delay: 8 }); };
const enter = async (page, s) => { if (s) await typeIn(page, s); await page.keyboard.press('Enter'); };
const who = (page) => R(page, (r) => r.querySelector('.gsh-who').textContent);
// Screenshots; with DOCS=1 the ones the README shows go to docs/screenshots/20-terminal/ too.
const DOCS = process.env.DOCS ? path.join(ROOT, 'docs/screenshots/20-terminal') : '';
if (DOCS) fs.mkdirSync(DOCS, { recursive: true });
async function shot(page, name, doc) {
  await R(page, (r) => r.querySelectorAll('#gpa-toast-wrap > *, #gpa-spop-wrap > *').forEach((e) => e.remove())).catch(() => {});   // (the "new account" pop-ups the test's sign-ups cause)
  await page.screenshot({ path: path.join(OUT, `${PART}-${name}.png`) });
  if (DOCS && doc) fs.copyFileSync(path.join(OUT, `${PART}-${name}.png`), path.join(DOCS, doc + '.png'));
}
const DESK = { viewport: { width: 1200, height: 820 }, deviceScaleFactor: 2 };

// Pairs the agent through the shell's pair command: the code it shows, run on the "computer".
async function pairFromShell(page) {
  const said = await cmd(page, 'pair homepc');
  const code = (/code ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(said) || [])[1];
  check('pair shows a code and the commands to run', !!code && said.includes(W + '/term/agent.py') && /python3 saints-agent\.py --pair/.test(said) && /irm .*-OutFile saints-agent\.py/.test(said), said);
  check('…with buttons to copy them and to download the agent', (await R(page, (r) => [...[...r.querySelectorAll('.gsh-acts')].at(-1).querySelectorAll('button')].map((b) => b.textContent).join('|'))) === 'Copy the Mac/Linux command|Copy the Windows command|Download the agent');
  await startAgent(['--pair', code]);
  const ok = await waitFor(page, (r) => /homepc \(.*\) is paired and connected/.test(r.querySelector('.gsh-out').innerText), null, 20000);
  check('…and says when the computer has connected', ok, agentLog);
  return code;
}

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  await register('ivan', { 'X-GPA-Owner': OWNER_CODE });
  await register(ADA); const SAM_S = await register(SAM);
  await admin('/admin/user/action', { u: ADA, action: 'setrole', role: 'admin' });
  const ADA_S = await login(ADA);

  if (PART === 'app') {
    const p = await open(W + '/console/', 'ivan');
    await p.keyboard.press('Control+Backquote'); await ready(p);
    check('computers: none yet, and how to add one', /No computer is paired yet\. pair adds one/.test(await cmd(p, 'computers')));
    check('ssh with none: how to add one', /No computer is paired yet\. pair adds one/.test(await cmd(p, 'ssh')));
    const cl0 = await cmd(p, 'cloud');
    check('cloud, when its Worker doesn’t answer, says it isn’t set up', /isn’t set up yet: its Worker \(http:\/\/127\.0\.0\.1:9\) doesn’t answer[\s\S]*“A cloud computer”/.test(cl0), cl0);
    check('…and makes nothing', /No computer is paired yet/.test(await cmd(p, 'computers')));
    const help = await cmd(p, 'help');
    check('help has the new groups', /Computers[\s\S]*ssh \[computer\] \[command\][\s\S]*claude[\s\S]*scan[\s\S]*lan[\s\S]*Server[\s\S]*where[\s\S]*curl[\s\S]*dig[\s\S]*tcping/.test(help), help);
    const script = await (await fetch(W + '/term/agent.py')).text();
    check('The agent from the Worker knows the Worker’s address', script.includes('DEFAULT_SERVER = ' + JSON.stringify(W)) && /^#!\/usr\/bin\/env python3/.test(script));
    await pairFromShell(p);
    await shot(p, 'pair', '02-pair');
    const list = await cmd(p, 'computers');
    check('computers shows it online, with its user and address', /homepc\s+online/.test(list) && /@/.test(list), list);
    const tl = await cmd(p, 'tools', { ms: 40000 });
    check('tools: what’s installed on it, with versions', /Bash\s+\d+\.\d/.test(tl) && /Python\s+\d+\.\d/.test(tl) && /Git\s+\d+\.\d/.test(tl), tl);
    check('…also what only a terminal’s PATH has (node, npm)', /Node\.js\s+\d+\.\d/.test(tl) && /npm\s+\d+\.\d/.test(tl) && tl.includes(MAC ? 'mac, ' : 'linux, '), tl);
    check('get git: it’s there already', /git is installed on homepc already \(\d/.test(await cmd(p, 'get git')));

    // ---- ssh ----
    await cmd(p, 'ssh');
    check('ssh opens the terminal in place of the command line', await waitFor(p, (r) => r.querySelector('#gsh').classList.contains('term'), null, 8000));
    check('…with the computer’s shell in it', await onScreen(p, /me@homepc:~[#$]/, 15000), await screen(p) + agentLog);
    check('…and the header says where you are', /@/.test(await who(p)) && !/connecting|offline/.test(await who(p)), await who(p));
    check('Typing goes to the computer', await R(p, (r) => r.activeElement === r.querySelector('.gtm-in')));
    await enter(p, 'echo hello-$((6*7))');
    check('…and what it prints comes back', await onScreen(p, /^hello-42$/m), await screen(p));
    await enter(p, 'stty size');
    const rowsShown = await R(p, (r) => r.querySelectorAll('.gtm-scr .gtm-r').length);
    check('The computer is told the size it’s shown at', await onScreen(p, new RegExp('^' + rowsShown + ' (\\d+)$', 'm')), await screen(p));
    const cols = Number((new RegExp('^' + rowsShown + ' (\\d+)$', 'm').exec(await screen(p)) || [])[1]);
    check('…which fills the width', cols >= 100, cols);
    await enter(p, "printf '\\e[1;31mRED\\e[0m \\e[38;5;46mGREEN\\e[0m \\e[48;2;10;20;200m BLUE \\e[0m \\e[4mline\\e[0m 中文 ✓\\n'");
    await onScreen(p, /RED GREEN\s+BLUE\s+line 中文 ✓/);
    const looks = await R(p, (r) => { const sp = [...r.querySelectorAll('.gtm-scr span')]; const f = (t) => sp.find((s) => s.textContent.trim() === t); return { red: f('RED') && f('RED').style.cssText, green: f('GREEN') && f('GREEN').style.cssText, blue: f('BLUE') && f('BLUE').style.cssText, line: f('line') && f('line').style.cssText, wide: sp.filter((s) => s.classList.contains('f2')).map((s) => s.textContent).join('') }; });
    check('Colours: 16, 256 and 24-bit, bold and underline', /color/.test(looks.red) && /font-weight: 700/.test(looks.red) && /color: rgb\(0, 2[0-9]{2}, 0\)/.test(looks.green) && /background: rgb\(10, 20, 200\)/.test(looks.blue) && /underline/.test(looks.line), JSON.stringify(looks));
    check('Wide letters take two cells', /^(中文)+$/.test(looks.wide), JSON.stringify(looks));
    await shot(p, 'shell');

    // Keys a program needs: Esc stays in vim, Ctrl+C stops, Ctrl+L clears
    await enter(p, 'vim -u NONE -N -i NONE ~/note.txt');
    check('vim takes over the screen (alternate screen)', await waitFor(p, (r) => r.querySelector('.gtm').classList.contains('alt'), null, 8000) && await onScreen(p, /note\.txt/), await screen(p));
    await typeIn(p, 'iHello from vim'); await p.keyboard.press('Escape');
    check('Esc goes to vim, not to the console', await inTerm(p) && await R(p, (r) => !r.querySelector('#gsh').hidden));
    await typeIn(p, ':wq'); await p.keyboard.press('Enter');
    check('…and when vim ends, the shell’s screen is back', await waitFor(p, (r) => !r.querySelector('.gtm').classList.contains('alt'), null, 8000) && await onScreen(p, /hello-42/), await screen(p));
    await onScreen(p, /me@homepc:~[#$]\s*$/m); await p.waitForTimeout(300);
    await enter(p, 'cat ~/note.txt');
    check('…with the file vim wrote', await onScreen(p, /^Hello from vim$/m), await screen(p) + ' ¦ ' + await who(p) + ' ¦ focus: ' + await R(p, (r) => (r.activeElement ? r.activeElement.className : 'none')) );
    if (process.env.WSLOG) fs.writeFileSync(path.join(OUT, 'terminal-messages.log'), await p.evaluate(() => (window.__ws || []).join('\n')));
    await enter(p, 'sleep 30; echo SLEPT');
    await p.waitForTimeout(400); await p.keyboard.press('Control+c');
    check('Ctrl+C stops what runs', await onScreen(p, /\^C\s*\n?.*me@homepc:~[#$]\s*$/m, 4000) && !/^SLEPT$/m.test(await screen(p)), await screen(p));
    await p.keyboard.press('Control+l');
    check('Ctrl+L clears the screen (the console doesn’t take it)', await waitFor(p, (r) => /^me@homepc:~[#$]\s*$/.test([...r.querySelectorAll('.gtm-scr .gtm-r')][0].textContent), null, 4000) && /Connecting to/.test(await text(p)), await screen(p));
    await enter(p, 'seq 1 300');
    await onScreen(p, /^300$/m);
    check('What scrolls off the top is kept above', /^1$/m.test(await allText(p)) && await R(p, (r) => r.querySelector('.gtm-sbk').childElementCount >= 250));
    await enter(p, 'top -b -n 1 | head -3 && tput cols');
    check('Programs see a 256-colour xterm', await onScreen(p, /load average/) && /TERM_OK/.test(await (async () => { await enter(p, 'test "$TERM" = xterm-256color && echo TERM_OK'); await onScreen(p, /TERM_OK/); return screen(p); })()));

    // Leave and come back: it kept running
    await enter(p, 'export MARK=kept-$((40+2))');
    await R(p, (r) => r.querySelector('.gtm-leave').click());
    check('Leave goes back to the command line', !(await inTerm(p)) && /Left the terminal on .* keeps running there for 15 minutes/.test(await text(p)));
    await cmd(p, 'ssh');
    check('ssh brings the same terminal back, with what was on it', /Back to the terminal on/.test(await text(p)) && await onScreen(p, /me@homepc:~[#$]/, 10000) && /seq 1 300|TERM_OK/.test(await allText(p)), await allText(p));
    await enter(p, 'echo $MARK');
    check('…and the same shell', await onScreen(p, /^kept-42$/m), await screen(p));

    // The agent stops and starts again (the computer restarted): told, and a new terminal
    agent.kill('SIGTERM'); await agent.exited;
    check('When the computer goes away, the header says so', await waitFor(p, (r) => /offline/.test(r.querySelector('.gsh-who').textContent), null, 15000), await who(p));
    await startAgent([]);
    check('…and when it’s back, a new shell (the old one ended with it)', await waitFor(p, (r) => !/offline|connecting/.test(r.querySelector('.gsh-who').textContent), null, 20000) && await onScreen(p, /me@homepc:~[#$]/, 10000), await who(p) + '\n' + await screen(p) + agentLog);
    await enter(p, 'echo ${MARK:-fresh}');
    check('…which is a fresh one', await onScreen(p, /^fresh$/m), await screen(p));
    await enter(p, 'exit');
    check('exit ends it: back to the command line, as ssh says it', await waitFor(p, (r) => !r.querySelector('#gsh').classList.contains('term'), null, 8000) && /Connection to \S+ closed\./.test(await text(p)), await text(p));

    // claude, the program the terminal is for
    await cmd(p, 'claude');
    const claudeUp = await onScreen(p, /Claude|claude|Welcome|theme|Trust|trust/i, 30000);
    check('claude opens Claude Code on the computer, drawn as in a real terminal', claudeUp, await screen(p));
    await p.waitForTimeout(2500);
    await shot(p, 'claude', '01-claude');
    const grid = await R(p, (r) => ({ n: r.querySelectorAll('.gtm-scr .gtm-r').length, boxes: r.querySelectorAll('.gtm-scr .f').length }));
    check('…box drawing and symbols sit in their own cells', grid.boxes > 0, JSON.stringify(grid));
    await p.keyboard.press('Control+c'); await p.waitForTimeout(300); await p.keyboard.press('Control+c'); await p.waitForTimeout(1200);
    if (await inTerm(p)) { await p.keyboard.press('Control+d'); await waitFor(p, (r) => !r.querySelector('#gsh').classList.contains('term') || /me@homepc:~[#$]\s*$/.test([...r.querySelectorAll('.gtm-scr .gtm-r')].map((e) => e.textContent).join('\n')), null, 8000); if (await inTerm(p)) await enter(p, 'exit'); }   // (on the console's own command line, exit closes the shell)
    await waitFor(p, (r) => !r.querySelector('#gsh').classList.contains('term'), null, 8000);
    check('Ctrl+C twice quits claude; then exit', !(await inTerm(p)), await screen(p).catch(() => ''));

    // The home network (the shell made bigger, for the screenshot)
    await R(p, (r) => { r.querySelector('.gsh-out').textContent = ''; r.querySelector('.gsh-big').click(); });
    const sc = await cmd(p, 'scan', { ms: 60000 });
    check('scan finds what is on the home network, from the computer', /\d+ devices? on \d+\.\d+\.\d+\.\d+\/\d+, seen from homepc/.test(sc), sc);
    check('…and names what it can (the router here)', /Router/.test(sc) || /0 devices/.test(sc), sc);
    check('devices shows the last scan again', /seen from homepc/.test(await cmd(p, 'devices')));
    const st = await cmd(p, 'lan get ' + ESP + '/state');
    check('lan get asks a device at home, through the computer', /^200 OK/.test(st) && /"led": false/.test(st) && /application\/json/.test(st), st);
    const on = await cmd(p, 'lan post ' + ESP + '/led {"on":true}');
    check('lan post sends it JSON (the LED is on)', /"led": true/.test(on) && led === true, on);
    await shot(p, 'lan', '03-scan-and-lan');
    const page1 = await cmd(p, 'lan ' + ESP + '/');
    check('…and a device’s own page comes back as text', /ESP32 Kitchen Light/.test(page1) && /esp32-arduino/.test(page1), page1);
    check('Only devices at home: an internet address is refused by the computer', /Only devices on the home network/.test(await cmd(p, 'lan get http://8.8.8.8/')));

    // The Worker's own commands
    const wh = await cmd(p, 'where');
    check('where says what the Worker is (and isn’t)', /Data center/.test(wh) && /isn’t a computer with a shell/.test(wh), wh);
    check('curl only fetches public addresses', /Only public http\(s\) addresses/.test(await cmd(p, 'curl http://127.0.0.1:' + esp.address().port + '/')));
    check('dig says how to use it', /Like: dig example.com/.test(await cmd(p, 'dig')));

    // Who may
    check('Someone without a role can’t use it', (await term(SAM_S, '/term/agents')).status === 403);
    const ada = await term(ADA_S, '/term/agents');
    check('An admin sees only their own computers', !!ada.agents && ada.agents.length === 0, JSON.stringify(ada));
    const tk = await term(ADA_S, '/term/ticket', {});
    check('…and can’t open a terminal on the owner’s', tk.status === 404 && /No computer is paired/.test(tk.error), JSON.stringify(tk));
    check('A website can’t ask for one', (await term(ADA_S, '/term/agents', null, 'https://example.com')).status === 403);
    const audit = (await admin('/admin/audit')).entries.map((e) => e.action);
    check('Pairing, opening, scanning and device requests are in the Audit log', ['term_paired', 'term_open', 'term_scan', 'term_lan', 'term_pair_code'].every((a) => audit.includes(a)), audit.slice(0, 20).join());

    // Removing it stops its key at once
    await cmd(p, 'unpair homepc', { ask: true });
    const gone = await answer(p, 'yes');
    check('unpair removes it (after asking)', /homepc is removed/.test(gone), gone);
    check('…and the agent stops: its key no longer works', await Promise.race([agent.exited.then((c) => c === 3 || c === 2), new Promise((r) => setTimeout(() => r(false), 15000))]), agentLog.slice(-400));
  }

  // ---- Selecting, copying and pasting ----
  // Where a piece of text is on the page (its first place from the bottom up), in pixels.
  const place = (page, want) => R(page, (r, w) => {
    const rows = [...r.querySelectorAll('.gtm-lines .gtm-r')].reverse(), el = rows.find((x) => x.offsetParent && x.textContent.includes(w)); if (!el) return null;
    const b = el.getBoundingClientRect(), cw = parseFloat(r.querySelector('.gtm').style.getPropertyValue('--tm-cw')), i = el.textContent.indexOf(w);
    return { x: b.left + i * cw, end: b.left + (i + w.length) * cw, y: b.top + b.height / 2, cw, ch: b.height };
  }, want);
  const clip = (page) => page.evaluate(() => navigator.clipboard.readText());
  const setClip = (page, s) => page.evaluate((x) => navigator.clipboard.writeText(x), s);
  const marked = (page) => R(page, (r) => [...r.querySelectorAll('.gtm-mark')].some((m) => m.getBoundingClientRect().width > 0));
  const mayClip = { permissions: ['clipboard-read', 'clipboard-write'] };
  // A program that prints $M, then exactly what it is sent, until q.
  const SHOW = "stty raw -echo\npython3 -c '\nimport os\nos.write(1, os.environ[\"M\"].encode().decode(\"unicode_escape\").encode())\nwhile 1:\n d = os.read(0, 9999)\n os.write(1, (repr(d) + \"\\r\\n\").encode())\n if d == b\"q\": break\n'\nstty sane; printf '\\e[?1002l\\e[?1006l\\e[?2004l'";
  fs.writeFileSync(path.join(home, 'show.sh'), SHOW + '\n');

  if (PART === 'file') {
    // A file from the Worker, as it is now: no banner
    const fresh = path.join(OUT, 'file-fresh.html');
    fs.writeFileSync(fresh, await (await fetch(W + '/download/saints-service.html')).text());
    const v = await (await fetch(W + '/download/version')).json();
    check('The Worker says which version a file downloaded now is', /^[0-9a-f]{16}$/.test(v.version) && v.outdated === null && v.file === '/download/saints-service.html');
    check('…and whether a file is out of date', (await (await fetch(W + '/download/version?have=' + v.version)).json()).outdated === false && (await (await fetch(W + '/download/version?have=0123')).json()).outdated === true);
    const fp = await open(pathToFileURL(fresh).href, 'ivan');
    await fp.waitForTimeout(6500);
    check('The newest file shows no update banner', !(await R(fp, (r) => !!r.querySelector('.gpa-fileupd'))));

    // ssh from the file (its requests say Origin: null)
    await fp.keyboard.press('Control+Backquote'); await ready(fp);
    await pairFromShell(fp);
    await cmd(fp, 'ssh homepc');
    check('ssh works in the downloaded file', await onScreen(fp, /me@homepc:~[#$]/, 15000), await screen(fp));
    await enter(fp, 'echo from-the-file-$((1+1))');
    check('…both ways', await onScreen(fp, /^from-the-file-2$/m), await screen(fp));
    const ft = await place(fp, 'from-the-file-2');
    await fp.mouse.move(ft.x, ft.y); await fp.mouse.down(); await fp.mouse.move(ft.end, ft.y, { steps: 4 }); await fp.mouse.up();
    await fp.keyboard.press('Control+c'); await fp.waitForTimeout(200); await typeIn(fp, 'echo again-'); await fp.keyboard.press('Control+v'); await fp.waitForTimeout(200); await fp.keyboard.press('Enter');
    check('…and select, copy and paste work there', await onScreen(fp, /^again-from-the-file-2$/m, 4000), await screen(fp));
    await R(fp, (r) => r.querySelector('.gtm-leave').click());
    await fp.context().close();

    // An old file: the banner, and its button saves the new one in place
    const old = path.join(OUT, 'file-old.html');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', old, '--worker', W, '--version', 'old0old0old0old0'], { stdio: 'ignore' });
    const saved = () => {
      window.__saved = null;
      window.showSaveFilePicker = async (o) => { window.__picker = o; return { name: o.suggestedName, createWritable: async () => { const parts = []; return { write: async (b) => { parts.push(typeof b === 'string' ? b : await b.text()); }, close: async () => { window.__saved = parts.join(''); } }; } }; };
    };
    const op = await open(pathToFileURL(old).href, 'ivan', undefined, saved);
    const urlBefore = op.url();
    check('An old file shows a banner under the header', await waitFor(op, (r) => { const b = r.querySelector('.gpa-fileupd'); return !!b && /newer version of this file/.test(b.textContent) && b.previousElementSibling && b.previousElementSibling.classList.contains('gpa-header'); }, null, 12000));
    await shot(op, 'banner', '04-file-update');
    await R(op, (r) => r.querySelector('.gpa-fileupd-go').click());
    check('Update now asks where to save it (this file’s name suggested)', await op.waitForFunction(() => !!window.__saved, null, { timeout: 15000 }).then(() => true, () => false) && await op.evaluate(() => window.__picker.suggestedName === 'saints-service.html' && window.__picker.types[0].accept['text/html'].includes('.html')));
    const got = await op.evaluate(() => window.__saved);
    check('…and saves the newest file there, fetched from the Worker', got.startsWith('<!doctype html') && got.includes(`<meta name="saints-file-version" content="${v.version}">`) && got.includes('window.__saintsFileVersion = ' + JSON.stringify(v.version)));
    check('…then offers Reload, without opening anything', await waitFor(op, (r) => /Saved\./.test(r.querySelector('.gpa-fileupd').textContent) && r.querySelector('.gpa-fileupd-go').textContent === 'Reload') && op.url() === urlBefore && op.context().pages().length === 1);
    await shot(op, 'banner-saved');
    await op.context().close();

    // Where the browser can't save in place: a download
    const dp = await open(pathToFileURL(old).href, 'ivan', undefined, () => { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; });
    await waitFor(dp, (r) => !!r.querySelector('.gpa-fileupd'), null, 12000);
    const [dl] = await Promise.all([dp.waitForEvent('download', { timeout: 15000 }), R(dp, (r) => r.querySelector('.gpa-fileupd-go').click())]);
    const dtext = fs.readFileSync(await dl.path(), 'utf8');
    check('Without that, it downloads the new file (by request, no link to follow)', dl.suggestedFilename() === 'saints-service.html' && dtext.includes(`content="${v.version}"`) && dp.url().startsWith('file:') && dp.context().pages().length === 1, dl.suggestedFilename());
    check('…and says what to do with it', await waitFor(dp, (r) => /Downloaded\. Open saints-service\.html/.test(r.querySelector('.gpa-fileupd').textContent)));
    await dp.context().close();

    // Signed out: the line shows over the sign-in screen, and Update now works there.
    // Every request for the file is a fetch: no page load, no redirect, no new tab.
    const so = await open(pathToFileURL(old).href, null, undefined, () => { window.showSaveFilePicker = undefined; });
    const asked = [], went = [];
    so.on('request', (q) => { if (/\/download\//.test(q.url())) asked.push([q.resourceType(), q.method(), new URL(q.url()).pathname, !!q.redirectedFrom()].join(' ')); });
    so.on('framenavigated', (f) => went.push(f.url())); so.context().on('page', (n) => went.push('tab ' + n.url()));
    const go = so.locator('#gpa-root-host >> .gpa-fileupd-go');
    check('Signed out, the line shows over the sign-in screen', await go.waitFor({ timeout: 12000 }).then(() => true, () => false) && await R(so, (r) => { const b = r.querySelector('.gpa-fileupd').getBoundingClientRect(), c = r.querySelector('.gpa-login-card').getBoundingClientRect(); return b.top === 0 && c.top >= b.bottom; }));
    await shot(so, 'signed-out');
    const [sd] = await Promise.all([so.waitForEvent('download', { timeout: 15000 }), go.click({ timeout: 5000 })]);
    check('…and Update now works there, before signing in', fs.readFileSync(await sd.path(), 'utf8').includes(`content="${v.version}"`));
    check('…by fetch alone: no redirect, no page opened, no link to the Worker', asked.includes('fetch GET /download/saints-service.html false') && asked.every((a) => /^fetch GET .* false$/.test(a)) && !went.length && sd.url().startsWith('blob:'), JSON.stringify({ asked, went, url: sd.url().slice(0, 40) }));
    await so.context().close();

    // The chosen place can't be written (a managed computer's rules): downloaded instead
    const rp = await open(pathToFileURL(old).href, null, undefined, () => { window.showSaveFilePicker = async (o) => ({ name: o.suggestedName, createWritable: async () => { throw new DOMException('Blocked', 'NotAllowedError'); } }); });
    const rgo = rp.locator('#gpa-root-host >> .gpa-fileupd-go'); await rgo.waitFor({ timeout: 12000 }).catch(() => {});
    const [rd] = await Promise.all([rp.waitForEvent('download', { timeout: 15000 }).catch(() => null), rgo.click({ timeout: 5000 })]);
    check('Where saving over the file is refused, it is downloaded instead', !!rd && fs.readFileSync(await rd.path(), 'utf8').includes(`content="${v.version}"`) && await waitFor(rp, (r) => /Downloaded\./.test(r.querySelector('.gpa-fileupd').textContent)));
    await rp.context().close();

    // Later: not again today
    const lp = await open(pathToFileURL(old).href, 'ivan', undefined, saved);
    await waitFor(lp, (r) => !!r.querySelector('.gpa-fileupd'), null, 12000);
    await R(lp, (r) => r.querySelector('.gpa-fileupd .gpa-broadcast-x').click());
    check('Later hides it', !(await R(lp, (r) => !!r.querySelector('.gpa-fileupd'))));
    const snooze = await lp.evaluate(() => localStorage.getItem('saints_file_update_snooze') || '');
    check('…and remembers it on this device', /"until":\d+/.test(snooze), snooze);
    await lp.context().close();
    // The next time the file opens on this device. (The stored snooze is put in
    // before the page loads: a test browser can lose a file:// page's storage
    // writes across a reload, which a normal browser doesn't.)
    const np = await open(pathToFileURL(old).href, 'ivan', undefined, `localStorage.setItem('saints_file_update_snooze', ${JSON.stringify(snooze)})`);
    await np.waitForTimeout(7000);
    check('…until tomorrow', !(await R(np, (r) => !!r.querySelector('.gpa-fileupd'))), await np.evaluate(() => String(localStorage.getItem('saints_file_update_snooze'))));
    await np.context().close();
  }

  if (PART === 'phone') {
    const p = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 13'] });
    await R(p, (r) => r.querySelector('#gpa-shell').click()); await ready(p);
    await pairFromShell(p);
    await cmd(p, 'ssh');
    await onScreen(p, /me@homepc:~[#$]/, 15000);
    check('On a phone, a key bar with the keys its keyboard lacks', await R(p, (r) => { const k = r.querySelector('.gtm-keys'); return !!k && getComputedStyle(k).display === 'flex' && ['Esc', 'Tab', 'Ctrl', 'Alt', '^C', 'Paste'].every((t) => [...k.querySelectorAll('button')].some((b) => b.textContent === t)); }));
    check('…and the keyboard isn’t forced open until you tap the terminal', await R(p, (r) => r.activeElement !== r.querySelector('.gtm-in')));
    await p.tap(sr('.gtm-view'));
    check('Tapping the terminal is ready to type', await R(p, (r) => r.activeElement === r.querySelector('.gtm-in')));
    await enter(p, 'sleep 30; echo SLEPT');
    await p.waitForTimeout(300); await p.tap(sr('.gtm-keys [data-ctrl]'));
    check('^C stops it', await onScreen(p, /\^C/, 4000) && !/^SLEPT$/m.test(await screen(p)), await screen(p));
    await enter(p, 'echo one-$((2*3))');
    await onScreen(p, /^one-6$/m);
    await p.tap(sr('.gtm-keys [data-k="ArrowUp"]'));
    check('↑ brings back the last command', await onScreen(p, /me@homepc:~[#$] echo one-\$\(\(2\*3\)\)\s*$/m, 4000), await screen(p));
    await p.tap(sr('.gtm-keys [data-m="ctrl"]'));
    check('Ctrl stays down for the next key', await R(p, (r) => r.querySelector('.gtm-keys [data-m="ctrl"]').getAttribute('aria-pressed') === 'true'));
    await typeIn(p, 'u');
    check('…Ctrl+U clears the line, then Ctrl lets go', await onScreen(p, /me@homepc:~[#$]\s*$/m, 4000) && await R(p, (r) => r.querySelector('.gtm-keys [data-m="ctrl"]').getAttribute('aria-pressed') === 'false'), await screen(p));
    await enter(p, "printf '\\e[32mready on a phone\\e[0m\\n'");
    await onScreen(p, /ready on a phone/);
    await shot(p, 'terminal', '05-phone');
    const fits = await R(p, (r) => { const v = r.querySelector('.gtm-view').getBoundingClientRect(), s = r.querySelector('.gtm-scr').getBoundingClientRect(); return s.right <= v.right + 1 && s.width > 200; });
    check('The screen fits the phone’s width', fits);
    check('…and takes the height under the header', await R(p, (r) => { const b = r.querySelector('#gsh').getBoundingClientRect(); return b.bottom >= innerHeight - 1 && b.height >= innerHeight - 70; }));
    await enter(p, 'exit');
    await waitFor(p, (r) => !r.querySelector('#gsh').classList.contains('term'), null, 8000);
  }
  if (PART === 'copy') {
    const p = await open(W + '/console/', 'ivan', { ...DESK, ...mayClip });
    await p.keyboard.press('Control+Backquote'); await ready(p);
    await pairFromShell(p); await cmd(p, 'ssh'); await onScreen(p, /me@homepc:~[#$]/, 15000);
    const drag = async (a, b, y2) => { await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move((a.x + b) / 2, a.y, { steps: 3 }); await p.mouse.move(b, y2 == null ? a.y : y2, { steps: 3 }); await p.mouse.up(); };
    const fresh = async () => { await p.keyboard.press('Control+l'); await p.waitForTimeout(250); };

    // With the mouse
    await enter(p, 'clear; echo "alpha beta gamma delta"');
    await onScreen(p, /^alpha beta/m); await setClip(p, 'nothing yet');
    let at = await place(p, 'beta gamma'); await drag(at, at.end);
    check('Dragging over text selects it', await marked(p));
    await shot(p, 'selected', '10-select');
    await p.keyboard.press('Control+Shift+c');
    check('…and Ctrl+Shift+C copies exactly that', (await clip(p)) === 'beta gamma', await clip(p));
    await typeIn(p, 'echo typed-right-$((1+1))'); await p.keyboard.press('Enter');
    check('…and typing goes on without a click (and lets go of it)', await onScreen(p, /^typed-right-2$/m, 4000) && !(await marked(p)), await screen(p));

    // While a program prints
    await enter(p, 'clear; echo keep-this-text; for i in $(seq 1 60); do echo line-$i; sleep 0.05; done; echo ALLDONE; sleep 20');
    await onScreen(p, /^keep-this-text/m); await onScreen(p, /^line-2$/m); at = await place(p, 'keep-this-text'); await drag(at, at.end);
    await onScreen(p, /^ALLDONE$/m, 15000); await p.waitForTimeout(200);
    check('A selection stays on its text while lines go by', await marked(p));
    await setClip(p, 'nothing yet'); await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
    check('…Ctrl+C with something selected copies it', (await clip(p)) === 'keep-this-text', await clip(p));
    check('…and doesn’t stop the program', !/\^C/.test(await screen(p)) && !(await marked(p)));
    await p.keyboard.press('Control+c');
    check('…and the next Ctrl+C stops it, as always', await onScreen(p, /\^C/, 4000), await screen(p));

    // Lines the terminal wrapped, several lines, words
    const cols = await R(p, (r) => { const s = r.querySelector('.gtm-lines'); return Math.floor(s.clientWidth / parseFloat(r.querySelector('.gtm').style.getPropertyValue('--tm-cw'))); });
    const url = 'https://claude.ai/oauth/authorize?code=true&x=' + 'abcdefghij'.repeat(Math.ceil((cols * 1.4) / 10)) + '&end=1';
    fs.writeFileSync(path.join(home, 'url.txt'), 'Open (' + url + ').\n  two   \nthree 中文 four\n');
    await enter(p, 'clear; cat url.txt'); await onScreen(p, /three/);
    at = await place(p, 'claude.ai'); await p.mouse.dblclick(at.x + 5, at.y);
    await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('A double click takes a whole address, also over the edge of the window', (await clip(p)) === url, await clip(p));
    await p.waitForTimeout(500); await p.mouse.click(at.x + 5, at.y, { clickCount: 3, delay: 20 });
    await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('A triple click takes the line, wrapped or not', (await clip(p)) === 'Open (' + url + ').', await clip(p));
    await p.waitForTimeout(500); const to = await place(p, 'three'); await drag({ x: (await place(p, 'Open (')).x, y: at.y }, to.end, to.y);
    await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('Several lines come out as they were printed (no breaks in long ones, no spaces after)', (await clip(p)) === 'Open (' + url + ').\n  two\nthree', JSON.stringify(await clip(p)));
    await p.waitForTimeout(500); await drag(to, to.x + to.cw * 10); await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('Wide letters are copied whole', (await clip(p)) === 'three 中文', await clip(p));
    await p.waitForTimeout(500); await p.mouse.click(to.x + 1, to.y); await p.keyboard.down('Shift'); await p.mouse.click(to.end, to.y); await p.keyboard.up('Shift');
    await p.keyboard.press('Control+Insert'); await p.waitForTimeout(100);
    check('Shift+click selects up to there; Ctrl+Insert copies too', (await clip(p)) === 'three', await clip(p));
    await p.mouse.click(to.end + 200, to.y + 60);
    check('A click lets go of it', !(await marked(p)));

    // More than fits on the screen
    await enter(p, 'clear; seq 1000 1300'); await onScreen(p, /^1300$/m); await p.waitForTimeout(150);
    at = await place(p, '1300'); const top = await R(p, (r) => r.querySelector('.gtm-view').getBoundingClientRect().top);
    await p.mouse.move(at.end, at.y); await p.mouse.down(); await p.mouse.move(at.x, top + 40, { steps: 4 }); await p.mouse.move(at.x, top - 30, { steps: 2 }); await p.waitForTimeout(900); await p.mouse.up();
    await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    const long = (await clip(p)).split('\n');
    check('Dragging past the edge scrolls, and selects what comes', long.length > 60 && long.at(-1) === '1300' && long.every((x, i) => !i || Number(x) === Number(long[i - 1]) + 1), long.length + ' ' + long[0] + '…' + long.at(-1));
    await p.keyboard.press('Control+Shift+a'); await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('Ctrl+Shift+A selects everything, also what scrolled away', /(^|\n)1000\n1001\n/.test(await clip(p)) && /\n1300\n/.test(await clip(p)));

    // Pasting
    await fresh(); await enter(p, 'cat > pasted.txt'); await p.waitForTimeout(200);
    const lines3 = 'first line\nsecond “line” 中文 ✓\n\tthird\n'; await setClip(p, lines3); await p.keyboard.press('Control+v'); await p.waitForTimeout(300);
    await p.keyboard.press('Control+d'); await p.waitForTimeout(400);
    check('Ctrl+V pastes, several lines too', fs.readFileSync(path.join(home, 'pasted.txt'), 'utf8') === lines3, JSON.stringify(fs.readFileSync(path.join(home, 'pasted.txt'), 'utf8')));
    await fresh(); await setClip(p, 'echo pasted-$((40+2))'); await p.keyboard.press('Shift+Insert'); await p.waitForTimeout(200); await p.keyboard.press('Enter');
    check('Shift+Insert pastes as well', await onScreen(p, /^pasted-42$/m, 4000), await screen(p));
    await fresh(); await enter(p, 'stty -echo; cat > big.txt; stty echo'); await p.waitForTimeout(200);
    const big = Array.from({ length: 4000 }, (_, i) => `${i} the quick brown fox jumps over the lazy dog 😀`).join('\n') + '\n'; await setClip(p, big); await p.keyboard.press('Control+Shift+v');
    for (let i = 0; i < 40 && fs.statSync(path.join(home, 'big.txt')).size < Buffer.byteLength(big); i++) await p.waitForTimeout(150);
    await p.keyboard.press('Control+d'); await p.waitForTimeout(300);
    check('A big paste arrives whole (200 KB)', fs.readFileSync(path.join(home, 'big.txt'), 'utf8') === big, fs.statSync(path.join(home, 'big.txt')).size + ' of ' + Buffer.byteLength(big));

    // The buttons at the top, and the right button's menu
    await fresh(); await enter(p, 'echo from-a-button'); await onScreen(p, /^from-a-button$/m);
    const btn = (c) => p.locator(sr('.gtm-acts .' + c));
    check('Copy at the top waits for a selection', await btn('gtm-copy').isDisabled().catch(() => 'no button') === true);
    at = await place(p, 'from-a-button'); await drag(at, at.end); await btn('gtm-copy').click({ timeout: 2000 }).catch(() => {}); await p.waitForTimeout(100);
    check('…then copies it', (await clip(p)) === 'from-a-button', await clip(p));
    await setClip(p, 'echo button-paste-$((3*3))'); await btn('gtm-paste').click({ timeout: 2000 }).catch(() => {}); await p.waitForTimeout(250); await p.keyboard.press('Enter');
    check('Paste at the top pastes, and you can type on', await onScreen(p, /^button-paste-9$/m, 4000), await screen(p));
    await fresh(); await enter(p, 'echo right here'); await onScreen(p, /^right here$/m); at = await place(p, 'right here'); at = { ...at }; await p.waitForTimeout(500); await drag(at, at.end);
    await p.mouse.click(at.x + 20, at.y, { button: 'right' });
    const under = await R(p, (r, [x, y]) => { const e = r.elementFromPoint(x, y); return { edit: !!e && e.matches('textarea.gtm-in'), sel: e && e.value ? e.value.slice(e.selectionStart, e.selectionEnd) : '' }; }, [at.x + 20, at.y]);
    check('The right button opens the browser’s menu for a text box holding the selection (so it has Copy and Paste)', under.edit && under.sel === 'right here' && await marked(p), JSON.stringify(under));
    await setClip(p, 'nothing yet'); await p.evaluate(() => document.execCommand('copy')); await p.waitForTimeout(100);
    check('…Copy in it copies', (await clip(p)) === 'right here', await clip(p));
    await p.mouse.click(at.x + 20, at.y, { button: 'right' }); await setClip(p, 'echo menu-$((5+5))'); await p.evaluate(() => document.execCommand('paste')); await p.keyboard.press('Control+v'); await p.waitForTimeout(200); await p.keyboard.press('Enter');
    check('…and Paste pastes (the selection isn’t typed in)', await onScreen(p, /^menu-10$/m, 4000) && !/right here.*echo menu/.test(await screen(p)), await screen(p));

    // Full-screen programs, and ones that take the mouse
    await fresh(); await enter(p, 'vim -u NONE -N -i NONE url.txt'); await waitFor(p, (r) => r.querySelector('.gtm').classList.contains('alt'), null, 8000); await onScreen(p, /three/);
    at = await place(p, 'three'); await drag(at, at.end); await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(100);
    check('In vim too', (await clip(p)) === 'three', await clip(p));
    await enter(p, ':q!'); await waitFor(p, (r) => !r.querySelector('.gtm').classList.contains('alt'), null, 8000);
    check('…and the selection doesn’t stay behind when it ends', !(await marked(p)));
    await fresh(); await enter(p, "M='\\x1b[?1002h\\x1b[?1006h\\x1b[?2004hSelect me now\\r\\n' bash show.sh"); await onScreen(p, /^Select me now/m); await p.waitForTimeout(150);
    at = await place(p, 'Select me now'); await p.keyboard.down('Shift'); await drag(at, at.x + at.cw * 9); await p.keyboard.up('Shift'); await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(150);
    check('Where a program uses the mouse itself, Shift+drag selects', (await clip(p)) === 'Select me' && !/\[</.test(await screen(p)), await clip(p) + ' ¦ ' + await screen(p));
    await p.mouse.click(at.x + 300, at.y + 100);
    check('…and a plain click is the program’s', await onScreen(p, /\[<0;\d+;\d+M/, 4000), await screen(p));
    await drag(at, at.end);
    check('…a plain drag too, and the console says how to select', await waitFor(p, (r) => [...r.querySelectorAll('.gpa-toast')].some((x) => /hold Shift/i.test(x.textContent)), null, 3000));
    await setClip(p, 'a\x1b[201~b\nc'); await p.keyboard.press('Control+v');
    check('A paste can’t end itself early (bracketed paste)', await onScreen(p, /\\x1b\[200~ab\\rc\\x1b\[201~/, 4000), await screen(p));
    await typeIn(p, 'q'); await onScreen(p, /me@homepc:~[#$]\s*$/m);

    // The program copies (OSC 52)
    await fresh(); await enter(p, "printf '\\e]52;c;'$(printf 'from the program' | base64)'\\a'"); await p.waitForTimeout(400);
    check('What a program copies lands on the clipboard', (await clip(p)) === 'from the program', await clip(p));

    // The shell's own lines
    await R(p, (r) => r.querySelector('.gtm-leave').click()); await cmd(p, 'whoami');
    const w = await R(p, (r) => { const b = [...r.querySelectorAll('.gsh-l.cmd')].at(-1).getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 }; });
    await p.mouse.move(w.x, w.y); await p.mouse.down(); await p.mouse.move(w.x + 60, w.y, { steps: 4 }); await p.mouse.up(); await p.keyboard.press('Control+c'); await p.waitForTimeout(100);
    check('The command line’s answers can be selected and copied', (await clip(p)).length > 2 && 'whoami'.includes((await clip(p)).trim()), await clip(p));
    await p.context().close();

    // The browser refuses the clipboard (a managed Chromebook, or Block pressed): a box to paste into
    const q = await open(W + '/console/', 'ivan', DESK, () => { const no = () => Promise.reject(new DOMException('no', 'NotAllowedError')); Object.defineProperty(navigator, 'clipboard', { value: { readText: no, writeText: no }, configurable: true }); });
    await q.keyboard.press('Control+Backquote'); await ready(q); await cmd(q, 'ssh'); await onScreen(q, /me@homepc:~[#$]/, 15000);
    await enter(q, 'clear; echo old-way'); await onScreen(q, /^old-way$/m); at = await place(q, 'old-way');
    await q.mouse.move(at.x, at.y); await q.mouse.down(); await q.mouse.move(at.end, at.y, { steps: 4 }); await q.mouse.up(); await q.keyboard.press('Control+Shift+c'); await q.waitForTimeout(150);
    await typeIn(q, 'echo got-'); await q.keyboard.press('Control+v'); await q.waitForTimeout(150); await q.keyboard.press('Enter');
    check('Copy works where the browser refuses the clipboard to pages', await onScreen(q, /^got-old-way$/m, 4000), await screen(q));
    await R(q, (r) => r.querySelectorAll('#gpa-spop-wrap > *').forEach((e) => e.remove()));   // ("new account" pop-ups, over the button)
    await q.locator(sr('.gtm-acts .gtm-paste')).click({ timeout: 2000 }).catch(() => {});
    check('…and Paste then opens a box to paste into', await waitFor(q, (r) => { const c = r.querySelector('.gtm-clip'); return !!c && !c.hidden && r.activeElement === c.querySelector('textarea'); }, null, 3000));
    await shot(q, 'paste-box');
    await q.keyboard.press('Control+v');
    check('…which sends it on and closes', await onScreen(q, /me@homepc:~[#$] old-way\s*$/m, 4000) && await waitFor(q, (r) => r.querySelector('.gtm-clip').hidden && r.activeElement === r.querySelector('.gtm-in'), null, 2000), await screen(q));
    // A program copies, but the browser wants a press from you first
    await q.keyboard.press('Control+u'); await R(q, () => { document.execCommand = () => false; });
    await enter(q, "clear; printf '\\e]52;c;'$(printf 'https://example.com/sign-in' | base64)'\\a'");
    check('What a program copies is offered with a Copy button when the browser wants a press', await waitFor(q, (r) => { const c = r.querySelector('.gtm-clip'); return !c.hidden && c.querySelector('textarea').value === 'https://example.com/sign-in' && c.querySelector('.go').textContent === 'Copy'; }, null, 4000));
    await typeIn(q, 'x');
    check('…and doesn’t get in the way of typing', await onScreen(q, /me@homepc:~[#$] x\s*$/m, 3000) && await R(q, (r) => r.querySelector('.gtm-clip').hidden));
    await q.setViewportSize({ width: 390, height: 700 }); await q.waitForTimeout(300);
    check('In a narrow window the buttons at the top still fit', await R(q, (r) => { const x = r.querySelector('.gsh-x').getBoundingClientRect(); return x.right <= innerWidth && x.width > 0; }));
    await q.context().close();
  }

  if (PART === 'touch') {
    const p = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 13'], ...mayClip });
    await R(p, (r) => r.querySelector('#gpa-shell').click()); await ready(p);
    await pairFromShell(p); await cmd(p, 'ssh'); await onScreen(p, /me@homepc:~[#$]/, 15000);
    const cdp = await p.context().newCDPSession(p);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const hold = async (x, y, to) => { await touch('touchStart', x, y); await p.waitForTimeout(650); for (const [a, b] of to || []) { await touch('touchMove', a, b); await p.waitForTimeout(40); } await touch('touchEnd'); await p.waitForTimeout(200); };
    const bar = () => R(p, (r) => { const b = r.querySelector('.gtm-bar'); return b && !b.hidden ? [...b.querySelectorAll('button')].filter((x) => x.offsetParent).map((x) => x.textContent).join('|') : ''; });
    const press = (t) => p.locator(sr('.gtm-bar button'), { hasText: t }).first().tap({ timeout: 2000 }).catch(() => {});
    await p.tap(sr('.gtm-view')); await enter(p, 'clear; echo "alpha beta gamma"; echo "second line here"; seq 1 9'); await onScreen(p, /^9$/m); await p.waitForTimeout(200);
    let at = await place(p, 'beta');
    await hold(at.x + 10, at.y);
    check('Press and hold selects the word under the finger', await marked(p) && (await bar()) === 'Copy|Paste|Select all', await bar());
    const inside = await R(p, (r) => { const e = r.querySelector('.gtm-bar'); if (!e) return false; const b = e.getBoundingClientRect(), v = r.querySelector('.gtm').getBoundingClientRect(); return b.left >= v.left && b.right <= v.right && b.top >= v.top && b.bottom <= v.bottom; });
    check('…with Copy, Paste and Select all beside it, on the screen', inside);
    await shot(p, 'selected', '11-select-phone');
    await press('Copy'); await p.waitForTimeout(150);
    check('Copy copies it and puts the bar away', (await clip(p)) === 'beta' && !(await bar()) && !(await marked(p)), await clip(p) + await bar());
    await hold(at.x + 10, at.y, [[at.x + 30, at.y], [at.end + at.cw * 3, at.y]]); await press('Copy'); await p.waitForTimeout(150);
    check('Sliding on while you hold takes more words', (await clip(p)) === 'beta gamma', await clip(p));

    await hold(at.x + 10, at.y);
    const h = await R(p, (r) => [...r.querySelectorAll('.gtm-h')].map((e) => { const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }; }));
    check('It has two handles, big enough for a finger', h.length === 2 && h.every((x) => x.w >= 32), JSON.stringify(h));
    const line2 = await place(p, 'second line'), move = async (from, x, y) => { await touch('touchStart', from.x, from.y); for (let i = 1; i <= 5; i++) { await touch('touchMove', from.x + (x - from.x) * i / 5, from.y + (y - from.y) * i / 5); await p.waitForTimeout(30); } await touch('touchEnd'); await p.waitForTimeout(150); };
    if (h.length === 2) await move(h[1], line2.end, h[1].y + (line2.y - at.y));
    await press('Copy'); await p.waitForTimeout(150);
    check('Dragging one moves that end, over lines too', (await clip(p)) === 'beta gamma\nsecond line', JSON.stringify(await clip(p)));

    await hold(at.x + 10, at.y); const keys = await R(p, (r) => r.activeElement === r.querySelector('.gtm-in'));
    await p.touchscreen.tap(at.x + 10, at.y + at.ch * 6); await p.waitForTimeout(150);
    check('A tap elsewhere lets go of it', !(await marked(p)) && !(await bar()));
    check('…and the phone’s keyboard stayed up all along', keys && await R(p, (r) => r.activeElement === r.querySelector('.gtm-in')));
    await setClip(p, 'echo thumb-$((6*7))'); await hold(at.x + 120, (await place(p, 'me@homepc')).y + at.ch * 3);
    check('Holding on an empty place offers Paste', /Paste/.test(await bar()) && !(await marked(p)), await bar());
    await press('Paste'); await p.waitForTimeout(250); await p.tap(sr('.gtm-view')); await p.keyboard.press('Enter');
    check('…which pastes', await onScreen(p, /^thumb-42$/m, 4000), await screen(p));
    await setClip(p, 'echo keybar-$((2+2))'); await p.tap(sr('.gtm-keys [data-paste]')); await p.waitForTimeout(250); await p.keyboard.press('Enter');
    check('Paste in the key bar does too', await onScreen(p, /^keybar-4$/m, 4000), await screen(p));

    // Swiping still scrolls
    await enter(p, 'clear; seq 1 200'); await onScreen(p, /^200$/m); await p.waitForTimeout(200);
    const v = await R(p, (r) => { const e = r.querySelector('.gtm-view'), b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: e.scrollTop }; });
    await touch('touchStart', v.x, v.y - 100); for (let i = 1; i <= 12; i++) { await touch('touchMove', v.x, v.y - 100 + i * 20); await p.waitForTimeout(16); } await touch('touchEnd'); await p.waitForTimeout(400);
    const after = await R(p, (r) => r.querySelector('.gtm-view').scrollTop);
    check('A swipe still scrolls, and selects nothing', after < v.top - 100 && !(await marked(p)) && !(await bar()), v.top + ' → ' + after);
    await p.context().close();
  }
  if (PART === 'cloud') {
    const box = () => cloudHost.container(), up = () => !!box() && box().running;
    const p = await open(W + '/console/', 'ivan');
    await p.keyboard.press('Control+Backquote'); await ready(p);
    const help = await cmd(p, 'help');
    check('help lists cloud, tools and get', /cloud \[stop \| save \| reset \| status\][\s\S]*tools \[computer\][\s\S]*get <tool> \[on computer\]/.test(help), help);
    const s0 = await cmd(p, 'cloud status');
    check('cloud status: stopped, never started, and where it runs', /State\s+stopped/.test(s0) && /never started/.test(s0) && s0.includes(cloudHost.url), s0);

    // Its tickets: for the cloud Worker, once, and no terminal opens with one
    const IVAN_S = await login('ivan');
    const tk = await term(IVAN_S, '/term/cloud', { op: 'start' });
    check('/term/cloud start: a ticket, and the cloud Worker’s address', tk.ok && tk.url === cloudHost.url && /^[\w-]+\.[\w-]+$/.test(tk.ticket || ''), JSON.stringify(tk));
    check('…which opens no terminal', (await wsStatus(W.replace(/^http/, 'http') + '/term/ws?t=' + encodeURIComponent(tk.ticket))) === 401);
    const redeem = (ticket, purpose) => fetch(W + '/term/cloud/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket, purpose }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
    check('…isn’t a reset ticket', (await redeem(tk.ticket, 'reset')).status === 401);
    const rd = await redeem(tk.ticket, 'start');
    check('…gives the cloud Worker whose computer, and a key for it', rd.ok && /^[a-f0-9]{16}$/.test(rd.box) && /^c-[\w-]+\.[\w-]{40,}$/.test(rd.key) && rd.server === W, JSON.stringify(rd));
    check('…once', (await redeem(tk.ticket, 'start')).status === 409);
    const pyAgent = await (await fetch(W + '/term/agent.py')).text();
    check('A key that isn’t the newest one is turned away', (await wsStatus(W + '/term/agent?x=1')) === 401 && (await new Promise((done) => { const rq = http.get(W + '/term/agent', { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), Authorization: 'Bearer ' + rd.key.replace(/\.[\w-]+$/, '.' + 'x'.repeat(43)) } }); rq.on('response', (res) => { res.resume(); done(res.statusCode); }); rq.on('upgrade', (r, s) => { s.destroy(); done(101); }); rq.on('error', () => done(0)); })) === 401 && pyAgent.length > 1000);

    // cloud: starts it, and a terminal on it
    const o1 = await cmd(p, 'cloud', { ms: 120000 });
    check('cloud starts it (a fresh one)', /Starting your cloud computer/.test(o1) && /A fresh one/.test(o1), o1 + cloudBox.log);
    check('…and opens a terminal on it', await onScreen(p, /root@[\w.-]+:~#/, 30000), await screen(p) + cloudBox.log);
    check('…which was started with internet and a keep-alive time', box().keep === 10 * 60 * 1000);
    await enter(p, 'echo kept-$((40+2)) > ~/keep.txt; git --version; node --version; python3 --version; bash --version | head -1');
    check('git, node, python and bash are there', await onScreen(p, /git version \d/) && await onScreen(p, /^v\d+\.\d+/m) && await onScreen(p, /Python 3\.\d+/) && await onScreen(p, /GNU bash/), await screen(p));
    check('The header says it’s the cloud computer', /cloud/.test(await who(p)), await who(p));
    await enter(p, "clear; printf '\\e[32mHello from the cloud computer\\e[0m\\n'; git --version; node --version; npm --version; python3 --version");
    await onScreen(p, /Hello from the cloud computer/); await p.waitForTimeout(400);
    await shot(p, 'terminal', '06-cloud');
    if (process.env.CLOUD_DOCKER) {
      await enter(p, 'clear; claude --version; for c in gcc g++ make pnpm yarn pip pipx uv gh vim rg fd curl wget ssh; do command -v $c >/dev/null || echo missing: $c; done; echo looked-$((40+2))');
      check('Claude Code runs there, and the other tools are there', await onScreen(p, /looked-42/, 30000) && /\d+\.\d+\.\d+ \(Claude Code\)/.test(await screen(p)) && !/missing: \w/.test((await screen(p)).split('looked-42')[0].split('(Claude Code)')[1] || 'missing: all'), await screen(p));
      // (Docker gives up on an upload when the registry takes over 30 s to confirm one step: see cloud/Dockerfile.)
      const steps = execFileSync('docker', ['history', '--no-trunc', '--human=false', '--format', '{{.Size}} {{.CreatedBy}}', process.env.CLOUD_DOCKER], { encoding: 'utf8' }).trim().split('\n');
      const big = steps.filter((l) => parseInt(l, 10) > 200e6);
      check('No step of its image is over 200 MB (too big for Cloudflare’s registry to confirm in time)', steps.length > 5 && !big.length, big.join('\n').slice(0, 400));
    }
    await R(p, (r) => r.querySelector('.gtm-leave').click());
    const comps = await cmd(p, 'computers');
    check('computers lists it, running', /cloud\s+online/.test(comps) && /Your cloud computer/.test(comps), comps);

    // tools and get
    const tl = await cmd(p, 'tools', { ms: 40000 });
    check('tools: what’s installed there, with versions', /Git\s+\d+\.\d/.test(tl) && /Node\.js\s+\d+\.\d/.test(tl) && /npm\s+\d+\.\d/.test(tl) && /Python\s+\d+\.\d/.test(tl) && /Bash\s+\d+\.\d/.test(tl), tl);
    check('…and how it installs more (as root, no password)', /linux, installs with apt \(as root\)/.test(tl), tl);
    check('get git: there already', /git is installed on cloud already \(\d/.test(await cmd(p, 'get git')));
    const plan = async (name) => (await term(IVAN_S, '/term/ask', { agent: rd.box, op: 'plan', args: { name } }));
    const pn = await plan('npm:typescript'), pp = await plan('pip:esptool'), pb = await plan('bad;rm -rf /');
    check('get npm:… installs with npm, get pip:… with pipx or pip, odd names not at all', pn.result && pn.result.cmd === 'npm install -g typescript' && pp.result && /(pipx|pip) install( --user)? esptool$/.test(pp.result.cmd) && pb.ok === false && /characters/.test(pb.error), JSON.stringify([pn, pp, pb]));
    if (!process.env.CLOUD_DOCKER) {   // (a real container's apt needs Debian's servers)
      const q = await cmd(p, 'get cowsay', { ask: true });
      check('get <something it doesn’t know>: asks apt for it, and asks first', /Run that in a terminal on cloud\?/.test(q) && /apt-get update && apt-get install -y cowsay/.test(await text(p)) && /Not one this knows/.test(await text(p)), q + await text(p));
      await answer(p, 'yes');
      check('…then runs it in a terminal there', await onScreen(p, /Setting up cowsay/, 15000), await screen(p));
      await enter(p, 'cowsay moo');
      check('…and it’s installed', await onScreen(p, /< moo > said the cow/), await screen(p));
      await shot(p, 'get', '07-get');
      await R(p, (r) => r.querySelector('.gtm-leave').click());
    }

    // save, stop, and start again with the files
    const sv = await cmd(p, 'cloud save', { ms: 80000 });
    check('cloud save: a snapshot of its disk', /Saved \(\d+ (KB|MB)\)/.test(sv) && cloudBox.snaps.size === 1, sv + cloudBox.log);
    const sp = await cmd(p, 'cloud stop');
    check('cloud stop: it saves, then stops', /Saving its files, then it stops/.test(sp), sp);
    const stopped = await (async () => { for (let i = 0; i < 60; i++) { if (!up()) return true; await p.waitForTimeout(500); } return false; })();
    check('…it stopped', stopped && cloudBox.snaps.size === 2, cloudBox.snaps.size + cloudBox.log);
    check('…and cloud status says so', await (async () => { for (let i = 0; i < 20; i++) { if (/State\s+stopped/.test(await cmd(p, 'cloud status'))) return true; await p.waitForTimeout(500); } return false; })());
    const o2 = await cmd(p, 'ssh cloud', { ms: 120000 });
    check('ssh cloud starts it again, from the save', /Starting your cloud computer/.test(o2) && /With your files as they were saved/.test(o2), o2);
    await onScreen(p, /root@[\w.-]+:~#/, 30000);
    await enter(p, 'cat ~/keep.txt');
    check('…with the files', await onScreen(p, /^kept-42$/m, 10000), await screen(p) + cloudBox.log);
    await R(p, (r) => r.querySelector('.gtm-leave').click());
    check('unpair cloud says what to do instead', /cloud stop stops it, cloud reset throws its files away/.test(await cmd(p, 'unpair cloud')));

    // reset: a fresh one
    const rq = await cmd(p, 'cloud reset', { ask: true });
    check('cloud reset asks first', /Throw away the cloud computer’s files/.test(rq), rq);
    const ra = await answer(p, 'yes');
    check('…then throws them away', /Done\. cloud starts a fresh one/.test(ra) && !up(), ra);
    const o3 = await cmd(p, 'cloud', { ms: 120000 });
    check('The next one is fresh', /A fresh one/.test(o3), o3);
    await onScreen(p, /root@[\w.-]+:~#/, 30000);
    await enter(p, 'cat ~/keep.txt');
    check('…without the files', await onScreen(p, /No such file/, 10000), await screen(p));
    await R(p, (r) => r.querySelector('.gtm-leave').click());

    // Left alone, it saves and stops by itself (45 seconds here; 30 minutes for real)
    const before = cloudBox.snaps.size, t0 = Date.now();
    const idle = await (async () => { for (let i = 0; i < 100; i++) { if (!up()) return true; await p.waitForTimeout(1000); } return false; })();
    check('Left alone, it saves its files and stops', idle && cloudBox.snaps.size === before + 1 && Date.now() - t0 > 30000, (Date.now() - t0) + ' ms ' + cloudBox.log.slice(-600));
  }

  if (PART === 'wifi') {
    // Two homes, both 192.168.1.x, each behind its own router. The file is open
    // on "me" (.23 in both); .50 is an ESP32 in one and a printer in the other.
    execFileSync(LAB_PY, [LAB, 'up', 'home:me=23,pc=10,esp=50,old=51,phone=77', 'school:me=23,esp=50'], { stdio: 'inherit' });
    const inNet = (at, cmd, args, o) => spawn('nsenter', ['--net=/var/run/netns/saints-' + at, cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'], ...o });
    const port = Number(new URL(W).port), PUB = 'http://203.0.113.1:' + port;
    const relay = net.createServer((c) => { const o = net.connect(port, '127.0.0.1'); c.pipe(o); o.pipe(c); c.on('error', () => o.destroy()); o.on('error', () => c.destroy()); });
    await new Promise((r) => relay.listen(port, '203.0.113.1', r));
    lab.push(() => relay.close());
    // …and over https, as the web app is (Chrome then asks before a page may look at the network)
    const pem = path.join(home, 'tls'); execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=203.0.113.1', '-keyout', pem + '.key', '-out', pem + '.crt'], { stdio: 'ignore' });
    const secure = tls.createServer({ key: fs.readFileSync(pem + '.key'), cert: fs.readFileSync(pem + '.crt') }, (c) => { const o = net.connect(port, '127.0.0.1'); c.pipe(o); o.pipe(c); c.on('error', () => o.destroy()); o.on('error', () => c.destroy()); });
    await new Promise((r) => secure.listen(0, '203.0.113.1', r));
    lab.push(() => secure.close());
    const APP = 'https://203.0.113.1:' + secure.address().port + '/console/';
    // What's in the homes: a page with that title. cors: lets web pages read it (as WLED does, and enableCORS(true)).
    const heard = {};
    const device = (at, title, cors) => {
      const d = inNet(at, process.execPath, ['-e', `let led = false; require('http').createServer((q, r) => { let b = ''; q.on('data', (x) => { b += x; }); q.on('end', () => {
        console.log(q.method + ' ' + q.url + ' ' + b); if (${!!cors}) { r.setHeader('Access-Control-Allow-Origin', '*'); r.setHeader('Access-Control-Allow-Headers', '*'); }
        if (q.method === 'OPTIONS') { r.statusCode = ${cors ? 204 : 404}; r.end(); return; }
        if (q.url === '/led') { try { led = !!JSON.parse(b).on; } catch (e) {} r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ led })); return; }
        if (q.url !== '/') { r.statusCode = 404; r.end('no'); return; }
        r.setHeader('Content-Type', 'text/html'); r.end('<!doctype html><title>${title}</title>'); }); }).listen(80, '0.0.0.0')`]);
      heard[at] = ''; d.stdout.on('data', (x) => { heard[at] += x; }); lab.push(() => d.kill('SIGKILL'));
    };
    device('home-router', 'Home Router'); device('home-esp', 'ESP32 Kitchen Light', true); device('home-old', 'ESP32 Garage Door');
    device('school-router', 'School Router'); device('school-esp', 'School Office Printer', true);
    // The file, opened in a browser on that Wi-Fi (the lab has no way out, so no proxy).
    const file = path.join(OUT, 'wifi-file.html'); fs.writeFileSync(file, await (await fetch(PUB + '/download/saints-service.html')).text());
    const browsers = {};
    const at = async (place, perms, url = pathToFileURL(file).href) => {
      if (!browsers[place]) {
        const sh = path.join(home, 'browser-' + place + '.sh');
        fs.writeFileSync(sh, `#!/bin/sh\nexec nsenter --net=/var/run/netns/saints-${place} "${process.env.CHROMIUM || chromium.executablePath()}" "$@"\n`, { mode: 0o755 });
        browsers[place] = await launch({ executablePath: sh, args: ['--no-proxy-server', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
        lab.push(() => browsers[place].close());
      }
      const ctx = await browsers[place].newContext({ ...DESK, ignoreHTTPSErrors: true }); ctx.setDefaultTimeout(8000);
      if (perms) await ctx.grantPermissions(perms);
      await ctx.addInitScript(() => {
        const app = location.protocol === 'https:'; if (app) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
        try { localStorage.setItem('gpa_openai_key_skip', '1'); if (app) localStorage.setItem('gpa_admin_tele_endpoint', location.origin); } catch (e) { /* storage off */ }
      });
      const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(place + ': ' + e));
      await page.goto(url, { waitUntil: 'commit', timeout: 30000 }); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
      await signIn(page, 'ivan'); await page.keyboard.press('Control+Backquote'); await ready(page);
      return page;
    };
    const wide = (page) => R(page, (r) => { r.querySelector('.gsh-out').textContent = ''; r.querySelector('.gsh-big').click(); });

    // At home, with nothing paired: the file looks by itself
    const [h, sc, app] = await Promise.all([at('home-me'), at('school-me'), at('home-me', null, APP)]);
    await wide(h); await wide(sc);
    const inApp = async () => {   // the web app: Chrome asks first (with no window it says no by itself), then with it allowed
      const asked = await cmd(app, 'scan', { ms: 90000 });
      await app.context().grantPermissions(['local-network-access'], { origin: new URL(APP).origin });
      return { asked, out: await cmd(app, 'scan', { ms: 60000 }) };
    };
    const [h1, s1, a1] = await Promise.all([cmd(h, 'scan', { ms: 60000 }), cmd(sc, 'scan', { ms: 60000 }), inApp()]);
    check('The web app says the browser asks, and what to do when it’s not allowed', /Press Allow/.test(a1.asked) && /Allow “Local network” for this site/.test(a1.asked) && !/Asking every/.test(a1.asked), a1.asked);
    check('…and allowed, scans the same Wi-Fi', /3 devices with a web page on 192\.168\.1\.0\/24, seen from this device/.test(a1.out) && /ESP32 Kitchen Light/.test(a1.out), a1.out);
    check('…and lan works there', /ESP32 Kitchen Light/.test(await cmd(app, 'lan get http://192.168.1.50/')));
    await app.context().close();
    check('With no computer paired, the file scans its own Wi-Fi', /3 devices with a web page on 192\.168\.1\.0\/24, seen from this device/.test(h1) && /192\.168\.1\.50/.test(h1) && /ESP32 Kitchen Light/.test(h1), h1);
    check('…and only that one, not the provider’s box beyond the router', /192\.168\.0\.x answers too, but it’s beyond your router/.test(h1) && !/192\.168\.0\.1\n/.test(h1) && /beyond your router/.test(s1), h1 + s1);
    check('…says what is an ESP32, and the router', /ESP32 \/ ESP8266/.test(h1) && /Router/.test(h1), h1);
    check('…finds a device whose page it may not read', /192\.168\.1\.51/.test(h1), h1);
    check('…and the ones with no web page', /Also there, with no web page[^\n]*192\.168\.1\.10[^\n]*192\.168\.1\.77/.test(h1), h1);
    check('At the other place, the same addresses are that place’s devices', /2 devices/.test(s1) && /School Office Printer/.test(s1) && !/Kitchen|Garage/.test(s1), s1);
    await shot(h, 'scan-file', '08-scan-this-wifi');
    const g1 = await cmd(h, 'lan get http://192.168.1.50/'), led1 = await cmd(h, 'lan post http://192.168.1.50/led {"on":true}');
    check('lan talks to a device straight from the file', /^200/.test(g1) && /ESP32 Kitchen Light/.test(g1) && /"led": true/.test(led1), g1 + led1);
    heard['home-old'] = '';
    const g2 = await cmd(h, 'lan post http://192.168.1.51/led {"on":true}');
    check('…one that doesn’t let a page read it gets the request anyway, and lan says so', /got the request, but it doesn’t let a web page read its answer/.test(g2) && /enableCORS/.test(g2) && (heard['home-old'].match(/POST \/led \{"on":true\}/g) || []).length === 1, g2 + heard['home-old']);
    const g3 = await cmd(h, 'lan get http://192.168.1.99/', { ms: 30000 });
    check('…nobody there says so', /Nothing answers at 192\.168\.1\.99/.test(g3), g3);

    // A computer paired at home
    const py = path.join(home, 'saints-agent.py'); fs.writeFileSync(py, await (await fetch(PUB + '/term/agent.py')).text());
    const code = (/code ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(await cmd(h, 'pair homepc')) || [])[1];
    agent = inNet('home-pc', AGENT_RUN[0], [...AGENT_RUN.slice(1), py, '--pair', code, '--config', path.join(home, 'agent.json'), '--name', 'homepc'], { cwd: home, env: { PATH: AGENT_PATH, HOME: home, SHELL: '/bin/bash', LANG: 'C.UTF-8' } });
    agent.stdout.on('data', (d) => { agentLog += d; }); agent.stderr.on('data', (d) => { agentLog += d; });
    check('A computer at home is paired', await waitFor(h, (r) => /homepc \(.*\) is paired and connected/.test(r.querySelector('.gsh-out').innerText), null, 20000), agentLog);
    // (hm, sm: the microphone allowed there. Browsers then give their address, the same .23 in both homes, instead of a one-time name.)
    const [hm, sm] = await Promise.all([at('home-me', ['microphone']), at('school-me', ['microphone'])]);
    const [h2, h5] = await Promise.all([cmd(h, 'scan', { ms: 60000 }), cmd(hm, 'scan', { ms: 60000 })]);
    check('On the same Wi-Fi it does the scan, and sees more', /homepc is on it too \(192\.168\.1\.0\/24\)/.test(h2) && /seen from homepc/.test(h2) && /ESP32 Garage Door/.test(h2) && /192\.168\.1\.23[^\n]*\n?[^\n]*\n?[^\n]*this device/i.test(h2), h2);
    check('…and lan reads every device through it', /ESP32 Garage Door/.test(await cmd(h, 'lan get http://192.168.1.51/')));

    // The same account at school: homepc must not be used, though every address matches
    heard['home-esp'] = heard['home-router'] = ''; const before = agentLog.length;
    const [s2, s5] = await Promise.all([cmd(sc, 'scan', { ms: 60000 }), cmd(sm, 'scan', { ms: 60000 })]);
    check('Elsewhere, the computer at home isn’t used', /homepc is on another network, so it isn’t used/.test(s2) && /seen from this device/.test(s2) && /School Office Printer/.test(s2) && !/Kitchen|Garage/.test(s2), s2);
    await shot(sc, 'scan-elsewhere', '09-scan-elsewhere');
    const s3 = await cmd(sc, 'scan homepc', { ms: 30000 });
    check('…not by name either', /homepc isn’t on the Wi-Fi this device is on/.test(s3) && /ssh homepc/.test(s3), s3);
    const s4 = await cmd(sc, 'lan get http://192.168.1.50/');
    check('…and lan reaches the device here, not the one with the same address at home', /School Office Printer/.test(s4), s4);
    check('…home’s devices heard nothing, and homepc looked at nothing', !heard['home-esp'] && !heard['home-router'] && !/scanning|request to/.test(agentLog.slice(before)), JSON.stringify([heard['home-esp'], heard['home-router'], agentLog.slice(before)]));

    // The Worker and the agent insist, whatever asks
    const me = await login('ivan'), id = (await term(me, '/term/agents')).agents[0].id;
    const old = await term(me, '/term/ask', { agent: id, op: 'scan', args: {} });
    check('The Worker refuses a scan that doesn’t say where it’s from (an older file)', old.status === 409 && /Wi-Fi this device is on/.test(old.error), JSON.stringify(old));
    const fake = await term(me, '/term/ask', { agent: id, op: 'scan', args: { ice: { cands: [{ host: '192.168.1.23', port: 50000 }], ufrag: 'abcd', pwd: 'a'.repeat(24) } } });
    check('The computer refuses one that only claims an address there', !fake.result && /isn’t on the Wi-Fi/.test(fake.error), JSON.stringify(fake));

    check('With the microphone allowed: at home homepc still knows it’s here', /seen from homepc/.test(h5), h5);
    check('…and elsewhere, with the very same address, that it isn’t', /homepc is on another network/.test(s5) && /School Office Printer/.test(s5) && !/Kitchen|Garage/.test(s5), s5);
  }
  check('No page errors', !errors.length, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, (e && e.stack) || e);
} finally {
  if (agent) { agent.kill('SIGKILL'); }
  if (PART === 'wifi') { for (const f of lab.reverse()) { try { await f(); } catch (e) { /* gone */ } } try { execFileSync(LAB_PY, [LAB, 'down'], { stdio: 'ignore' }); } catch (e) { /* gone */ } }
  if (cloudHost) {
    for (const b of cloudBox.boxes.values()) await b.ctx.container.destroy().catch(() => {});
    cloudHost.srv.close();
    for (const m of cloudBox.made) {
      if (m.startsWith('image:')) { try { execFileSync('docker', ['rmi', '-f', m.slice(6)], { stdio: 'ignore' }); } catch (e) { /* gone */ } }
      else if (!m.startsWith('docker:')) fs.rmSync(m, { recursive: true, force: true });
    }
  }
  await browser.close().catch(() => {});
  await env.close().catch(() => {});
  esp.close(); scriptHost.close && scriptHost.close();
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
