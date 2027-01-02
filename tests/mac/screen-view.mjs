// A viewer for tests/mac/real-screen.py: the console's own code for the link (web/screenwire.js),
// connected straight to the socket of Saints Screen, in place of the agent and the Worker.
//   node screen-view.mjs SOCKET SCREEN-KEY      (commands as JSON lines on stdin, what happens as JSON lines on stdout)
import net from 'node:net';
import fs from 'node:fs';
import zlib from 'node:zlib';
import readline from 'node:readline';
import { screenWire } from '../../web/screenwire.js';

const [, , path, typed] = process.argv, W = screenWire(), say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const key = await W.keyOf(typed), s = net.connect(path), frame = (ch, d) => { const h = Buffer.alloc(5); h.writeUInt32BE(d.length + 1); h[4] = ch; s.write(Buffer.concat([h, d])); };
let room = 64, n = null, save = null, buf = Buffer.alloc(0), sent = 0;
// A PNG with 8 bits a colour, as {w, h, rgb}; and back.
function png(d) {
  let at = 8, w = 0, h = 0, n = 0; const z = [];
  while (at < d.length) { const len = d.readUInt32BE(at), t = d.toString('latin1', at + 4, at + 8), b = d.subarray(at + 8, at + 8 + len); if (t === 'IHDR') { w = b.readUInt32BE(0); h = b.readUInt32BE(4); n = { 2: 3, 6: 4 }[b[9]]; if (b[8] !== 8 || !n || b[12]) throw new Error('png ' + [...b]); } if (t === 'IDAT') z.push(b); at += 12 + len; }
  const r = zlib.inflateSync(Buffer.concat(z)), row = w * n, rgb = Buffer.alloc(w * h * 3); let up = Buffer.alloc(row);
  for (let y = 0; y < h; y++) {
    const f = r[y * (row + 1)], l = r.subarray(y * (row + 1) + 1, (y + 1) * (row + 1));
    if (f) for (let x = 0; x < row; x++) { const a = x < n ? 0 : l[x - n], b = up[x], c = x < n ? 0 : up[x - n]; let p = f === 1 ? a : f === 2 ? b : (a + b) >> 1; if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; } l[x] += p; }
    for (let x = 0; x < w; x++) l.copy(rgb, (y * w + x) * 3, x * n, x * n + 3); up = l;
  }
  return { w, h, rgb };
}
function asPng({ w, h, rgb }) {
  const part = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)) >>> 0, 8 + d.length); return b; }, size = Buffer.alloc(13), rows = [];
  size.writeUInt32BE(w); size.writeUInt32BE(h, 4); size.set([8, 2], 8); for (let y = 0; y < h; y++) rows.push(Buffer.from([0]), rgb.subarray(y * w * 3, (y + 1) * w * 3));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), part('IHDR', size), part('IDAT', zlib.deflateSync(Buffer.concat(rows))), part('IEND', Buffer.alloc(0))]);
}
let watch = null;   // a place (0 to 1): of each video picture, was it for there, and for nothing further away
// What the viewer has of the picture: the pieces themselves, and of every pixel how it came (0 not yet, 1 video, 2 as it is, 3 JPEG).
let paper = null;
function lay(o, how, rects) {
  if (!paper || paper.w !== o.w || paper.h !== o.h) paper = { w: o.w, h: o.h, rgb: Buffer.alloc(o.w * o.h * 3), how: Buffer.alloc(o.w * o.h) };
  for (const [x, y, w, h] of rects) for (let r = y; r < y + h; r++) paper.how.fill(how, r * o.w + x, r * o.w + x + w);
}
const fresh = () => ({ frames: 0, bytes: 0, keys: 0, pictures: 0, parts: 0, some: 0, there: 0, alone: 0, places: [], sounds: 0, opus: 0, at: performance.now(), gaps: [], last: 0, size: null, codec: '' });
n = fresh();
const count = (o, kind) => { const t = performance.now(); if (n.last) n.gaps.push(t - n.last); n.last = t; n[kind]++; n.bytes += o.data.length; n.size = [o.w, o.h]; };
const link = W.link(key, (d) => frame(0, Buffer.from(d)), {
  open: () => say({ open: true }), bad: (why) => say({ bad: why }), said: (m) => { if (m.png) m.png = m.png.length; say({ said: m }); },
  video: (o) => {
    count(o, 'frames'); lay(o, 1, o.rects || [[0, 0, o.w, o.h]]); if (o.rects) n.some += 1;
    if (watch) { const r = o.rects || [[0, 0, o.w, o.h]]; if (r.some(([x, y, w, h]) => watch[0] * o.w >= x && watch[0] * o.w < x + w && watch[1] * o.h >= y && watch[1] * o.h < y + h)) n.there++; if (r.every(([x, y, w, h]) => x >= watch[0] * o.w - 130 && x + w <= watch[0] * o.w + 260 && y + h <= watch[1] * o.h + 130)) n.alone++; n.places.push(r.length > 6 ? r.length + ' places' : r.map((x) => x.join(' ')).join(' + ')); }
    if (o.key) { n.keys++; n.codec = W.codec(o.data); n.sps = Buffer.from(o.data.subarray(0, 64)).toString('hex'); }
    if (save && !save.jpeg && (o.key || save.on)) { save.on = true; fs.appendFileSync(save.path, o.data); save.left--; if (save.left <= 0) { say({ saved: save.path }); save = null; } }
  },
  picture: (o) => {
    count(o, 'pictures'); const exact = o.data[0] === 0x89; lay(o, exact ? 2 : 3, [[o.x, o.y, o.rw, o.rh]]);
    if (exact) { const i = png(Buffer.from(o.data)); for (let y = 0; y < i.h; y++) i.rgb.copy(paper.rgb, ((o.y + y) * o.w + o.x) * 3, y * i.w * 3, (y + 1) * i.w * 3); }
    if (!o.whole) n.parts++; if (save && save.jpeg && o.whole) { fs.writeFileSync(save.path, o.data); say({ saved: save.path }); save = null; } },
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
  if ('watch' in c) watch = c.watch;
  if (c.reset) n = fresh();
  if (c.save) { fs.rmSync(c.save, { force: true }); save = { path: c.save, left: c.frames || 30, jpeg: /jpe?g$/.test(c.save) }; link.tell({ do: 'key' }); }
  if (c.stats) { const ms = performance.now() - n.at, g = n.gaps.sort((a, b) => a - b); say({ stats: { ...n, gaps: undefined, last: undefined, at: undefined, s: Math.round(ms) / 1000, fps: Math.round((n.frames + n.pictures) / ms * 1e4) / 10, mbps: Math.round(n.bytes * 8 / ms / 10) / 100, gap50: g[g.length >> 1], gap95: g[Math.floor(g.length * 0.95)] } }); }
  if (c.stop && save) { say({ saved: save.path }); save = null; }
  if (c.paper && !paper) say({ paper: {} });
  else if (c.paper) {   // how each pixel came, in per cent; the picture as a file; and how far it is from another one, the truth
    const all = paper.how.length, o = { size: [paper.w, paper.h], how: [0, 1, 2, 3].map((k) => Math.round(paper.how.reduce((s, v) => s + (v === k), 0) / all * 1e4) / 100) };
    if (typeof c.paper === 'string') fs.writeFileSync(c.paper, asPng(paper));
    if (c.truth) { const t = png(fs.readFileSync(c.truth)); o.truth = [t.w, t.h]; if (t.w === paper.w && t.h === paper.h) { let off = 0, far = 0, most = 0; const where = [1e9, 1e9, 0, 0]; for (let i = 0; i < all; i++) { if (paper.how[i] === 3) continue; const d = Math.max(...[0, 1, 2].map((k) => Math.abs(t.rgb[3 * i + k] - paper.rgb[3 * i + k]))); off += d; most = Math.max(most, d); if (d > 12) { far++; const x = i % t.w, y = (i / t.w) | 0; where[0] = Math.min(where[0], x); where[1] = Math.min(where[1], y); where[2] = Math.max(where[2], x); where[3] = Math.max(where[3], y); } } Object.assign(o, { mean: Math.round(off / all * 1000) / 1000, most, far: Math.round(far / all * 1e5) / 1000, where }); } }
    say({ paper: o });
  }
  if (c.odd) frame(0, Buffer.from(c.odd, 'hex'));
  if (c.bye) s.end();
});
