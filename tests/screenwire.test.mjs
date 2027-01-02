// The link between the viewer and a Mac's screen (web/screenwire.js), against a Mac's end written apart from it
// (tests/fixtures/screen-mac.mjs). The real Mac program is tried in tests/mac/real-screen.py.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { screenWire } from '../web/screenwire.js';
import { macEnd, keyBin, clip } from './fixtures/screen-mac.mjs';

const W = screenWire(), KEY = 'ABCD-EFGH-JKLM-NPQR-STUV', until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); return f(); };
async function pair({ typed = KEY, real = KEY, between = (d) => [d], back = (d) => [d] } = {}) {
  const got = { said: [], video: [], pictures: [], sounds: [], bad: [], open: 0, mac: [], ends: [], wire: [] };
  const on = { open: () => got.open++, bad: (w) => got.bad.push(w), said: (m) => got.said.push(m), video: (v) => got.video.push(v), picture: (p) => got.pictures.push(p), sound: (s) => got.sounds.push(s) };
  const mac = macEnd(keyBin(real), (d) => { got.wire.push(Buffer.from(d)); between(new Uint8Array(d)).forEach((x) => link.take(x)); }, { said: (m) => got.mac.push(m), end: (w) => got.ends.push(w) });
  const link = W.link(await W.keyOf(typed), (d) => { got.wire.push(Buffer.from(d)); back(d).forEach((x) => mac.take(x)); }, on);
  await link.hello(); await until(() => got.open || got.bad.length);
  return { got, mac, link };
}

test('the screen key: as it’s typed, and nothing that can’t be one', async () => {
  assert.equal(W.clean(' abcd-efgh jklm-npqr-stuv '), 'ABCDEFGHJKLMNPQRSTUV');
  for (const bad of ['', 'ABCD', KEY + 'A', 'ABCD-EFGH-IJKL-MNPQ-RSTU', 'ABCD-EFGH-JKLM-NPQR-STU0']) assert.equal(W.clean(bad), '', bad);
  assert.equal(await W.keyOf('nothing'), null);
  const k = await W.keyOf(KEY); assert.equal(k.extractable, false, 'this browser keeps a key nobody can read out');
});

test('both ways, in order, and nothing readable on the way', async () => {
  const { got, mac, link } = await pair();
  assert.deepEqual([got.open, got.bad], [1, []]);
  for (let i = 0; i < 50; i++) { mac.tell({ t: 'pong', n: i }); link.tell({ do: 'text', s: 'secret word ' + i }); }
  await until(() => got.said.length === 50 && got.mac.length === 50);
  assert.deepEqual(got.said.map((m) => m.n), [...Array(50).keys()]); assert.equal(got.mac[49].s, 'secret word 49'); assert.equal(link.got(), 50);
  const wire = Buffer.concat(got.wire).toString('latin1'); assert.ok(!/secret|pong|ABCD/.test(wire));
  const again = await pair(); again.mac.tell({ t: 'pong', n: 0 });
  assert.notDeepEqual(again.got.wire.at(-1), got.wire.find((d) => d[0] === 2), 'other keys for each visit');
});

test('pictures in parts, and sound', async () => {
  const { got, mac } = await pair(), big = Buffer.alloc(2500, 7); big[2499] = 9;
  mac.show('V', big, { key: true, at: 1234, w: 1920, h: 1080 }, 1000);
  mac.show('P', Buffer.from('jpeg'), { key: false, at: 1, w: 800, h: 600, rect: [10, 20, 30, 40] });
  mac.sound([Buffer.from('ab'), Buffer.from('c')], true);
  await until(() => got.sounds.length);
  const v = got.video[0]; assert.deepEqual([v.key, v.at, v.w, v.h, v.data.length, v.data[2499]], [true, 1234, 1920, 1080, 2500, 9]);
  assert.deepEqual({ ...got.pictures[0], data: 0 }, { whole: false, x: 10, y: 20, rw: 30, rh: 40, at: 1, w: 800, h: 600, data: 0 });
  assert.deepEqual([got.sounds[0].opus, got.sounds[0].packets.map((p) => Buffer.from(p).toString())], [true, ['ab', 'c']]);
});

