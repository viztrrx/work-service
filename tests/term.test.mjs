// The terminal's pieces that need no browser: the Worker's tickets and pair
// codes (web/term.js), the agent it serves (kept in step with
// agent/saints-agent.py), and the agent's own parts that decide things: which
// addresses count as home, how an mDNS answer is read, what a device is
// guessed to be, and that requests to devices stay at home.
// (The whole path, with a real agent and a browser: tests/browser/own-computer.mjs.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { pairCode, makeTicket, readTicket, agentScript, userKey, cloudUrl, cleanIce, atLeast, lanRefusal, LAN_AGENT, TERM_TICKET_MS } from '../web/term.js';
import AGENT_PY from '../web/agent.generated.js';
import { agentModule, withScreen } from '../scripts/embed-agent.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT = path.join(ROOT, 'agent/saints-agent.py');
const env = { ADMIN_TOKEN: 'test-admin-token-0123456789abcdef' };
const ID = '0123456789abcdef';

test('the agent the Worker serves is agent/saints-agent.py as it is now', () => {
  assert.equal(withScreen(fs.readFileSync(AGENT, 'utf8'), fs.readFileSync(path.join(ROOT, 'agent/screen/saints-screen.m'), 'utf8')), fs.readFileSync(AGENT, 'utf8'), 'run: node scripts/embed-agent.mjs');
  assert.equal(agentModule(fs.readFileSync(AGENT, 'utf8')), fs.readFileSync(path.join(ROOT, 'web/agent.generated.js'), 'utf8'), 'run: node scripts/embed-agent.mjs');
});

test('…with the Worker’s address filled in, so --server isn’t needed', () => {
  const s = agentScript('https://donnajbe.example.workers.dev/');
  assert.match(s, /^DEFAULT_SERVER = "https:\/\/donnajbe\.example\.workers\.dev"$/m);
  assert.equal(s.length - AGENT_PY.length, '"https://donnajbe.example.workers.dev"'.length - "''".length);
  assert.match(AGENT_PY, /^DEFAULT_SERVER = ''$/m, 'the line agentScript replaces');
});

test('pair codes: 8 letters and digits that can’t be mistaken for each other', () => {
  const seen = new Set();
  for (let i = 0; i < 300; i++) { const c = pairCode(); assert.match(c, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/); assert.doesNotMatch(c, /[01OIL]/); seen.add(c); }
  assert.ok(seen.size > 295);
});

test('tickets: signed, for one account and computer, for one minute', async () => {
  const now = Date.now(), t = await makeTicket(env, ' Ivan ', ID, now);
  const p = await readTicket(env, t, now + 1000);
  assert.equal(p.u, 'ivan'); assert.equal(p.a, ID); assert.match(p.n, /^[0-9a-f]{24}$/);
  assert.equal(await readTicket(env, t, now + TERM_TICKET_MS + 1), null, 'expired');
  assert.equal(await readTicket({ ADMIN_TOKEN: 'another-token-0123456789abcdef00' }, t, now), null, 'another Worker’s');
  const [body, sig] = t.split('.'), forged = Buffer.from(JSON.stringify({ u: 'ivan', a: 'ffffffffffffffff', n: p.n, e: p.e })).toString('base64url');
  assert.equal(await readTicket(env, forged + '.' + sig, now), null, 'changed');
  assert.equal(await readTicket(env, body + '.' + sig.slice(0, -2) + 'AA', now), null, 'bad signature');
  assert.equal(await readTicket(env, 'x'.repeat(500) + '.' + sig, now), null);
  assert.equal(await makeTicket({}, 'ivan', ID), null, 'no secret, no tickets');
  assert.notEqual(await makeTicket(env, 'ivan', ID, now), t, 'each one is new');
  assert.equal(userKey('  SAM  '), 'sam');
});

// The agent's functions, run by Python itself.
const py = (code) => JSON.parse(execFileSync('python3', ['-I', '-c', `import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)})\nA = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(A)\n${code}`], { encoding: 'utf8', timeout: 30000 }));

test('home addresses: private, loopback, link-local, CGNAT; nothing on the internet', () => {
  const r = py(`print(json.dumps({ip: A.is_home_ip(ip) for ip in ['192.168.1.50', '10.0.0.7', '172.16.4.2', '127.0.0.1', '169.254.10.1', '100.64.1.1', 'fe80::1', '::ffff:192.168.0.9', '8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700::1111', 'nonsense']}))`);
  assert.deepEqual(Object.entries(r).filter(([, v]) => v).map(([k]) => k), ['192.168.1.50', '10.0.0.7', '172.16.4.2', '127.0.0.1', '169.254.10.1', '100.64.1.1', 'fe80::1', '::ffff:192.168.0.9']);
});

