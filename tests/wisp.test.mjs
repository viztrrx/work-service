// A Wisp server of the person's own, as a wss:// address: the address and the
// relay (web/wisp.js), and how the agent finds a server and starts one.
// The whole way, with real servers and the Proxy: tests/browser/own-computer.mjs wisp.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wispPath, wispAddress, wispSecret, wispProtocol, cleanWisps, WispLink, WISP_AGENT, WISP_EARLY_MAX } from '../web/wisp.js';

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

test('the agent that does this is the one the Worker asks for', async () => {
  assert.equal((await py('print(json.dumps(A.VERSION))')), WISP_AGENT);
});
