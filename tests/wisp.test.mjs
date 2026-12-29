// A Wisp server of the person's own, as a wss:// address: the address and the
// relay (web/wisp.js), and how the agent finds a server and starts one.
// The whole way, with real servers and the Proxy: tests/browser/own-computer.mjs wisp.
import test, { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wispPath, wispAddress, wispSecret, wispProtocol, cleanWisps, WispLink, WISP_AGENT, WISP_EARLY_MAX } from '../web/wisp.js';
import { atLeast } from '../web/term.js';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../agent/saints-agent.py');
const py = (code) => new Promise((done, no) => execFile('python3', ['-I', '-c', `import importlib.util, json, sys, os, types\nspec = importlib.util.spec_from_file_location('agent', ${JSON.stringify(AGENT)})\nA = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(A)\n${code}`], { encoding: 'utf8', timeout: 30000 }, (e, out, err) => (e ? no(new Error(err || e)) : done(JSON.parse(out)))));

test('the address: this Worker’s, with the computer and its secret, and the / that Wisp needs', () => {
  const secret = wispSecret(), id = '0123456789abcdef', url = wispAddress('https://saints.example', id, secret);
  assert.match(secret, /^[\w-]{22}$/);
  assert.notEqual(secret, wispSecret());
  assert.equal(url, 'wss://saints.example/wisp/' + id + secret + '/');
  assert.equal(wispAddress('http://127.0.0.1:8787/', id, secret), 'ws://127.0.0.1:8787/wisp/' + id + secret + '/');
  assert.deepEqual(wispPath(new URL(url).pathname), { id, secret });
  assert.deepEqual(wispPath(new URL(url).pathname.slice(0, -1)), { id, secret });
  for (const bad of ['/wisp/', '/wisp/' + id, '/wisp/' + id + secret + 'x/', '/wisp/' + id + secret + '/5001', '/wisp/' + id.toUpperCase() + secret + '/', '/x' + new URL(url).pathname]) assert.equal(wispPath(bad), null, bad);
});

test('what an agent says runs there is cleaned; the protocol is one plain word', () => {
  assert.deepEqual(cleanWisps([{ port: 5001, sid: 'ab12', at: 7, host: 'x' }, { port: 0 }, { port: 70000 }, null, { port: '6001', sid: '<b>' }]), [{ port: 5001, sid: 'ab12', at: 7 }]);
  assert.deepEqual(cleanWisps([{ port: '6001', sid: '<b>' }]), [{ port: 6001, sid: '', at: 0 }]);
  assert.deepEqual(cleanWisps('nothing'), []);
  assert.equal(wispProtocol('wisp-v2, other'), 'wisp-v2');
  assert.equal(wispProtocol('bad\r\nX: 1'), '');
  assert.equal(wispProtocol(null), '');
});

// The relay with stand-in sockets.
function link() {
  const socks = [], ctx = { getWebSockets: (tag) => socks.filter((s) => s.tag === tag), acceptWebSocket: (s, tags) => { s.tag = tags[0]; socks.push(s); } };
  const l = new WispLink(ctx);
  const add = (side) => { const ws = { tag: 'w:' + side, readyState: 1, got: [], send(m) { if (this.dead) throw new Error('gone'); this.got.push(m); }, close(code, why) { this.readyState = 3; this.code = code; this.why = why; } }; socks.push(ws); return ws; };
  return { l, add };
}
test('the relay passes binary messages both ways, and of text only the proxy’s count of what it received', () => {
  const { l, add } = link(), cl = add('cl'), ag = add('ag'), b = new Uint8Array([2, 1, 0, 0, 0, 65]).buffer;
  l.message(cl, b, 'cl'); l.message(cl, 'a262144', 'cl'); l.message(cl, 'hello', 'cl'); l.message(cl, 'a1; drop', 'cl');
  assert.deepEqual(ag.got, [b, 'a262144']);
  l.message(ag, b, 'ag'); l.message(ag, 'a5', 'ag');
  assert.deepEqual(cl.got, [b]);
});
test('one end gone: the other is hung up, with its reason; codes a socket can’t send become 1011', () => {
  const { l, add } = link(), cl = add('cl'), ag = add('ag');
  l.closed(ag, 'ag', 1013, 'No server.');
  assert.deepEqual([cl.code, cl.why], [1013, 'No server.']);
  const two = link(), c2 = two.add('cl'), a2 = two.add('ag');
  two.l.closed(c2, 'cl', 1006, '');
  assert.equal(a2.code, 1011);
  const three = link(), c3 = three.add('cl'), a3 = three.add('ag'); a3.dead = true;
  three.l.message(c3, new ArrayBuffer(4), 'cl');
  assert.equal(c3.readyState, 3);
});
test('before the computer has connected: a little is kept for it, too much ends it', () => {
  const { l, add } = link(), cl = add('cl');
  l.message(cl, new ArrayBuffer(10), 'cl'); l.message(cl, 'a0', 'cl');
  assert.equal(l.early.length, 2);
  l.message(cl, new ArrayBuffer(WISP_EARLY_MAX), 'cl');
  assert.equal(cl.code, 1009);
  assert.equal(l.early.length, 0);
});