test('an mDNS answer (an ESPHome board) is read: its name, service, port, address and TXT', () => {
  const r = py(`
import struct, socket
def name(n):
    out = b''
    for p in n.split('.'):
        out += bytes([len(p)]) + p.encode()
    return out + b'\\x00'
def rr(n, t, rd):
    return name(n) + struct.pack('!HHIH', t, 0x8001, 120, len(rd)) + rd
svc = '_esphomelib._tcp.local'; inst = 'kitchen-light.' + svc; host = 'kitchen-light.local'
msg = struct.pack('!HHHHHH', 0, 0x8400, 0, 4, 0, 0)
msg += rr(svc, 12, name(inst))
msg += rr(inst, 33, struct.pack('!HHH', 0, 0, 6053) + name(host))
msg += rr(inst, 16, bytes([13]) + b'version=2024.' + bytes([13]) + b'board=esp32de')
msg += rr(host, 1, socket.inet_aton('192.168.1.77'))
found = {'ptr': {}, 'srv': {}, 'txt': {}, 'a': {}, 'from': {}}
A.parse_mdns(msg, '192.168.1.77', found)
print(json.dumps({'ptr': {k: sorted(v) for k, v in found['ptr'].items()}, 'srv': found['srv'], 'txt': found['txt'], 'a': found['a'], 'from': {k: sorted(v) for k, v in found['from'].items()}}))`);
  assert.deepEqual(r.ptr, { '_esphomelib._tcp.local': ['kitchen-light._esphomelib._tcp.local'] });
  assert.deepEqual(r.srv, { 'kitchen-light._esphomelib._tcp.local': ['kitchen-light.local', 6053] });
  assert.deepEqual(r.txt, { 'kitchen-light._esphomelib._tcp.local': ['version=2024.', 'board=esp32de'] });
  assert.deepEqual(r.a, { 'kitchen-light.local': '192.168.1.77' });
  assert.ok(r.from['192.168.1.77'].includes('kitchen-light.local'));
});

test('what a device is guessed to be', () => {
  const cases = [
    [{ services: [{ type: '_esphomelib._tcp' }] }, /ESPHome/],
    [{ http: { title: 'WLED', server: '' } }, /WLED/],
    [{ http: { title: 'Tasmota', server: '' } }, /Tasmota/],
    [{ open: [3232] }, /Arduino over-the-air/],
    [{ vendor: 'Espressif', open: [80] }, /Espressif/],
    [{ http: { title: 'ESP32 Kitchen Light', server: 'esp32-arduino' } }, /ESP32/],
    [{ vendor: 'Raspberry Pi', open: [22] }, /Raspberry Pi/],
    [{ open: [8123] }, /Home Assistant/],
    [{ open: [62078] }, /iPhone/],
    [{ open: [9100] }, /Printer/],
    [{ gateway: true, open: [80, 443] }, /Router/],
    [{ open: [22] }, /ssh/],
    [{ open: [] }, /^$/]
  ];
  const r = py(`print(json.dumps([A.guess(d) for d in json.loads(${JSON.stringify(JSON.stringify(cases.map((c) => c[0])))})]))`);
  cases.forEach(([d, want], i) => assert.match(r[i], want, JSON.stringify(d)));
});

