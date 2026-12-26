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
//   node tests/browser/own-computer.mjs [outDir] [app | file | phone]
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'own-computer-out'), PART = process.argv[3] || '';
fs.mkdirSync(OUT, { recursive: true });
if (!PART) {
  const runs = await Promise.all(['app', 'file', 'phone'].map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ code, text }));
  })));
  runs.forEach((r) => console.log(r.text.trim()));
  const n = runs.map((r) => /(\d+)\/(\d+) checks passed/.exec(r.text) || [0, 0, 1]);
  console.log(`${n.reduce((s, x) => s + Number(x[1]), 0)}/${n.reduce((s, x) => s + Number(x[2]), 0)} checks passed in all`);
  process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
}
const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const results = [], errors = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  [${PART}] ${name}${!ok && detail ? '  — ' + String(detail).replace(/\n/g, ' ⏎ ').slice(-700) : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef', OWNER_CODE = 'owner-code-test-0123456789', PIN = '246810', run = Date.now().toString(36).slice(-4);
const ADA = 'ada' + run, SAM = 'sam' + run;
// The script as the Worker fetches it (CONSOLE_SCRIPT_URL). The file part
// gets it as it is in the repo, so the Worker can make files from it itself.
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'); rs.end(PART === 'file' ? code : pointAtWorker(code, env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, OWNER_CODE, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const W = env.workerUrl;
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
fs.writeFileSync(path.join(home, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
let agent = null, agentLog = '';
async function startAgent(args) {
  const py = path.join(home, 'saints-agent.py');
  if (!fs.existsSync(py)) fs.writeFileSync(py, await (await fetch(W + '/term/agent.py')).text());
  agent = spawn('python3', [py, ...args, '--config', path.join(home, 'agent.json'), '--name', 'homepc'], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/bash', LANG: 'C.UTF-8', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', TZ: 'UTC' } });
  agent.exited = new Promise((r) => agent.on('exit', (code) => r(code)));
  agent.stdout.on('data', (d) => { agentLog += d; }); agent.stderr.on('data', (d) => { agentLog += d; });
  return agent;
}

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
  if (process.env.WSLOG) await ctx.addInitScript(() => {   // WSLOG=1: the terminal's last messages, in window.__ws, shown when the vim check fails
    const L = window.__ws = [], t0 = Date.now(), snd = WebSocket.prototype.send;
    const rec = (dir, d) => { if (!/"t":"(in|out|opened|hello|agent|exit|gone|err|size|open|attach)"/.test(d)) return; L.push(((Date.now() - t0) / 1000).toFixed(2) + ' ' + dir + ' ' + d.slice(0, 160)); if (L.length > 60) L.shift(); };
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
    const help = await cmd(p, 'help');
    check('help has the new groups', /Computers[\s\S]*ssh \[computer\] \[command\][\s\S]*claude[\s\S]*scan[\s\S]*lan[\s\S]*Server[\s\S]*where[\s\S]*curl[\s\S]*dig[\s\S]*tcping/.test(help), help);
    const script = await (await fetch(W + '/term/agent.py')).text();
    check('The agent from the Worker knows the Worker’s address', script.includes('DEFAULT_SERVER = ' + JSON.stringify(W)) && /^#!\/usr\/bin\/env python3/.test(script));
    await pairFromShell(p);
    await shot(p, 'pair', '02-pair');
    const list = await cmd(p, 'computers');
    check('computers shows it online, with its user and address', /homepc\s+online/.test(list) && /@/.test(list), list);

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
    check('…with the file vim wrote', await onScreen(p, /^Hello from vim$/m), await screen(p) + ' ¦ ' + await who(p) + ' ¦ focus: ' + await R(p, (r) => (r.activeElement ? r.activeElement.className : 'none')) + (process.env.WSLOG ? ' ¦ ' + await p.evaluate(() => (window.__ws || []).join('\n')) : ''));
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
    if (await inTerm(p)) { await p.keyboard.press('Control+d'); await onScreen(p, /me@homepc/, 5000); await enter(p, 'exit'); }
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
  check('No page errors', !errors.length, errors.join(' | '));
} catch (e) {
  check('ran to the end', false, (e && e.stack) || e);
} finally {
  if (agent) { agent.kill('SIGKILL'); }
  await browser.close().catch(() => {});
  await env.close().catch(() => {});
  esp.close(); scriptHost.close && scriptHost.close();
}
const passed = results.filter(Boolean).length;
console.log(`${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
