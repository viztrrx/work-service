// The viewer's end of a visit to a Mac's screen: what agent/screen/saints-screen.m
// is on the Mac. The console carries a copy (script.js, checked by
// tests/screenwire.test.mjs); the Worker in between only passes sealed bytes on.
//
//   viewer   1, version, its public key (65), HMAC(screen key, "viewer" + it)
//   Mac      1, version, its public key (65), HMAC(screen key, "mac" + both)
//   then     2, counter (8), AES-256-CTR of the message, HMAC-SHA256 of both (16)
//
// Keys are made for each visit (ECDH, P-256), one to encrypt and one to check with
// for each direction, and the counters have to go up by one.

/* screenwire:begin */
function screenWire() {
  const S = crypto.subtle, enc = new TextEncoder(), dec = new TextDecoder(), VERSION = 1;
  const join = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; p.forEach((x) => { o.set(x, i); i += x.length; }); return o; };
  const same = (a, b, n) => { let d = a.length < n || b.length < n ? 1 : 0; for (let i = 0; i < n; i++) d |= a[i] ^ b[i]; return d === 0; };
  const hkey = (raw) => S.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const hmac = async (key, ...p) => new Uint8Array(await S.sign('HMAC', key, join(...p)));
  // The screen key as it was typed: 20 letters and digits, or '' when it can't be one.
  const clean = (text) => { const k = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return /^[A-HJ-NP-Z2-9]{20}$/.test(k) ? k : ''; };
  // What is kept of it: a key this browser can use and not read out again.
  async function keyOf(text) {
    const k = clean(text); if (!k) return null;
    const from = await S.importKey('raw', enc.encode(k), 'PBKDF2', false, ['deriveBits']);
    return hkey(await S.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('saints-screen key 1'), iterations: 210000 }, from, 256));
  }
  // The Mac's key for the owner's other devices: locked here with the PIN, so their account can keep it (web/screen.js).
  // open(): the key, as keyOf gives it, or null when that box isn't there or has another PIN. lock(bytes): a box.
  async function lockbox(pin, about, box) {
    const from64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0)), to64 = (u) => btoa(String.fromCharCode(...u));
    const m = /^1\.([A-Za-z0-9+/]{24})\.([A-Za-z0-9+/]{16})\.([A-Za-z0-9+/]{64})$/.exec(box || ''), salt = m ? from64(m[1]) : crypto.getRandomValues(new Uint8Array(18));
    const from = await S.importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveKey']), how = (iv) => ({ name: 'AES-GCM', iv, additionalData: enc.encode('saints-screen copy 1|' + about) });
    const key = await S.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: join(enc.encode('saints-screen copy 1|'), salt), iterations: 600000 }, from, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return {
      open: async () => { if (!m) return null; try { return await hkey(await S.decrypt(how(from64(m[2])), key, from64(m[3]))); } catch (e) { return null; } },
      lock: async (raw) => { const iv = crypto.getRandomValues(new Uint8Array(12)); return ['1', to64(salt), to64(iv), to64(new Uint8Array(await S.encrypt(how(iv), key, raw)))].join('.'); }
    };
  }
  // got(): how many of the Mac's messages have been opened (the viewer says so, and the Mac sends as fast as that).
  // on: open(), said(json), video({key, at, w, h, data, rects}) (rects: what it's for, [x, y, w, h] each; none: all of it), picture({whole, at, w, h, x, y, rw, rh, data}), sound({opus, packets}), bad(why)
  function link(key, send, on) {
    let pair = null, mine = null, k = null, out = 0, came = 0, got = 0, dead = false, turn = Promise.resolve(), outTurn = Promise.resolve(), part = null, rects = null;
    const fail = (why) => { if (!dead) { dead = true; on.bad(why); } };
    const ctr = (count) => { const iv = new Uint8Array(16); new DataView(iv.buffer).setBigUint64(0, BigInt(count)); return { name: 'AES-CTR', counter: iv, length: 64 }; };
    async function hello() {
      pair = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
      mine = new Uint8Array(await S.exportKey('raw', pair.publicKey));
      send(join([1, VERSION], mine, await hmac(key, enc.encode('saints-screen viewer 1'), mine)));
    }
    async function greet(d) {
      if (d.length === 2) { fail('key'); return; }
      const theirs = d.slice(2, 67), proof = d.subarray(67);
      if (d.length !== 99 || d[1] !== VERSION) { fail('version'); return; }
      if (!same(proof, await hmac(key, enc.encode('saints-screen mac 1'), mine, theirs), 32)) { fail('mac'); return; }
      const shared = await S.deriveBits({ name: 'ECDH', public: await S.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, pair.privateKey, 256);
      const prk = await hkey(await hmac(await hkey(await hmac(key, enc.encode('saints-screen mix 1'), mine, theirs)), new Uint8Array(shared)));
      const all = []; let t = new Uint8Array(0);
      for (let i = 1; i <= 4; i++) { t = await hmac(prk, t, enc.encode('saints-screen keys 1'), mine, theirs, [i]); all.push(t); }
      const aes = (raw, use) => S.importKey('raw', raw, 'AES-CTR', false, [use]);
      k = { inEnc: await aes(all[0], 'decrypt'), inMac: await hkey(all[1]), outEnc: await aes(all[2], 'encrypt'), outMac: await hkey(all[3]) };
      pair = null;
      on.open();
    }
    function opened(p) {
      const v = new DataView(p.buffer, p.byteOffset, p.byteLength), kind = p[0];
      if (kind === 74) { on.said(JSON.parse(dec.decode(p.subarray(1)))); return; }                    // J
      if (kind === 65) {                                                                            // A
        const packets = []; let i = 2;
        while (i + 2 <= p.length) { const n = v.getUint16(i); packets.push(p.subarray(i + 2, i + 2 + n)); i += 2 + n; }
        on.sound({ opus: p[1] === 1, packets }); return;
      }
      if (kind !== 86 && kind !== 80) return;                                                       // V, P: a picture, whole or in parts
      const flags = p[1], some = kind === 86 && flags & 8 ? p[10] : 0, head = kind === 86 ? (flags & 8 ? 11 + 8 * some : 10) : 18, data = p.subarray(head);
      if (!(flags & 4)) { part = []; rects = flags & 8 ? Array.from({ length: some }, (_, i) => [0, 2, 4, 6].map((n) => v.getUint16(11 + 8 * i + n))) : null; } else if (!part) return;
      part.push(data);
      if (flags & 2) return;
      const o = { at: v.getUint32(2), w: v.getUint16(6), h: v.getUint16(8), data: part.length === 1 ? data : join(...part) };
      part = null;
      if (kind === 86) on.video({ key: !!(flags & 1), rects, ...o });
      else on.picture({ whole: !!(flags & 1), x: v.getUint16(10), y: v.getUint16(12), rw: v.getUint16(14), rh: v.getUint16(16), ...o });
    }
    // Every message in the order it came. Checking and decrypting start at once, side by side.
    function take(d) {
      if (dead || !d.length) return;
      if (d[0] === 1) { turn = turn.then(() => (k ? fail('twice') : greet(d))).catch(() => fail('hello')); return; }
      if (d[0] !== 2 || d.length < 25) { fail('odd'); return; }
      const count = ++came, body = d.subarray(1, d.length - 16);
      const work = () => Promise.all([S.sign('HMAC', k.inMac, body), S.decrypt(ctr(count), k.inEnc, d.subarray(9, d.length - 16))]);
      const early = k ? work() : null; if (early) early.catch(() => {});
      turn = turn.then(async () => {
        if (dead) return;
        if (!k) { fail('odd'); return; }
        const [tag, plain] = await (early || work());
        if (new DataView(d.buffer, d.byteOffset).getBigUint64(1) !== BigInt(count) || !same(new Uint8Array(tag), d.subarray(d.length - 16), 16)) { fail('changed'); return; }
        got = count; opened(new Uint8Array(plain));
      }).catch((e) => { if (!dead) { console.warn('screen', e); fail('odd'); } });
    }
    function tell(o) {
      outTurn = outTurn.then(async () => {
        if (!k || dead) return;
        const count = ++out, head = new Uint8Array(8); new DataView(head.buffer).setBigUint64(0, BigInt(count));
        const body = join(head, new Uint8Array(await S.encrypt(ctr(count), k.outEnc, join([74], enc.encode(JSON.stringify(o))))));
        send(join([2], body, new Uint8Array(await S.sign('HMAC', k.outMac, body)).subarray(0, 16)));
      }).catch(() => fail('send'));
      return outTurn;
    }
    return { hello, take, tell, got: () => got, end: () => { dead = true; } };
  }
  // Apple's encoder doesn't always say that no picture is shown out of order, and a decoder that isn't told keeps some
  // back: this says it, in the stream's own description (the SPS). at 0: a whole key frame with start codes.
  function promptly(data) {
    const at = find(data, 7); if (!at) return data;
    const sps = patch(data.subarray(at.from, at.to));
    return sps ? join(data.subarray(0, at.from), sps, data.subarray(at.to)) : data;
  }
  function find(d, type) {
    for (let i = 0; i + 4 < d.length && i < 4096; i++) {
      if (d[i] || d[i + 1] || d[i + 2] !== 1 || (d[i + 3] & 31) !== type) continue;
      let to = i + 3; while (to + 2 < d.length && !(d[to] === 0 && d[to + 1] === 0 && d[to + 2] <= 1)) to++;
      return { from: i + 3, to: to + 2 < d.length ? to : d.length };
    }
    return null;
  }
  const codec = (d) => { const s = find(d, 7); return s ? 'avc1.' + [1, 2, 3].map((i) => d[s.from + i].toString(16).padStart(2, '0')).join('') : ''; };
  function patch(nal) {
    const r = []; for (let i = 1; i < nal.length; i++) { if (i > 2 && nal[i] === 3 && !nal[i - 1] && !nal[i - 2]) continue; r.push(nal[i]); }   // (without the emulation bytes)
    let p = 0; const bits = []; r.forEach((b) => { for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1); });
    const u = (n) => { let v = 0; while (n--) v = v * 2 + (bits[p++] || 0); return v; };
    const ue = () => { let z = 0; while (p < bits.length && !bits[p]) { z++; p++; } p++; return (2 ** z) - 1 + u(z); }, se = () => { const v = ue(); return v & 1 ? (v + 1) / 2 : -v / 2; };
    const profile = u(8); u(16); ue();
    let chroma = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) { chroma = ue(); if (chroma === 3) u(1); ue(); ue(); u(1); if (u(1)) return null; }
    ue(); const poc = ue(); if (poc === 0) ue(); else if (poc === 1) return null;
    const refs = ue(); u(1); ue(); ue(); if (!u(1)) u(1); u(1); if (u(1)) { ue(); ue(); ue(); ue(); }
    const w = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) w.push((v >> i) & 1); }, pue = (v) => { const n = Math.floor(Math.log2(v + 1)); put(0, n); put(v + 1, n + 1); };
    const limits = () => { put(1, 1); put(1, 1); pue(0); pue(0); pue(16); pue(16); pue(0); pue(Math.max(1, refs)); };   // motion over edges; no limit on sizes; none out of order; what it refers to
    const vuiAt = p;
    if (!u(1)) { w.push(...bits.slice(0, vuiAt)); put(1, 1); put(0, 8); limits(); } else {
      if (u(1) && u(8) === 255) u(32);            // aspect ratio
      if (u(1)) u(1);                             // overscan
      if (u(1)) { u(4); if (u(1)) u(24); }        // video signal
      if (u(1)) { ue(); ue(); }                   // chroma place
      if (u(1)) u(65);                            // timing
      const hrd = () => { const n = ue() + 1; u(8); for (let i = 0; i < n; i++) { ue(); ue(); u(1); } u(20); };
      const a = u(1); if (a) hrd(); const b = u(1); if (b) hrd(); if (a || b) u(1);
      u(1);
      const at = p;
      if (u(1)) { u(1); ue(); ue(); ue(); ue(); const reorder = ue(); ue(); if (!reorder) return null; }
      w.push(...bits.slice(0, at)); limits();
    }
    put(1, 1); while (w.length % 8) w.push(0);
    const o = [nal[0]]; let zeros = 0;
    for (let i = 0; i < w.length; i += 8) { const b = w.slice(i, i + 8).reduce((v, x) => v * 2 + x, 0); if (zeros >= 2 && b <= 3) { o.push(3); zeros = 0; } o.push(b); zeros = b ? 0 : zeros + 1; }
    return new Uint8Array(o);
  }
  return { clean, keyOf, lockbox, link, promptly, codec };
}
/* screenwire:end */

export { screenWire };
