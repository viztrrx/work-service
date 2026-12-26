// The insides of a terminal: what a program's output does to a screen of
// cells, and what a key press sends back. It understands what the terminals
// built into computers understand (VT100/VT220 and the xterm additions that
// programs use today: 256 and 24-bit colors, the alternate screen, scroll
// regions, bracketed paste, mouse reports, synchronized output), so full-screen
// programs such as claude, vim, htop, nano and less draw as they do there.
// No DOM here: script.js draws the cells and reads the keys.
//
// This is the tested original; script.js carries an identical copy (one file, no
// imports), kept in step by tests/vt.test.mjs.

// ---- Terminal (vt) ----
// How many cells a character takes: 2 for East Asian wide letters and emoji,
// 0 for marks that join the character before them (Unicode 15, as wcwidth).
const VT_WIDE = [0x1100, 0x115f, 0x231a, 0x231b, 0x2329, 0x232a, 0x23e9, 0x23ec, 0x23f0, 0x23f0, 0x23f3, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615,
  0x2648, 0x2653, 0x267f, 0x267f, 0x2693, 0x2693, 0x26a1, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be, 0x26c4, 0x26c5, 0x26ce, 0x26ce, 0x26d4, 0x26d4,
  0x26ea, 0x26ea, 0x26f2, 0x26f3, 0x26f5, 0x26f5, 0x26fa, 0x26fa, 0x26fd, 0x26fd, 0x2705, 0x2705, 0x270a, 0x270b, 0x2728, 0x2728, 0x274c, 0x274c,
  0x274e, 0x274e, 0x2753, 0x2755, 0x2757, 0x2757, 0x2795, 0x2797, 0x27b0, 0x27b0, 0x27bf, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b50, 0x2b55, 0x2b55,
  0x2e80, 0x303e, 0x3041, 0x33ff, 0x3400, 0x4dbf, 0x4e00, 0x9fff, 0xa000, 0xa4cf, 0xa960, 0xa97f, 0xac00, 0xd7a3, 0xf900, 0xfaff, 0xfe10, 0xfe19,
  0xfe30, 0xfe6f, 0xff00, 0xff60, 0xffe0, 0xffe6, 0x16fe0, 0x16fe4, 0x17000, 0x18cd5, 0x1b000, 0x1b2fb, 0x1f004, 0x1f004, 0x1f0cf, 0x1f0cf,
  0x1f18e, 0x1f18e, 0x1f191, 0x1f19a, 0x1f200, 0x1f202, 0x1f210, 0x1f23b, 0x1f240, 0x1f248, 0x1f250, 0x1f251, 0x1f260, 0x1f265, 0x1f300, 0x1f320,
  0x1f32d, 0x1f335, 0x1f337, 0x1f37c, 0x1f37e, 0x1f393, 0x1f3a0, 0x1f3ca, 0x1f3cf, 0x1f3d3, 0x1f3e0, 0x1f3f0, 0x1f3f4, 0x1f3f4, 0x1f3f8, 0x1f43e,
  0x1f440, 0x1f440, 0x1f442, 0x1f4fc, 0x1f4ff, 0x1f53d, 0x1f54b, 0x1f54e, 0x1f550, 0x1f567, 0x1f57a, 0x1f57a, 0x1f595, 0x1f596, 0x1f5a4, 0x1f5a4,
  0x1f5fb, 0x1f64f, 0x1f680, 0x1f6c5, 0x1f6cc, 0x1f6cc, 0x1f6d0, 0x1f6d2, 0x1f6d5, 0x1f6d7, 0x1f6dc, 0x1f6df, 0x1f6eb, 0x1f6ec, 0x1f6f4, 0x1f6fc,
  0x1f7e0, 0x1f7eb, 0x1f7f0, 0x1f7f0, 0x1f90c, 0x1f93a, 0x1f93c, 0x1f945, 0x1f947, 0x1f9ff, 0x1fa70, 0x1faff, 0x20000, 0x2fffd, 0x30000, 0x3fffd];
const VT_ZERO = [0x0300, 0x036f, 0x0483, 0x0489, 0x0591, 0x05bd, 0x05bf, 0x05bf, 0x05c1, 0x05c2, 0x05c4, 0x05c5, 0x05c7, 0x05c7, 0x0610, 0x061a,
  0x064b, 0x065f, 0x0670, 0x0670, 0x06d6, 0x06dc, 0x06df, 0x06e4, 0x06e7, 0x06e8, 0x06ea, 0x06ed, 0x0711, 0x0711, 0x0730, 0x074a, 0x0900, 0x0902,
  0x093a, 0x093a, 0x093c, 0x093c, 0x0941, 0x0948, 0x094d, 0x094d, 0x0951, 0x0957, 0x0e31, 0x0e31, 0x0e34, 0x0e3a, 0x0e47, 0x0e4e, 0x1ab0, 0x1aff,
  0x1dc0, 0x1dff, 0x200b, 0x200f, 0x202a, 0x202e, 0x2060, 0x2064, 0x20d0, 0x20ff, 0xfe00, 0xfe0f, 0xfe20, 0xfe2f, 0xfeff, 0xfeff, 0x1f3fb, 0x1f3ff,
  0xe0000, 0xe0fff];
function vtIn(cp, r) {
  let lo = 0, hi = r.length / 2 - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (cp < r[m * 2]) hi = m - 1; else if (cp > r[m * 2 + 1]) lo = m + 1; else return true; }
  return false;
}
function vtWidth(cp) {
  if (cp < 0x300) return cp < 32 || (cp >= 0x7f && cp < 0xa0) ? 0 : 1;
  if (vtIn(cp, VT_ZERO)) return 0;
  return vtIn(cp, VT_WIDE) ? 2 : 1;
}

