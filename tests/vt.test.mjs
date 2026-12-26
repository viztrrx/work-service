// The terminal's insides (web/vt.js): what output does to the screen, what
// keys send. The last tests run real programs (vim, less, top, nano, bash,
// claude) inside tmux, a terminal people use every day, record exactly what
// each program wrote, play that into vtTerm, and check that both screens show
// the same text. They're skipped where tmux isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { vtTerm, vtKey, vtPaste, vtMouse, vtWidth, vtPalette, vtLineAt, vtWordAt, vtCopy } from '../web/vt.js';

const term = (cols = 20, rows = 5, o = {}) => { const replies = []; const t = vtTerm({ cols, rows, reply: (s) => replies.push(s), ...o }); t.replies = replies; return t; };
const lines = (t) => t.buf.map((r) => t.lineText(r));
const at = (t, x, y) => t.buf[y].cells[x];

test('text, wrapping and the cursor', () => {
  const t = term(10, 3);
  t.write('hello\r\nworld');
  assert.deepEqual(lines(t), ['hello', 'world', '']);
  assert.deepEqual([t.cursor().x, t.cursor().y], [5, 1]);
  t.write('\r\n0123456789');
  assert.equal(t.cursor().x, 9); assert.equal(t.cursor().pending, true, 'the cursor waits at the edge');
  t.write('X');
  assert.deepEqual(lines(t), ['world', '0123456789', 'X'], 'wraps and scrolls');
  assert.equal(t.sb.length, 1); assert.equal(t.lineText(t.sb[0]), 'hello');
  assert.equal(t.buf[1].wrap, true);
  t.write('\x1b[?7l\r\n0123456789AB');
  assert.equal(lines(t)[2], '012345678B', 'no wrapping: the last cell is written over');
});

test('cursor movement, erasing and editing', () => {
  const t = term(10, 4);
  t.write('abcdefghij\r\nklmnopqrst\x1b[1;5H');
  assert.deepEqual([t.cursor().x, t.cursor().y], [4, 0]);
  t.write('\x1b[K'); assert.equal(lines(t)[0], 'abcd');
  t.write('\x1b[2;3H\x1b[1K'); assert.equal(lines(t)[1], '   nopqrst');
  t.write('\x1b[2;1H\x1b[2P'); assert.equal(lines(t)[1], ' nopqrst');
  t.write('\x1b[3@'); assert.equal(lines(t)[1], '    nopqrs');
  t.write('\x1b[2;2H\x1b[4X'); assert.equal(lines(t)[1], '     opqrs', 'erase 4 from the second cell');
  t.write('\x1b[H\x1b[2J'); assert.deepEqual(lines(t), ['', '', '', '']);
  t.write('\x1b[5;20H'); assert.deepEqual([t.cursor().x, t.cursor().y], [9, 3], 'clamped to the screen');
  t.write('\x1b[2A\x1b[3D'); assert.deepEqual([t.cursor().x, t.cursor().y], [6, 1]);
  t.write('\x1b[10G\x1b[2d'); assert.deepEqual([t.cursor().x, t.cursor().y], [9, 1]);
  t.write('\x1b[H\tA\tB'); assert.equal(lines(t)[0], '        A'.slice(0, 9) + 'B', 'tab stops every 8');
  t.write('\x1b[3;1Hx\x1b7\x1b[4;4Hy\x1b8z'); assert.equal(lines(t)[2], 'xz', 'save and restore the cursor');
  t.write('\x1b[1;1H\x1b[4b'); assert.equal(lines(t)[0].slice(0, 4), 'zzzz', 'repeat the last character');
});