test('the agent knows a Wisp server from others by its first message', async () => {
  // A WebSocket server that says one thing first (nothing, when it's null).
  const serve = (first, status = 101) => new Promise((done) => {
    const s = http.createServer((rq, rs) => rs.end('a page'));
    s.on('upgrade', (rq, sock) => {
      if (status !== 101) { sock.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`); return; }
      const key = crypto.createHash('sha1').update(rq.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + key + '\r\n\r\n');
      if (first) sock.write(Buffer.from([first.text ? 0x81 : 0x82, first.b.length, ...first.b]));
      sock.on('error', () => {}); sock.on('data', () => {});
    });
    s.listen(0, '127.0.0.1', () => done(s));
  });
  const v1 = await serve({ b: [3, 0, 0, 0, 0, 128, 0, 0, 0] }), v2 = await serve({ b: [5, 0, 0, 0, 0, 2, 0] }), chat = await serve({ text: true, b: [...Buffer.from('hello there')] }), quiet = await serve(null), page = await serve(null, 404);
  const ports = [v1, v2, chat, quiet, page].map((s) => s.address().port);
  const gone = await serve(null), free = gone.address().port; await new Promise((r) => gone.close(r));
  const r = await py(`print(json.dumps([A.wisp_check(p, 0.7) for p in ${JSON.stringify([...ports, free])}] + [A.port_free('127.0.0.1', ${ports[0]}), A.port_free('127.0.0.1', ${free})]))`);
  for (const s of [v1, v2, chat, quiet, page]) { s.close(); s.closeAllConnections(); }
  assert.deepEqual(r, [{ host: '127.0.0.1', path: '/' }, { host: '127.0.0.1', path: '/' }, {}, {}, {}, null, false, true]);
});

test('a server is noticed by what it prints, in color or in pieces, and not by a clock or a path', async () => {
  const r = await py(`
def seen(*parts):
    got = []
    s = types.SimpleNamespace(agent=types.SimpleNamespace(no_wisp=False, wisp_spotted=lambda p, s: got.append(p)), tail='')
    for p in parts:
        A.Session.spot(s, p)
    return got
print(json.dumps([
  seen('[2026/12/29 - 02:39:12] info: HTTP server listening on 127.0.0.1:5001\\r\\n'),
  seen('INFO  listen', 'ing on 127.0.0.1:60', '01\\r\\n'),
  seen('\\x1b[32mWisp\\x1b[0m server on \\x1b[1mws://localhost:\\x1b[36m8080\\x1b[0m/\\r\\n'),
  seen('Server running on port 3000\\r\\n'),
  seen('listening on 127.0.0.1:5001'),
  seen('drwxr-xr-x 2 me me 4096 Dec 29 02:39 notes\\r\\n', 'just words\\r\\n'),
]))`);
  assert.deepEqual(r, [[5001], [6001], [8080], [3000], [], []]);
});

test('wisp: the command it starts a server with', async () => {
  const r = await py(`
import tempfile
def start(have, kind='', port=0, busy=(), py311=True, ready=False):
    home = tempfile.mkdtemp(); os.environ['HOME'] = home
    if ready:
        os.makedirs(home + '/.saints-wisp/lib/python3.12/site-packages/wisp/server')
    A.which_first = lambda names: (next((n for n in names if n in have), None),) * 2
    A.find_cmd = lambda n: '/bin/' + n if n in have else None
    A.run_quiet = lambda args, t=0: 'True' if py311 else 'False'
    A.port_free = lambda host, p: p not in busy
    try:
        return A.wisp_start(kind, port)
    except ValueError as e:
        return 'no: ' + str(e)
print(json.dumps([start(['npx', 'python3']), start(['npx'], busy=(5001, 5002)), start(['npx'], port=7000), start(['npx', 'python3'], 'python'), start(['python3']),
  start(['python3.12'], ready=True), start(['python3'], 'node'), start(['python3'], 'python', py311=False), start([])]))`);
  assert.equal(r[0], 'npx -y @mercuryworkshop/wisp-js --port 5001');
  assert.equal(r[1], 'npx -y @mercuryworkshop/wisp-js --port 5003');
  assert.equal(r[2], 'npx -y @mercuryworkshop/wisp-js --port 7000');
  assert.equal(r[3], 'python3 -m venv ~/.saints-wisp && ~/.saints-wisp/bin/pip install -q wisp-python && ~/.saints-wisp/bin/python -m wisp.server --port 6001');
  assert.equal(r[4], r[3]);
  assert.equal(r[5], '~/.saints-wisp/bin/python -m wisp.server --port 6001');
  assert.match(r[6], /^no: .*Node isn’t installed here\. Get it first: get node/);
  assert.match(r[7], /^no: .*needs Python 3\.11 or newer, and this computer has \d/);
  assert.match(r[8], /^no: A Wisp server needs Node, or Python 3\.11/);
});

// A small Wisp server for these: says where it listens, and sends Wisp's first message.
const TINY = `import base64, hashlib, socket, sys
port = int(sys.argv[sys.argv.index('--port') + 1])
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', port)); s.listen(8)
print('wisp server listening on 127.0.0.1:%d' % port, flush=True)
while True:
    c, _ = s.accept(); d = b''
    try:
        while b'\\r\\n\\r\\n' not in d:
            d += c.recv(4096)
        key = [l.split(b':', 1)[1].strip() for l in d.split(b'\\r\\n') if l.lower().startswith(b'sec-websocket-key')][0]
        c.sendall(b'HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + base64.b64encode(hashlib.sha1(key + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest()) + b'\\r\\n\\r\\n' + bytes([0x82, 9, 3, 0, 0, 0, 0, 128, 0, 0, 0]))
        c.recv(100)
    except Exception:
        pass
    c.close()
`;
const freePort = () => new Promise((done) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); }); });
// The agent without a Worker: what it does with a terminal in which that server is started.
const LIFE = (dir, port, body) => `
import signal, threading, time, tempfile
home = ${JSON.stringify(dir)}; os.environ.update(HOME=home, SHELL='/bin/bash'); os.environ.pop('PROMPT_COMMAND', None)
A.log = lambda *a: None
A.WISP_AGAIN_S = (0, 0, 0)
A.wisp_start = lambda kind='', port=0: 'python3 ' + home + '/usual.py --port %d' % port
P = ${port}
def agent():
    a = A.Agent({'server': 'http://127.0.0.1:9', 'id': 'x', 'key': 'y'})
    a.keep_file = home + '/keep.json'; a.met = True
    a.keep_load(A.load_config(a.keep_file).get('wisp'))
    threading.Thread(target=a.wisp_watch, daemon=True).start()
    return a
def shell(a, cmd):
    s = A.Session(a, 'mine', 'me', 80, 24, cmd); a.sessions['mine'] = s; return s
def until(f, s=15):
    end = time.time() + s
    while time.time() < end:
        r = f()
        if r: return r
        time.sleep(0.05)
    return False
up = lambda a: until(lambda: P in a.wisps and P in a.keeps and a.keeps[P]['cmd'] and A.listeners(P))
kept = lambda: [k['port'] for k in A.load_config(home + '/keep.json').get('wisp', [])]
out = {}
${body}
print(json.dumps(out)); sys.stdout.flush()
for x in list(a.sessions.values()): x.kill()
os._exit(0)
`;
async function life(body, usual = true) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'saints-wisp-'));
  try {
    await fs.writeFile(path.join(dir, 'tiny wisp.py'), TINY); if (usual) await fs.writeFile(path.join(dir, 'usual.py'), TINY);
    await fs.writeFile(path.join(dir, '.bash_profile'), "PS1='$ '\n");
    return await py(LIFE(dir, await freePort(), body));
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
const linux = { skip: process.platform !== 'linux' && 'needs /proc' };

test('on a Mac: a port that only closed connections still hold is free, one a server listens on isn’t', linux, async () => {
  const r = await py(`
import socket
def server(at):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((at, 0)); s.listen(); return s, s.getsockname()[1]   # (as Node and Python’s servers do)
sys.platform = 'darwin'; out = []
for at in ('127.0.0.1', '0.0.0.0'):
    s, p = server(at); c = socket.create_connection(('127.0.0.1', p)); k = s.accept()[0]
    up = A.port_free('127.0.0.1', p); k.close(); c.recv(1); c.close(); s.close()   # (the server closes first: its side keeps the port)
    try:
        with socket.socket() as b: b.bind(('127.0.0.1', p)); held = False
    except OSError: held = True
    out.append([up, held, A.port_free('127.0.0.1', p)])
print(json.dumps(out))`);
  assert.deepEqual(r, [[false, true, true], [false, true, true]]);
});

describe('Wisp servers run until they’re shut down', { concurrency: true }, () => {
it('a server that ends by itself is started again as it was, without its terminal; closing the terminal leaves it', linux, async () => {
  const r = await life(`
a = agent(); s = shell(a, "python3 '" + home + "/tiny wisp.py' --port %d --name 'a b'" % P)
first = up(a); out['up'] = bool(first); out['file'] = kept()
out['how'] = [a.keeps[P]['cmd'].split(' ', 1)[1].replace(home, '~'), a.keeps[P]['plain'], a.keeps[P]['cwd'] == home]
a.handle({'t': 'close', 'c': 'me', 'sid': 'mine'}); time.sleep(0.5)
out['closed'] = [s.alive, s.client, A.listeners(P) == first]
s.detached_at = time.time() - 3600; out['reaped'] = not a.wisp_in(s)
os.kill(first[0], signal.SIGKILL)
again = until(lambda: A.listeners(P) not in ([], first) and P in a.wisps and A.listeners(P)); out['again'] = bool(again)
sid = a.wisps[P]['sid']; out['other'] = sid != 'mine' and a.sessions[sid].again == 1 and 'Started again by the agent' in ''.join(a.sessions[sid].ring)
out['args'] = A.program_of(again[0])[0][-1]
s.kill(); until(lambda: not s.alive); time.sleep(4); out['terminal gone'] = A.listeners(P) == again
out['stop'] = a.wisp_stop(); time.sleep(4)
out['after'] = [A.listeners(P), a.wisps, a.keeps, kept()]
out['stop'] = out['stop'] == {'stopped': [P], 'left': []}; out['file'] = out['file'] == [P]
`);
  assert.deepEqual(r, { up: true, file: true, how: ["'~/tiny wisp.py' --port " + r.how[0].match(/--port (\d+)/)[1] + " --name 'a b'", false, true], closed: [true, null, true], reaped: false, again: true, other: true, args: 'a b', 'terminal gone': true, stop: true, after: [[], {}, {}, []] });
});

it('Ctrl+C in its terminal ends it for good, also in the terminal it was started again in', linux, async () => {
  const r = await life(`
a = agent(); s = shell(a, 'python3 %s/usual.py --port %d' % (home, P)); first = up(a)
os.kill(first[0], signal.SIGKILL)
until(lambda: A.listeners(P) not in ([], first) and P in a.wisps and a.wisps[P]['sid'] != 'mine')
t = a.sessions[a.wisps[P]['sid']]; t.attach('me'); t.write('\\x03')
out['ended'] = bool(until(lambda: P not in a.wisps)); time.sleep(4); out['stays ended'] = [A.listeners(P), kept()]
s.write('python3 %s/usual.py --port %d\\r' % (home, P)); out['mine again'] = bool(up(a)); s.write('\\x03')
out['ended too'] = bool(until(lambda: P not in a.wisps)); time.sleep(4); out['and stays'] = [A.listeners(P), kept(), s.alive]
`);
  assert.deepEqual(r, { ended: true, 'stays ended': [[], []], 'mine again': true, 'ended too': true, 'and stays': [[], [], true] });
});

it('the agent started again (the computer restarted, a newer agent) starts it again; one shut down before stays down', linux, async () => {
  const r = await life(`
a = agent(); s = shell(a, 'python3 %s/usual.py --port %d' % (home, P)); first = up(a)
a.stop = True; s.kill(); until(lambda: not A.listeners(P)); time.sleep(3.2)
a = agent(); again = up(a); out['again'] = bool(again) and again != first; out['stop'] = a.wisp_stop()['left']; a.stop = True; time.sleep(3.2)
a = agent(); time.sleep(4); out['down'] = A.listeners(P)
`);
  assert.deepEqual(r, { again: true, stop: [], down: [] });
});

it('one that can’t start as it was gets the usual command; one started elsewhere or in the background is shut down too', linux, async () => {
  const r = await life(`
a = agent(); a.keeps[P] = {'port': P, 'kind': 'node', 'cmd': home + '/not-there --port %d' % P, 'cwd': home + '/gone', 'plain': True, 'sid': ''}
got = until(lambda: P in a.wisps and A.listeners(P)); out['usual'] = bool(got) and A.program_of(got[0])[0][1].endswith('/usual.py'); a.wisp_stop()
import subprocess
o = subprocess.Popen(['python3', home + '/usual.py', '--port', str(P)], stdout=subprocess.DEVNULL); until(lambda: not A.port_free('127.0.0.1', P))
out['elsewhere'] = [len(a.wisp_state({'port': P})['list']), a.keeps]; out['shut'] = a.wisp_stop()['left']; out['ended'] = o.wait(5) is not None
s = shell(a, 'python3 %s/usual.py --port %d &' % (home, P)); up(a); a.wisp_stop(); out['background'] = [A.listeners(P), s.alive]
`);
  assert.deepEqual(r, { usual: true, elsewhere: [1, {}], shut: [], ended: true, background: [[], true] });
});
});

test('started again with a shell that asks something at its start: the next try goes without', linux, async () => {
  const r = await life(`
open(home + '/.bash_profile', 'a').write('case $- in *i*) read -p "Update now? [Y/n] " x ;; esac\\n')
A.WISP_STARTS_S = 11
a = agent(); a.keeps[P] = {'port': P, 'kind': 'node', 'cmd': 'python3 %s/usual.py --port %d' % (home, P), 'cwd': home, 'plain': False, 'sid': ''}
time.sleep(5); s = list(a.sessions.values())[0]; out['asks'] = 'Update now?' in ''.join(s.ring) and not A.listeners(P)
out['up'] = bool(until(lambda: P in a.wisps, 25)); out['try'] = a.keeps[P]['tries']; a.wisp_stop()
`);
  assert.deepEqual(r, { asks: true, up: true, try: 2 });
});

test('what a server was started with: Node’s, Python’s, macOS’s answer', async () => {
  const r = await py(`
raw = A.struct.pack('i', 4) + b'/usr/local/bin/node' + b'\\0' * 5 + b'node\\0/Users/me/a b/wisp-js\\0--port\\x005001\\x00HOME=/Users/me\\0'
kinds = [A.wisp_kind(x.split()) for x in ('node /x/wisp-js-server --port 5001', 'node /x/wisp-js-server --port=5001 -H 127.0.0.1', 'node /x/wisp-js-server --port 5001 -c file.json', '/v/bin/python -m wisp.server --port 6001', 'python3 -m wisp.server --port 6001 --allow-loopback --threads 1', 'npx')]
print(json.dumps([A.mac_args(raw), kinds]))`);
  assert.deepEqual(r, [['node', '/Users/me/a b/wisp-js', '--port', '5001'], [['node', true], ['node', true], ['node', false], ['python', true], ['python', false], ['node', true]]]);
});

test('a Mac is kept awake while one runs', linux, async () => {
  const r = await py(`
import tempfile, time
d = tempfile.mkdtemp(); f = d + '/caffeinate'
open(f, 'w').write('#!/bin/sh\\necho "$@" > ' + d + '/args\\nexec sleep 60\\n'); os.chmod(f, 0o755)
os.environ['PATH'] = d + ':' + os.environ['PATH']; A.MAC = True; A.log = lambda *a: None
a = A.Agent({'server': 'http://x'}); a.stay_awake(); none = a.coffee
a.keeps[5001] = {'port': 5001}; a.stay_awake(); p = a.coffee; a.stay_awake(); same = a.coffee is p; time.sleep(0.3)
p.kill(); p.wait(); a.stay_awake(); back = a.coffee is not p and a.coffee.poll() is None
a.keeps.clear(); q = a.coffee; a.stay_awake()
print(json.dumps([none, open(d + '/args').read().split()[:3], same, back, a.coffee, q.poll() is not None]))`);
  assert.deepEqual(r, [null, ['-i', '-s', '-w'], true, true, null, true]);
});

test('the agent the Worker asks for can do this, and the newest one keeps servers running', async () => {
  const v = await py('print(json.dumps(A.VERSION))');
  assert.ok(atLeast(v, WISP_AGENT)); assert.ok(atLeast(v, '1.4.0'));
});