test('a program that reads nothing: a big paste doesn’t hold the agent up, Ctrl+C still stops it, and the shell gets none of the rest', { skip: process.platform === 'win32' }, () => {
  const r = py(`
import os, tempfile, time
class Agent:
    ws, sessions, no_pty = None, {}, False
    def send(self, obj, wait=-1):
        return True
    def __getattr__(self, name):
        return lambda *a, **k: None
os.environ['SHELL'] = '/bin/sh'; os.environ['HOME'] = tempfile.mkdtemp()
os.chdir(os.environ['HOME'])
a = Agent()
s = A.Session(a, 'test-1', 'c1', 80, 24, '')
def until(f, n=8):
    t = time.time()
    while time.time() - t < n and not f():
        time.sleep(0.02)
    return bool(f())
s.write('stty -icanon -echo; touch ready; sleep 60\\r')
started = until(lambda: os.path.exists('ready')); time.sleep(0.3)
t = time.time(); s.write('touch leaked\\r' * 40000); took = time.time() - t
time.sleep(0.8); stuck = bool(s.stuck)
t = time.time(); s.write('\\x03'); stop = time.time() - t
s.write('stty sane; touch after\\r')
after = until(lambda: os.path.exists('after')); time.sleep(0.3)
print(json.dumps({'started': started, 'took': took, 'stuck': stuck, 'stop': stop, 'after': after, 'leaked': os.path.exists('leaked')}))
s.alive = False
os.killpg(s.pid, 9)`);
  assert.ok(r.started && r.stuck, JSON.stringify(r));
  assert.ok(r.took < 0.5 && r.stop < 1, JSON.stringify(r));
  assert.ok(r.after, 'the shell takes what’s typed next: ' + JSON.stringify(r));
  assert.equal(r.leaked, false, 'what the program never read was run by the shell');
});

test('closing a connection that is stuck sending doesn’t wait for it', () => {
  const r = py(`
import socket, threading, time
a, b = socket.socketpair()
ws = A.WebSocket.__new__(A.WebSocket)
ws.sock, ws.closed, ws.lock = a, False, threading.Lock()
threading.Thread(target=lambda: ws.send('x' * 50000000), daemon=True).start()
time.sleep(0.3); t = time.time(); ws.close()
print(json.dumps(time.time() - t))`);
  assert.ok(r < 3, 'took ' + r + ' s');
});