test('scroll regions, inserting and deleting lines', () => {
  const t = term(5, 5);
  t.write('1\r\n2\r\n3\r\n4\r\n5');
  t.write('\x1b[2;4r'); assert.deepEqual([t.cursor().x, t.cursor().y], [0, 0], 'setting a region homes the cursor');
  t.write('\x1b[4;1H\n'); assert.deepEqual(lines(t), ['1', '3', '4', '', '5'], 'only the region scrolls');
  assert.equal(t.sb.length, 0, 'a region never feeds the scrollback');
  t.write('\x1b[2;1H\x1bM'); assert.deepEqual(lines(t), ['1', '', '3', '4', '5'], 'reverse index at the top of the region');
  t.write('\x1b[3;1H\x1b[L'); assert.deepEqual(lines(t), ['1', '', '', '3', '5']);
  t.write('\x1b[2;1H\x1b[2M'); assert.deepEqual(lines(t), ['1', '3', '', '', '5']);
  t.write('\x1b[r\x1b[5;1H\n'); assert.deepEqual(lines(t), ['3', '', '', '5', ''], 'region reset: the whole screen scrolls');
  t.write('\x1b[2S'); assert.deepEqual(lines(t), ['', '5', '', '', '']);
  t.write('\x1b[T'); assert.deepEqual(lines(t), ['', '', '5', '', '']);
});

test('colors and styles', () => {
  const t = term(30, 2);
  t.write('\x1b[1;31mR\x1b[0;38;5;208mO\x1b[38;2;1;2;3mT\x1b[48:2::10:20:30mC\x1b[4:3;7mU\x1b[m.');
  const c = (i) => at(t, i, 0).a;
  assert.equal(c(0).b, true); assert.equal(c(0).fg, 1);
  assert.equal(c(1).b, false); assert.equal(c(1).fg, 208);
  assert.equal(c(2).fg, '#010203');
  assert.equal(c(3).bg, '#0a141e'); assert.equal(c(3).fg, '#010203');
  assert.equal(c(4).u, 3); assert.equal(c(4).v, true);
  assert.equal(c(5).fg, null); assert.equal(c(5).u, 0);
  assert.equal(c(0), at(t, 0, 0).a); assert.ok(c(5) === at(t, 6, 0).a, 'looks are shared');
  t.write('\x1b[94;103mB\x1b[39;49m');
  assert.deepEqual([at(t, 6, 0).a.fg, at(t, 6, 0).a.bg], [12, 11]);
  t.write('\x1b[44m\x1b[2K'); assert.equal(at(t, 0, 0).a.bg, 4, 'erasing paints the background (as xterm)');
  assert.equal(vtPalette(196), '#ff0000'); assert.equal(vtPalette(244), '#808080'); assert.equal(vtPalette(16), '#000000');
});

test('wide letters, emoji and joining marks', () => {
  const t = term(6, 2);
  assert.equal(vtWidth('中'.codePointAt(0)), 2); assert.equal(vtWidth('😀'.codePointAt(0)), 2); assert.equal(vtWidth(0x301), 0); assert.equal(vtWidth('a'.codePointAt(0)), 1);
  t.write('a中😀');
  assert.equal(t.cursor().x, 5);
  assert.deepEqual(t.buf[0].cells.map((c) => c.w), [1, 2, 0, 2, 0, 1]);
  t.write('e\u0301'); assert.equal(at(t, 5, 0).c, 'e\u0301', 'the accent joins the e');
  t.write('\r\n12345中'); assert.deepEqual(lines(t), ['12345', '中'], 'a wide letter that does not fit goes to the next line');
  assert.equal(t.buf[0].wrap, true); assert.deepEqual([t.cursor().x, t.cursor().y], [2, 1]);
  const u = term(6, 1); u.write('中中\x1b[1;2HX'); assert.equal(u.lineText(u.buf[0]), ' X中', 'writing over half of a wide letter blanks it');
  const v = term(4, 1); v.write('\ud83d'); v.write('\ude00'); assert.equal(at(v, 0, 0).c, '😀', 'a character split between two writes');
});

test('the alternate screen keeps the main one', () => {
  const t = term(10, 3);
  t.write('shell$ vim\r\n');
  t.write('\x1b[?1049h\x1b[H\x1b[2Jfull screen');
  assert.equal(t.modes.alt, true); assert.deepEqual(lines(t), ['full scree', 'n', '']);
  t.write('\x1b[?1049l');
  assert.deepEqual(lines(t), ['shell$ vim', '', '']); assert.deepEqual([t.cursor().x, t.cursor().y], [0, 1], 'the cursor is back too');
  t.write('\x1b[?1049h'); assert.deepEqual(lines(t), ['', '', ''], 'and the alternate screen starts empty');
});