// The DEC line-drawing set (ESC ( 0), which older programs draw boxes with.
const VT_DEC = { '`': '◆', a: '▒', b: '␉', c: '␌', d: '␍', e: '␊', f: '°', g: '±', h: '␤', i: '␋', j: '┘', k: '┐', l: '┌', m: '└', n: '┼', o: '⎺', p: '⎻',
  q: '─', r: '⎼', s: '⎽', t: '├', u: '┤', v: '┴', w: '┬', x: '│', y: '≤', z: '≥', '{': 'π', '|': '≠', '}': '£', '~': '·' };

// A cell's look. fg/bg: null (the terminal's own), 0–255 (the palette) or
// '#rrggbb'. b bold, d dim, i italic, u underline (1 single, 2 double, 3 curly,
// 4 dotted, 5 dashed), k blink, v inverse, h hidden, s strike, o overline.
// Every look is made once and shared, so cells can be compared with ===.
const vtLooks = new Map();
function vtLook(o) {
  const key = [o.fg, o.bg, o.b ? 1 : 0, o.d ? 1 : 0, o.i ? 1 : 0, o.u || 0, o.k ? 1 : 0, o.v ? 1 : 0, o.h ? 1 : 0, o.s ? 1 : 0, o.o ? 1 : 0].join();
  let s = vtLooks.get(key);
  if (!s) {
    if (vtLooks.size > 4000) vtLooks.clear();   // programs that paint every cell differently
    s = Object.freeze({ fg: o.fg == null ? null : o.fg, bg: o.bg == null ? null : o.bg, b: !!o.b, d: !!o.d, i: !!o.i, u: o.u || 0, k: !!o.k, v: !!o.v, h: !!o.h, s: !!o.s, o: !!o.o, key });
    vtLooks.set(key, s);
  }
  return s;
}
const VT_PLAIN = vtLook({});
// The 256-color palette as hex: 16 named colors (the renderer may use its own
// for these), a 6×6×6 cube and 24 greys.
function vtPalette(n) {
  if (n < 16) return ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'][n];
  if (n < 232) { const c = n - 16, v = (x) => (x ? x * 40 + 55 : 0).toString(16).padStart(2, '0'); return '#' + v(Math.floor(c / 36)) + v(Math.floor(c / 6) % 6) + v(c % 6); }
  const g = ((n - 232) * 10 + 8).toString(16).padStart(2, '0'); return '#' + g + g + g;
}

