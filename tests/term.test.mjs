// The terminal's pieces that need no browser: the Worker's tickets and pair
// codes (web/term.js), the agent it serves (kept in step with
// agent/saints-agent.py), and the agent's own parts that decide things: which
// addresses count as home, how an mDNS answer is read, what a device is
// guessed to be, and that requests to devices stay at home.
// (The whole path, with a real agent and a browser: tests/browser/terminal.mjs.)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pairCode, makeTicket, readTicket, agentScript, userKey, TERM_TICKET_MS } from '../web/term.js';
import AGENT_PY from '../web/agent.generated.js';
import { agentModule } from '../scripts/embed-agent.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT = path.join(ROOT, 'agent/saints-agent.py');
const env = { ADMIN_TOKEN: 'test-admin-token-0123456789abcdef' };
const ID = '0123456789abcdef';

test('the agent the Worker serves is agent/saints-agent.py as it is now', () => {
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

test('the agent’s command line: --help, --version, and --scan --json for programs', () => {
  const help = execFileSync('python3', ['-I', AGENT, '--help'], { encoding: 'utf8' });
  for (const f of ['--pair', '--install', '--uninstall', '--no-shell', '--no-lan', '--scan', '--json']) assert.ok(help.includes(f), f);
  assert.match(execFileSync('python3', ['-I', AGENT, '--version'], { encoding: 'utf8' }), /^saints-agent \d+\.\d+\.\d+/);
});