test('answers to programs that ask', () => {
  const t = term(80, 24, { colors: () => ({ fg: '#d0d0d0', bg: '#101020', cursor: '#ffffff' }), cell: () => ({ w: 9, h: 18 }) });
  t.write('\x1b[5;7H\x1b[6n\x1b[c\x1b[>c\x1b[5n\x1b]11;?\x07\x1b]10;?\x1b\\\x1b[18t\x1b[14t\x1b[?2004$p\x1b[?2004h\x1b[?2004$p\x1b[?996n\x1bP$qm\x1b\\');
  assert.deepEqual(t.replies, ['\x1b[5;7R', '\x1b[?62;22c', '\x1b[>0;276;0c', '\x1b[0n', '\x1b]11;rgb:1010/1010/2020\x1b\\', '\x1b]10;rgb:d0d0/d0d0/d0d0\x1b\\',
    '\x1b[8;24;80t', '\x1b[4;432;720t', '\x1b[?2004;2$y', '\x1b[?2004;1$y', '\x1b[?997;1n', '\x1bP1$r0m\x1b\\']);
  assert.equal(t.modes.paste, true);
  let title = ''; const u = term(10, 2, { title: (s) => { title = s; } }); u.write('\x1b]0;my title\x07\x1b]2;two\x1b\\'); assert.equal(title, 'two');
  let clip = ''; const w = term(10, 2, { clipboard: (s) => { clip = s; } }); w.write('\x1b]52;c;aGVsbG8gd29ybGQ=\x07'); assert.equal(clip, 'hello world');
});

test('the parser never shows a sequence as text', () => {
  const t = term(30, 3);
  t.write('a\x1b[38;5;1;2;3;4;5;6;7;8;9;10;11;12;13;14;15;16mb\x1b[?25l\x1b[?12;25h\x1b]8;;http://x\x07c\x1b]8;;\x07\x1bP+q544e\x1b\\\x1b_hidden\x1b\\d\x1b(0lqk\x1b(Be');
  assert.equal(lines(t)[0], 'abcd┌─┐e');
  t.write('\x1b[1;'); t.write('31'); t.write('mR');
  assert.equal(at(t, 8, 0).a.fg, 1, 'a sequence split between writes');
  t.write('\x1b[?1;2$|z\x1b[99999999999Cq'); assert.ok(!lines(t)[0].includes('['));
  const before = JSON.stringify(lines(t));
  t.write('\x18\x1a\x7f'); assert.equal(JSON.stringify(lines(t)), before);
  const big = term(80, 24);
  const junk = Array.from({ length: 20000 }, (_, i) => String.fromCharCode((i * 7919) % 160)).join('');
  big.write(junk); big.write('\x1b[m\x1b[?1049l\x1b[r\x1b[H'); assert.equal(big.buf.length, 24);
});

test('resizing keeps what is on the screen', () => {
  const t = term(10, 4);
  t.write('1\r\n2\r\n3\r\n4');
  t.resize(10, 2); assert.deepEqual(lines(t), ['3', '4']); assert.equal(t.sb.length, 2); assert.equal(t.cursor().y, 1);
  t.resize(10, 4); assert.deepEqual(lines(t), ['1', '2', '3', '4'], 'lines come back from the scrollback');
  t.resize(4, 4); t.write('\x1b[1;1Habcdefg'); assert.deepEqual(lines(t).slice(0, 2), ['abcd', 'efg']);
  const u = term(10, 5); u.write('top'); u.resize(10, 3); assert.deepEqual(lines(u), ['top', '', ''], 'empty lines under the cursor go first');
  const w = term(6, 2); w.write('ab中'); w.resize(3, 2); assert.equal(w.lineText(w.buf[0]), 'ab', 'half a wide letter is not kept');
});