test('a request to a device goes only to home addresses, follows no redirect', () => {
  const r = py(`
import threading, http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == '/away':
            self.send_response(302); self.send_header('Location', 'http://8.8.8.8/'); self.end_headers(); return
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(b'{"led": false}')
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); body = self.rfile.read(n)
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(json.dumps({'got': body.decode(), 'type': self.headers.get('Content-Type')}).encode())
s = http.server.HTTPServer(('127.0.0.1', 0), H); threading.Thread(target=s.serve_forever, daemon=True).start()
base = 'http://127.0.0.1:%d' % s.server_port
out = {}
out['get'] = A.lan_request({'url': base + '/state'})
out['post'] = A.lan_request({'url': base + '/led', 'method': 'POST', 'body': '{"on":true}'})
out['redirect'] = A.lan_request({'url': base + '/away'})
for k, u in [('public', 'http://8.8.8.8/'), ('scheme', 'file:///etc/passwd'), ('method', base + '/')]:
    try:
        A.lan_request({'url': u, 'method': 'TRACE' if k == 'method' else 'GET'}); out[k] = 'allowed'
    except ValueError as e:
        out[k] = str(e)
print(json.dumps(out))`);
  assert.equal(r.get.status, 200); assert.equal(r.get.body, '{"led": false}');
  assert.deepEqual(JSON.parse(r.post.body), { got: '{"on":true}', type: 'application/json' });
  assert.equal(r.redirect.status, 302, 'shown as it is, not followed');
  assert.match(r.public, /Only devices on the home network/);
  assert.match(r.scheme, /Like: http:\/\//);
  assert.match(r.method, /method isn’t allowed/);
});

// ---- Scans are of the Wi-Fi the console is open on ----
const NAME = '3f2c1a90-1111-4222-8333-0123456789ab.local';
test('what a browser says of itself: only one-time names and home addresses, with its secret', () => {
  const ok = { cands: [{ host: NAME.toUpperCase(), port: 50000 }, { host: '192.168.1.23', port: '50001' }], ufrag: 'cDK+', pwd: 'JIWAH9awlL/XU5O1UIrBeNgP' };
  assert.deepEqual(cleanIce(ok), { cands: [{ host: NAME, port: 50000 }, { host: '192.168.1.23', port: 50001 }], ufrag: 'cDK+', pwd: ok.pwd });
  for (const host of ['8.8.8.8', '172.32.0.1', '192.168.1.999', '127.0.0.1', 'esp32.local', 'example.com', '', null]) assert.equal(cleanIce({ ...ok, cands: [{ host, port: 5 }] }), null, String(host));
  for (const port of [0, 65536, 1.5, 'x']) assert.equal(cleanIce({ ...ok, cands: [{ host: NAME, port }] }), null, String(port));
  for (const x of [null, {}, 'x', { ...ok, pwd: '' }, { ...ok, ufrag: 'a b c d' }, { ...ok, cands: 'x' }]) assert.equal(cleanIce(x), null);
  assert.equal(cleanIce({ ...ok, cands: Array(50).fill(ok.cands[0]) }).cands.length, 6);
});

test('who may look around for the console: not the cloud computer, not an older agent, nobody without that', () => {
  const ice = {}, pc = { name: 'homepc' };
  assert.equal(lanRefusal(pc, { v: LAN_AGENT }, ice), '');
  assert.match(lanRefusal({ name: 'cloud', cloud: true }, { v: '9.0.0' }, ice), /data center/);
  assert.match(lanRefusal(pc, { v: '1.1.0' }, ice), /homepc is older/); assert.match(lanRefusal(pc, null, ice), /older/);
  assert.match(lanRefusal(pc, { v: LAN_AGENT }, null), /Wi-Fi this device is on/);
  assert.ok(atLeast('1.10.0', '1.2.0') && atLeast('2.0.0', '1.2.0') && !atLeast('1.1.9', '1.2.0') && !atLeast('', '1.2.0'));
  assert.ok(atLeast(/VERSION = '([^']+)'/.exec(fs.readFileSync(AGENT, 'utf8'))[1], LAN_AGENT), 'the agent served now is new enough');
});

test('an address alone proves nothing: the browser there must sign the answer', () => {
  // A stand-in browser: answers as Chrome does (it leads, so it refuses who claims to: 487).
  const r = py(`
import hashlib, hmac, os, socket, struct, threading
from ipaddress import ip_network
UFRAG, PWD = 'cDK+', 'JIWAH9awlL/XU5O1UIrBeNgP'
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
def attrs(d):
    i, out = 20, {}
    while i + 4 <= len(d):
        t, n = struct.unpack('!HH', d[i:i + 4]); out[t] = (i, d[i + 4:i + 4 + n]); i += 4 + n + (-n % 4)
    return out
def browser():
    while True:
        d, a = s.recvfrom(2048); at = attrs(d); i, mac = at[8]
        good = mac == hmac.new(PWD.encode(), d[:2] + struct.pack('!H', i + 4) + d[4:i], hashlib.sha1).digest() and at[6][1].decode().split(':')[0] == UFRAG
        s.sendto(b'\\x00\\x00junk', a)   # (something else on that port first)
        head = struct.pack('!HH', 0x0101 if good and 0x802A not in at else 0x0111, 24) + d[4:20]
        s.sendto(head + struct.pack('!HH', 8, 20) + hmac.new(PWD.encode(), head, hashlib.sha1).digest(), a)
threading.Thread(target=browser, daemon=True).start()
quiet = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); quiet.bind(('127.0.0.1', 0))
A.local_networks = lambda whole=False: [('127.0.0.1', ip_network('127.0.0.0/8'))]
def here(host, port, ufrag=UFRAG, pwd=PWD):
    x = A.browser_here({'cands': [{'host': host, 'port': port}], 'ufrag': ufrag, 'pwd': pwd}); return x and {k: str(v) for k, v in x.items()}
class PC: cloud = False
class Cloud: cloud = True
def refused(who, args):
    try: A.Agent.here(who, args); return ''
    except ValueError as e: return str(e)
print(json.dumps({'here': here('127.0.0.1', port), 'secret': here('127.0.0.1', port, pwd='z' * 24), 'silent': here('127.0.0.1', quiet.getsockname()[1]),
    'elsewhere': here('192.168.1.23', port), 'none': A.browser_here(None), 'pc': refused(PC, {}), 'cloud': refused(Cloud, {})}))`);
  assert.deepEqual(r.here, { ip: '127.0.0.1', me: '127.0.0.1', net: '127.0.0.0/24' }, 'in a big network, the part around the browser');
  assert.equal(r.secret, null); assert.equal(r.silent, null); assert.equal(r.elsewhere, null); assert.equal(r.none, null);
  assert.match(r.pc, /isn’t on the Wi-Fi/); assert.match(r.cloud, /data center/);
});

test('the agent’s command line: --help, --version, and --scan --json for programs', () => {
  const help = execFileSync('python3', ['-I', AGENT, '--help'], { encoding: 'utf8' });
  for (const f of ['--pair', '--install', '--uninstall', '--no-shell', '--no-lan', '--scan', '--json']) assert.ok(help.includes(f), f);
  assert.match(execFileSync('python3', ['-I', AGENT, '--version'], { encoding: 'utf8' }), /^saints-agent \d+\.\d+\.\d+/);
});

test('tickets for the cloud computer say so, and a terminal’s say nothing', async () => {
  const now = Date.now();
  assert.equal((await readTicket(env, await makeTicket(env, 'ivan', ID, now, 'cloud-start'), now)).p, 'cloud-start');
  assert.equal((await readTicket(env, await makeTicket(env, 'ivan', ID, now), now)).p, undefined);
});

test('the cloud Worker’s address: CLOUD_URL, else saints-cloud next to this Worker on workers.dev', () => {
  const at = (u) => new URL(u);
  assert.equal(cloudUrl({}, at('https://donnajbe.viztrrx.workers.dev/term/cloud')), 'https://saints-cloud.viztrrx.workers.dev');
  assert.equal(cloudUrl({ CLOUD_URL: 'https://box.example.com/' }, at('https://donnajbe.viztrrx.workers.dev/')), 'https://box.example.com');
  assert.equal(cloudUrl({}, at('https://saints.example.com/')), '', 'not on workers.dev: only when set');
  assert.equal(cloudUrl({}, at('http://127.0.0.1:8787/')), '');
  assert.equal(cloudUrl({ CLOUD_URL: 'javascript:alert(1)' }, at('https://a.b.workers.dev/')), '');
  assert.equal(cloudUrl({ CLOUD_URL: 'https://x.example.com/path' }, at('https://a.b.workers.dev/')), '', 'an origin, nothing more');
});

// get: the agent's plan, on computers made of stand-in programs (only what's
// on PATH counts), as root and not.
function fakePc(progs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-fakepc-'));
  for (const [name, out] of Object.entries(progs)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${out || name + ' 1.2.3'}"\n`, { mode: 0o755 });
  return dir;
}
const plan = (dir, names, { root = true, windows = false } = {}) => JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-c', `import importlib.util, json, os
spec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)})
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
A.is_root = lambda: ${root ? 'True' : 'False'}
A.WINDOWS = ${windows ? 'True' : 'False'}
out = {}
for n in ${JSON.stringify(names)}:
    try:
        out[n] = A.plan({'name': n.replace(' --force', ''), 'force': n.endswith('--force')})
    except ValueError as e:
        out[n] = {'error': str(e)}
