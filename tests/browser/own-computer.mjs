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
//   typing the web app with a mouse: typing goes on whatever is pressed, selected,
//          copied or pasted; a program that reads nothing; connections that die
//          without a word (the page's, the computer's); the agent started twice
//   touch  an iPhone: hold to select, the handles, Copy, Paste, Select; back in
//          the app after its connection died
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
//   wisp   a Wisp server (real ones: wisp-js, and wisp-python when WISP_VENV names
//          a venv that has it) started on the paired computer and on the cloud
//          computer, its address, and the downloaded file's Proxy browsing
//          through it: launched without fullscreen, the server changed while a
//          page is open. Needs npm i --no-save @mercuryworkshop/wisp-js@0.4.1
//          (Its servers use ports 5001 and up here: one run at a time.)
//   keep   …which runs until it's shut down: its terminal closed, left, or its
//          server killed, the agent started again, the cloud computer with
//          nothing to do, its container gone; and the buttons that shut it down.
//          Needs the same, and the same ports.
//   texts  the owner's iMessage and SMS through a paired Mac (a made-up one:
//          tests/fixtures/as-mac.py with mac-messages.py): the set-up and what the
//          page says meanwhile, reading, new messages coming in, sending, one that
//          isn't delivered, one nobody knows about, photos, a new conversation, in
//          the web app, the downloaded file and on an iPhone; and that no admin
//          gets at them, and that the Worker keeps nothing of them.
//   node tests/browser/own-computer.mjs [outDir] [app | file | phone | typing | touch | cloud | wisp | keep | wifi | texts | places]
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
const TEXTS = PART === 'texts' || PART === 'places', MAC = !!process.env.AGENT_MAC || TEXTS, AGENT_RUN = [process.env.AGENT_PYTHON || 'python3', ...(MAC ? [path.join(ROOT, 'tests/fixtures/as-mac.py')] : [])];
const AGENT_PATH = MAC ? '/usr/bin:/bin:/usr/sbin:/sbin' : process.env.PATH;
const LAB_PY = process.env.LAB_PYTHON || 'python3', LAB = path.join(ROOT, 'tests/browser/lan-lab.py');
const canLab = () => { try { execFileSync(LAB_PY, ['-c', 'import os, pyroute2; assert os.getuid() == 0'], { stdio: 'ignore' }); return process.platform === 'linux'; } catch (e) { return false; } };
const WISP_JS = path.join(ROOT, 'node_modules/@mercuryworkshop/wisp-js/src/bin/server_cli.mjs'), canWisp = () => fs.existsSync(WISP_JS);
// npx, as far as these tests need it: runs that server (allowed to reach the test's own site on 127.0.0.1).
const FAKE_NPX = `#!/bin/sh\n[ "$2" = "@mercuryworkshop/wisp-js" ] || { echo "npx: only wisp-js here"; exit 1; }\nshift 2\nexec ${process.execPath} ${WISP_JS} -O '{"allow_loopback_ips":true,"allow_private_ips":true}' "$@"\n`;
if (!PART) {
  if (!canLab()) console.log('SKIP  [wifi] needs Linux, root and pyroute2 (LAB_PYTHON=<a python3 that has it>)');
  if (!canWisp()) console.log('SKIP  [wisp, keep] needs npm i --no-save @mercuryworkshop/wisp-js@0.4.1');
  const part = (p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ code, text }));
  });
  const runs = await Promise.all(['app', 'file', 'phone', 'typing', 'touch', 'cloud', 'texts', 'places', ...(canWisp() ? ['wisp'] : []), ...(canLab() ? ['wifi'] : [])].map(part));
  if (canWisp()) runs.push(await part('keep'));   // (the same ports as wisp)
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
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'); rs.end(['file', 'wifi', 'wisp', 'keep', 'texts', 'places'].includes(PART) ? code : pointAtWorker(code, env.workerUrl)); });
// The cloud computer's Worker (part "cloud"), at an address of its own.
const cloudBox = { ns: null, boxes: new Map(), snaps: new Map(), made: [], log: '', rang: 0 };
const cloudHost = ['cloud', 'wisp', 'keep'].includes(PART) ? await startCloud() : null;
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
// A Mac's shell is zsh (used in these parts where it's installed).
const AGENT_SHELL = ['typing', 'touch'].includes(PART) && fs.existsSync('/usr/bin/zsh') ? '/usr/bin/zsh' : '/bin/bash';
fs.writeFileSync(path.join(home, '.zshrc'), "PS1='me@homepc:%~%# '\n");
let agent = null, agentLog = '';
async function startAgent(args) {
  const py = path.join(home, 'saints-agent.py');
  if (!fs.existsSync(py)) fs.writeFileSync(py, await (await fetch(W + '/term/agent.py')).text());
  agent = spawn(AGENT_RUN[0], [...AGENT_RUN.slice(1), py, ...args, '--config', path.join(home, 'agent.json'), '--name', 'homepc'], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: AGENT_PATH, HOME: home, SHELL: AGENT_SHELL, LANG: 'C.UTF-8', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', TZ: 'UTC', ...(TEXTS ? { AS_MAC_TEXTS: '1' } : {}) } });
  agent.exited = new Promise((r) => agent.on('exit', (code) => r(code)));
  agent.stdout.on('data', (d) => { agentLog += d; }); agent.stderr.on('data', (d) => { agentLog += d; });
  return agent;
}

// ---- The cloud computer, here ----
async function startCloud() {
  const { default: worker, CloudBox } = await import(pathToFileURL(path.join(ROOT, 'cloud/worker.js')).href);
  const DOCKER = process.env.CLOUD_DOCKER || '';
  const NO_PROXY = '127.0.0.1,localhost';
  class Storage { constructor() { this.m = new Map(); } async get(k) { return structuredClone(this.m.get(k)); } async put(k, v) { this.m.set(k, structuredClone(v)); } async delete(k) { return this.m.delete(k); }
    // (Its minutes are three seconds here.)
    async getAlarm() { return this.at || null; } async deleteAlarm() { clearTimeout(this.t); this.at = 0; }
    async setAlarm(at) { clearTimeout(this.t); this.at = at; this.t = setTimeout(() => { this.at = 0; cloudBox.rang++; this.ring().catch((e) => { cloudBox.log += 'alarm: ' + (e.stack || e) + '\n'; }); }, Math.max(0, at - Date.now()) / 20); } }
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
        if (['wisp', 'keep'].includes(PART)) fs.writeFileSync(path.join(disk, '.fakebin/npx'), FAKE_NPX, { mode: 0o755 });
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
      if (!cloudBox.boxes.has(n)) { const ctx = { storage: new Storage(), container: DOCKER ? new DockerContainer() : new ProcContainer(), blockConcurrencyWhile: (f) => f() }; const obj = new CloudBox(ctx, {}); ctx.storage.ring = () => obj.alarm(); cloudBox.boxes.set(n, { ctx, obj }); }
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
  await ctx.addInitScript((u) => {
    if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
    const set = () => { try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } };
    // (A file: once its page is there. Touched earlier, Chromium can start with an empty storage when the file is opened again.)
    if (location.protocol === 'file:') { const o = new MutationObserver(() => { o.disconnect(); set(); }); o.observe(document, { childList: true }); } else set();
  }, W);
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
// A connection that dies without saying so (a phone that slept, another Wi-Fi):
// window.__mute() makes the terminal's socket take and give nothing from then on.
const mutable = () => {
  const WS = window.WebSocket, all = [];
  window.WebSocket = class extends WS {
    constructor(u, pr) { super(u, pr); if (/\/term\/ws/.test(String(u))) { all.push(this); for (const t of ['message', 'close', 'error']) this.addEventListener(t, (e) => { if (this.__mute) e.stopImmediatePropagation(); }); } }
    send(d) { if (!this.__mute) super.send(d); }
    close(...a) { if (!this.__mute) super.close(...a); }
  };
  window.__mute = () => { all.forEach((w) => { w.__mute = true; }); return all.length; };
  window.__socks = all;
};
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
    if (await inTerm(p)) { await p.keyboard.press('Control+d'); await waitFor(p, (r) => !r.querySelector('#gsh').classList.contains('term') || /me@homepc:~[#$]\s*$/.test([...r.querySelectorAll('.gtm-scr .gtm-r')].map((e) => e.textContent).join('\n')), null, 8000); await p.waitForTimeout(800); if (await inTerm(p)) await enter(p, 'exit'); }   // (on the console's own command line, exit closes the shell)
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

  if (PART === 'typing' || PART === 'touch') {
    // Typing keeps working whatever happens, and selecting, copying, pasting: with a mouse and with a finger.
    const touch = PART === 'touch';
    const p = await open(W + '/console/', 'ivan', touch ? { ...PHONES['iPhone 13'] } : DESK, mutable);
    await p.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: W });
    if (touch) await R(p, (r) => r.querySelector('#gpa-shell').click()); else await p.keyboard.press('Control+Backquote');
    await ready(p); await pairFromShell(p); await cmd(p, 'ssh'); await onScreen(p, /me@homepc/, 15000);
    if (touch) await p.tap(sr('.gtm-view'));
    const focus = () => R(p, (r) => (r.activeElement ? r.activeElement.className : 'none'));
    const works = async (name, ms = 6000) => { const k = Math.random().toString(36).slice(2, 8); await enter(p, 'echo ok-' + k + '-$((1+1))'); check(name, await onScreen(p, new RegExp('^ok-' + k + '-2', 'm'), ms), (await screen(p)).trimEnd().slice(-300) + ' ¦ ' + await who(p) + ' ¦ focus: ' + await focus()); };
    const run1 = async (line, re, ms) => { await enter(p, line); await onScreen(p, re, ms); await p.waitForTimeout(150); };
    const clip = () => p.evaluate(() => navigator.clipboard.readText());
    const setClip = (t) => p.evaluate((x) => navigator.clipboard.writeText(x), t);
    const marked = () => R(p, (r) => r.querySelectorAll('.gtm-sel i').length);
    // Where some text on the screen is: the middle of its first letter, and a cell's size.
    const at = (text, last) => R(p, (r, [want, end]) => {
      const rows = [...r.querySelectorAll('.gtm-lines .gtm-r')].filter((e) => e.textContent.includes(want)), row = end ? rows.at(-1) : rows[0]; if (!row) return null;
      const w = r.querySelector('.gtm-probe').getBoundingClientRect().width / 20, b = row.getBoundingClientRect();
      return { x: b.left + (row.textContent.indexOf(want) + 0.5) * w, y: b.top + b.height / 2, w, h: b.height };
    }, [text, !!last]);
    await works('Typing works');
    await run1('no-such-program --help', /not found/);
    await works('…and again after a command that failed');

    if (!touch) {
      const drag = async (a, b, keys) => { if (keys) await p.keyboard.down(keys); await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 }); await p.mouse.move(b.x, b.y, { steps: 3 }); await p.mouse.up(); if (keys) await p.keyboard.up(keys); };
      await run1("clear; printf 'alpha beta gamma\\nsecond line here\\n/usr/local/lib/some-file.txt:12 (note)\\n'", /some-file/);
      let a = await at('alpha beta');
      await drag({ x: a.x - a.w * 0.4, y: a.y }, { x: a.x + a.w * 9.6, y: a.y });
      check('Dragging selects', await marked() === 1);
      await shot(p, 'selected');
      await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
      check('Ctrl+C copies what’s selected', await clip() === 'alpha beta', await clip());
      check('…and it isn’t selected any more (the next Ctrl+C stops the program)', await marked() === 0);
      await works('After selecting and copying, typing goes on without a click');
      a = await at('alpha beta gamma'); let b = await at('second line here');
      await drag({ x: a.x + a.w * 5.6, y: a.y }, { x: b.x + b.w * 5.6, y: b.y });
      check('Over two lines', await marked() === 2);
      await works('Typing with something selected works too');
      check('…and what was selected isn’t any more', await marked() === 0);
      b = await at('/usr/local/lib/some-file.txt');
      await p.mouse.dblclick(b.x + b.w * 8, b.y); await p.keyboard.press('Control+Shift+c'); await p.waitForTimeout(200);
      check('A double click takes a whole path', await clip() === '/usr/local/lib/some-file.txt:12', await clip());
      await p.mouse.click(b.x + b.w * 8, b.y, { clickCount: 3 }); await p.keyboard.press('Meta+c'); await p.waitForTimeout(200);
      check('A triple click takes the line (Cmd+C on a Mac)', await clip() === '/usr/local/lib/some-file.txt:12 (note)', await clip());
      await p.mouse.click(a.x - a.w * 0.4, a.y); await p.keyboard.down('Shift'); b = await at('second line here'); await p.mouse.click(b.x + b.w * 5.6, b.y); await p.keyboard.up('Shift');
      await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
      check('Click, then Shift+click further on', await clip() === 'alpha beta gamma\nsecond', JSON.stringify(await clip()));
      await run1("clear; printf 'x%.0s' {1..300}; printf 'END\\n'", /END/);
      a = await at('xEND'); await p.mouse.dblclick(a.x, a.y); await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
      check('A long line the terminal wrapped is copied as one line', await clip() === 'x'.repeat(300) + 'END', JSON.stringify(await clip()));

      // The program goes on printing
      await run1("clear; echo keep-this-one; (for i in {1..60}; do echo noise-$i; sleep 0.05; done) &", /noise-3$/m);
      a = await at('keep-this-one'); await p.mouse.dblclick(a.x + a.w * 3, a.y);
      await onScreen(p, /noise-60$/m, 9000);
      const still = await marked(); await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
      check('What’s selected stays selected while the program prints, also when it scrolls up', still === 1 && await clip() === 'keep-this-one', still + ' ' + await clip());
      await enter(p, ''); await run1('sleep 40; echo SLEPT', /SLEPT/); await p.keyboard.press('Control+c');
      check('Ctrl+C with nothing selected still stops a program', await onScreen(p, /\^C/, 4000) && !/^SLEPT$/m.test(await screen(p)), await screen(p));

      // The mouse's menu, and pasting
      await run1('clear; echo right-click-me', /^right-click-me$/m);
      a = await at('right-click-me', true); await p.mouse.dblclick(a.x + a.w, a.y); await p.mouse.click(a.x + a.w * 2, a.y, { button: 'right' });
      check('A right click has the text ready for the browser’s Copy and Paste', await R(p, (r, q) => { const e = r.elementFromPoint(q.x, q.y); return e && e.className === 'gtm-in menu' && e.value === 'right-click-me' && e.selectionEnd === e.value.length; }, { x: a.x + a.w * 2, y: a.y }));
      await works('…and typing after it is only what you type');
      await setClip("echo pasted-$((20+1))\necho pasted-$((20+2))"); await p.keyboard.press('Control+v');
      check('Ctrl+V pastes, and the shell waits for Enter', await onScreen(p, /echo pasted-\$\(\(20\+2\)\)/) && !/^pasted-2/m.test(await screen(p)), await screen(p));
      await p.keyboard.press('Enter');
      check('…then runs it', await onScreen(p, /^pasted-21\n[\s\S]*^pasted-22$/m), await screen(p));

      // Pressing something else in the shell
      for (const [name, sel] of [['A+', '.gtm-font[data-d="1"]'], ['A−', '.gtm-font[data-d="-1"]'], ['Bigger', '.gsh-big'], ['the header', '.gsh-h b']]) { await p.click(sr(sel)); await works('Typing goes on after pressing ' + name); }
      await R(p, (r) => r.querySelector('#gsh').focus());
      await works('…and when the terminal itself had lost the keyboard');

      // A program that takes the mouse
      await enter(p, "vim -u NONE -N -i NONE -c 'set mouse=a' ~/.zshrc"); await onScreen(p, /PS1=/); await p.waitForTimeout(300);
      a = await at('PS1='); await drag(a, { x: a.x + a.w * 2.6, y: a.y });
      check('In vim with the mouse on, the mouse is vim’s', await marked() === 0 && await onScreen(p, /VISUAL/, 3000), await screen(p));
      await p.keyboard.press('Escape'); await drag({ x: a.x - a.w * 0.4, y: a.y }, { x: a.x + a.w * 2.6, y: a.y }, 'Shift');
      check('…and Shift+drag selects', await marked() === 1); await p.keyboard.press('Control+c'); await p.waitForTimeout(200);
      check('…and copies', await clip() === 'PS1', await clip());
      await enter(p, ':q!'); await onScreen(p, /me@homepc/); await p.waitForTimeout(300);

      // A program that doesn't read, and a big paste
      await run1("clear; stty -icanon -echo; sleep 60; stty sane; echo AWAKE", /AWAKE/);
      await setClip('echo LEAKED\n'.repeat(20000)); await p.keyboard.press('Control+v'); await p.waitForTimeout(900);
      const info = await Promise.race([term(await login('ivan'), '/term/ask', { op: 'info' }), new Promise((r) => setTimeout(() => r({ timeout: true }), 6000))]);
      check('A program that ignores a big paste doesn’t stop the computer’s agent', !!info.ok, JSON.stringify(info));
      await p.keyboard.press('Control+c');
      await onScreen(p, /me@homepc:~%?#?\s*$/m, 5000); await p.waitForTimeout(500);
      check('…Ctrl+C still stops it, and the rest of the paste is thrown away', !/^LEAKED$/m.test(await allText(p)), (await screen(p)).trimEnd().slice(-300));
      await enter(p, 'stty sane; clear'); await works('…and typing works');

      // The computer's connection dies without a word (it slept, its Wi-Fi changed), and it connects again
      agent.kill('SIGTERM'); await agent.exited;
      let frozen = false;
      const mid = net.createServer((c) => { const u = net.connect(Number(new URL(W).port), '127.0.0.1'); c.on('error', () => {}); u.on('error', () => {}); c.on('data', (d) => { if (!frozen) u.write(d); }); u.on('data', (d) => { if (!frozen) c.write(d); }); });
      await new Promise((r) => mid.listen(0, '127.0.0.1', r));
      const back = async () => { await waitFor(p, (r) => !/offline|connecting|answering/.test(r.querySelector('.gsh-who').textContent), null, 15000); await onScreen(p, /me@homepc/, 10000); await p.waitForTimeout(400); };
      await startAgent(['--server', 'http://127.0.0.1:' + mid.address().port]); await back();
      await works('The computer came back: a new shell');
      frozen = true;
      await typeIn(p, 'x');
      check('A computer that stops answering: the header says so', await waitFor(p, (r) => /isn’t answering/.test(r.querySelector('.gsh-who').textContent), null, 20000), await who(p));
      agent.kill('SIGKILL'); await agent.exited; await startAgent(['--server', W]); await back();
      check('…and when it has connected again, the header is right', !/offline|connecting|answering/.test(await who(p)), await who(p));
      await works('…and typing reaches it (its old connection is still open)');
      mid.close();

      // Started twice (by hand, and at login)
      const first = agent, n = agentLog.length; await startAgent([]);
      check('A second copy of the agent: the first one stops', await Promise.race([first.exited.then((c) => c === 0), new Promise((r) => setTimeout(() => r(false), 8000))]), agentLog.slice(n));
      await back(); await p.waitForTimeout(2500);
      check('…instead of taking the connection from each other', (agentLog.slice(n).match(/connected (to|again)/g) || []).length === 1, agentLog.slice(n));
      await works('…and typing works');

      // This page's own connection dies without a word
      await p.evaluate(() => window.__mute());
      await enter(p, 'echo lost'); const t0 = Date.now();
      check('A dead connection is noticed when typing gets no answer', await p.waitForFunction(() => window.__socks.length > 1 && window.__socks.at(-1).readyState === 1, null, { timeout: 12000 }).then(() => true, () => false), await who(p));
      await back(); console.log('      (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
      await works('…and typing works again');
    } else {
      const cdp = await p.context().newCDPSession(p);
      const finger = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      const hold = async (q, to) => { await finger('touchStart', q.x, q.y); await p.waitForTimeout(600); if (to) { for (let i = 1; i <= 4; i++) await finger('touchMove', q.x + (to.x - q.x) * i / 4, q.y + (to.y - q.y) * i / 4); } await finger('touchEnd'); await p.waitForTimeout(150); };
      const pop = () => R(p, (r) => { const e = r.querySelector('.gtm-pop'); if (e.hidden) return ''; const b = e.getBoundingClientRect(), v = r.querySelector('.gtm').getBoundingClientRect(); return [...e.children].filter((x) => !x.hidden).map((x) => x.textContent).join('|') + (b.left >= 0 && b.right <= innerWidth && b.top >= v.top ? '' : ' (off the screen)'); });
      check('Paste, Select, ^C, Esc, Tab, Ctrl and ↑ are there without scrolling the keys', await R(p, (r) => ['Paste', 'Select', '^C', 'Esc', 'Tab', 'Ctrl', '↑'].every((t) => { const b = [...r.querySelectorAll('.gtm-keys button')].find((x) => x.textContent === t); return b && b.getBoundingClientRect().right <= innerWidth; })), JSON.stringify(await R(p, (r) => [...r.querySelectorAll('.gtm-keys button')].slice(0, 8).map((x) => x.textContent + ' ' + Math.round(x.getBoundingClientRect().right)))));
      await run1("clear; printf 'npm error code E404\\nsee https://registry.npmjs.org/wisp-js-server/latest/with/a/long/path\\nlast line\\n'", /last line$/m);
      let a = await at('E404'); await hold(a);
      check('Holding a finger on a word selects it, with buttons to copy and paste', await marked() === 1 && await pop() === 'Copy|Paste|Select all', await pop());
      check('…and a handle at each end', await R(p, (r) => [...r.querySelectorAll('.gtm-grip')].every((g) => !g.hidden)));
      check('…and the keyboard stays as it was', await focus() === 'gtm-in', await focus());
      await shot(p, 'selected', '10-phone-select');
      await p.tap(sr('.gtm-pop [data-x="copy"]')); await p.waitForTimeout(200);
      check('Copy copies it, and puts everything away', await clip() === 'E404' && await marked() === 0 && await pop() === '', await clip());
      await works('Typing goes on after copying');
      a = await at('registry'); await hold(a); await p.tap(sr('.gtm-pop [data-x="copy"]')); await p.waitForTimeout(200);
      check('A web address over two lines is one word', await clip() === 'https://registry.npmjs.org/wisp-js-server/latest/with/a/long/path', await clip());
      a = await at('npm error'); await hold(a, await at('E404')); await p.tap(sr('.gtm-pop [data-x="copy"]')); await p.waitForTimeout(200);
      check('Holding, then moving on, selects more', await clip() === 'npm error code E404', await clip());
      a = await at('error code'); await hold(a);
      const g = await R(p, (r) => { const b = r.querySelector('.gtm-grip.b').getBoundingClientRect(); return { x: b.left + 30, y: b.top + 8 }; }), to = await at('E404');
      await finger('touchStart', g.x, g.y); for (let i = 1; i <= 4; i++) await finger('touchMove', g.x + (to.x + to.w * 3.5 + 8 - g.x) * i / 4, g.y); /* (the handle is held 8 px beside its edge) */ await finger('touchEnd'); await p.waitForTimeout(150);
      await p.tap(sr('.gtm-pop [data-x="copy"]')); await p.waitForTimeout(200);
      check('Dragging a handle changes where it ends', await clip() === 'error code E404', await clip());
      a = await at('last line'); await hold({ x: a.x + a.w * 25, y: a.y });
      check('Holding an empty place offers Paste', await pop() === 'Paste|Select all' && await marked() === 0, await pop());
      await setClip('echo from-the-clipboard-$((3*3))'); await p.tap(sr('.gtm-pop [data-x="paste"]'));
      check('…which pastes', await onScreen(p, /echo from-the-clipboard-\$\(\(3\*3\)\)/), await screen(p));
      await p.keyboard.press('Enter'); check('…and Enter runs it', await onScreen(p, /^from-the-clipboard-9$/m), await screen(p));
      await p.tap(sr('.gtm-keys [data-select]'));
      check('Select takes what’s on the screen', await marked() >= 1 && await pop() === 'Copy|Paste|Select all', await pop());
      await p.tap(sr('.gtm-pop [data-x="copy"]')); await p.waitForTimeout(200);
      check('…as text', /npm error code E404\n[\s\S]*from-the-clipboard-9\n/.test(await clip()), await clip());
      await p.tap(sr('.gtm-keys [data-select]')); a = await at('npm error'); await p.touchscreen.tap(a.x + a.w * 28, a.y);
      check('A tap puts it away, ready to type', await marked() === 0 && await pop() === '' && await focus() === 'gtm-in', await focus());
      await p.tap(sr('.gtm-keys [data-paste]')); check('The Paste key pastes', await onScreen(p, /% npm error code E404|# npm error code E404|npm error code E404[\s\S]*npm error code E404/), await screen(p));
      await p.keyboard.press('Control+c'); await p.waitForTimeout(300);
      await p.evaluate(() => { navigator.clipboard.readText = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
      await p.tap(sr('.gtm-keys [data-paste]'));
      check('Where the browser keeps the clipboard to itself: a box to paste into', await waitFor(p, (r) => !r.querySelector('.gtm-pb').hidden && r.activeElement === r.querySelector('.gtm-pb textarea'), null, 3000));
      await shot(p, 'paste-box');
      await p.keyboard.type('echo by-the-box-$((4*4))'); await p.tap(sr('.gtm-pb .go')); await p.waitForTimeout(200); await p.keyboard.press('Enter');
      check('…and into the terminal it goes', await onScreen(p, /^by-the-box-16$/m) && await R(p, (r) => r.querySelector('.gtm-pb').hidden), await screen(p));
      // Scrolling with a finger is still scrolling
      await run1('clear; seq 1 200', /^200$/m);
      const v = await R(p, (r) => { const b = r.querySelector('.gtm-view').getBoundingClientRect(); return { x: b.left + 100, y: b.top + 100 }; }), top0 = await R(p, (r) => r.querySelector('.gtm-view').scrollTop);
      await finger('touchStart', v.x, v.y); for (let i = 1; i <= 10; i++) { await finger('touchMove', v.x, v.y + i * 25); await p.waitForTimeout(16); } await finger('touchEnd'); await p.waitForTimeout(300);
      check('A finger that moves scrolls, and selects nothing', await R(p, (r) => r.querySelector('.gtm-view').scrollTop) < top0 - 100 && await marked() === 0);

      // The phone put the app away, and the connection died without a word; then you come back and type.
      await works('Typing after scrolling');
      await p.evaluate(() => { window.__mute(); document.dispatchEvent(new Event('visibilitychange')); });
      await enter(p, 'echo back-$((5*5))-again >> ~/once.txt; cat ~/once.txt');
      check('Back in the app after its connection died: what you type arrives', await onScreen(p, /^back-25-again$/m, 9000), await who(p) + ' ' + await screen(p));
      check('…once', fs.readFileSync(path.join(home, 'once.txt'), 'utf8') === 'back-25-again\n');
      await works('…and typing goes on');
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await works('Coming back with a connection that’s fine: nothing to notice');
      check('…and it kept that connection', await p.evaluate(() => window.__socks.length) === 2, await p.evaluate(() => window.__socks.length));
    }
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

  if (PART === 'wisp' || PART === 'keep') {
    // A site to open: a page, a big file (its bytes checked by the page), who asked.
    const big = crypto.randomBytes(6e6), sum = crypto.createHash('sha256').update(big).digest('hex'); let hits = 0;
    const site = http.createServer((rq, rs) => {
      hits++;
      if (rq.url === '/big') { rs.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': big.length }); rs.end(big); return; }
      rs.writeHead(200, { 'Content-Type': 'text/html' });
      rs.end(`<!doctype html><title>Through Wisp</title><body style="background:#fff;font:16px system-ui;margin:32px"><h1 id="h">Hello through Wisp</h1><p id="n">visit ${hits}</p><p id="big">loading</p><script>
        fetch('/big').then((r) => r.arrayBuffer()).then((b) => { document.getElementById('big').textContent = 'got ' + b.byteLength; window.bytes = Array.from(new Uint8Array(b.slice(0, 64))); window.last = Array.from(new Uint8Array(b.slice(-64))); }, (e) => { document.getElementById('big').textContent = 'failed ' + e; });</script>`);
    });
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const SITE = `http://127.0.0.1:${site.address().port}/`;
    // Another Wisp server, reached directly: the one it's changed to and from.
    const { server: wispLib, logging } = await import('@mercuryworkshop/wisp-js/server');
    logging.set_level(logging.NONE); Object.assign(wispLib.options, { allow_loopback_ips: true, allow_private_ips: true });
    let direct = 0; const directHost = http.createServer((q, r) => r.end('ok')); directHost.on('upgrade', (rq, sock, head) => { direct++; wispLib.routeRequest(rq, sock, head); });
    await new Promise((r) => directHost.listen(0, '127.0.0.1', r));
    const DIRECT = `ws://127.0.0.1:${directHost.address().port}/`;
    // The computer has npx (and Python's server, where there is one).
    fs.mkdirSync(path.join(home, 'bin')); fs.writeFileSync(path.join(home, 'bin/npx'), FAKE_NPX, { mode: 0o755 });
    fs.appendFileSync(path.join(home, '.bashrc'), 'export PATH="$HOME/bin:$PATH"\n');
    if (process.env.WISP_VENV) fs.symlinkSync(process.env.WISP_VENV, path.join(home, '.saints-wisp'));
    const file = path.join(OUT, 'file-wisp.html');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', W, '--version', (await (await fetch(W + '/download/version')).json()).version], { stdio: 'ignore' });
    const p = await open(pathToFileURL(file).href, 'ivan');
    const IVAN_S = await login('ivan');
    const agentsNow = async () => (await term(IVAN_S, '/term/agents', undefined)).agents;
    const inUse = () => p.evaluate(() => window.SaintsLocalProxy.wispUrl);
    const shell = async (on) => { if ((await R(p, (r) => r.querySelector('#gsh').hidden)) === on) await R(p, (r, o) => (o ? r.querySelector('#gpa-shell') : r.querySelector('.gsh-x')).click(), on); };
    const goProxy = async () => { await shell(false); await R(p, (r) => r.querySelector('.gpa-dropdown-item[data-tab="browser"]').click()); await p.waitForTimeout(250); };
    const nowText = () => R(p, (r) => r.querySelector('#gpa-proxy-wisp-now').textContent);
    const note = (page, re, ms = 15000) => page.waitForFunction(([src]) => { const find = (d) => { for (const h of d.querySelectorAll('*')) if (h.shadowRoot) { const n = h.shadowRoot.querySelector('#gpa-proxy-wisp-note'); if (n) return n; } return null; }; const n = find(document); return n && new RegExp(src).test(n.textContent); }, [re.source], { timeout: ms }).then(() => true, () => false);
    const noteText = () => R(p, (r) => (r.querySelector('#gpa-proxy-wisp-note') || {}).textContent);
    const pageFrame = (pg) => pg.frames().find((f) => f.name() === 'lx-page' && f.parentFrame());
    const inPage = async (pg, fn, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = pageFrame(pg); if (f) { try { const v = await f.evaluate(fn); if (v) return v; } catch (e) { /* loading */ } } await pg.waitForTimeout(120); } return ''; };
    // (Another page than the one there: each has its number.)
    let seen = '';
    const visit = async () => {
      const before = await (async () => { const f = pageFrame(p); try { return f ? await f.evaluate(() => (document.getElementById('n') || {}).textContent || '') : ''; } catch (e) { return ''; } })(), t0 = Date.now();
      await p.fill(sr('#gpa-proxy-addr'), SITE); await p.press(sr('#gpa-proxy-addr'), 'Enter');
      while (Date.now() - t0 < 20000) { const n = await inPage(p, () => (document.getElementById('n') || {}).textContent || '', 400); if (/visit/.test(n) && n !== before) { seen = n; return n; } await p.waitForTimeout(80); }
      const f = pageFrame(p); seen = 'nothing after ' + before + ': ' + (f ? await f.evaluate(() => document.body.innerText.slice(0, 300)).catch((e) => String(e)) : 'no page') + ' ' + await inUse(); return '';
    };
    const bytes = () => inPage(p, () => /^(got|failed)/.test(document.getElementById('big').textContent) && JSON.stringify([document.getElementById('big').textContent, window.bytes, window.last]), 40000);
    const allBytes = JSON.stringify(['got ' + big.length, [...big.subarray(0, 64)], [...big.subarray(-64)]]);
    const ADDR = /wss?:\/\/[^\s]+\/wisp\/[a-f0-9]{16}[\w-]{22}\//;

    if (PART === 'keep') {
      const now = async (cloud) => { const a = (await agentsNow()).find((x) => !!x.cloud === !!cloud); return (a && a.online && a.wisp) || { list: [] }; };
      const poll = async (fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await p.waitForTimeout(200); } };
      // The servers' own processes, in this computer's home folder or the cloud computer's.
      const servers = (dir) => fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).filter((d) => { try { return fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(WISP_JS) && fs.readFileSync(`/proc/${d}/environ`, 'utf8').split('\0').includes('HOME=' + dir); } catch (e) { return false; } }).map(Number);
      const toasts = (page) => R(page, (r) => [...r.querySelectorAll('.gpa-toast')].map((e) => e.textContent).join('\n'));
      const rowOf = (re) => R(p, (r, src) => { const e = [...r.querySelectorAll('.gpx-wisp-pc')].find((x) => new RegExp(src).test(x.innerText)); return e ? e.innerText.replace(/\s+/g, ' ') : ''; }, re.source);
      const press = (re, label) => R(p, (r, [src, l]) => { const b = [...[...r.querySelectorAll('.gpx-wisp-pc')].find((x) => new RegExp(src).test(x.innerText)).querySelectorAll('button')].find((x) => x.textContent === l); b.click(); return !!b; }, [re.source, label]);

      // ---- The computer's: its terminal closed, the server killed, the agent started again ----
      await shell(true); await ready(p); await pairFromShell(p);
      await p.fill(sr('.gsh-i'), 'wisp homepc'); await p.press(sr('.gsh-i'), 'Enter');
      check('A server is started from the console', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 25000), await screen(p) + agentLog);
      const A = await now(), first = servers(home);
      await R(p, (r) => r.querySelector('.gtm-wisp [data-w="use"]').click());
      await shell(false);
      check('Closing the shell with ✕: it says the server keeps running, and where to shut it down', /The Wisp server on homepc keeps running until you shut it down \(Proxy → Wisp server/.test(await toasts(p)), await toasts(p));
      await p.screenshot({ path: path.join(OUT, 'keep-x.png') });
      await goProxy(); await p.click(sr('#gpa-proxy-launch-here'));
      check('The Proxy browses through it', /visit/.test(await visit()) && first.length === 1, seen + JSON.stringify(first) + agentLog);
      process.kill(first[0], 'SIGKILL');
      const back = await poll(async () => { const s = servers(home), w = await now(); return s.length === 1 && s[0] !== first[0] && w.list.length && w; });
      check('The server killed: it’s started again, at the same address', !!back && back.url === A.url && back.list[0].port === A.list[0].port, JSON.stringify([back, servers(home)]) + agentLog);
      check('…and the Proxy goes on through it', /visit/.test(await visit()), seen);
      await shell(true);
      if (await inTerm(p)) await R(p, (r) => r.querySelector('.gtm-leave').click());
      await R(p, (r) => r.querySelector('.gsh-x').click()); await p.waitForTimeout(300);
      // The page gone altogether, then the agent started again (the computer restarted, or a newer agent)
      await p.goto('about:blank'); await p.waitForTimeout(1500);
      check('The page closed: it runs on', servers(home).length === 1 && (await now()).list.length === 1);
      const second = servers(home)[0]; agent.kill('SIGTERM'); await agent.exited;
      check('(The agent ended, and the server with it)', await poll(async () => !servers(home).length, 8000), JSON.stringify(servers(home)));
      await startAgent([]);
      const third = await poll(async () => { const s = servers(home), w = await now(); return s.length === 1 && s[0] !== second && w.list.length && w; }, 25000);
      check('The agent started again: so is the server, at the same address', !!third && third.url === A.url, JSON.stringify(third) + agentLog);
      await p.goto(pathToFileURL(file).href); await waitFor(p, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000).then((ok) => ok || signIn(p, 'ivan')); await p.waitForTimeout(900);
      await goProxy(); await p.click(sr('#gpa-proxy-launch-here'));
      check('…and a page opened now browses through it', (await inUse()) === A.url && /visit/.test(await visit()), seen + await inUse());

      // ---- The button that shuts it down ----
      await p.click(sr('[data-pxc="wisp"]'));
      await waitFor(p, (r) => /homepc[\s\S]*Shut down/.test(r.querySelector('.gpx-wisp-mine').innerText), null, 8000);
      await shot(p, 'setting');
      check('The Proxy’s setting has Shut down next to it', /Running, port \d+ Shut down In use/.test(await rowOf(/homepc/)), await rowOf(/homepc/));
      await p.setViewportSize({ width: 360, height: 740 }); await p.waitForTimeout(400); await shot(p, 'setting-narrow');
      const fits = await R(p, (r) => { const e = [...r.querySelectorAll('.gpx-wisp-pc')].find((x) => /homepc/.test(x.innerText)), b = e.getBoundingClientRect(), k = [...e.querySelectorAll('button')].map((x) => x.getBoundingClientRect()); return { row: [b.left, b.right].map(Math.round), k: k.map((x) => [x.left, x.right].map(Math.round)), ok: b.left >= 0 && b.right <= innerWidth && k.length === 2 && k.every((x) => x.width > 40 && x.left >= b.left && x.right <= b.right) }; });
      check('…which fits a narrow window', fits.ok, JSON.stringify(fits));
      await p.setViewportSize(DESK.viewport); await p.waitForTimeout(300);
      await press(/homepc/, 'Shut down');
      check('Shut down: it says so, and that nothing answers there now', await note(p, /The Wisp server on homepc is shut down\. No Wisp server is running on that computer right now/, 25000), await noteText());
      check('…the row offers to start one', /No Wisp server running Start one/.test(await rowOf(/homepc/)), await rowOf(/homepc/));
      await p.waitForTimeout(7000);
      check('…and it stays down', !servers(home).length && !(await now()).list.length, agentLog.slice(-600));
      agent.kill('SIGTERM'); await agent.exited; await startAgent([]); await poll(async () => (await agentsNow())[0].online); await p.waitForTimeout(6000);
      check('…also when the agent is started again', !servers(home).length, agentLog.slice(-600));

      // ---- The cloud computer's: it doesn't stop for being idle, and comes back when its container goes ----
      await press(/homepc/, 'Start one');
      check('Start one, from there', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 25000), await text(p));
      await R(p, (r) => r.querySelector('.gtm-wisp [data-w="stop"]').click());
      check('Shut down above the terminal ends it too', await waitFor(p, (r) => r.querySelector('.gtm-wisp').hidden, null, 12000) && await poll(async () => /homepc is shut down/.test(await toasts(p)), 4000) && !servers(home).length, await toasts(p));
      await R(p, (r) => r.querySelector('.gtm-leave').click());
      await p.fill(sr('.gsh-i'), 'wisp cloud'); await p.press(sr('.gsh-i'), 'Enter');
      check('A server on the cloud computer', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 90000), await text(p) + cloudBox.log);
      const C = await now(true), box = () => cloudHost.container();
      await R(p, (r) => r.querySelector('.gtm-wisp [data-w="use"]').click());
      await enter(p, ''); await R(p, (r) => r.querySelector('.gtm-leave').click());
      const left = await text(p), idle = Date.now();
      check('Leaving it: it keeps running, the cloud computer too, which is billed; with a button to shut it down', /keeps running there until you shut it down, and the cloud computer with it \(Cloudflare bills it while it runs\)/.test(left) && /Shut the server down/.test(left), left);
      check('cloud status says why it stays on', /A Wisp server runs on it, so it stays on/.test(await cmd(p, 'cloud status')), await text(p));
      const disk = box().disk; fs.writeFileSync(path.join(disk, 'not-saved.txt'), 'x');
      await p.waitForTimeout(Math.max(0, 55000 - (Date.now() - idle)));   // (IDLE_MINUTES is 45 seconds here)
      check('With nothing to do it stays on (without a server it would have stopped)', box().running && box().disk === disk && (await now(true)).list.length === 1 && cloudBox.rang > 5, cloudBox.log);
      box().proc.kill('SIGTERM');   // what Cloudflare does before it restarts a machine
      const moved = await poll(async () => { const w = await now(true); return box().running && box().disk !== disk && w.list.length && w; }, 40000);
      check('Its machine restarted: it’s back by itself, with its files and the server, at the same address', !!moved && moved.url === C.url && fs.existsSync(path.join(box().disk, 'not-saved.txt')), JSON.stringify(moved) + cloudBox.log);
      const disk2 = box().disk; await box().destroy();
      const again = await poll(async () => { const w = await now(true); return box().running && box().disk !== disk2 && w.list.length && w; }, 40000);
      check('…and when it was cut off without a word', !!again && again.url === C.url, JSON.stringify(again) + cloudBox.log);
      await goProxy();
      if (await R(p, (r) => r.querySelector('#gpa-proxy-stage').style.display === 'none')) await p.click(sr('#gpa-proxy-launch-here'));
      check('…the Proxy browses through it', (await inUse()) === C.url && /visit/.test(await visit()), seen);
      await shell(true); await cmd(p, 'wisp homepc'); await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 25000); await R(p, (r) => r.querySelector('.gtm-leave').click());
      const all = await cmd(p, 'wisp stop', { ms: 40000 });
      check('wisp stop shuts down all of them', /Wisp server on homepc is shut down/.test(all) && /Wisp server on your cloud computer is shut down\. The cloud computer stops by itself after 30 minutes/.test(all) && !(await now()).list.length && !(await now(true)).list.length, all);
      const rang = cloudBox.rang; await p.waitForTimeout(7000);
      check('…for good, and the cloud Worker looks after nothing any more', cloudBox.rang <= rang + 1 && !servers(home).length && !servers(box().disk).length);
      await cmd(p, 'wisp cloud', { ms: 60000 }); await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 30000); await R(p, (r) => r.querySelector('.gtm-leave').click()); await p.waitForTimeout(1500);
      await cmd(p, 'cloud stop'); await poll(async () => !box().running, 20000); await p.waitForTimeout(8000);
      check('cloud stop stops it with a server on it, and it stays stopped', !box().running && !(await now(true)).list.length, cloudBox.log.slice(-600));
    } else {
      // ---- The launcher: no fullscreen, and the server's setting in sight ----
      await goProxy();
      const l0 = await R(p, (r) => ({ here: !r.querySelector('#gpa-proxy-launch-here').disabled && r.querySelector('#gpa-proxy-launch-here').offsetParent !== null, fsBtn: r.querySelector('#gpa-proxy-fs').offsetParent !== null, text: r.querySelector('.gpx-pl').innerText, change: r.querySelector('#gpa-proxy-wisp-open').offsetParent !== null }));
      check('In the file, the launcher asks for no fullscreen', l0.here && !l0.fsBtn && !/fullscreen/i.test(l0.text), JSON.stringify(l0));
      check('…and shows the Wisp server in use, with Change', l0.change && /Wisp server/.test(l0.text) && /\(the default\)/.test(await nowText()), await nowText());
      await shot(p, 'launcher', '11-proxy-launcher');
      await p.click(sr('#gpa-proxy-wisp-open'));
      await p.fill(sr('#gpa-proxy-wisp'), 'http://bad address'); await p.click(sr('#gpa-proxy-wisp-form button'));
      check('An address it can’t use is refused, in words', await note(p, /isn’t an address the proxy can use/) && /defaultWispUrl|wss:/.test(await inUse()), await noteText());
      await p.fill(sr('#gpa-proxy-wisp'), DIRECT.replace('ws://', 'http://').replace(/\/$/, '')); await p.press(sr('#gpa-proxy-wisp'), 'Enter');
      check('An http:// address without the / at its end is put right', await note(p, /Saved\. .*It works \(\d+ ms\)/) && (await inUse()) === DIRECT, await noteText() + await inUse());
      await p.fill(sr('#gpa-proxy-wisp'), SITE); await p.press(sr('#gpa-proxy-wisp'), 'Enter');
      check('One where nothing speaks Wisp: it says so', await note(p, /Nothing answers|isn’t a Wisp server/), await noteText());
      await p.click(sr('[data-wisp="default"]'));
      check('Use the default goes back', await p.evaluate(() => SaintsLocalProxy.wispUrl === SaintsLocalProxy.defaultWispUrl) && /\(the default\)/.test(await nowText()));
      await p.click(sr('[data-wisp="close"]'));

      // ---- A server on the paired computer, with Node ----
      await shell(true); await ready(p);
      check('wisp with no computer: how to get one', /No Wisp server is running on your computers\. None is paired yet: pair adds one, cloud/.test(await cmd(p, 'wisp')), await text(p));
      await pairFromShell(p);
      const w0 = await cmd(p, 'wisp');
      check('wisp: none runs, and how to start one', /No Wisp server is running on your computers\.\s*\n/.test(w0) && /wisp homepc starts one there/.test(w0) && /Start on homepc[\s\S]*Start on the cloud computer/.test(w0), w0);
      await p.fill(sr('.gsh-i'), 'wisp homepc'); await p.press(sr('.gsh-i'), 'Enter');
      check('wisp homepc starts it in a terminal there', await onScreen(p, /npx -y @mercuryworkshop\/wisp-js --port 50\d\d/, 20000), await screen(p) + agentLog);
      check('…the terminal prints its wss:// address under what the server says', await onScreen(p, /127\.0\.0\.1:50\d\d[\s\S]*Your Wisp server is online[\s\S]*\/wisp\//, 20000), await screen(p) + agentLog);
      const bar1 = await waitFor(p, (r) => { const b = r.querySelector('.gtm-wisp'); return !b.hidden && b.getBoundingClientRect().height > 20; });
      const A = (await agentsNow())[0].wisp;
      check('…a line above it offers the address', bar1 && ADDR.test(A.url) && A.list.length === 1, JSON.stringify(A));
      check('…the address on the screen is that one', (await allText(p)).replace(/\s+/g, '').includes(A.url), await screen(p) + A.url);
      check('…and typing still goes to the terminal', await R(p, (r) => r.activeElement === r.querySelector('.gtm-in')));
      await p.waitForTimeout(300); await shot(p, 'terminal', '12-wisp-terminal');
      await R(p, (r) => r.querySelector('.gtm-wisp [data-w="use"]').click());
      check('Use in the Proxy: the proxy’s server is that address', (await inUse()) === A.url, await inUse());
      await R(p, (r) => r.querySelector('.gtm-leave').click());
      check('Leaving that terminal: the server stays up', /Its Wisp server keeps running there until you shut it down/.test(await text(p)), await text(p));

      // ---- The Proxy through it ----
      await goProxy();
      check('The launcher names the computer', await waitFor(p, (r) => /Your computer homepc/.test(r.querySelector('#gpa-proxy-wisp-now').textContent), null, 6000), await nowText() + JSON.stringify(await agentsNow()) + A.url);
      await p.click(sr('#gpa-proxy-launch-here'));
      const v1 = await visit();
      check('Launch opens it in the tab, without fullscreen, and a site opens through the computer', /visit/.test(v1) && !(await p.evaluate(() => !!document.fullscreenElement)) && hits > 0 && direct === 1, v1 + JSON.stringify({ hits, direct }) + agentLog);
      check('6 MB come through whole', (await bytes()) === allBytes, sum);
      await shot(p, 'site');
      const from = (await agentsNow())[0].wisp;
      check('…the address is still the same one', from.url === A.url);
      // Fullscreen is a choice, on the bar
      await R(p, (r) => { const b = r.querySelector('[data-pxc="fullscreen"]'); return b.hidden; }).then((h) => check('The bar has a Fullscreen button for who wants it', !h));

      // ---- Changing the server while a page is open ----
      await p.click(sr('[data-pxc="wisp"]'));
      check('The bar’s plug button opens the same setting', await note(p, /It works \(\d+ ms\)/) && await R(p, (r) => /homepc[\s\S]*Running, port 50\d\d[\s\S]*In use/.test(r.querySelector('.gpx-wisp-mine').innerText)), await R(p, (r) => r.querySelector('.gpx-wisp').innerText));
      await shot(p, 'setting', '13-wisp-setting');
      const h0 = hits, d0 = direct;
      await p.fill(sr('#gpa-proxy-wisp'), DIRECT); await p.press(sr('#gpa-proxy-wisp'), 'Enter');
      await note(p, /Saved\. .*It works/);
      await (async () => { for (let i = 0; i < 80 && hits === h0; i++) await p.waitForTimeout(100); })(); await p.waitForTimeout(400);
      const v2 = await inPage(p, () => { const n = (document.getElementById('n') || {}).textContent || ''; return /visit/.test(n) && n; });
      check('Another address: the open page loads again through it', hits > h0 && direct >= d0 + 2 && v2 !== v1, JSON.stringify({ hits, h0, direct, d0, v1, v2 }));
      await waitFor(p, (r) => [...r.querySelectorAll('.gpx-wisp-pc button')].some((b) => b.textContent === 'Use it'), null, 6000);
      const h1 = hits, d1 = direct;
      await R(p, (r) => [...r.querySelectorAll('.gpx-wisp-pc button')].find((b) => b.textContent === 'Use it').click());
      check('Use it, next to homepc: back through the computer', await note(p, /through Your computer homepc|through your computer homepc/i) && (await inUse()) === A.url, await noteText());
      await (async () => { for (let i = 0; i < 60 && hits === h1; i++) await p.waitForTimeout(100); })();
      check('…and the page came through it, not the other', hits > h1 && direct === d1, JSON.stringify({ hits, h1, direct, d1 }));
      await p.press(sr('.gpx-wisp'), 'Escape');
      check('Esc closes the setting; the page is still there', await R(p, (r) => r.querySelector('.gpx-wisp').hidden) && /visit/.test(await inPage(p, () => (document.getElementById('n') || {}).textContent)));

      // ---- Its address: shown again, replaced, ended ----
      await shell(true);
      const w1 = await cmd(p, 'wisp');
      check('wisp shows the address again', /running on homepc \(port 50\d\d\)/.test(w1) && w1.includes(A.url), w1);
      await cmd(p, 'ssh homepc');
      check('ssh opens another terminal, not the server’s', await onScreen(p, /me@homepc:~[#$]\s*$/, 15000) && !/wisp-js/.test(await screen(p)), await screen(p));
      check('…with the line above it too', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 5000));
      await R(p, (r) => r.querySelector('.gtm-leave').click());
      const q1 = await cmd(p, 'wisp new', { ask: true });
      check('wisp new asks first', /a new address\? Whoever uses the old one is cut off/.test(q1), q1);
      await answer(p, 'yes');
      const B = (await agentsNow())[0].wisp;
      check('…then the old address is dead and the Proxy has the new one', B.url !== A.url && (await fetch(A.url.replace(/^ws/, 'http'))).status === 404 && (await inUse()) === B.url, JSON.stringify([A.url, B.url, await inUse()]));
      await goProxy();
      check('…and still browses', /visit/.test(await visit()), seen);
      await shell(true);
      check('wisp stop stops it', /The Wisp server on homepc is shut down/.test(await cmd(p, 'wisp stop')), await text(p));
      check('…really', (await agentsNow())[0].wisp.list.length === 0 && /isn’t running|No Wisp server|running/.test(JSON.stringify(await (await fetch(B.url.replace(/^ws/, 'http'))).json())));
      await goProxy(); await p.click(sr('[data-pxc="wisp"]'));
      check('The setting then says why it doesn’t answer', await note(p, /No Wisp server is running on that computer right now\. Type wisp/), await noteText());
      await p.click(sr('[data-wisp="close"]'));

      // ---- Python's, typed by hand ----
      if (process.env.WISP_VENV) {
        await shell(true); await cmd(p, 'ssh homepc');
        await onScreen(p, /me@homepc:~[#$]\s*$/, 15000);
        await enter(p, '~/.saints-wisp/bin/python -m wisp.server --port 6001 --allow-loopback --threads 1');
        check('Python’s server, typed by hand: the same address', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 20000) && await onScreen(p, /Your Wisp server is online[\s\S]*\/wisp\//) && (await allText(p)).replace(/\s+/g, '').includes(B.url), await screen(p) + B.url);
        await goProxy();
        const v3 = await visit(), b3 = await bytes();
        check('…and the Proxy browses through it', /visit/.test(v3) && b3 === allBytes, seen + ' ' + b3.slice(0, 60) + '\n' + agentLog.slice(-500) + await screen(p));
        await shell(true); await p.focus(sr('.gtm-in')); await p.keyboard.press('Control+c');
        check('Ctrl+C ends it, and the line goes', await waitFor(p, (r) => r.querySelector('.gtm-wisp').hidden, null, 8000));
        await R(p, (r) => r.querySelector('.gtm-leave').click());
        // The command it gives itself for Python runs as it is
        await p.fill(sr('.gsh-i'), 'wisp homepc python'); await p.press(sr('.gsh-i'), 'Enter');
        check('wisp homepc python runs Python’s', await onScreen(p, /-m wisp\.server --port 60\d\d/, 20000) && await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 20000), await screen(p));
        await R(p, (r) => r.querySelector('.gtm-leave').click());
        await cmd(p, 'wisp stop');
      } else console.log('SKIP  [wisp] Python’s server (WISP_VENV=<a venv with wisp-python>)');

      // ---- The cloud computer's ----
      await shell(true);
      await p.fill(sr('.gsh-i'), 'wisp cloud'); await p.press(sr('.gsh-i'), 'Enter');
      check('wisp cloud starts the cloud computer, and a server on it', await waitFor(p, (r) => !r.querySelector('.gtm-wisp').hidden, null, 90000) && /cloud/.test(await who(p)) && await onScreen(p, /Your Wisp server is online[\s\S]*\/wisp\//), await text(p) + cloudBox.log);
      const C = (await agentsNow()).find((a) => a.cloud).wisp;
      check('…with an address of its own', ADDR.test(C.url) && C.url !== B.url && (await allText(p)).replace(/\s+/g, '').includes(C.url), await screen(p));
      await R(p, (r) => r.querySelector('.gtm-wisp [data-w="use"]').click());
      await R(p, (r) => r.querySelector('.gtm-leave').click());
      await goProxy();
      check('…which the Proxy browses through', /visit/.test(await visit()) && (await bytes()) === allBytes && (await inUse()) === C.url);
      await p.waitForTimeout(3000);
      check('…and the launcher and setting call it your cloud computer', /Your cloud computer/.test(await R(p, (r) => r.querySelector('#gpa-proxy-wisp-now').textContent)), await nowText());

      // ---- The about:blank window ----
      await R(p, (r) => r.querySelector('[data-pxc="close"]').click()); await p.waitForTimeout(300);
      const [win] = await Promise.all([p.waitForEvent('popup'), p.click(sr('#gpa-proxy-launch-blank'))]);
      await win.waitForTimeout(1500);
      const inWin = (fn, a) => win.evaluate(([f, x]) => { for (const h of document.querySelectorAll('*')) if (h.shadowRoot && h.shadowRoot.querySelector('.gpx-pxw-body')) return (0, eval)(f)(h.shadowRoot, x); return null; }, [String(fn), a]);
      await inWin((r) => { r.querySelector('[data-pxc="wisp"]').click(); });
      check('In the about:blank window the setting opens in the window', await note(win, /It works \(\d+ ms\)/) && await inWin((r) => { const s = r.querySelector('.gpx-wisp'), b = s.getBoundingClientRect(); return !s.hidden && b.width > 300 && b.height > 300; }));
      await win.setViewportSize({ width: 1000, height: 700 }); await win.screenshot({ path: path.join(OUT, 'wisp-window.png') });
      await inWin((r) => { r.querySelector('[data-wisp="close"]').click(); });
      await win.close(); await p.waitForTimeout(1500);
      check('…and the launcher has it back after the window closes', await R(p, (r) => !!r.querySelector('.gpx-proxy-room > .gpx-wisp')));
      await p.context().close();

      // ---- On a phone, in the web app ----
      await fetch(W + '/health');
      const ph = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 13'] });
      await R(ph, (r) => r.querySelector('#gpa-shell').click()); await ready(ph);
      const pw = await cmd(ph, 'wisp');
      check('On a phone, wisp shows the address (no Proxy there to use it in)', pw.includes(C.url) && !/Use in the Proxy/.test(pw), pw);
      await cmd(ph, 'ssh homepc'); await onScreen(ph, /me@homepc:~[#$]/, 15000);
      await ph.tap(sr('.gtm-view')); await enter(ph, 'npx -y @mercuryworkshop/wisp-js --port 5055');
      check('A server typed on the phone: the line above the terminal, with Copy', await waitFor(ph, (r) => { const b = r.querySelector('.gtm-wisp'); return !b.hidden && b.getBoundingClientRect().right <= innerWidth + 1 && b.getBoundingClientRect().height < 64 && [...b.querySelectorAll('button')].every((x) => x.getBoundingClientRect().height >= 38); }, null, 20000), await screen(ph));
      await ph.waitForTimeout(400); await shot(ph, 'phone', '14-phone-wisp');
      await ph.tap(sr('.gtm-wisp [data-w="x"]'));
      check('…which can be put away', await R(ph, (r) => r.querySelector('.gtm-wisp').hidden));
      await ph.context().close();
    }
    site.close(); directHost.close();
  }

  if (TEXTS) texts: {
    const SCREEN = path.join(ROOT, 'tests/fixtures/mac-screen.py'), scene = (o) => JSON.parse(execFileSync('python3', [SCREEN, o ? 'set' : 'get', home, JSON.stringify(o || {})], { encoding: 'utf8' }));
    const FAKE = path.join(ROOT, 'tests/fixtures/mac-messages.py'), mac = (...a) => execFileSync('python3', [FAKE, a[0], home, ...a.slice(1)], { encoding: 'utf8' });
    const allow = (what) => fs.writeFileSync(path.join(home, '.allow-' + what), '');
    const sql = (q) => execFileSync('python3', ['-c', 'import sqlite3, sys, json; print(json.dumps(sqlite3.connect(sys.argv[1]).execute(sys.argv[2]).fetchall()))', path.join(home, 'Library/Messages/chat.db'), q], { encoding: 'utf8' });
    const mine = () => JSON.parse(sql("SELECT ROWID, service, error FROM message WHERE is_from_me = 1 ORDER BY ROWID")).length;
    const asMac = (...a) => new Promise((done) => { const c = spawn('python3', [path.join(ROOT, 'tests/fixtures/as-mac.py'), path.join(home, 'saints-agent.py'), ...a, '--config', path.join(home, 'agent.json')], { cwd: home, env: { PATH: process.env.PATH, HOME: home, AS_MAC_TEXTS: '1', NO_PROXY: '127.0.0.1', TZ: 'UTC' } }); let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('close', (code) => done({ code, out })); });
    mac('make'); execFileSync('python3', [SCREEN, 'make', home]);
    lab.push(() => { try { process.kill(-Number(fs.readFileSync(path.join(home, 'Library/LaunchAgents/com.saints-service.messages.plist.pid'), 'utf8')), 'SIGTERM'); } catch (e) { /* not started */ } });
    const rows = (p) => R(p, (r) => [...r.querySelectorAll('.gtx-c')].map((e) => e.querySelector('b').textContent + ' | ' + e.querySelector('.gtx-cl').textContent + (e.querySelector('em') ? ' (' + e.querySelector('em').textContent + ')' : '')));
    const thread = (p) => R(p, (r) => [...r.querySelectorAll('.gtx-msgs > *')].map((e) => (e.matches('.me') ? '> ' : e.matches('.gtx-m') ? '< ' : '  ') + e.innerText.replace(/\n+/g, ' / ')).join('\n'));
    const sees = (p, re, ms = 8000) => waitFor(p, (r, [a, b]) => new RegExp(a, b).test([...r.querySelectorAll('.gtx-msgs > *')].map((e) => (e.matches('.me') ? '> ' : e.matches('.gtx-m') ? '< ' : '  ') + e.innerText.replace(/\n+/g, ' / ')).join('\n')), [re.source, re.flags], ms);
    const lists = (p, re, ms = 8000) => waitFor(p, (r, [a, b]) => new RegExp(a, b).test((r.querySelector('.gtx-list') || {}).innerText), [re.source, re.flags], ms);
    const pick = async (p, name) => { await p.click(sr(`.gtx-c:has(b:text-is("${name}"))`)); };
    const say = async (p, t) => { await p.fill(sr('.gtx-f textarea'), t); await p.press(sr('.gtx-f textarea'), 'Enter'); };
    const button = (p, t) => p.click(sr(`.gtx-msgs button:text-is("${t}")`));

    // Someone at the Mac turns on the third switch when it's asked for, and presses Add Shortcut.
    const presses = async (done) => { let over = false; done.then(() => { over = true; }); while (!over) { const s = scene(); if (!s.access && s.pressed.includes('asked for the switch')) scene({ access: true }); if (s.asked && !s.shortcut) scene({ shortcut: true }); await new Promise((r) => setTimeout(r, 300)); } };
    if (PART === 'places') {
      // Who shares their location, the map, muting, Mark as read, Focus. (The rest of the texts: the part "texts".)
      const at = (p) => R(p, (r) => { const e = r.querySelector('.gtx-at'); return e.hidden ? '' : e.innerText; });
      const quiet = (p) => R(p, (r) => { const e = r.querySelector('.gtx-bell'); return e.hidden ? '' : e.getAttribute('aria-label'); });
      const tab = (p, name) => p.click(sr(`.gtx-tabs [role="tab"]:text-is("${name}")`));
      const person = (p, name) => p.click(sr(`.gtx-people .gtx-c:has(b:text-is("${name}"))`));
      const mute = async (p) => { await p.click(sr('.gtx-bell')); const b = sr('.gtx-ask button:text-matches("^(Mute|Unmute)$")'); if (await p.isVisible(b)) await p.click(b); };
      const muted = (p, on, ms = 20000) => waitFor(p, (r, on) => r.querySelector('.gtx-bell').getAttribute('aria-label') === (on ? 'Muted: turn alerts back on' : 'Mute') && !r.querySelector('.gtx-bell.busy'), on, ms);
      const people = (p) => R(p, (r) => [...r.querySelectorAll('.gtx-people .gtx-c')].map((e) => e.querySelector('b').textContent + ' | ' + e.querySelector('.gtx-cl').textContent + ' | ' + e.querySelector('time').textContent));
      const pins = (p, sel) => R(p, (r, s) => [...r.querySelectorAll(s + ' .gtx-pin')].map((e) => { const b = e.getBoundingClientRect(), m = e.parentElement.getBoundingClientRect(); return { t: e.title, x: (b.x + b.width / 2 - m.x) / m.width, y: (b.y + b.height / 2 - m.y) / m.height, px: b.x, py: b.y }; }), sel);
      const mapped = (p, sel, ms = 25000) => waitFor(p, (r, s) => { const i = r.querySelector(s + ' .gtx-map:not(.busy) img'); return !!i && i.naturalWidth > 0; }, sel, ms);
      const focuses = (p) => R(p, (r) => [...r.querySelectorAll('.gtx-focus .gtx-mode')].map((e) => e.querySelector('b').textContent + (e.getAttribute('aria-checked') === 'true' ? ' (on)' : '')).join(', '));
      const flip = (p, name) => p.click(sr(`.gtx-mode:has(b:text-is("${name}"))`));
      const fits = (p) => R(p, (r) => [...r.querySelectorAll('.gtx-tabs button, .gtx-top button, .gtx-top b, .gtx-ph button, .gtx-acts > *, .gtx-zoom button, .gtx-mode')].filter((e) => e.offsetParent).filter((e) => { const b = e.getBoundingClientRect(); return b.left < -0.5 || b.right > innerWidth + 0.5 || b.width < 20; }).map((e) => e.className + ' ' + e.textContent));

      allow('disk'); allow('send');
      const app = await open(W + '/console/', 'ivan');
      await R(app, (r) => r.querySelector('#gpa-shell').click()); await ready(app); await pairFromShell(app);
      // Set up as before this came, without the third switch: everything else works, and it says what's missing.
      let kid; const half = new Promise((done) => { kid = spawn('python3', [path.join(ROOT, 'tests/fixtures/as-mac.py'), path.join(home, 'saints-agent.py'), '--messages', '--config', path.join(home, 'agent.json')], { cwd: home, env: { PATH: process.env.PATH, HOME: home, AS_MAC_TEXTS: '1', NO_PROXY: '127.0.0.1', TZ: 'UTC' } }); let out = '', hit = 0; const got = (d) => { out += d; if (!hit && /3\. LOCATIONS AND MUTING/.test(out)) { hit = 1; setTimeout(() => { kid.kill('SIGINT'); setTimeout(() => kid.kill('SIGINT'), 4000); }, 1500); } }; kid.stdout.on('data', got); kid.stderr.on('data', got); kid.on('close', (code) => done({ code, out })); });
      const first = await half;
      check('Ctrl+C at the extra steps leaves the texts set up', /sending texts works/.test(first.out) && /3\. LOCATIONS AND MUTING/.test(first.out), first.out);
      await cmd(app, 'texts mom'); await sees(app, /garden/);
      check('Without the third switch the conversation has no place beside the name, and no complaint', await at(app) === '' && await R(app, (r) => r.querySelector('.gtx-say').hidden && r.querySelector('.gtx-ask').hidden));
      await tab(app, 'Locations');
      check('…the Locations tab says which switch, and the command that sets it up', await waitFor(app, (r) => /Accessibility/.test((r.querySelector('.gtx-need') || {}).innerText) && /--messages/.test(r.querySelector('.gtx-need').innerText)), await R(app, (r) => r.querySelector('.gtx-side').innerText));
      await tab(app, 'Messages'); await app.click(sr('.gtx-bell'));
      check('Muting would open it on the Mac, and she may see “Read”: it asks first', await waitFor(app, (r) => /so Mom may see that you read it/.test(r.querySelector('.gtx-ask').innerText)), await R(app, (r) => r.querySelector('.gtx-ask').innerText));
      await app.click(sr('.gtx-ask button:text-is("Mute")'));
      check('…and so does Mute, without muting', await waitFor(app, (r) => /Accessibility/.test(r.querySelector('.gtx-ask').innerText)) && !scene().pressed.includes('hide alerts'), await R(app, (r) => r.querySelector('.gtx-main').innerText.slice(0, 500)));
      await shot(app, 'switch');
      const setup = asMac('--messages'); await presses(setup); const made = await setup;
      check('The set-up again: both extra steps, and what each is for', made.code === 0 && /Find My works: 4 people/.test(made.out) && /Focus works/.test(made.out), made.out);
      await app.press(sr('.gtx-f textarea'), 'Escape'); if (await R(app, (r) => !!r.querySelector('.gtx'))) await app.press(sr('.gtx-f textarea'), 'Escape');

      // In a conversation: the place beside the name, and the small map.
      await cmd(app, 'texts mom'); await sees(app, /garden/);
      check('Open someone who shares their location: the place is next to their name', await waitFor(app, (r) => /Springfield, IL/.test(r.querySelector('.gtx-at').innerText)) && await R(app, (r) => { const a = r.querySelector('.gtx-name b').getBoundingClientRect(), b = r.querySelector('.gtx-at').getBoundingClientRect(); return b.left - a.right < 14 && b.left >= a.right && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 6; }), await at(app));
      check('…with a small map under it: their pin, the address, how far and how long ago', await mapped(app, '.gtx-mini') && await waitFor(app, (r) => /100 Example Ave.*\n2 mi away · now/.test(r.querySelector('.gtx-cap').innerText)), await R(app, (r) => r.querySelector('.gtx-mini').innerText));
      await mapped(app, '.gtx-mini'); let p = await pins(app, '.gtx-mini');
      check('…the pin in the middle', p.length === 1 && Math.abs(p[0].x - 0.5) < 0.02 && Math.abs(p[0].y - 0.5) < 0.03 && !/roughly/.test(p[0].t), JSON.stringify(p));
      check('…and the newest message still in view', await waitFor(app, (r) => { const e = r.querySelector('.gtx-msgs'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40; }, null, 4000));
      check('Your messages say when they were read', /^ {2}Read \w.* [AP]M$/m.test(await thread(app)), await thread(app));
      await R(app, (r) => [...r.querySelectorAll('.gtx-m.me .gtx-b')].at(-1).click());
      check('…and a click on one tells sent, delivered and read', await waitFor(app, (r) => [...r.querySelectorAll('.gtx-st')].some((e) => /^Sent .* · Delivered .* · Read /.test(e.innerText))), await thread(app));
      await app.waitForTimeout(300); await shot(app, 'chat', '17-texts-place');
      await app.click(sr('.gtx-at'));
      check('A click on the place puts the map away…', await R(app, (r) => r.querySelector('.gtx-mini').hidden && !r.querySelector('.gtx-at').hidden));
      await pick(app, 'Family'); check('…for other conversations too; a group says how many share', await waitFor(app, (r) => /2 locations/.test(r.querySelector('.gtx-at').innerText)) && await R(app, (r) => r.querySelector('.gtx-mini').hidden), await at(app));
      await app.click(sr('.gtx-at')); await mapped(app, '.gtx-mini'); p = await pins(app, '.gtx-mini');
      check('…and back: both of them on one map', p.length === 2 && /Mom/.test(p[0].t) && /Jay Kim/.test(p[1].t) && p[1].x > p[0].x, JSON.stringify(p));
      await pick(app, '72975'); await sees(app, /your code/);
      check('Someone who shares nothing: no place, no map', await at(app) === '' && await R(app, (r) => r.querySelector('.gtx-mini').hidden));

      // Mute.
      await pick(app, 'Mom'); await sees(app, /garden/);
      check('The bell offers to mute', await quiet(app) === 'Mute', await quiet(app));
      await mute(app);
      check('Mute: the Mac’s Messages hides their alerts, and the bell and the list show it', await muted(app, true) && scene().mutes['+15550100001'] > 0 && await waitFor(app, (r) => !!r.querySelector('.gtx-c.on .gtx-q')), await quiet(app) + JSON.stringify(scene().mutes));
      await shot(app, 'muted');
      check('…nothing else was pressed there', scene().pressed.filter((x) => !/map|geocode|asked/.test(x)).join() === 'hide alerts', scene().pressed.join());
      await mute(app);
      check('…and off again', await muted(app, false) && !scene().mutes['+15550100001'], await quiet(app));
      scene({ mutes: { '+15550100001': 64092211200 } });
      check('Muted at the Mac itself: it shows here by itself', await muted(app, true, 15000), await quiet(app));
      scene({ mutes: {}, idle: 1 }); await muted(app, false, 15000); await mute(app);
      check('While someone types at the Mac nothing is pressed, and it says so', await waitFor(app, (r) => /Someone is using the Mac/.test(r.querySelector('.gtx-ask').innerText), null, 25000) && !Object.keys(scene().mutes).length, await R(app, (r) => r.querySelector('.gtx-main').innerText.slice(0, 400)));
      scene({ idle: 600 });

      // Mark as read: only when it's pressed.
      mac('from', '+15550100001', 'Did you see this?'); await sees(app, /Did you see this\?/);
      const unread = () => JSON.parse(sql("SELECT COUNT(*) FROM message WHERE is_read = 0 AND is_from_me = 0 AND ROWID IN (SELECT message_id FROM chat_message_join WHERE chat_id IN (SELECT ROWID FROM chat WHERE chat_identifier = '+15550100001'))"))[0][0];
      check('Reading here doesn’t tell them: it stays unread on the Mac, and there’s a button for it', unread() >= 1 && await waitFor(app, (r) => /Mark as read/i.test(r.querySelector('.gtx-main').innerText)), await thread(app));
      await app.click(sr('.gtx-main button:text-is("Mark as read")'));
      check('Mark as read marks it on the Mac', await waitFor(app, (r) => !r.querySelector('.gtx-new'), null, 25000) && unread() === 0, await thread(app) + unread());

      // The tab.
      await app.click(sr('.gtx-cap'));
      check('The small map opens the Locations tab at that person', await waitFor(app, (r) => /Mom/.test((r.querySelector('.gtx-card') || {}).innerText)) && await R(app, (r) => r.querySelector('.gtx-tabs [aria-selected="true"]').textContent) === 'Locations', await R(app, (r) => r.querySelector('.gtx').innerText.slice(0, 300)));
      check('Everyone who shares with you, where, how far, how long ago', (await people(app)).join('\n') === 'Mom | Springfield, IL · now | 2 mi\nJay Kim | Boston, MA · 12 min. ago | 1,210 mi\nDana Lopez | No location right now | \nRobin Vale | Home · 1 hr. ago | 3 mi', (await people(app)).join('\n'));
      await mapped(app, '.gtx-atlas'); await app.waitForTimeout(400); await shot(app, 'person');
      const links = await R(app, (r) => [...r.querySelectorAll('.gtx-card a')].map((a) => a.href + ' ' + a.rel));
      check('…with links to open it in a map app', links.length === 2 && links.every((l) => /^https:\/\/(maps\.apple\.com|www\.google\.com)\/.*100%20Example%20Ave.*noopener noreferrer$/.test(l)), links.join());
      await person(app, 'Mom');
      check('Everyone on one map: each has a pin, none hides another', await waitFor(app, (r) => r.querySelectorAll('.gtx-atlas .gtx-map:not(.busy) .gtx-pin').length === 3, null, 30000) && await (async () => { const q = await pins(app, '.gtx-atlas'); return q.every((a, i) => q.every((b, j) => i === j || Math.hypot(a.px - b.px, a.py - b.py) > 20)); })(), JSON.stringify(await pins(app, '.gtx-atlas')));
      await app.waitForTimeout(300); await shot(app, 'places', '18-texts-places');
      const wide = await R(app, (r) => r.querySelector('.gtx-atlas .gtx-map').got.span);
      await app.click(sr('.gtx-zoom button:first-child')); await waitFor(app, (r, w) => { const m = r.querySelector('.gtx-atlas .gtx-map'); return !m.classList.contains('busy') && m.got.span < w; }, wide);
      check('Closer, and further away', await R(app, (r) => r.querySelector('.gtx-atlas .gtx-map').got.span) < wide);
      await app.click(sr('.gtx-atlas .gtx-pin[title*="Jay"]'));
      check('A click on a pin shows who it is, and Message opens the conversation', await waitFor(app, (r) => /Jay Kim\n+20 Sample St/.test((r.querySelector('.gtx-card') || {}).innerText)), await R(app, (r) => (r.querySelector('.gtx-card') || {}).innerText));
      await app.click(sr('.gtx-acts button:text-is("Message")'));
      check('…with them', await waitFor(app, (r) => r.querySelector('.gtx-name b').textContent === 'Jay Kim' && r.querySelector('.gtx-main .gtx-f').offsetParent !== null), await R(app, (r) => r.querySelector('.gtx-main').innerText.slice(0, 200)));
      scene({ asleep: true, people: scene().people.map((x) => (x.name === 'Mom' ? { ...x, place: 'Boston, MA', address: '20 Sample St\nBoston, MA 02108\nUnited States' } : x)) });
      await tab(app, 'Locations'); await app.click(sr('.gtx-ph button'));
      check('Refresh asks Find My again', await waitFor(app, (r) => /Boston, MA · now/.test(r.querySelector('.gtx-people').innerText) && r.querySelector('.gtx-ph button').textContent === 'Refresh', null, 30000), (await people(app)).join('\n'));
      check('…and what was in front on the Mac still is', scene().front === 940, String(scene().front));

      // Focus.
      await app.click(sr('.gtx-fo'));
      check('Focus: Do Not Disturb and the ones you made', await waitFor(app, (r) => r.querySelectorAll('.gtx-mode').length === 6) && await focuses(app) === 'Do Not Disturb, Sleep, Work, Gym, Deep Work, Gaming', await focuses(app));
      await flip(app, 'Gym');
      check('…one goes on, on the Mac, and its name is on the button', await waitFor(app, (r) => /Gym/.test(r.querySelector('.gtx-fo').innerText), null, 20000) && await focuses(app) === 'Do Not Disturb, Sleep, Work, Gym (on), Deep Work, Gaming' && /custom1/.test(fs.readFileSync(path.join(home, 'Library/DoNotDisturb/DB/Assertions.json'), 'utf8')), await focuses(app));
      await app.waitForTimeout(250); await shot(app, 'focus', '19-texts-focus');
      await flip(app, 'Deep Work');
      check('…another takes its place', await waitFor(app, (r) => /Deep Work/.test(r.querySelector('.gtx-fo').innerText), null, 20000) && await focuses(app) === 'Do Not Disturb, Sleep, Work, Gym, Deep Work (on), Gaming', await focuses(app));
      await flip(app, 'Deep Work');
      check('…and off', await waitFor(app, (r) => !r.querySelector('.gtx-mode[aria-checked="true"]') && !r.querySelector('.gtx-fo.on'), null, 20000), await focuses(app));
      await app.keyboard.press('Escape');
      check('Esc closes that first, not the texts', await R(app, (r) => r.querySelector('.gtx-focus').hidden && !!r.querySelector('.gtx')));
      // In a light theme too.
      await tab(app, 'Messages'); await pick(app, 'Mom');
      // Nothing of it stays: not in the page, the browser, the Worker or its log.
      await app.press(sr('.gtx-f textarea'), 'Escape'); await waitFor(app, (r) => !r.querySelector('.gtx'));
      const place = /Example Ave|Sample St|Springfield|Boston|Robin Vale/;
      check('Closed: no place is left in the page or the browser’s storage', !(await R(app, (r, x) => new RegExp(x).test(r.querySelector('#gsh').textContent), place.source)) && !place.test(await app.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))));
      const log = JSON.stringify(await admin('/admin/audit?limit=300'));
      check('The Audit log says that a Focus was switched, never where anyone is', /term_focus/.test(log) && !place.test(log) && !/\+1555|Mom/.test(log), log.slice(0, 500));
      const kept = fs.readdirSync(env.store, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'latin1')).join('\n');
      check('Nothing of it is in the Worker’s storage, nor in the Mac’s log', kept.length > 500 && !place.test(kept) && !place.test(agentLog));
      // Only the owner.
      const macId = (await term(await login('ivan'), '/term/agents')).agents.find((a) => a.name === 'homepc').id;
      for (const args of [{ do: 'people' }, { do: 'where', who: '0123456789ab' }, { do: 'map' }, { do: 'mute', chat: 1, on: true }, { do: 'seen', chat: 1 }, { do: 'focus' }, { do: 'focus', id: 'com.apple.focus.work', on: true }]) for (const [s, code] of [[ADA_S, 403], [SAM_S, 403], ['', 401]]) {
        const a = await term(s, '/term/ask', { agent: macId, op: 'messages', args }); if (a.status !== code || a.result) check('Refused to anyone else', false, JSON.stringify([args, code, a]));
      }
      check('Everyone else is refused, admins too: places, maps, muting, Focus', !Object.keys(scene().mutes).length);
      await app.context().close();

      // The downloaded file, and an iPhone.
      const file = path.join(OUT, 'places-console.html');
      fs.writeFileSync(file, await (await fetch(W + '/download/saints-service.html')).text());
      const f = await open(pathToFileURL(file).href, 'ivan', DESK, () => { try { localStorage.setItem('gpa_theme', 'white'); localStorage.setItem('gpa_theme_user_set', '1'); } catch (e) { /* ignore */ } });
      await R(f, (r) => r.querySelector('#gpa-shell').click()); await ready(f);
      await cmd(f, 'texts mom');
      check('The downloaded file: the place, the map', await mapped(f, '.gtx-mini') && /Boston, MA/.test(await at(f)), await at(f));
      check('…in a light theme with a light map', await R(f, (r) => { const i = r.querySelector('.gtx-mini img'), c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d'); x.drawImage(i, 0, 0); const d = x.getImageData(4, 4, 1, 1).data; return d[0] > 150; }));
      await f.waitForTimeout(400); await shot(f, 'light'); await f.click(sr('.gtx-tabs [role="tab"]:text-is("Locations")')); await mapped(f, '.gtx-atlas'); await f.click(sr('.gtx-fo')); await waitFor(f, (r) => r.querySelectorAll('.gtx-mode').length === 6); await f.waitForTimeout(500); await shot(f, 'light-places');
      await f.context().close();
      const ph = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 13'] });
      await R(ph, (r) => r.querySelector('#gpa-shell').click()); await ready(ph);
      await cmd(ph, 'texts'); await lists(ph, /Mom/); await ph.waitForTimeout(400); await shot(ph, 'phone-list');
      check('On a phone: both tabs and Focus above the list', !(await fits(ph)).length, (await fits(ph)).join());
      await ph.tap(sr('.gtx-c:has(b:text-is("Mom"))'));
      check('…the place beside the name, and the map', await mapped(ph, '.gtx-mini') && /Boston, MA/.test(await at(ph)) && !(await fits(ph)).length, (await fits(ph)).join());
      await ph.waitForTimeout(500); await shot(ph, 'phone-chat', '20-texts-phone-place');
      await ph.tap(sr('.gtx-back')); await ph.tap(sr('.gtx-tabs [role="tab"]:text-is("Locations")'));
      check('…Locations: the map above the people', await mapped(ph, '.gtx-atlas') && await R(ph, (r) => r.querySelector('.gtx-atlas').getBoundingClientRect().bottom <= r.querySelector('.gtx-people').getBoundingClientRect().top + 1) && await waitFor(ph, (r) => { const z = r.querySelector('.gtx-zoom').getBoundingClientRect(), all = [...r.querySelectorAll('.gtx-atlas .gtx-pin')]; return all.length === 3 && all.every((e) => { const b = e.getBoundingClientRect(); return b.right < z.left || b.top > z.bottom; }); }, null, 20000) && !(await fits(ph)).length, (await fits(ph)).join());
      await ph.waitForTimeout(500); await shot(ph, 'phone-places');
      await ph.tap(sr('.gtx-people .gtx-c:has(b:text-is("Jay Kim"))')); await waitFor(ph, (r) => !!r.querySelector('.gtx-card')); await mapped(ph, '.gtx-atlas'); await ph.waitForTimeout(500); await shot(ph, 'phone-person');
      check('…and one of them with what you can do', !(await fits(ph)).length && await R(ph, (r) => { const c = r.querySelector('.gtx-card').getBoundingClientRect(), a = r.querySelector('.gtx-atlas').getBoundingClientRect(); return c.bottom <= a.bottom + 1 && c.top > a.top + 40; }), (await fits(ph)).join());
      await ph.tap(sr('.gtx-fo')); await waitFor(ph, (r) => r.querySelectorAll('.gtx-mode').length === 6); await ph.waitForTimeout(300); await shot(ph, 'phone-focus');
      check('…Focus fits', !(await fits(ph)).length && await R(ph, (r) => { const b = r.querySelector('.gtx-focus').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }), (await fits(ph)).join());
      await ph.context().close();
      break texts;
    }

    const app = await open(W + '/console/', 'ivan');
    await R(app, (r) => r.querySelector('#gpa-shell').click()); await ready(app);
    check('Without a Mac, texts says what it needs', /come from a Mac of yours .*none is paired/.test(await cmd(app, 'texts')), await text(app));
    await pairFromShell(app);
    // Not set up yet: the steps, and it notices when they're done.
    const steps = await cmd(app, 'texts');
    check('Not set up yet: the one command to run on the Mac, and what it asks for', steps.includes('curl -fsSLo saints-agent.py ' + W + '/term/agent.py && python3 saints-agent.py --messages') && /Full Disk Access/.test(steps) && /Only your owner account/.test(steps), steps);
    await shot(app, 'setup');
    const setup = asMac('--messages');
    await app.waitForTimeout(2500); allow('disk'); await app.waitForTimeout(4000); allow('send');
    await presses(setup); const made = await setup;
    check('That command makes the app, waits for both switches, and says it works', made.code === 0 && /made the app/.test(made.out) && /reading texts works/.test(made.out) && /sending texts works/.test(made.out), made.out);
    check('…then the two extra ones: Accessibility for places and muting, and the shortcut for Focus', /3\. LOCATIONS AND MUTING/.test(made.out) && /Find My works: 4 people share their location with you/.test(made.out) && /4\. FOCUS/.test(made.out) && /Focus works/.test(made.out), made.out);
    check('…and the page notices', await waitFor(app, (r) => /Your texts are ready on homepc/.test(r.querySelector('.gsh-out').innerText), null, 25000), await text(app));
    await app.click(sr('.gsh-acts button:text-is("Open them")'));
    check('The conversations: names from Contacts, unread ones marked, junk left out', await lists(app, /Mom/) && (await rows(app)).join('\n').startsWith('Mom | Look who came by the garden (1)\nFamily | Jay: I’ll be a bit late (1)\nJay, +1 (555) 010-0009 | Jay: who has the tickets\n72975 | ') && !(await rows(app)).join().includes('YOU WON'), (await rows(app)).join('\n'));
    await pick(app, 'Mom');
    check('A conversation: both sides, a reaction, a reply, a photo', await sees(app, /> Yes! Should I bring anything\? \/ ❤️/) && await sees(app, /< Yes! Should I bring anything\? \/ Just yourself 😊 \/ and maybe the blue bowl/) && await sees(app, /< Look who came by the garden$/m), await thread(app));
    check('…with when it was read', /^ {2}Read \w.* [AP]M$/m.test(await thread(app)), await thread(app));
    check('…the photo made small enough to send here', await waitFor(app, (r) => { const i = r.querySelector('.gtx-pic img'); return !!i && i.src.startsWith('data:image/jpeg'); }), await thread(app));
    check('…the newest in view', await R(app, (r) => { const e = r.querySelector('.gtx-msgs'); return e.scrollHeight - e.scrollTop - e.clientHeight < 40; }));
    check('…and a whole line to write in', await R(app, (r) => r.querySelector('.gtx-f textarea').getBoundingClientRect().height >= 36));
    await shot(app, 'thread', '15-texts');
    // Older ones come as you scroll up, and the place stays.
    const had = await R(app, (r) => r.querySelectorAll('.gtx-m').length);
    await R(app, (r) => { r.querySelector('.gtx-msgs').scrollTop = 0; });
    check('Scrolling up brings the older ones, the SMS conversation from before too', await waitFor(app, (r, n) => r.querySelectorAll('.gtx-m').length > n, had) && (await R(app, (r) => { r.querySelector('.gtx-msgs').scrollTop = 0; }), await sees(app, /< Got the new phone working/)), await thread(app));
    await R(app, (r) => { const e = r.querySelector('.gtx-msgs'); e.scrollTop = e.scrollHeight; }); await app.waitForTimeout(150);
    // Coming in while it's open.
    const at = Date.now(); mac('from', '+15550100001', 'Bring the dog too');
    check('A new message shows by itself, soon', await sees(app, /< Bring the dog too/, 6000), await thread(app)); console.log('      ' + (Date.now() - at) + ' ms');
    // Sending.
    let n = mine();
    await say(app, 'On my way 🚗\nsee https://example.com/map?x=1&y=2.');
    check('Sent with Enter, from the Mac’s Messages, once', await sees(app, /> On my way 🚗 \/ see https:\/\/example\.com/) && await sees(app, /^ {2}Sent$/m) && mine() === n + 1, await thread(app));
    check('…its address is a link', await R(app, (r) => { const a = [...r.querySelectorAll('.gtx-b a')].at(-1); return !!a && a.href === 'https://example.com/map?x=1&y=2' && a.rel.includes('noopener') && a.target === '_blank'; }));
    check('…and shown once', (await thread(app)).split('On my way').length === 2, await thread(app));
    mac('state', 'On my way 🚗\nsee https://example.com/map?x=1&y=2.', 'delivered');
    check('…then Delivered', await sees(app, /^ {2}Delivered \d+:\d\d [AP]M$/m), await thread(app));
    mac('state', 'On my way 🚗\nsee https://example.com/map?x=1&y=2.', 'read'); mac('tap', 'On my way 🚗\nsee https://example.com/map?x=1&y=2.', '+15550100001', '2001');
    check('…Read, and a reaction to it', await sees(app, /> On my way 🚗 \/ see \S+ \/ 👍/) && await sees(app, /^ {2}Read \d+:\d\d [AP]M$/m), await thread(app));
    // Not on iMessage (an Android phone): it goes as a green text, without asking.
    n = mine(); await say(app, 'nobody there');
    check('A number that isn’t on iMessage gets it as a green text, by itself', await waitFor(app, (r) => [...r.querySelectorAll('.gtx-m.me.sms')].some((e) => /nobody there/.test(e.innerText))) && mine() === n + 2 && (await thread(app)).split('nobody there').length === 2 && !/Not delivered/.test(await thread(app)), await thread(app));
    check('…and the next one is one from the start', await waitFor(app, (r) => r.querySelector('.gtx-f textarea').placeholder === 'Text message'));
    // The iPhone doesn't pass texts on for this Mac.
    allow('nothing'); fs.renameSync(path.join(home, '.allow-nothing'), path.join(home, '.sms-off'));
    n = mine(); await say(app, 'see you at 8');
    check('A green text the iPhone doesn’t send says so', await sees(app, /Not delivered: your iPhone didn’t send this text for the Mac \(error 4\)/) && mine() === n + 1, await thread(app));
    await button(app, 'How to fix it');
    check('…with what the Mac says about it, and what to switch on', await sees(app, /text messages are off\. So it’s step 1[\s\S]*Text Message Forwarding, turn on homepc/), await thread(app));
    await shot(app, 'failed');
    fs.rmSync(path.join(home, '.sms-off')); await button(app, 'Try again');
    check('…then Try again sends it, and the failed one is gone', await sees(app, /> see you at 8\n {2}Sent/) && !/Not delivered/.test(await thread(app)) && (await thread(app)).split('see you at 8').length === 2, await thread(app));
    // The Mac's answer says "maybe": it's never sent again by itself.
    n = mine(); await say(app, 'stuck');
    check('When nobody knows whether it went out, it says so and offers no second try', await sees(app, /> stuck\n.*(Look at the conversation|may have been sent)/) && !(await R(app, (r) => r.querySelector('.gtx-bad:last-child').innerText)).includes('Try again'), await thread(app));
    await button(app, 'Remove');
    check('…and Remove takes the note away', !/stuck/.test(await thread(app)));
    check('What was read here isn’t marked unread any more', !(await rows(app))[0].endsWith(')') && (await rows(app))[1].endsWith('(1)'), (await rows(app)).join('\n'));
    // The answer gets lost on the way (the Mac did send it): asking again doesn't send it twice.
    let cut = 0;
    await app.route('**/term/ask', async (rt) => { if (!cut && /"do":"send"/.test(rt.request().postData() || '')) { cut = 1; await rt.fetch(); await rt.abort(); } else await rt.continue(); });
    n = mine(); await say(app, 'answer got lost'); await sees(app, /> answer got lost\n {2}(Sent|Delivered)/, 12000);
    check('An answer that gets lost: the message shows once, as sent, and was sent once', cut === 1 && mine() === n + 1 && (await thread(app)).split('answer got lost').length === 2 && !/may have been sent/.test(await thread(app)), await thread(app));
    await app.unroute('**/term/ask');
    // A half-written message stays with its conversation.
    await app.fill(sr('.gtx-f textarea'), 'half a thou'); await pick(app, 'Family');
    check('A group: who said what', await sees(app, /< Dana Lopez \/ Dinner at 7/) && await sees(app, /< Jay Kim \/ I’ll be a bit late/), await thread(app));
    check('…what was being written stays in its own conversation', await R(app, (r) => r.querySelector('.gtx-f textarea').value) === '');
    n = mine(); await say(app, 'I can bring dessert');
    check('…and sending to the group goes to the group', await sees(app, /> I can bring dessert/) && JSON.parse(sql("SELECT c.guid FROM chat c JOIN chat_message_join j ON j.chat_id = c.ROWID ORDER BY j.message_id DESC LIMIT 1"))[0][0] === 'any;+;chat100200300' && mine() === n + 1, sql('SELECT * FROM chat_message_join ORDER BY message_id DESC LIMIT 2'));
    await pick(app, 'Mom');
    check('…and is there again', await R(app, (r) => r.querySelector('.gtx-f textarea').value) === 'half a thou');
    await app.fill(sr('.gtx-f textarea'), '');
    // Someone new: from Contacts, and a number nobody has a name for.
    await app.fill(sr('.gtx-find input'), 'jord');
    check('Someone from Contacts without a conversation can be found', await lists(app, /Start a conversation[\s\S]*Jordan Kim/), await R(app, (r) => r.querySelector('.gtx-list').innerText));
    await pick(app, 'Jordan Kim'); await say(app, 'Hi Jordan');
    check('…and written to; the conversation is there after', await sees(app, /> Hi Jordan/) && await lists(app, /Jordan Kim[\s\S]*You: Hi Jordan/) && await sees(app, /^ {2}Sent$/m), await thread(app));
    await app.fill(sr('.gtx-find input'), '555 010 0077'); await lists(app, /Start a conversation/); await app.press(sr('.gtx-find input'), 'Enter');
    await say(app, 'Is this the plumber?');
    check('A number works too', await sees(app, /> Is this the plumber\?/) && await lists(app, /\+1 \(555\) 010-0077/), await R(app, (r) => r.querySelector('.gtx-list').innerText));
    await pick(app, 'Ada Byron');
    check('Edited and unsent messages say so', await sees(app, /> You unsent a message/) && await sees(app, /Edited/), await thread(app));
    // The Mac goes to sleep and comes back.
    agent.kill('SIGKILL'); await agent.exited;
    check('The Mac gone: it says so and keeps trying', await waitFor(app, (r) => { const e = r.querySelector('.gtx-say'); return !e.hidden && /Trying again/.test(e.textContent); }, null, 30000), await R(app, (r) => r.querySelector('.gtx-say').textContent));
    await startAgent([]); mac('from', 'ada@example.com', 'Back again?');
    check('…back: so are the messages', await sees(app, /< Back again\?/, 30000) && await R(app, (r) => r.querySelector('.gtx-say').hidden), await thread(app) + agentLog.slice(-500));
    // Esc and Shell go back to the command line, and nothing stays in the page.
    await app.press(sr('.gtx-f textarea'), 'Escape');
    check('Esc goes back to the command line, and the messages are gone from the page', await R(app, (r) => !r.querySelector('.gtx') && !r.querySelector('#gsh').classList.contains('texts') && !/garden|dessert|plumber/.test(r.querySelector('#gsh').textContent)), await text(app));
    check('…and nothing of them is in the browser’s storage', !/garden|dessert|plumber|half a thou|\(555\)/.test(await app.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))));
    // The quick forms.
    n = mine();
    check('text mom … sends without opening them', /Sent to Mom/.test(await cmd(app, 'text mom running late, "sorry"')) && mine() === n + 1 && mac('state', 'running late, "sorry"', 'delivered') === '', await text(app));
    check('A first name that fits one person is asked about first', /Send it to Dana Lopez/.test(await cmd(app, 'text dana hello', { ask: true })) && /Nothing was sent/.test(await answer(app, 'no')) && mine() === n + 1, await text(app));
    const which = await cmd(app, 'text kim hello');
    check('…and one that fits two gives the choice', /Which one\?/.test(which) && /Jay Kim/.test(which) && /Jordan Kim/.test(which) && mine() === n + 1, which);
    await cmd(app, 'texts family');
    check('texts family opens that conversation', await sees(app, /Dinner at 7/) && await R(app, (r) => r.querySelector('.gtx-name b').textContent) === 'Family', await thread(app));

    // Only the owner. An admin with a paired Mac of their own, too.
    const asks = (s, args = { do: 'look' }) => term(s, '/term/ask', { agent: mineId, op: 'messages', args });
    const IVAN_S = await login('ivan'), mineId = (await term(IVAN_S, '/term/agents')).agents.find((a) => a.name === 'homepc').id;
    const own = await asks(IVAN_S);
    check('(The owner’s own request works)', own.status === 200 && own.ok && own.result.chats.length > 4, JSON.stringify(own).slice(0, 300));
    n = mine();
    for (const args of [{ do: 'look' }, { do: 'status' }, { do: 'find', q: 'mom' }, { do: 'send', to: '+15550100001', text: 'from an admin' }, { do: 'photo', id: 1 }]) {
      const a = await asks(ADA_S, args); if (a.status !== 403 || !a.ownerOnly || a.result) { check('An admin is refused', false, JSON.stringify([args, a])); }
    }
    check('An admin is refused, whatever they ask', (await asks(ADA_S)).ownerOnly === true && mine() === n);
    check('Someone with an account, and nobody at all: refused', (await asks(SAM_S)).status === 403 && (await asks('')).status === 401);
    check('Something the Mac doesn’t know is refused', (await asks(IVAN_S, { do: 'delete', id: 1 })).status === 400);
    const ada = await open(W + '/console/', ADA);
    await R(ada, (r) => r.querySelector('#gpa-shell').click()); await ready(ada);
    check('An admin’s shell doesn’t offer them', !/texts/.test(await cmd(ada, 'help')) && /Only the owner/.test(await cmd(ada, 'texts')) && /Only the owner/.test(await cmd(ada, 'text mom hi')), await text(ada));
    await ada.context().close();
    // Nothing of them is kept at the Worker: not in KV, not in the Audit log.
    const log = JSON.stringify(await admin('/admin/audit?limit=300'));
    check('The Audit log says they were opened, never what’s in them', /term_texts/.test(log) && !/garden|dessert|plumber|5550100|010-0|running late|Hi Jordan/.test(log), log.slice(0, 600));
    const kept = fs.readdirSync(env.store, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath || e.path, e.name), 'latin1')).join('\n');
    check('Nothing of them is in the Worker’s storage', kept.length > 500 && !/garden|dessert|plumber|running late|Hi Jordan|Bring the dog/.test(kept));
    // Signing out empties the page.
    await R(app, (r) => { r.querySelector('.gsh-x').click(); });
    check('Closing the shell keeps the conversation for the next time it’s opened…', await R(app, (r) => r.querySelector('#gsh').hidden && !!r.querySelector('.gtx')));
    await R(app, (r) => r.querySelector('#gpa-shell').click());
    mac('from', '+15550100002', 'one from dad');
    check('…and it goes on from there', await lists(app, /one from dad/), await R(app, (r) => r.querySelector('.gtx-list').innerText));
    await app.context().close();

    // The downloaded file.
    const file = path.join(OUT, 'texts-console.html');
    fs.writeFileSync(file, await (await fetch(W + '/download/saints-service.html')).text());
    const f = await open(pathToFileURL(file).href, 'ivan', DESK);
    await R(f, (r) => r.querySelector('#gpa-shell').click()); await ready(f);
    await cmd(f, 'texts mom');
    n = mine(); await sees(f, /Bring the dog too/); await say(f, 'from the file');
    check('The downloaded file: the same, reading and sending', await sees(f, /> from the file/) && mine() === n + 1, await thread(f));
    await f.context().close();

    // An iPhone: one thing at a time.
    const p = await open(W + '/console/', 'ivan', { ...PHONES['iPhone 13'] });
    await R(p, (r) => r.querySelector('#gpa-shell').click()); await ready(p);
    await cmd(p, 'texts'); await lists(p, /Mom/);
    const vis = (sel) => R(p, (r, s) => { const e = r.querySelector(s); return !!e && e.offsetParent !== null; }, sel);
    check('On a phone the list comes first, over the whole width', await vis('.gtx-side') && !(await vis('.gtx-main')) && await R(p, (r) => r.querySelector('.gtx-side').getBoundingClientRect().width > innerWidth - 24));
    await shot(p, 'phone-list');
    await p.tap(sr('.gtx-c:has(b:text-is("Mom"))')); await sees(p, /from the file/);
    check('…a conversation takes its place, and Back returns', await vis('.gtx-main') && !(await vis('.gtx-side')) && await vis('.gtx-back'));
    check('…nothing wider than the phone, and what you type in is big enough that iOS doesn’t zoom', await R(p, (r) => { const m = r.querySelector('.gtx-msgs'); return m.scrollWidth <= m.clientWidth + 1 && parseFloat(getComputedStyle(r.querySelector('.gtx-f textarea')).fontSize) >= 16; }));
    n = mine(); await p.fill(sr('.gtx-f textarea'), 'from the phone'); await p.tap(sr('.gtx-f button'));
    check('…the arrow sends', await sees(p, /> from the phone/) && await sees(p, /^ {2}Sent$/m) && mine() === n + 1, await thread(p));
    await shot(p, 'phone', '16-texts-phone');
    await p.tap(sr('.gtx-back')); check('…back at the list', await vis('.gtx-side'));
    await p.context().close();

    // Its switch off again: it says so instead of showing nothing.
    fs.rmSync(path.join(home, '.allow-disk'));
    const off = await asMac('--messages', 'off');
    const gone = await asks(IVAN_S);
    check('--messages off: gone from the Mac, and the console says how to set it up', off.code === 0 && !fs.existsSync(path.join(home, 'Applications/Saints Messages.app')) && gone.ok === false && gone.need === 'setup', JSON.stringify(gone) + off.out);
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
  if (TEXTS) for (const f of lab) await f();
  if (PART === 'wifi') { for (const f of lab.reverse()) { try { await f(); } catch (e) { /* gone */ } } try { execFileSync(LAB_PY, [LAB, 'down'], { stdio: 'ignore' }); } catch (e) { /* gone */ } }
  if (cloudHost) {
    for (const b of cloudBox.boxes.values()) { await b.ctx.storage.deleteAlarm(); await b.ctx.container.destroy().catch(() => {}); }
    cloudHost.srv.close();
    for (const m of cloudBox.made) {
      if (m.startsWith('image:')) { try { execFileSync('docker', ['rmi', '-f', m.slice(6)], { stdio: 'ignore' }); } catch (e) { /* gone */ } }
      else if (!m.startsWith('docker:')) for (let i = 0; i < 20; i++) { try { fs.rmSync(m, { recursive: true, force: true }); break; } catch (e) { await new Promise((r) => setTimeout(r, 200)); } }   // (its shells still save their history)
    }
  }
  await browser.close().catch(() => {});
  await env.close().catch(() => {});
  esp.close(); scriptHost.close && scriptHost.close();
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
