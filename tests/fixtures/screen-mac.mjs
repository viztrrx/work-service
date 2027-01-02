#!/usr/bin/env node
// Stands in for the program agent/screen/saints-screen.m on a made-up Mac (tests/fixtures/as-mac.py): the same link, sealed the
// same way (written apart from web/screenwire.js, with Node's own crypto), moving pictures from ffmpeg, and a file of what was pressed.
//   SAINTS_FAKE_SCREEN=folder   state.json there: {screen, control, locked, password, hz}; heard.jsonl: what the viewer asked for
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const mac = (key, ...p) => { const h = crypto.createHmac('sha256', key); p.forEach((x) => h.update(x)); return h.digest(); };
const iv = (n) => { const b = Buffer.alloc(16); b.writeBigUInt64BE(BigInt(n)); return b; };

// The Mac's end of the link. send(bytes), said(json); greet by the viewer's first message.
export function macEnd(key, send, on) {
  let k = null, out = 0, got = 0;
  const seal = (plain) => {
    const c = crypto.createCipheriv('aes-256-ctr', k.outEnc, iv(++out)), n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(out));
    const body = Buffer.concat([n, c.update(plain), c.final()]);
    send(Buffer.concat([Buffer.from([2]), body, mac(k.outMac, body).subarray(0, 16)]));
    return out;
  };
  return {
    take(d) {
      d = Buffer.from(d);
      if (!k) {
        const theirs = d.subarray(2, 67);
        if (d.length !== 99 || d[0] !== 1 || d[1] !== 1 || !crypto.timingSafeEqual(d.subarray(67), mac(key, 'saints-screen viewer 1', theirs))) { send(Buffer.from([1, 0])); on.end('key'); return; }
        const e = crypto.createECDH('prime256v1'); const ours = e.generateKeys(), shared = e.computeSecret(theirs);
        const prk = mac(mac(key, 'saints-screen mix 1', theirs, ours), shared); let t = Buffer.alloc(0); const all = [];
        for (let i = 1; i <= 4; i++) { t = mac(prk, t, 'saints-screen keys 1', theirs, ours, Buffer.from([i])); all.push(t); }
        k = { outEnc: all[0], outMac: all[1], inEnc: all[2], inMac: all[3] };
        send(Buffer.concat([Buffer.from([1, 1]), ours, mac(key, 'saints-screen mac 1', theirs, ours)]));
        return;
      }
      const body = d.subarray(1, d.length - 16);
      if (d[0] !== 2 || d.length < 25 || !crypto.timingSafeEqual(d.subarray(d.length - 16), mac(k.inMac, body).subarray(0, 16)) || body.readBigUInt64BE(0) !== BigInt(got + 1)) { on.end('changed'); return; }
      const c = crypto.createDecipheriv('aes-256-ctr', k.inEnc, iv(++got)), p = Buffer.concat([c.update(body.subarray(8)), c.final()]);
      if (p[0] === 74) on.said(JSON.parse(p.subarray(1).toString()));
    },
    tell: (o) => seal(Buffer.concat([Buffer.from('J'), Buffer.from(JSON.stringify(o))])),
    // A picture, in parts of `part` bytes at most.
    show(kind, data, { key, at, w, h, rect, rects }, part = 512 * 1024) {
      for (let i = 0; i < data.length; i += part) {
        const head = Buffer.alloc(kind === 'V' ? 10 : 18); head.write(kind); head[1] = (key ? 1 : 0) | (i + part < data.length ? 2 : 0) | (i ? 4 : 0);
        head.writeUInt32BE(at, 2); head.writeUInt16BE(w, 6); head.writeUInt16BE(h, 8); if (rect) rect.forEach((v, j) => head.writeUInt16BE(v, 10 + 2 * j));
        const where = kind === 'V' && rects && !i ? Buffer.alloc(1 + 8 * rects.length) : null; if (where) { head[1] |= 8; where[0] = rects.length; rects.flat().forEach((v, j) => where.writeUInt16BE(v, 1 + 2 * j)); }
        seal(Buffer.concat([head, ...(where ? [where] : []), data.subarray(i, i + part)]));
      }
    },
    sound: (packets, opus) => seal(Buffer.concat([Buffer.from('A'), Buffer.from([opus ? 1 : 2]), ...packets.flatMap((p) => { const n = Buffer.alloc(2); n.writeUInt16BE(p.length); return [n, p]; })])),
    sent: () => out, open: () => !!k
  };
}
export const keyBin = (text) => crypto.pbkdf2Sync(text.replace(/-/g, ''), 'saints-screen key 1', 210000, 32, 'sha256');