print(json.dumps(out))`], { encoding: 'utf8', env: { PATH: dir, HOME: dir }, timeout: 30000 }));

test('get on Debian or Ubuntu: apt, with sudo when not root; what’s there already says so', () => {
  const dir = fakePc({ 'apt-get': 'apt 2.8.4 (amd64)', sudo: '', git: 'git version 2.43.0', npm: '10.9.9' });
  const r = plan(dir, ['git', 'git --force', 'node', 'python', 'pip', 'fd', 'gcc', 'gh', 'docker', 'typescript', 'npm:typescript', 'pip:esptool', 'esptool', 'cowsay', 'claude', 'rust', 'apt:ffmpeg', 'brew:wget', 'bad;rm', ''], { root: false });
  assert.equal(r.git.cmd, ''); assert.equal(r.git.have, '2.43.0');
  assert.equal(r['git --force'].cmd, 'sudo apt-get update && sudo apt-get install -y git');
  assert.equal(r.node.cmd, 'sudo apt-get update && sudo apt-get install -y nodejs npm');
  assert.equal(r.python.cmd, 'sudo apt-get update && sudo apt-get install -y python3 python3-pip python3-venv');
  assert.equal(r.pip.cmd, 'sudo apt-get update && sudo apt-get install -y python3-pip');
  assert.equal(r.fd.cmd, 'sudo apt-get update && sudo apt-get install -y fd-find');
  assert.equal(r.gcc.cmd, 'sudo apt-get update && sudo apt-get install -y build-essential');
  assert.equal(r.gh.cmd, 'sudo apt-get update && sudo apt-get install -y gh');
  assert.equal(r.docker.cmd, 'sudo apt-get update && sudo apt-get install -y docker.io');
  assert.equal(r.typescript.cmd, 'npm install -g typescript'); assert.equal(r['npm:typescript'].cmd, 'npm install -g typescript');
  assert.equal(r['pip:esptool'].cmd, 'sudo apt-get update && sudo apt-get install -y pipx && pipx ensurepath && pipx install esptool', 'pipx first (PEP 668)');
  assert.equal(r.esptool.cmd, r['pip:esptool'].cmd);
  assert.equal(r.cowsay.cmd, 'sudo apt-get update && sudo apt-get install -y cowsay'); assert.equal(r.cowsay.guess, true); assert.match(r.cowsay.note, /Not one this knows/);
  assert.equal(r.claude.cmd, 'curl -fsSL https://claude.ai/install.sh | bash');
  assert.match(r.rust.cmd, /^curl --proto '=https' --tlsv1\.2 -sSf https:\/\/sh\.rustup\.rs \| sh$/);
  assert.equal(r['apt:ffmpeg'].cmd, 'sudo apt-get update && sudo apt-get install -y ffmpeg');
  assert.match(r['brew:wget'].error, /brew isn’t on this computer\. It uses apt: get apt:wget/);
  assert.match(r['bad;rm'].error, /characters/); assert.match(r[''].error, /Install what\?/);
});

test('…as root (the cloud computer): no sudo; with pipx already there it’s used as is', () => {
  const r = plan(fakePc({ 'apt-get': '', pipx: '1.7.1', npm: '' }), ['jq', 'pip:esptool', 'npm:pnpm']);
  assert.equal(r.jq.cmd, 'apt-get update && apt-get install -y jq');
  assert.equal(r['pip:esptool'].cmd, 'pipx install esptool');
  assert.equal(r['npm:pnpm'].cmd, 'npm install -g pnpm');
});

test('get on Fedora, Arch, Alpine and a Mac with Homebrew', () => {
  assert.equal(plan(fakePc({ dnf: '' }), ['go']).go.cmd, 'dnf install -y golang');
  assert.equal(plan(fakePc({ pacman: '' }), ['gh']).gh.cmd, 'pacman -S --needed --noconfirm github-cli');
  assert.equal(plan(fakePc({ apk: '' }), ['gcc']).gcc.cmd, 'apk add build-base');
  const mac = plan(fakePc({ brew: '' }), ['node', 'pnpm', 'cowsay'], { root: false });
  assert.equal(mac.node.cmd, 'brew install node', 'brew never with sudo'); assert.equal(mac.pnpm.cmd, 'brew install pnpm'); assert.equal(mac.cowsay.cmd, 'brew install cowsay');
});

test('get on Windows: winget, with its ids; Claude Code from winget', () => {
  const r = plan(fakePc({ winget: 'v1.9' }), ['git', 'node', 'python', 'claude', 'gh'], { windows: true });
  const w = (id) => 'winget install --id ' + id + ' -e --accept-source-agreements --accept-package-agreements';
  assert.equal(r.git.cmd, w('Git.Git')); assert.equal(r.node.cmd, w('OpenJS.NodeJS.LTS')); assert.equal(r.python.cmd, w('Python.Python.3.13'));
  assert.equal(r.claude.cmd, w('Anthropic.ClaudeCode')); assert.equal(r.gh.cmd, w('GitHub.cli'));
});

test('get with no installer at all says so; npm tools say to get node first', () => {
  const r = plan(fakePc({}), ['cowsay', 'typescript', 'npm:typescript']);
  assert.match(r.cowsay.error, /no installer/); assert.match(r.typescript.error, /get node/); assert.match(r['npm:typescript'].error, /get node/);
});

test('tools: what’s on PATH, with the version number alone, and the installer', () => {
  const dir = fakePc({ git: 'git version 2.43.0', node: 'v24.1.0', python3: 'Python 3.13.5', 'apt-get': 'apt 2.8.4 (amd64)' });
  const r = JSON.parse(execFileSync('/usr/bin/python3', ['-I', AGENT, '--tools', '--json'], { encoding: 'utf8', env: { PATH: dir, HOME: dir }, timeout: 30000 }));
  assert.deepEqual(r.tools.map((t) => [t.cmd, t.version]), [['git', '2.43.0'], ['node', '24.1.0'], ['python3', '3.13.5'], ['apt-get', '2.8.4']]);
  assert.equal(r.pm, 'apt'); assert.equal(r.system, 'linux');
  assert.ok(r.missing.some((m) => m.cmd === 'npm'));
});

// On a Mac: Python from python.org has no certificate authorities to check a
// server against, and what starts at login has a bare PATH.
const asMac = (code, env = {}) => JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-c', `import importlib.util, json, os, sys
spec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)})
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
A.MAC, A.is_root, A.said, real = True, (lambda: False), {}, A.run_quiet
A.run_quiet = lambda argv, timeout=4: A.said[argv[0]] if argv[0] in A.said else real(argv, timeout)
${code}`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', SHELL: '/bin/sh', ...env }, timeout: 30000 }));

test('a Python with no certificate authorities uses the system’s, and still refuses a server they don’t vouch for', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saints-tls-')), f = (n) => path.join(dir, n), ssl = (...a) => execFileSync('openssl', a, { stdio: 'ignore', cwd: dir });
  for (const ca of ['home', 'other']) ssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=' + ca + ' authority', '-keyout', ca + '.key', '-out', ca + '.pem',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  ssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'srv.key', '-out', 'srv.csr');
  fs.writeFileSync(f('ext'), 'subjectAltName=DNS:localhost\nauthorityKeyIdentifier=keyid\nsubjectKeyIdentifier=hash\n');
  ssl('x509', '-req', '-in', 'srv.csr', '-CA', 'home.pem', '-CAkey', 'home.key', '-CAcreateserial', '-days', '1', '-extfile', 'ext', '-out', 'srv.pem');
  let asked = 0;
  const srv = https.createServer({ key: fs.readFileSync(f('srv.key')), cert: fs.readFileSync(f('srv.pem')) }, (rq, rs) => { asked++; rs.statusCode = 404; rs.end('{"ok":false,"error":"That code is unknown"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const pair = (lists, mac) => new Promise((done) => execFile('python3', ['-I', '-c', `import importlib.util, sys