test('keys', () => {
  const k = (key, mods = {}, modes = {}) => vtKey({ key, ...mods }, modes);
  assert.equal(k('ArrowUp'), '\x1b[A'); assert.equal(k('ArrowUp', {}, { appCursor: true }), '\x1bOA');
  assert.equal(k('ArrowLeft', { ctrlKey: true }), '\x1b[1;5D'); assert.equal(k('ArrowRight', { shiftKey: true, altKey: true }), '\x1b[1;4C');
  assert.equal(k('Enter'), '\r'); assert.equal(k('Enter', { shiftKey: true }), '\x1b\r', 'Shift+Enter: a new line in claude');
  assert.equal(k('Backspace'), '\x7f'); assert.equal(k('Backspace', { altKey: true }), '\x1b\x7f'); assert.equal(k('Tab', { shiftKey: true }), '\x1b[Z');
  assert.equal(k('c', { ctrlKey: true }), '\x03'); assert.equal(k('D', { ctrlKey: true, shiftKey: true }), '\x04'); assert.equal(k('[', { ctrlKey: true }), '\x1b'); assert.equal(k(' ', { ctrlKey: true }), '\x00');
  assert.equal(k('b', { altKey: true, code: 'KeyB' }), '\x1bb'); assert.equal(k('∫', { altKey: true, code: 'KeyB' }), '\x1bb', 'Option on a Mac works as Meta');
  assert.equal(k('F1'), '\x1bOP'); assert.equal(k('F5'), '\x1b[15~'); assert.equal(k('PageDown'), '\x1b[6~'); assert.equal(k('Delete', { ctrlKey: true }), '\x1b[3;5~');
  assert.equal(k('a'), null, 'typing comes through the text input'); assert.equal(k('v', { metaKey: true }), null); assert.equal(k('Shift'), null);
  assert.equal(k('@', { ctrlKey: true, altKey: true, altGraph: true }), null, 'AltGr letters are typed, not sent as Ctrl');
  assert.equal(vtPaste('a\nb\r\nc', {}), 'a\rb\rc');
  assert.equal(vtPaste('x\x1b[201~y', { paste: true }), '\x1b[200~xy\x1b[201~');
  assert.equal(vtMouse('wheel', 1, 4, 2, null, { mouse: 1000, mouseSgr: true }), '\x1b[<65;5;3M');
  assert.equal(vtMouse('up', 0, 0, 0, null, { mouse: 1000, mouseSgr: true }), '\x1b[<0;1;1m');
  assert.equal(vtMouse('down', 0, 0, 0, null, { mouse: 1000 }), '\x1b[M !!');
  assert.equal(vtMouse('move', -1, 0, 0, null, { mouse: 1000 }), '');
  assert.equal(vtMouse('down', 0, 0, 0, null, {}), '');
});

test('selecting: what lies between two places', () => {
  const t = term(10, 6);
  t.write('one two\r\n0123456789abcde\r\n  end');
  const L = t.buf, whole = (a, b) => vtCopy(L, { line: a[0], col: a[1] }, { line: b[0], col: b[1] });
  assert.equal(whole([0, 4], [0, 7]), 'two');
  assert.equal(whole([0, 7], [0, 4]), 'two', 'made backwards');
  assert.equal(whole([0, 0], [0, 10]), 'one two', 'the empty cells after it don’t count');
  assert.equal(whole([0, 0], [0, 4]), 'one ', '…but a space in the line does');
  assert.equal(whole([0, 4], [3, 5]), 'two\n0123456789abcde\n  end', 'a wrapped line has no break in it');
  assert.equal(whole([0, 0], [5, 10]), 'one two\n0123456789abcde\n  end\n\n');
  assert.equal(whole([3, 0], [9, 0]).trimEnd(), '  end', 'lines that aren’t there');
  const s = term(10, 2); s.write('a\r\nb\r\nc'); assert.equal(vtCopy(s.sb.concat(s.buf), { line: 0, col: 0 }, { line: 2, col: 1 }), 'a\nb\nc', 'with what scrolled away');
  const w = term(5, 3); w.write('abcd中文'); assert.equal(vtCopy(w.buf, { line: 0, col: 0 }, { line: 1, col: 4 }), 'abcd中文', 'a wide letter that didn’t fit at the edge leaves no space');
});