// A PNG of one colour.
export function plain(w, h, rgb) {
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, 8 + d.length)) >>> 0, 8 + d.length); return b; }, size = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 2, 0, 0, 0]);
  size.writeUInt32BE(w); size.writeUInt32BE(h, 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', size), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from(rgb)))]))))), chunk('IEND', Buffer.alloc(0))]);
}

// Moving pictures, made once: [{key, data}] of H.264 as the Mac's encoder gives it, or JPEGs.
export function clip(folder, name, w, h, fps, n, jpeg, picture) {   // (picture: a still one from a file instead)
  const f = path.join(folder, `${name}-${w}x${h}.${jpeg ? 'mjpeg' : 'h264'}`);
  const src = name === 'locked' ? `color=c=0x202840:size=${w}x${h}:rate=${fps},drawbox=x=iw/2-120:y=ih*0.72:w=240:h=36:color=0x8090b0:t=fill,drawbox=x='iw/2-118+mod(t*60,110)*2':y=ih*0.72+4:w=3:h=28:color=white:t=fill` : `testsrc2=size=${w}x${h}:rate=${fps}`;
  if (!fs.existsSync(f)) execFileSync('ffmpeg', ['-v', 'error', '-y', ...(picture ? ['-loop', '1', '-framerate', String(fps), '-i', picture, '-vf', `scale=${w}:${h},format=yuv420p`] : ['-f', 'lavfi', '-i', src]), '-frames:v', String(n), ...(jpeg ? ['-c:v', 'mjpeg', '-q:v', '6', '-f', 'mjpeg'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', '100000', '-crf', '24', '-x264-params', 'sliced-threads=0:slices=1', '-bsf:v', 'h264_metadata=aud=insert', '-f', 'h264']), f]);
  const d = fs.readFileSync(f), out = [], mark = jpeg ? Buffer.from([0xff, 0xd8, 0xff]) : Buffer.from([0, 0, 0, 1, 9]);
  for (let i = d.indexOf(mark), j; i >= 0; i = j) { j = d.indexOf(mark, i + 4); out.push({ key: out.length === 0, data: d.subarray(jpeg ? i : i + 6, j < 0 ? d.length : j) }); }
  return out;
}

function view(keyFile, folder) {
  const file = (n) => path.join(folder, n), state = () => JSON.parse(fs.readFileSync(file('state.json'), 'utf8')), put = (s) => fs.writeFileSync(file('state.json'), JSON.stringify(s));
  const write = (ch, d) => { const h = Buffer.alloc(5); h.writeUInt32BE(d.length + 1); h[4] = ch; process.stdout.write(Buffer.concat([h, d])); };
  let want = { w: 1280, h: 720, fps: 60, codec: 'h264' }, upTo = 4, open = false, clipNow = null, i = 0, at = 0, next = 0, locked = state().locked, unlocked = process.argv.includes('relock'), hidden = false, clip_ = '', t0 = performance.now(), sound = 0, rate = 6e6;
  const end = (code) => { setTimeout(() => process.exit(code), 60); };
  const bye = (code) => end(unlocked && !state().locked ? code : 0);
  const heard = (o) => fs.appendFileSync(file('heard.jsonl'), JSON.stringify(o) + '\n');
  const secret = fs.readFileSync(keyFile); let piece = 0;
  const M = macEnd(secret, (d) => write(0, d), { end: () => end(0), said: (m) => {
    if (m.do !== 'ping') heard(m);
    if (m.do === 'share') { M.tell({ t: 'share', k: secret.toString('base64') }); return; }
    if (m.do === 'ping') { M.tell({ t: 'pong', n: m.n, fps: want.fps, rate, enc: 1 }); return; }
    if (m.do === 'bye') { bye(11); return; }
    if (m.hidden != null) { hidden = !!m.hidden; return; }
    if (m.do === 'open' || m.do === 'want') { Object.assign(want, m); open = true; start(); return; }
    if (!open) return;
    if (m.do === 'key') { i = 0; return; }
    if (m.do === 'paste') { fs.writeFileSync(file('clipboard'), m.s); return; }
    if (m.do === 'clip') { const s = fs.existsSync(file('clipboard')) ? fs.readFileSync(file('clipboard'), 'utf8') : ''; if (m.now || s !== clip_) { clip_ = s; setTimeout(() => M.tell({ t: 'clip', s }), 100); } return; }
    if (m.do === 'lock') { put({ ...state(), locked: true }); return; }
    if (m.do === 'unlock') { const s = state(); setTimeout(() => { if (s.locked && m.s === s.password) { put({ ...state(), locked: false }); unlocked = true; } M.tell({ t: 'unlock', ok: !state().locked }); }, 300); }
  } });
  function start() {
    const s = state(), own = s.pictures && s.pictures[s.locked ? 'locked' : 'desk'], w = own ? 1024 : Math.min(want.w, 1280) >= 1000 ? 1280 : 640, h = own ? 768 : w * 9 / 16;
    locked = s.locked; clipNow = clip(folder, locked ? 'locked' : 'desk', w, h, 60, own ? 60 : 240, want.codec !== 'h264', own).map((f) => ({ ...f, w, h })); i = 0;
    M.tell({ t: 'ready', displays: s.displays || [{ id: 1, name: 'Built-in Display', w: 1440, h: 810, main: true }, { id: 2, name: 'Studio', w: 2560, h: 1440, main: false }], display: want.display || 1, w, h, pw: 2880, ph: 1620, points: [1440, 810], hz: s.hz || 120, locked, control: s.control, codec: want.codec === 'h264' ? 'h264' : 'jpeg' });
    M.tell({ t: 'at', x: 0.5, y: 0.5, on: true });
    M.tell({ t: 'shape', id: 'arrow', png: 'iVBORw0KGgoAAAANSUhEUgAAAAwAAAASCAYAAABvqT8MAAAAWklEQVR42rXQwQ0AIAgEwevJMqnWGjQmGkUO+Og95jcIRASj5BtKyEIBBaENjC5gyAUaucAiCm5EgUZPgHanA7N9Hpi/ab3UXqydCpizHFg4QII00CAMgglnO+9yZ2K0Vg7dAAAAAElFTkSuQmCC', w: 12, h: 18, x: 0, y: 0 });
  }
  setInterval(() => {
    if (!open) return;
    const now = performance.now();
    if (state().locked !== locked) { locked = state().locked; if (!locked) unlocked = true; M.tell({ t: 'locked', on: locked }); start(); }
    if (now < next || M.sent() >= upTo || !state().screen || state().still || hidden) return;
    next = Math.max(now - 4, next + 1000 / Math.min(want.fps, state().hz || 120));
    const f = clipNow[i % clipNow.length]; i++; at = Math.round(now - t0);
    // state.mix: the left half is video; on the right a piece as it is, another colour each time, right after a video picture
    const mix = state().mix && want.exact && want.codec === 'h264' && !f.key ? [[0, 0, f.w / 2, f.h - 64], [0, f.h - 64, f.w / 2, 64]] : null;
    M.show(want.codec === 'h264' ? 'V' : 'P', f.data, { key: f.key || want.codec !== 'h264', at, w: f.w, h: f.h, rect: want.codec === 'h264' ? null : [0, 0, f.w, f.h], rects: mix });
    if (mix && i % 10 === 0) { piece = (piece + 1) % 4; M.show('P', plain(256, 64, [200, 30 + piece, 90]), { at, w: f.w, h: f.h, rect: [f.w - 256, 64 * piece, 256, 64] }); }
    if (want.sound && now - sound > 40) { sound = now; const p = Buffer.alloc(960); for (let n = 0; n < 480; n++) p.writeInt16LE(Math.round(6000 * Math.sin(n / 480 * 2 * Math.PI * 8)), 2 * n); M.sound([p, p], false); }
  }, 2);
  process.on('SIGTERM', () => { if (M.open()) M.tell({ t: 'end', why: 'elsewhere' }); bye(10); });
  let buf = Buffer.alloc(0);
  process.stdin.on('data', (d) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    while (buf.length >= 5) {
      const n = buf.readUInt32BE(0); if (buf.length < 4 + n) break;
      const ch = buf[4], b = Buffer.from(buf.subarray(5, 4 + n)); buf = buf.subarray(4 + n);
      if (ch === 0) M.take(b); else { const m = JSON.parse(b.toString()); if (m.upto != null) upTo = m.upto; if (m.rate) { rate = m.rate; fs.writeFileSync(file('rate'), String(rate)); } }
    }
  });
  const gone = () => bye(10); process.stdin.on('end', gone); process.stdin.on('error', gone); process.stdout.on('error', gone);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.env.SAINTS_FAKE_SCREEN, [, , what, a] = process.argv, f = path.join(folder, 'state.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (what === '--view') view(a, folder);
  else if (what === '--lock') fs.writeFileSync(f, JSON.stringify({ ...s, locked: true }));
  else console.log(JSON.stringify({ screen: !!s.screen, control: !!s.control, locked: !!s.locked }));
}