spec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)})
A = importlib.util.module_from_spec(spec)
spec.loader.exec_module(A)
A.TRUST_FILES, A.MAC = ${JSON.stringify(lists.map(f))}, ${mac ? 'True' : 'False'}
sys.argv = ['saints-agent.py', '--server', 'https://localhost:${srv.address().port}', '--pair', 'ABCD-EFGH', '--config', ${JSON.stringify(f('agent.json'))}]
sys.exit(A.main())`], { env: { PATH: process.env.PATH, HOME: dir, SSL_CERT_FILE: '/no/cert.pem', SSL_CERT_DIR: '/no/certs' }, timeout: 30000 }, (e, out, err) => done({ code: e ? e.code : 0, out, err })));
  try {
    for (const mac of [true, false]) {
      const ok = await pair(['home.pem'], mac);
      assert.match(ok.out, /pairing didn’t work: That code is unknown/, 'it got through: ' + ok.err); assert.equal(ok.err, '');
    }
    assert.equal(asked, 2);
    for (const lists of [['other.pem'], []]) {
      const no = await pair(lists, true);
      assert.equal(no.code, 1); assert.equal(no.err, '', 'a sentence, not a traceback');
      assert.match(no.out, /the code isn’t used up: this Python can’t confirm the server’s certificate: .*Applications → Python 3\.\d+, double-click “Install Certificates\.command”/);
    }
    assert.equal(asked, 2, 'nothing was sent to a server that isn’t vouched for');
  } finally { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('started at login: finds what the person’s own terminal has, and where installers put things', () => {
  const dir = fakePc({ node: 'v24.1.0' });
  for (const d of ['.local/bin', '.nvm/versions/node/v9.1.0/bin', '.nvm/versions/node/v22.3.0/bin']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, '.profile'), 'echo Welcome back\nPATH="' + dir + ':$PATH"\n');
  const r = asMac(`A.wide_path(); one = os.environ['PATH']; A.wide_path(); print(json.dumps({'path': one.split(':'), 'same': one == os.environ['PATH'], 'node': A.which_first(['node'])}))`, { HOME: dir });
  assert.equal(r.path[0], dir); assert.deepEqual(r.node, ['node', path.join(dir, 'node')]); assert.ok(r.same, 'the second time changes nothing');
  for (const d of ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin', path.join(dir, '.local/bin')]) assert.ok(r.path.includes(d), d);
  assert.ok(r.path.indexOf(path.join(dir, '.nvm/versions/node/v22.3.0/bin')) < r.path.indexOf(path.join(dir, '.nvm/versions/node/v9.1.0/bin')), 'the newest node first');
});

test('a Mac without Apple’s Command Line Tools: its stand-ins for git and python3 don’t count, and get says what to do', () => {
  const dir = fakePc({ git: 'xcode-select: note: No developer tools were found', python3: '', java: '', curl: 'curl 8.7.1' });
  const go = (clt) => asMac(`A.MAC_BIN, A.said = ${JSON.stringify(dir)}, {'xcode-select': ${JSON.stringify(clt)}, '/usr/libexec/java_home': ''}