test('video for some places only; the first part says which', async () => {
  const { got, mac } = await pair(), rects = [[0, 0, 640, 64], [1856, 1024, 64, 56]];
  mac.show('V', Buffer.alloc(2500, 3), { at: 5, w: 1920, h: 1080, rects }, 1000); mac.show('V', Buffer.from('all'), { at: 6, w: 1920, h: 1080 }); mac.show('V', Buffer.from('none'), { at: 7, w: 1920, h: 1080, rects: [] });
  await until(() => got.video.length === 3);
  assert.deepEqual(got.video.map((v) => [v.data.length, v.rects]), [[2500, rects], [3, null], [4, []]]);
});
test('the key for the owner’s other devices: locked with the PIN, for that account and that Mac only', async () => {
  const raw = new Uint8Array(keyBin(KEY)), box = await (await W.lockbox('246810', 'boss|m1')).lock(raw);
  assert.match(box, /^1\.[A-Za-z0-9+/]{24}\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]{64}$/);
  const k = await (await W.lockbox('246810', 'boss|m1', box)).open(); assert.equal(k.extractable, false); assert.equal(k.algorithm.name, 'HMAC');
  // It's the same key as the typed one: a link made with it is one that the Mac takes.
  const same = (x) => crypto.subtle.sign('HMAC', x, new Uint8Array([1, 2, 3])).then((d) => Buffer.from(d).toString('hex')); assert.equal(await same(k), await same(await W.keyOf(KEY)));
  const again = await (await W.lockbox('246810', 'boss|m1')).lock(raw); assert.notEqual(again.split('.')[1], box.split('.')[1], 'another salt each time'); assert.ok(!box.includes(Buffer.from(raw).toString('base64').slice(0, 20)));
  for (const [pin, about, b] of [['246811', 'boss|m1', box], ['246810', 'boss|m2', box], ['246810', 'ada|m1', box], ['246810', 'boss|m1', box.slice(0, -2) + (box.endsWith('AA') ? 'BB' : 'AA')], ['246810', 'boss|m1', 'nonsense'], ['246810', 'boss|m1', undefined]]) assert.equal(await (await W.lockbox(pin, about, b)).open(), null, pin + about);
});
test('another key: neither side says anything', async () => {
  const a = await pair({ typed: 'ZZZZ-EFGH-JKLM-NPQR-STUV' });
  assert.deepEqual([a.got.open, a.got.bad, a.got.ends, a.got.mac], [0, ['key'], ['key'], []]);
  // Someone in between who answers in the Mac's place, without the key
  const evil = macEnd(keyBin('ZZZZ-EFGH-JKLM-NPQR-STUV'), () => {}, { said() {}, end() {} }); assert.ok(evil);
  const b = await pair({ between: (d) => { if (d[0] === 1) { d = d.slice(); d[80] ^= 1; } return [d]; } });
  assert.deepEqual([b.got.open, b.got.bad], [0, ['mac']]);
});

for (const [name, change, back] of [
  ['a changed bit', (d, n) => { if (n !== 3) return [d]; d = d.slice(); d[12] ^= 1; return [d]; }],
  ['a message left out', (d, n) => (n === 3 ? [] : [d])],
  ['a message twice', (d, n) => (n === 3 ? [d, d] : [d])],
  ['two messages the other way round', (() => { let kept; return (d, n) => { if (n === 3) { kept = d; return []; } return n === 4 ? [d, kept] : [d]; }; })()],
  ['the viewer’s own message sent back', null, true]
]) test('the visit ends at ' + name, async () => {
  let n = 0, own = null;
  const p = await pair({ between: (d) => (change && d[0] === 2 ? change(d, ++n) : [d]), back: (d) => { if (d[0] === 2) own = d; return [d]; } });
  await p.link.tell({ do: 'ping' });
  for (let i = 0; i < 6; i++) p.mac.tell({ n: i });
  if (back) p.link.take(new Uint8Array(own));
  await until(() => p.got.bad.length);
  assert.deepEqual(p.got.bad, ['changed']); assert.ok(p.got.said.length <= 6 && p.got.said.every((m, i) => m.n === i), 'what was shown before it was right');
  const shown = p.got.said.length; p.mac.tell({ n: 99 }); await new Promise((r) => setTimeout(r, 30)); assert.equal(p.got.said.length, shown, 'nothing after it');
});

test('a stream that doesn’t say pictures come in order gets that said', { skip: spawnSync('ffmpeg', ['-version']).error ? 'no ffmpeg' : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-'));
  try {
    const first = clip(dir, 'desk', 640, 360, 60, 4)[0].data, was = new Uint8Array(first);
    assert.match(W.codec(was), /^avc1\.6400/);
    assert.equal(W.promptly(was), was, 'x264 says so already: nothing changes');
    // The same picture with that part cut out of its description
    const bare = path.join(dir, 'bare.h264'), made = path.join(dir, 'made.h264');
    const at = Buffer.from(was).indexOf(Buffer.from([0, 0, 0, 1, 0x67])), end = Buffer.from(was).indexOf(Buffer.from([0, 0, 0, 1]), at + 4);
    const levels = { baseline: 66, main: 77, high: 100 };
    for (const profile of Object.keys(levels)) {
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=636x358:rate=30', '-frames:v', '8', '-c:v', 'libx264', '-profile:v', profile, '-bf', '0', '-pix_fmt', 'yuv420p', '-g', '100', '-x264-params', 'sliced-threads=0', '-bsf:v', 'filter_units=remove_types=6', '-f', 'h264', bare]);
      assert.equal(r.status, 0, String(r.stderr));
      const d = new Uint8Array(fs.readFileSync(bare)), o = W.promptly(d);
      fs.writeFileSync(made, o);
      const sum = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'framemd5', '-'], { encoding: 'utf8' });
      const a = sum(bare), b = sum(made);
      assert.equal(b.stderr, ''); assert.equal(a.stdout.split('\n').map((l) => l.split(',').pop()).join(), b.stdout.split('\n').map((l) => l.split(',').pop()).join(), profile + ': the pictures stay the same');
    }
    assert.ok(at >= 0 && end > at);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a real Mac’s own stream says so already: it’s left as it is', () => {
  // (half a second from tests/mac/real-screen.py on macOS 27, a made-up window: VideoToolbox's software encoder)
  const d = new Uint8Array(fs.readFileSync(new URL('fixtures/apple-screen.h264', import.meta.url)));
  assert.equal(W.codec(d), 'avc1.640c1f'); assert.equal(W.promptly(d), d);
});
test('the console’s copy (script.js) is the same', () => {
  const cut = (f) => { const t = fs.readFileSync(new URL(f, import.meta.url), 'utf8'); return t.slice(t.indexOf('/* screenwire:begin */'), t.indexOf('/* screenwire:end */')); };
  assert.ok(cut('../web/screenwire.js').length > 5000); assert.equal(cut('../script.js'), cut('../web/screenwire.js'));
});