test('selecting: words and lines', () => {
  const t = term(20, 6), L = t.buf;
  t.write('see (https://a.example/x?y=1&z=2). ok\r\n中文 "it" ~/a-b.txt: │x│');
  const word = (line, col) => { const w = vtWordAt(L, line, col); return w && vtCopy(L, w[0], w[1]); };
  assert.equal(word(0, 1), 'see');
  assert.equal(word(0, 9), 'https://a.example/x?y=1&z=2', 'an address, over the edge of the window');
  assert.equal(word(1, 3), 'https://a.example/x?y=1&z=2', '…from its other row too');
  assert.equal(word(0, 4), '(', 'a bracket is its own');
  assert.equal(word(0, 3), null, 'nothing at a space'); assert.equal(word(5, 3), null); assert.equal(word(9, 0), null);
  assert.equal(word(2, 0), '中文'); assert.equal(word(2, 3), '中文', 'the second half of a wide letter');
  assert.equal(word(2, 6), 'it');
  assert.equal(word(2, 12), '~/a-b.txt', 'without the colon after it');
  const l = vtLineAt(L, 1); assert.equal(vtCopy(L, l[0], l[1]), 'see (https://a.example/x?y=1&z=2). ok');
});

// ---- The same screen as a real terminal ----
const TMUX = spawnSync('tmux', ['-V']).status === 0;
function record(cmd, keys, { cols = 80, rows = 24, wait = 1500, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-')), sock = path.join(dir, 's'), out = path.join(dir, 'out.bin');
  const tm = (...a) => execFileSync('tmux', ['-S', sock, '-f', '/dev/null', ...a], { encoding: 'utf8', env: { ...process.env, ...env } });
  try {
    tm('new-session', '-d', '-x', String(cols), '-y', String(rows), 'sleep 0.6; exec ' + cmd);
    tm('set', '-g', 'status', 'off');
    tm('set', '-g', 'default-terminal', 'xterm-256color');
    tm('resize-window', '-x', String(cols), '-y', String(rows));
    tm('pipe-pane', '-o', 'cat > ' + out);
    execFileSync('sleep', [String(wait / 1000)]);
    for (const k of keys) {
      if (typeof k === 'number') execFileSync('sleep', [String(k / 1000)]);
      else tm('send-keys', ...k);
    }
    execFileSync('sleep', ['0.6']);
    const screen = tm('capture-pane', '-p', '-N').split('\n').slice(0, rows).map((l) => l.replace(/\s+$/, ''));
    const size = tm('display', '-p', '#{pane_width}x#{pane_height}').trim();
    const cursor = tm('display', '-p', '#{cursor_x},#{cursor_y}').trim().split(',').map(Number);
    return { bytes: fs.readFileSync(out), screen, size, cursor };
  } finally {
    try { tm('kill-server'); } catch (e) { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function replay(rec, cols, rows) {
  const t = vtTerm({ cols, rows }), dec = new TextDecoder('utf-8');
  t.write(dec.decode(rec.bytes, { stream: false }));
  return t;
}
function same(name, rec, cols = 80, rows = 24) {
  assert.equal(rec.size, cols + 'x' + rows, name + ': tmux used the size asked for');
  assert.ok(rec.bytes.length > 50, name + ': the program wrote something');
  const t = replay(rec, cols, rows), mine = lines(t);
  for (let i = 0; i < rows; i++) assert.equal(mine[i], rec.screen[i] || '', `${name}: line ${i + 1}`);
  return t;
}
const sample = (dir) => { const f = path.join(dir, 'notes.txt'); fs.writeFileSync(f, Array.from({ length: 120 }, (_, i) => `line ${i + 1}: ` + 'the quick brown fox '.repeat(1 + (i % 4))).join('\n')); return f; };
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vt-files-'));

test('vim draws the same screen', { skip: !TMUX || spawnSync('vim', ['--version']).status !== 0 }, () => {
  const f = sample(DIR);
  const rec = record(`vim -u NONE -N -i NONE -c 'syntax on' -c 'set number' ${f}`, [['G'], 200, ['k', 'k', 'd', 'd'], 200, [':', '1', '0', 'Enter'], 200, ['o', 'n', 'e', 'w', ' ', '中', '文', 'Escape'], 200, ['Escape']], { env: { LANG: 'C.UTF-8' } });
  same('vim', rec);
});

test('less draws the same screen', { skip: !TMUX }, () => {
  const f = sample(DIR);
  const rec = record(`less -R ${f}`, [['Space'], 200, ['/', 'f', 'o', 'x', 'Enter'], 300, ['G'], 200, ['g']]);
  same('less', rec);
});

test('nano draws the same screen', { skip: !TMUX || spawnSync('nano', ['--version']).status !== 0 }, () => {
  const f = sample(DIR);
  const rec = record(`nano -I ${f}`, [['C-v'], 200, ['a', 'b', 'c'], 200, ['C-w'], 200, ['C-c']]);
  same('nano', rec);
});

test('top draws the same screen', { skip: !TMUX }, () => {
  const rec = record('top -d 0.5', [400]);
  const t = replay(rec, 80, 24), mine = lines(t);
  // top keeps changing its numbers: compare the lines that stay the same
  // (its header and the column names) and check the layout.
  const head = rec.screen.findIndex((l) => /PID\s+USER/.test(l));
  assert.ok(head > 0, 'top showed its columns');
  assert.equal(mine[head], rec.screen[head]);
  assert.match(mine[0], /^top - /);
});

test('bash with colors and a long line draws the same screen', { skip: !TMUX }, () => {
  const rec = record('bash --norc --noprofile', [['PS1="\\[\\e[1;32m\\]me@home\\[\\e[0m\\]:\\w\\$ "', 'Enter'], 200, ['printf "\\e[31mred\\e[0m \\e[48;5;27mblue\\e[0m %s\\n" ' + 'x'.repeat(120), 'Enter'], 200,
    ['ls --color=always / | head -5', 'Enter'], 300, ['echo 中文 ✻ ⏺ ⎿ done', 'Enter'], 200, ['for i in 1 2 3; do echo $i; done', 'Enter'], 200, ['clear', 'Enter'], 200, ['echo after clear', 'Enter']], { env: { LANG: 'C.UTF-8' } });
  same('bash', rec);
});

test('claude draws the same screen', { skip: !TMUX || spawnSync('claude', ['--version']).status !== 0 }, () => {
  const rec = record('claude', [2500, ['/'], 800, ['h', 'e'], 800], { wait: 4000, env: { LANG: 'C.UTF-8' } });
  const t = same('claude', rec);
  assert.ok(lines(t).some((l) => /claude|Claude/.test(l)), 'its screen is there');
});

test('vim’s questions about keys get no answer: one that comes after vim has quit would be typed into the shell', () => {
  const t = term();
  for (const k of ['6b36', '4632', '2531', '544e;436f']) t.write('\x1bP+q' + k + '\x1b\\');
  assert.deepEqual(t.replies, []);
  t.write('\x1bP$qm\x1b\\ok'); assert.deepEqual(t.replies, ['\x1bP1$r0m\x1b\\'], 'other questions still do');
});

test('the copy in script.js is identical to web/vt.js', () => {
  const mod = fs.readFileSync(new URL('../web/vt.js', import.meta.url), 'utf8');
  const lib = mod.slice(mod.indexOf('// ---- Terminal (vt) ----'), mod.indexOf('// ---- end of the copied block ----')).trim();
  const script = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
  const a = script.indexOf('// ---- vt (copy of web/vt.js'), b = script.indexOf('// ---- end vt ----');
  assert.ok(a > 0 && b > a, 'markers found in script.js');
  assert.equal(script.slice(script.indexOf('\n', a) + 1, b).split('\n').map((l) => l.replace(/^ {2}/, '')).join('\n').trim(), lib);
});