out = {'have': [t['cmd'] for t in A.tools()['tools']]}
for n in ['git', 'gcc', 'make', 'node', 'jq', 'brew', 'claude', 'cowsay']:
    try:
        out[n] = A.plan({'name': n, 'force': n != 'git'})
    except ValueError as e:
        out[n] = {'error': str(e)}
print(json.dumps(out))`, { PATH: dir, HOME: dir });
  const r = go('');
  const own = (x) => x.have.filter((c) => ['git', 'python3', 'java', 'curl'].includes(c));   // (/usr/local/bin here may have more)
  assert.deepEqual(own(r), ['curl']);
  for (const n of ['git', 'gcc', 'make']) { assert.equal(r[n].cmd, 'xcode-select --install', n); assert.match(r[n].note, /window opens on the Mac/); }
  for (const n of ['node', 'jq', 'cowsay']) assert.match(r[n].error, new RegExp('On a Mac ' + n + ' comes from Homebrew.*get brew'));
  assert.match(r.brew.cmd, /Homebrew\/install/); assert.match(r.claude.cmd, /claude\.ai\/install\.sh/);
  assert.deepEqual(own(go('/tmp\n')), ['git', 'python3', 'curl'], 'with them, they do');
});

test('pip and npm put a tool where the terminal finds it: no --user in python.org’s own folder, sudo for a system npm', () => {
  const dir = fakePc({ sudo: '' }), fw = path.join(dir, 'Library/Frameworks/Python.framework/Versions/3.15/bin');
  fs.mkdirSync(fw, { recursive: true }); fs.writeFileSync(path.join(fw, 'python3'), '#!/bin/sh\necho Python 3.15.0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'npm'), '#!/bin/sh\n', { mode: 0o755 }); fs.mkdirSync(path.join(dir, 'sys/lib/node_modules'), { recursive: true });
  const r = asMac(`plan = lambda n: A.plan({'name': n})['cmd']
