// A viewer for tests/mac/real-screen.py: the console's own code for the link (web/screenwire.js),
// connected straight to the socket of Saints Screen, in place of the agent and the Worker.
//   node screen-view.mjs SOCKET SCREEN-KEY      (commands as JSON lines on stdin, what happens as JSON lines on stdout)
import net from 'node:net';
import fs from 'node:fs';
import readline from 'node:readline';
import { screenWire } from '../../web/screenwire.js';

const [, , path, typed] = process.argv, W = screenWire(), say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const key = await W.keyOf(typed), s = net.connect(path), frame = (ch, d) => { const h = Buffer.alloc(5); h.writeUInt32BE(d.length + 1); h[4] = ch; s.write(Buffer.concat([h, d])); };
let room = 64, n = null, save = null, buf = Buffer.alloc(0), sent = 0;
const fresh = () => ({ frames: 0, bytes: 0, keys: 0, pictures: 0, parts: 0, sounds: 0, opus: 0, at: performance.now(), gaps: [], last: 0, size: null, codec: '' });
n = fresh();
const count = (o, kind) => { const t = performance.now(); if (n.last) n.gaps.push(t - n.last); n.last = t; n[kind]++; n.bytes += o.data.length; n.size = [o.w, o.h]; };
const link = W.link(key, (d) => frame(0, Buffer.from(d)), {
  open: () => say({ open: true }), bad: (why) => say({ bad: why }), said: (m) => { if (m.png) m.png = m.png.length; say({ said: m }); },
  video: (o) => {
    count(o, 'frames'); if (o.key) { n.keys++; n.codec = W.codec(o.data); n.sps = Buffer.from(o.data.subarray(0, 64)).toString('hex'); }
    if (save && !save.jpeg && (o.key || save.on)) { save.on = true; fs.appendFileSync(save.path, o.data); save.left--; if (save.left <= 0) { say({ saved: save.path }); save = null; } }
  },
  picture: (o) => { count(o, 'pictures'); if (!o.whole) n.parts++; if (save && save.jpeg && o.whole) { fs.writeFileSync(save.path, o.data); say({ saved: save.path }); save = null; } },
  sound: (o) => { n.sounds += o.packets.length; if (o.opus) n.opus += o.packets.length; }
});
s.on('connect', () => { s.write('{"do":"view"}\n'); frame(1, Buffer.from(JSON.stringify({ upto: room }))); link.hello(); });
s.on('data', (d) => {
  buf = buf.length ? Buffer.concat([buf, d]) : d;
  while (buf.length >= 5) {
    const len = buf.readUInt32BE(0); if (buf.length < 4 + len) break;
    const ch = buf[4], body = new Uint8Array(buf.subarray(5, 4 + len)); buf = buf.subarray(4 + len);
    if (ch === 1) say({ no: JSON.parse(Buffer.from(body).toString()) }); else link.take(body);
  }
});
setInterval(() => { const g = link.got(); if (g !== sent) { sent = g; frame(1, Buffer.from(JSON.stringify({ upto: g + room }))); } }, 4);
s.on('close', () => { say({ closed: true }); process.exit(0); }); s.on('error', (e) => say({ error: String(e) }));
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  const c = JSON.parse(l);
  if (c.tell) link.tell(c.tell);
  if (c.rate) frame(1, Buffer.from(JSON.stringify({ rate: c.rate })));
  if (c.room) room = c.room;
  if (c.reset) n = fresh();
  if (c.save) { fs.rmSync(c.save, { force: true }); save = { path: c.save, left: c.frames || 30, jpeg: /jpe?g$/.test(c.save) }; link.tell({ do: 'key' }); }
  if (c.stats) { const ms = performance.now() - n.at, g = n.gaps.sort((a, b) => a - b); say({ stats: { ...n, gaps: undefined, last: undefined, at: undefined, s: Math.round(ms) / 1000, fps: Math.round((n.frames + n.pictures) / ms * 1e4) / 10, mbps: Math.round(n.bytes * 8 / ms / 10) / 100, gap50: g[g.length >> 1], gap95: g[Math.floor(g.length * 0.95)] } }); }
  if (c.odd) frame(0, Buffer.from(c.odd, 'hex'));
  if (c.bye) s.end();
});