// One terminal screen. opts:
//   cols, rows         the size in cells
//   scrollback         lines kept above the screen (main screen only)
//   reply(text)        what the terminal answers a program (cursor position, …)
//   bell(), title(t), notify(text), clipboard(text)  (all optional)
//   colors()           { fg, bg, cursor } as '#rrggbb', for programs that ask
//   cell()             { w, h } of one cell in pixels, for programs that ask
// t.write(text) takes the program's output (already decoded from UTF-8).
// The screen is t.buf (an array of rows; a row is { cells, wrap, v } and a cell
// { c, w, a }: the text, 1 or 2 cells wide (0 = the second half of a wide one),
// and its look). t.sb holds the lines above it; t.sbTotal counts every line
// that ever went up there and t.sbEpoch changes when they are cleared.
function vtTerm(opts) {
  const o = opts || {};
  const t = {
    cols: Math.max(2, o.cols | 0 || 80), rows: Math.max(1, o.rows | 0 || 24), sbMax: o.scrollback == null ? 2000 : Math.max(0, o.scrollback | 0),
    sb: [], sbTotal: 0, sbEpoch: 0, tick: 0, title: '', cwd: '', cursorStyle: 0, bells: 0
  };
  const reply = (s) => { if (o.reply) o.reply(s); };
  let main, alt, x = 0, y = 0, pend = false, top = 0, bot = 0, look = VT_PLAIN, tabs = [], last = ' ', hs = '';
  let modes, g, gl, saveMain, saveAlt;
  // Parser state
  const GROUND = 0, ESC = 1, ESC_INT = 2, CSI = 3, CSI_IGNORE = 4, OSC = 5, DCS = 6, STR_IGNORE = 7;
  let state = GROUND, inter = '', prefix = '', ps = [], grp = [], num = -1, str = '', strEsc = false, strKind = 0;

  const blank = (a) => ({ c: ' ', w: 1, a: a || VT_PLAIN });
  const bce = () => (look.bg == null ? VT_PLAIN : vtLook({ bg: look.bg }));
  const newRow = (a) => { const cells = new Array(t.cols); for (let i = 0; i < t.cols; i++) cells[i] = blank(a); return { cells, wrap: false, v: ++t.tick }; };
  const touch = (r) => { r.v = ++t.tick; };
  const screen = () => { const s = []; for (let i = 0; i < t.rows; i++) s.push(newRow()); return s; };
  function resetTabs() { tabs = []; for (let i = 0; i < t.cols; i++) tabs[i] = i > 0 && i % 8 === 0; }
  function reset() {
    main = screen(); alt = screen(); t.buf = main; t.sb = []; t.sbEpoch++;
    x = 0; y = 0; pend = false; top = 0; bot = t.rows - 1; look = VT_PLAIN; last = ' '; hs = '';
    modes = { appCursor: false, appKeypad: false, wrap: true, origin: false, insert: false, lnm: false, cursor: true, blink: false, alt: false, paste: false,
      mouse: 0, mouseSgr: false, focus: false, altScroll: true, sync: false, reverse: false };
    g = ['B', 'B', 'B', 'B']; gl = 0; saveMain = null; saveAlt = null; t.cursorStyle = 0; t.title = '';
    resetTabs(); state = GROUND; t.modes = modes; t.tick++;
  }

  // ---- The cursor ----
  const clampX = () => { x = Math.max(0, Math.min(t.cols - 1, x)); };
  function moveTo(nx, ny) {
    pend = false;
    const lo = modes.origin ? top : 0, hi = modes.origin ? bot : t.rows - 1;
    x = Math.max(0, Math.min(t.cols - 1, nx)); y = Math.max(lo, Math.min(hi, (modes.origin ? top : 0) + ny));
  }
  function moveRel(dx, dy) {
    pend = false;
    // Up and down stop at the scroll region's edges when they start inside it.
    let ny = y + dy;
    if (dy < 0) ny = Math.max(y >= top ? top : 0, ny); else if (dy > 0) ny = Math.min(y <= bot ? bot : t.rows - 1, ny);
    x = Math.max(0, Math.min(t.cols - 1, x + dx)); y = ny;
  }
  function saveCursor() { const s = { x, y, pend, look, origin: modes.origin, wrap: modes.wrap, g: g.slice(), gl }; if (modes.alt) saveAlt = s; else saveMain = s; }
  function restoreCursor() {
    const s = modes.alt ? saveAlt : saveMain;
    if (!s) { x = 0; y = 0; pend = false; look = VT_PLAIN; modes.origin = false; return; }
    x = Math.min(s.x, t.cols - 1); y = Math.min(s.y, t.rows - 1); pend = s.pend && x === t.cols - 1; look = s.look; modes.origin = s.origin; modes.wrap = s.wrap; g = s.g.slice(); gl = s.gl;
  }

  // ---- Scrolling ----
  function scrollUp(n, from) {
    const a = from == null ? top : from;
    n = Math.min(n, bot - a + 1);
    for (let i = 0; i < n; i++) {
      const gone = t.buf.splice(a, 1)[0];
      t.buf.splice(bot, 0, newRow(bce()));
      if (t.buf === main && a === 0 && bot === t.rows - 1 && t.sbMax) { t.sb.push(gone); t.sbTotal++; if (t.sb.length > t.sbMax) t.sb.shift(); }
    }
    for (let i = a; i <= bot; i++) touch(t.buf[i]);
  }
  function scrollDown(n, from) {
    const a = from == null ? top : from;
    n = Math.min(n, bot - a + 1);
    for (let i = 0; i < n; i++) { t.buf.splice(bot, 1); t.buf.splice(a, 0, newRow(bce())); }
    for (let i = a; i <= bot; i++) touch(t.buf[i]);
  }
  function index() { if (y === bot) scrollUp(1); else if (y < t.rows - 1) y++; }
  function reverseIndex() { if (y === top) scrollDown(1); else if (y > 0) y--; }
  function newline() { pend = false; index(); if (modes.lnm) x = 0; }

  // ---- Changing cells ----
  // Writing over half of a wide character blanks its other half.
  function unsplit(row, i) {
    const c = row.cells;
    if (c[i] && c[i].w === 0 && i > 0) c[i - 1] = blank(c[i - 1].a);
    if (c[i] && c[i].w === 2 && i + 1 < t.cols) c[i + 1] = blank(c[i].a);
  }
  function erase(row, from, to) {   // [from, to)
    from = Math.max(0, from); to = Math.min(t.cols, to);
    if (from >= to) return;
    unsplit(row, from); if (to - 1 !== from) unsplit(row, to - 1);
    const a = bce();
    for (let i = from; i < to; i++) row.cells[i] = blank(a);
    if (to === t.cols) row.wrap = false;
    touch(row);
  }
  function print(cp) {
    let ch = String.fromCodePoint(cp);
    if (g[gl] === '0' && cp >= 0x60 && cp <= 0x7e) ch = VT_DEC[ch] || ch;
    const w = vtWidth(cp);
    if (w === 0) {   // a mark that goes on the character before it
      let px = pend ? x : x - 1, row = t.buf[y];
      if (px >= 0 && row.cells[px].w === 0 && px > 0) px--;
      if (px >= 0) { row.cells[px] = { c: row.cells[px].c + ch, w: row.cells[px].w, a: row.cells[px].a }; touch(row); }
      return;
    }
    if (pend && modes.wrap) { t.buf[y].wrap = true; touch(t.buf[y]); x = 0; index(); }
    pend = false;
    let row = t.buf[y];
    if (w === 2 && x === t.cols - 1) {
      if (!modes.wrap) return;
      erase(row, x, x + 1); row.wrap = true; x = 0; index(); row = t.buf[y];
    }
    if (modes.insert) {
      unsplit(row, x);
      for (let i = t.cols - 1; i >= x + w; i--) row.cells[i] = row.cells[i - w];
      if (row.cells[t.cols - 1].w === 2) row.cells[t.cols - 1] = blank(row.cells[t.cols - 1].a);
    }
    unsplit(row, x); if (w === 2) unsplit(row, x + 1);
    row.cells[x] = { c: ch, w, a: look };
    if (w === 2) row.cells[x + 1] = { c: '', w: 0, a: look };
    touch(row); last = ch;
    x += w;
    if (x >= t.cols) { x = t.cols - 1; pend = modes.wrap; }
  }

  // ---- Controls ----
  function exec(c) {
    switch (c) {
      case 7: t.bells++; if (o.bell) o.bell(); break;
      case 8: pend = false; if (x > 0) x--; break;
      case 9: { pend = false; let n = x + 1; while (n < t.cols - 1 && !tabs[n]) n++; x = Math.min(t.cols - 1, n); break; }
      case 10: case 11: case 12: newline(); break;
      case 13: x = 0; pend = false; break;
      case 14: gl = 1; break;
      case 15: gl = 0; break;
    }
  }
  function escDispatch(f) {
    const c = String.fromCharCode(f);
    if (inter === '') {
      switch (c) {
        case '7': saveCursor(); break;
        case '8': restoreCursor(); break;
        case 'D': pend = false; index(); break;
        case 'E': x = 0; pend = false; index(); break;
        case 'H': tabs[x] = true; break;
        case 'M': pend = false; reverseIndex(); break;
        case 'c': reset(); break;
        case '=': modes.appKeypad = true; break;
        case '>': modes.appKeypad = false; break;
        case 'Z': reply('\x1b[?62;22c'); break;
      }
    } else if ('()*+'.includes(inter)) g['()*+'.indexOf(inter)] = c;
    else if (inter === '#' && c === '8') {
      for (const row of t.buf) { for (let i = 0; i < t.cols; i++) row.cells[i] = { c: 'E', w: 1, a: VT_PLAIN }; touch(row); }
      top = 0; bot = t.rows - 1; moveTo(0, 0);
    }
  }
  const p = (i, def) => { const v = ps[i] ? ps[i][0] : -1; return v < 0 ? def : v; };
  const p1 = (i) => Math.max(1, p(i, 1));
  function setMode(on) {
    for (const gp of ps) {
      const m = gp[0];
      if (prefix === '?') {
        switch (m) {
          case 1: modes.appCursor = on; break;
          case 5: modes.reverse = on; t.tick++; break;
          case 6: modes.origin = on; moveTo(0, 0); break;
          case 7: modes.wrap = on; if (!on) pend = false; break;
          case 12: modes.blink = on; break;
          case 25: modes.cursor = on; t.tick++; break;
          case 9: case 1000: case 1002: case 1003: modes.mouse = on ? m : 0; break;
          case 1006: modes.mouseSgr = on; break;
          case 1004: modes.focus = on; break;
          case 1007: modes.altScroll = on; break;
          case 2004: modes.paste = on; break;
          case 2026: modes.sync = on; t.tick++; break;
          case 66: modes.appKeypad = on; break;
          case 1048: if (on) saveCursor(); else restoreCursor(); break;
          case 47: case 1047: case 1049: {
            if (on === modes.alt) { if (on && m === 1049) { for (const r of alt) erase(r, 0, t.cols); } break; }
            if (on) { if (m === 1049) saveCursor(); modes.alt = true; t.buf = alt; if (m !== 47) for (const r of alt) erase(r, 0, t.cols); }
            else { if (m === 1047) for (const r of alt) erase(r, 0, t.cols); modes.alt = false; t.buf = main; if (m === 1049) restoreCursor(); }
            for (const r of t.buf) touch(r);
            pend = false; t.tick++; break;
          }
        }
      } else if (prefix === '') {
        if (m === 4) modes.insert = on; else if (m === 20) modes.lnm = on;
      }
    }
  }
  function modeState(m, ansi) {
    const v = ansi ? { 4: modes.insert, 20: modes.lnm }[m]
      : { 1: modes.appCursor, 5: modes.reverse, 6: modes.origin, 7: modes.wrap, 12: modes.blink, 25: modes.cursor, 47: modes.alt, 1047: modes.alt, 1049: modes.alt, 66: modes.appKeypad,
        9: modes.mouse === 9, 1000: modes.mouse === 1000, 1002: modes.mouse === 1002, 1003: modes.mouse === 1003, 1004: modes.focus, 1006: modes.mouseSgr, 1007: modes.altScroll, 2004: modes.paste, 2026: modes.sync }[m];
    return v == null ? 0 : v ? 1 : 2;
  }
  function color(i, list) {   // 38/48 forms; returns [color, how many groups were used]
    const gp = list[i];
    if (gp.length > 1) {
      if (gp[1] === 5) return [Math.max(0, Math.min(255, gp[2] < 0 ? 0 : gp[2])), 1];
      if (gp[1] === 2) { const c = gp.length >= 6 ? gp.slice(3, 6) : gp.slice(2, 5); return [rgb(c), 1]; }
      return [undefined, 1];
    }
    const kind = list[i + 1] ? list[i + 1][0] : -1;
    if (kind === 5) return [Math.max(0, Math.min(255, list[i + 2] ? Math.max(0, list[i + 2][0]) : 0)), 3];
    if (kind === 2) return [rgb([2, 3, 4].map((k) => (list[i + k] ? list[i + k][0] : 0))), 5];
    return [undefined, 1];
  }
  const rgb = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, v < 0 ? 0 : v | 0)).toString(16).padStart(2, '0')).join('');
  function sgr() {
    const a = { fg: look.fg, bg: look.bg, b: look.b, d: look.d, i: look.i, u: look.u, k: look.k, v: look.v, h: look.h, s: look.s, o: look.o };
    for (let i = 0; i < ps.length; i++) {
      const n = ps[i][0] < 0 ? 0 : ps[i][0];
      if (n === 0) { for (const k of Object.keys(a)) a[k] = k === 'fg' || k === 'bg' ? null : k === 'u' ? 0 : false; }
      else if (n === 1) a.b = true; else if (n === 2) a.d = true; else if (n === 3) a.i = true;
      else if (n === 4) a.u = ps[i].length > 1 ? Math.max(0, Math.min(5, ps[i][1])) : 1;
      else if (n === 5 || n === 6) a.k = true; else if (n === 7) a.v = true; else if (n === 8) a.h = true; else if (n === 9) a.s = true;
      else if (n === 21) a.u = 2; else if (n === 22) { a.b = false; a.d = false; } else if (n === 23) a.i = false; else if (n === 24) a.u = 0;
      else if (n === 25) a.k = false; else if (n === 27) a.v = false; else if (n === 28) a.h = false; else if (n === 29) a.s = false;
      else if (n >= 30 && n <= 37) a.fg = n - 30; else if (n === 39) a.fg = null;
      else if (n >= 40 && n <= 47) a.bg = n - 40; else if (n === 49) a.bg = null;
      else if (n >= 90 && n <= 97) a.fg = n - 82; else if (n >= 100 && n <= 107) a.bg = n - 92;
      else if (n === 53) a.o = true; else if (n === 55) a.o = false;
      else if (n === 38 || n === 48 || n === 58) { const [c, used] = color(i, ps); if (c !== undefined && n !== 58) a[n === 38 ? 'fg' : 'bg'] = c; i += used - 1; }
    }
    look = vtLook(a);
  }
  function csiDispatch(f) {
    const c = String.fromCharCode(f);
    if (inter === ' ' && c === 'q') { t.cursorStyle = p(0, 0); t.tick++; return; }
    if (inter === '!' && c === 'p') { // soft reset
      modes.cursor = true; modes.origin = false; modes.wrap = true; modes.insert = false; modes.appCursor = false; modes.appKeypad = false;
      top = 0; bot = t.rows - 1; look = VT_PLAIN; g = ['B', 'B', 'B', 'B']; gl = 0; saveMain = saveAlt = null; t.tick++; return;
    }
    if (inter === '$' && c === 'p') { const m = p(0, 0); reply('\x1b[' + (prefix === '?' ? '?' : '') + m + ';' + modeState(m, prefix !== '?') + '$y'); return; }
    if (inter) return;
    if (prefix === '?' || prefix === '>' || prefix === '=' || prefix === '<') {
      if (c === 'h' && prefix === '?') setMode(true);
      else if (c === 'l' && prefix === '?') setMode(false);
      else if (c === 'c' && prefix === '>') reply('\x1b[>0;276;0c');
      else if (c === 'n' && prefix === '?') {
        const k = p(0, 0);
        if (k === 6) reply('\x1b[?' + (y - (modes.origin ? top : 0) + 1) + ';' + (x + 1) + 'R');
        else if (k === 996) reply('\x1b[?997;' + (vtDark(o) ? 1 : 2) + 'n');
      } else if ((c === 'J' || c === 'K') && prefix === '?') { prefix = ''; csiDispatch(f); }
      return;   // '?u' (keyboard protocol), '>m', '>q' …: not this terminal
    }
    const row = t.buf[y];
    switch (c) {
      case '@': { const n = Math.min(p1(0), t.cols - x); unsplit(row, x); row.cells.splice(x, 0, ...Array.from({ length: n }, () => blank(bce()))); row.cells.length = t.cols; if (row.cells[t.cols - 1].w === 2) row.cells[t.cols - 1] = blank(); touch(row); pend = false; break; }
      case 'A': moveRel(0, -p1(0)); break;
      case 'B': case 'e': moveRel(0, p1(0)); break;
      case 'C': case 'a': moveRel(p1(0), 0); break;
      case 'D': moveRel(-p1(0), 0); break;
      case 'E': moveRel(0, p1(0)); x = 0; break;
      case 'F': moveRel(0, -p1(0)); x = 0; break;
      case 'G': case '`': pend = false; x = p1(0) - 1; clampX(); break;
      case 'H': case 'f': moveTo(p1(1) - 1, p1(0) - 1); break;
      case 'I': { pend = false; for (let n = p1(0); n > 0; n--) { let k = x + 1; while (k < t.cols - 1 && !tabs[k]) k++; x = Math.min(t.cols - 1, k); } break; }
      case 'J': {
        const k = p(0, 0);
        if (k === 0) { erase(row, x, t.cols); for (let i = y + 1; i < t.rows; i++) erase(t.buf[i], 0, t.cols); }
        else if (k === 1) { erase(row, 0, x + 1); for (let i = 0; i < y; i++) erase(t.buf[i], 0, t.cols); }
        else if (k === 2) { for (const r of t.buf) erase(r, 0, t.cols); }
        else if (k === 3) { t.sb = []; t.sbEpoch++; t.tick++; }
        break;
      }
      case 'K': { const k = p(0, 0); if (k === 0) erase(row, x, t.cols); else if (k === 1) erase(row, 0, x + 1); else if (k === 2) erase(row, 0, t.cols); break; }
      case 'L': if (y >= top && y <= bot) { scrollDown(p1(0), y); x = 0; pend = false; } break;
      case 'M': if (y >= top && y <= bot) { scrollUp(p1(0), y); x = 0; pend = false; } break;
      case 'P': { const n = Math.min(p1(0), t.cols - x); unsplit(row, x); if (x + n < t.cols) unsplit(row, x + n); row.cells.splice(x, n); while (row.cells.length < t.cols) row.cells.push(blank(bce())); row.wrap = false; touch(row); pend = false; break; }
      case 'S': scrollUp(p1(0)); break;
      case 'T': if (ps.length <= 1) scrollDown(p1(0)); break;
      case 'X': erase(row, x, x + p1(0)); pend = false; break;
      case 'Z': { pend = false; for (let n = p1(0); n > 0 && x > 0; n--) { let k = x - 1; while (k > 0 && !tabs[k]) k--; x = k; } break; }
      case 'b': for (let n = Math.min(p1(0), 65535); n > 0; n--) print(last.codePointAt(0)); break;
      case 'c': if (p(0, 0) === 0) reply('\x1b[?62;22c'); break;
      case 'd': pend = false; y = Math.max(0, Math.min(t.rows - 1, (modes.origin ? top : 0) + p1(0) - 1)); break;
      case 'g': { const k = p(0, 0); if (k === 0) tabs[x] = false; else if (k === 3) tabs = tabs.map(() => false); break; }
      case 'h': setMode(true); break;
      case 'l': setMode(false); break;
      case 'm': sgr(); break;
      case 'n': { const k = p(0, 0); if (k === 5) reply('\x1b[0n'); else if (k === 6) reply('\x1b[' + (y - (modes.origin ? top : 0) + 1) + ';' + (x + 1) + 'R'); break; }
      case 'r': {
        const a = p1(0) - 1, b = Math.min(t.rows, p(1, t.rows) || t.rows) - 1;
        if (a < b) { top = a; bot = b; moveTo(0, 0); }
        break;
      }
      case 's': saveCursor(); break;
      case 'u': restoreCursor(); break;
      case 't': {
        const k = p(0, 0), cell = (o.cell && o.cell()) || { w: 8, h: 16 };
        if (k === 18) reply('\x1b[8;' + t.rows + ';' + t.cols + 't');
        else if (k === 14) reply('\x1b[4;' + Math.round(cell.h * t.rows) + ';' + Math.round(cell.w * t.cols) + 't');
        else if (k === 16) reply('\x1b[6;' + Math.round(cell.h) + ';' + Math.round(cell.w) + 't');
        break;
      }
    }
  }
  const hex4 = (h) => { const s = String(h || '#000000').replace('#', ''); return [0, 2, 4].map((i) => s.slice(i, i + 2).repeat(2)).join('/'); };
  function oscDispatch(s) {
    const i = s.indexOf(';'), code = i < 0 ? s : s.slice(0, i), rest = i < 0 ? '' : s.slice(i + 1);
    const cs = (o.colors && o.colors()) || { fg: '#e5e5e5', bg: '#000000', cursor: '#e5e5e5' };
    if (code === '0' || code === '2') { t.title = rest.slice(0, 300); t.tick++; if (o.title) o.title(t.title); }
    else if (code === '7') t.cwd = rest.slice(0, 1000);
    else if (code === '10' || code === '11' || code === '12') { if (rest === '?') reply('\x1b]' + code + ';rgb:' + hex4(code === '10' ? cs.fg : code === '11' ? cs.bg : cs.cursor || cs.fg) + '\x1b\\'); }
    else if (code === '4') { const m = /^(\d+);\?$/.exec(rest); if (m && Number(m[1]) < 256) reply('\x1b]4;' + m[1] + ';rgb:' + hex4(vtPalette(Number(m[1]))) + '\x1b\\'); }
    else if (code === '52') {
      const data = rest.slice(rest.indexOf(';') + 1);
      if (data && data !== '?' && o.clipboard) { try { const bin = atob(data); o.clipboard(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)))); } catch (e) { /* not base64 */ } }
    } else if (code === '9' && o.notify && rest && !/^\d+;/.test(rest)) o.notify(rest.slice(0, 300));
    else if (code === '777' && o.notify) { const m = /^notify;([^;]*);?([\s\S]*)$/.exec(rest); if (m) o.notify((m[1] + (m[2] ? ': ' + m[2] : '')).slice(0, 300)); }
  }
  function dcsDispatch(s) {
    if (s.startsWith('$q')) {
      const q = s.slice(2);
      if (q === 'm') reply('\x1bP1$r0m\x1b\\');
      else if (q === ' q') reply('\x1bP1$r' + (t.cursorStyle || 1) + ' q\x1b\\');
      else if (q === 'r') reply('\x1bP1$r' + (top + 1) + ';' + (bot + 1) + 'r\x1b\\');
      else reply('\x1bP0$r\x1b\\');
    }
    // (Which keys it has, "+q", is left unanswered, as most terminals do: vim asks
    // some twenty times as it starts, and answers that come once it has quit
    // would be typed into the shell.)
  }

  // ---- The parser (after the VT500 state diagram by Paul Williams) ----
  function step(c) {
    if (c === 0x18 || c === 0x1a) { if (state === OSC || state === DCS) { /* dropped */ } state = GROUND; return; }
    if (state === OSC || state === DCS || state === STR_IGNORE) {
      if (strEsc) { strEsc = false; if (c === 0x5c) { end(); state = GROUND; return; } end(); state = ESC; inter = ''; step(c); return; }
      if (c === 0x1b) { strEsc = true; return; }
      if (c === 7 && state !== DCS) { end(); state = GROUND; return; }
      if (state !== STR_IGNORE && str.length < 200000) str += String.fromCodePoint(c);
      return;
    }
    if (c === 0x1b) { state = ESC; inter = ''; return; }
    if (c < 0x20) { exec(c); return; }
    switch (state) {
      case GROUND:
        if (c === 0x7f || (c >= 0x80 && c < 0xa0)) return;
        print(c); return;
      case ESC:
        if (c >= 0x20 && c <= 0x2f) { inter += String.fromCharCode(c); state = ESC_INT; return; }
        if (c === 0x5b) { state = CSI; prefix = ''; inter = ''; ps = []; grp = []; num = -1; return; }
        if (c === 0x5d) { state = OSC; str = ''; strKind = OSC; return; }
        if (c === 0x50) { state = DCS; str = ''; strKind = DCS; return; }
        if (c === 0x58 || c === 0x5e || c === 0x5f) { state = STR_IGNORE; strKind = STR_IGNORE; return; }
        if (c !== 0x7f) escDispatch(c);
        state = GROUND; return;
      case ESC_INT:
        if (c >= 0x20 && c <= 0x2f) { inter += String.fromCharCode(c); return; }
        if (c !== 0x7f) escDispatch(c);
        state = GROUND; return;
      case CSI:
        if (c >= 0x30 && c <= 0x39) { num = Math.min(99999, (num < 0 ? 0 : num) * 10 + (c - 0x30)); return; }
        if (c === 0x3a) { grp.push(num); num = -1; return; }
        if (c === 0x3b) { grp.push(num); ps.push(grp); grp = []; num = -1; return; }
        if (c >= 0x3c && c <= 0x3f) { if (!ps.length && !grp.length && num < 0 && !prefix && !inter) prefix = String.fromCharCode(c); else state = CSI_IGNORE; return; }
        if (c >= 0x20 && c <= 0x2f) { inter += String.fromCharCode(c); return; }
        if (c >= 0x40 && c <= 0x7e) { grp.push(num); ps.push(grp); state = GROUND; csiDispatch(c); return; }
        return;
      case CSI_IGNORE:
        if (c >= 0x40 && c <= 0x7e) state = GROUND;
        return;
    }
  }
  function end() { const s = str; str = ''; if (strKind === OSC) oscDispatch(s); else if (strKind === DCS) dcsDispatch(s); }

  t.write = (s) => {
    s = hs + String(s == null ? '' : s); hs = '';
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff) {
        if (i + 1 >= s.length) { hs = s[i]; break; }
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) { c = ((c - 0xd800) << 10) + (lo - 0xdc00) + 0x10000; i++; }
      }
      step(c);
    }
  };
  t.resize = (cols, rows) => {
    cols = Math.max(2, cols | 0); rows = Math.max(1, rows | 0);
    if (cols === t.cols && rows === t.rows) return;
    const fit = (row) => {
      const c = row.cells;
      if (c.length > cols) { c.length = cols; if (c[cols - 1].w === 2) c[cols - 1] = blank(c[cols - 1].a); }
      while (c.length < cols) c.push(blank());
      touch(row);
    };
    const oldCols = t.cols;
    t.cols = cols;
    for (const buf of [main, alt]) {
      buf.forEach(fit);
      const isMain = buf === main, cy = buf === t.buf ? y : (isMain ? (saveMain ? saveMain.y : 0) : 0);
      let shift = 0;
      if (rows < t.rows) {
        let extra = t.rows - rows;
        // Empty lines under the cursor go first, then lines off the top.
        for (let i = buf.length - 1; i > cy && extra > 0; i--) { if (buf[i].cells.every((k) => k.c === ' ' && k.a === VT_PLAIN)) { buf.splice(i, 1); extra--; } else break; }
        while (extra-- > 0) { const gone = buf.shift(); shift++; if (isMain && t.sbMax) { t.sb.push(gone); t.sbTotal++; if (t.sb.length > t.sbMax) t.sb.shift(); } }
      } else if (rows > t.rows) {
        let more = rows - t.rows;
        while (isMain && more > 0 && t.sb.length) { const back = t.sb.pop(); fit(back); buf.unshift(back); shift--; more--; t.sbEpoch++; }
        while (more-- > 0) { const r = { cells: [], wrap: false, v: ++t.tick }; fit(r); buf.push(r); }
      }
      while (buf.length > rows) buf.pop();
      while (buf.length < rows) { const r = { cells: [], wrap: false, v: ++t.tick }; fit(r); buf.push(r); }
      if (buf === t.buf) y -= shift;
      const sv = isMain ? saveMain : saveAlt;
      if (sv) { sv.y = Math.max(0, Math.min(rows - 1, sv.y - shift)); sv.x = Math.min(sv.x, cols - 1); }
    }
    t.rows = rows; top = 0; bot = rows - 1;
    x = Math.min(x, cols - 1); y = Math.max(0, Math.min(rows - 1, y)); pend = false;
    if (cols > oldCols) for (let i = oldCols; i < cols; i++) tabs[i] = i % 8 === 0; else tabs.length = cols;
    t.tick++;
  };
  t.reset = reset;
  t.cursor = () => ({ x, y, visible: modes.cursor, pending: pend });
  t.region = () => ({ top, bot });
  t.lineText = (row) => row.cells.map((c) => c.c).join('').replace(/\s+$/, '');
  t.text = () => t.buf.map(t.lineText).join('\n').replace(/\n+$/, '');
  reset();
  return t;
}
// Whether the colors a terminal shows are dark ones (for programs that ask).
function vtDark(o) {
  const bg = String(((o && o.colors && o.colors()) || {}).bg || '#000000').replace('#', '');
  const [r, gg, b] = [0, 2, 4].map((i) => parseInt(bg.slice(i, i + 2), 16) || 0);
  return 0.2126 * r + 0.7152 * gg + 0.0722 * b < 128;
}