A.said['npm'] = ${JSON.stringify(path.join(dir, 'sys') + '\n')}
real_access = os.access
out = {'pip': plan('pip:esptool'), 'npm': plan('npm:typescript')}
os.access = lambda p, m, **k: m != os.W_OK and real_access(p, m, **k)
out.update(pip2=plan('pip:esptool'), npm2=plan('npm:typescript'))
print(json.dumps(out))`, { PATH: fw + ':' + dir, HOME: dir });
  assert.deepEqual(r, { pip: 'python3 -m pip install esptool', npm: 'npm install -g typescript', pip2: 'python3 -m pip install --user esptool', npm2: 'sudo npm install -g typescript' });
});

test('a Mac that keeps the agent from the local network: said, not “nothing found”', () => {
  const r = asMac(`import errno, socket
class S:
    def __init__(s, *a): pass
    def sendto(s, d, at): raise OSError(S.no, 'x')
    def close(s): pass
real, A.default_gateways, out = socket.socket, (lambda: {'192.168.1.1'}), {}
socket.socket = S
for n in ('EHOSTUNREACH', 'ENETDOWN'):
    S.no = getattr(errno, n); out[n] = A.lan_blocked()
A.browser_here, S.no = (lambda ice: None), errno.EHOSTUNREACH
ag = A.Agent({'server': 'http://x', 'id': 'a', 'key': 'b'}); sent = []; ag.send = sent.append
ag.answer({'id': 1, 'op': 'near', 'args': {}}); ag.answer({'id': 2, 'op': 'scan', 'args': {}})
A.MAC = False; out['linux'] = A.lan_blocked()
ag.answer({'id': 3, 'op': 'near', 'args': {}})
out['sent'] = sent; print(json.dumps(out))`);
  assert.equal(r.EHOSTUNREACH, true); assert.equal(r.ENETDOWN, false); assert.equal(r.linux, false);
  assert.equal(r.sent[0].result.near, false); assert.match(r.sent[0].result.blocked, /Privacy & Security → Local Network, turn on Python/);
  assert.equal(r.sent[1].ok, false); assert.match(r.sent[1].error, /Local Network/); assert.deepEqual(r.sent[2].result, { near: false });
});