// What a key sends. e: { key, code, ctrlKey, altKey, shiftKey, metaKey, altGraph }.
// modes: the terminal's modes (t.modes). null = not a special key: the
// character it types comes through the text input instead (so phone keyboards,
// accents and input methods work).
function vtKey(e, modes) {
  const m = modes || {}, sh = !!e.shiftKey, al = !!e.altKey && !e.altGraph, ct = !!e.ctrlKey && !e.altGraph, me = !!e.metaKey;
  const bits = (sh ? 1 : 0) | (al ? 2 : 0) | (ct ? 4 : 0) | (me ? 8 : 0), mod = bits ? ';' + (bits + 1) : '';
  const k = e.key || '';
  const arrows = { ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F' };
  if (arrows[k]) return bits ? '\x1b[1' + mod + arrows[k] : (m.appCursor ? '\x1bO' : '\x1b[') + arrows[k];
  const tilde = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  if (tilde[k]) return '\x1b[' + tilde[k] + mod + '~';
  const fn = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };
  if (fn[k]) return bits ? '\x1b[1' + mod + fn[k] : '\x1bO' + fn[k];
  if (me) return null;   // Cmd+C, Cmd+V … belong to the browser
  if (k === 'Enter') return al || sh ? '\x1b\r' : '\r';
  if (k === 'Backspace') return (al ? '\x1b' : '') + (ct ? '\x08' : '\x7f');
  if (k === 'Tab') return ct ? null : sh ? '\x1b[Z' : (al ? '\x1b\t' : '\t');
  if (k === 'Escape') return '\x1b';
  if ([...k].length !== 1) return null;
  if (ct) {
    const l = k.toLowerCase();
    let c = null;
    if (l >= 'a' && l <= 'z') c = String.fromCharCode(l.charCodeAt(0) - 96);
    else if (l === ' ' || l === '@' || l === '2') c = '\x00';
    else if (l === '[' || l === '3') c = '\x1b';
    else if (l === '\\' || l === '4') c = '\x1c';
    else if (l === ']' || l === '5') c = '\x1d';
    else if (l === '^' || l === '6') c = '\x1e';
    else if (l === '_' || l === '-' || l === '/' || l === '7') c = '\x1f';
    else if (l === '?' || l === '8') c = '\x7f';
    return c == null ? null : (al ? '\x1b' : '') + c;
  }
  if (al) {
    // Alt (Option on a Mac) as Meta: the key's own letter, not the accent it types.
    const base = /^Key([A-Z])$/.exec(e.code || '') ? e.code.slice(3) : /^Digit(\d)$/.exec(e.code || '') ? e.code.slice(5) : k;
    return '\x1b' + (/^[A-Z]$/.test(base) && !sh ? base.toLowerCase() : base);
  }
  return null;
}
// Pasted text, as the program expects it: lines end in CR, and inside
// bracketed paste nothing can end the paste early.
function vtPaste(text, modes) {
  const s = String(text || '').replace(/\r\n?|\n/g, '\r');
  return modes && modes.paste ? '\x1b[200~' + s.replace(/\x1b\[20[01]~/g, '') + '\x1b[201~' : s;
}
// A mouse report, when the program asked for them. kind: 'down' | 'up' |
// 'move' | 'wheel'; button 0 left, 1 middle, 2 right (wheel: 0 up, 1 down);
// col/row from 0. '' = the program doesn't want this one.
function vtMouse(kind, button, col, row, mods, modes) {
  const m = modes || {};
  if (!m.mouse) return '';
  if (kind === 'move' && m.mouse !== 1003 && !(m.mouse === 1002 && button != null && button >= 0)) return '';
  if (m.mouse === 9 && kind !== 'down') return '';
  let b = kind === 'wheel' ? 64 + (button ? 1 : 0) : kind === 'move' ? 32 + (button == null || button < 0 ? 3 : button) : button;
  if (mods) b += (mods.shiftKey ? 4 : 0) + (mods.altKey ? 8 : 0) + (mods.ctrlKey ? 16 : 0);
  if (m.mouseSgr) return '\x1b[<' + b + ';' + (col + 1) + ';' + (row + 1) + (kind === 'up' ? 'm' : 'M');
  if (kind === 'up') b = 3 + (b & ~3);
  if (col > 222 || row > 222) return '';
  return '\x1b[M' + String.fromCharCode(32 + b, 33 + col, 33 + row);
}
// ---- Selecting text ----
// lines: the rows as they're shown, top to bottom. A place is { line, col },
// where col counts the edges between cells (0 to the width): a selection is
// what lies between two places. [first, last], whichever way it was made:
const vtOrder = (a, b) => (a.line < b.line || (a.line === b.line && a.col <= b.col) ? [a, b] : [b, a]);
const VT_BREAK = /^[\s()[\]{}<>"'`,;|\u2500-\u259f\u201c\u201d]?$/;   // what words end at (addresses and paths stay whole)
// The line a place is on, with what the terminal wrapped onto the next rows.
function vtLineAt(lines, line) {
  let a = line, b = line;
  while (a > 0 && lines[a - 1].wrap) a--;
  while (b < lines.length - 1 && lines[b].wrap) b++;
  return [{ line: a, col: 0 }, { line: b, col: lines[b].cells.length }];
}
// The word at a cell, over the edge of a wrapped line too. null where there's nothing.
function vtWordAt(lines, line, col) {
  const cell = (p) => lines[p.line].cells[p.col];
  const next = (p) => (p.col + 1 < lines[p.line].cells.length ? { line: p.line, col: p.col + 1 } : lines[p.line].wrap && lines[p.line + 1] ? { line: p.line + 1, col: 0 } : null);
  const prev = (p) => (p.col > 0 ? { line: p.line, col: p.col - 1 } : p.line > 0 && lines[p.line - 1].wrap ? { line: p.line - 1, col: lines[p.line - 1].cells.length - 1 } : null);
  const ends = (p) => cell(p).w !== 0 && VT_BREAK.test(cell(p).c);
  let a = { line, col };
  if (!lines[line] || !cell(a)) return null;
  if (cell(a).w === 0 && col > 0) a = { line, col: col - 1 };
  if (cell(a).c === ' ') return null;
  let b = a;
  if (!ends(a)) {
    const at = a;
    for (let p = prev(a); p && !ends(p); p = prev(p)) a = p;
    for (let p = next(b); p && !ends(p); p = next(p)) b = p;
    // The full stop after a word isn't part of it.
    while (/^[.:!?]$/.test(cell(b).c) && (b.line !== at.line || b.col !== at.col)) b = prev(b);
  }
  return [a, { line: b.line, col: b.col + (cell(b).w === 2 ? 2 : 1) }];
}
// The text between two places: a line the terminal wrapped comes out whole,
// and the empty cells after a line's end don't count.
function vtCopy(lines, from, to) {
  const [a, b] = vtOrder(from, to); let s = '';
  for (let i = a.line; i <= b.line && i < lines.length; i++) {
    const { cells, wrap } = lines[i], on = wrap && i < b.line; let end = cells.length;
    if (!on) while (end > 0 && cells[end - 1].c === ' ') end--;
    else if (cells[end - 1].c === ' ' && lines[i + 1] && lines[i + 1].cells[0].w === 2) end--;   // (a wide letter that didn't fit there)
    if (i === b.line) end = Math.min(end, b.col);
    for (let k = i === a.line ? a.col : 0; k < end; k++) s += cells[k].c;
    if (!on && i < b.line) s += '\n';
  }
  return s;
}
// ---- end of the copied block ----
export { vtTerm, vtKey, vtPaste, vtMouse, vtWidth, vtPalette, vtLook, VT_PLAIN, vtOrder, vtLineAt, vtWordAt, vtCopy };
