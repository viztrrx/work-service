// Colors for code (web/code-colors.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { codeParts, codeLang, indentParts } from '../web/code-colors.js';

const SAMPLES = {
  js: "// tip\nimport fs from 'fs';\nconst MAX_TIP = 0x1F, re = /a\\/[/]b/gi, half = total / 2 / n;\nclass Bill extends Base {\n  async add(x) { return `Hi ${x.name + `in ${y}`} \\n!`; }\n}\nconst b = new Bill(1.5e3, \"it's\", null);\nreturn <div className=\"x\">ok</div>;",
  py: '@app.route("/")\ndef tip(total: float, *, rate=0.2) -> str:\n    """Works out\n    the tip."""\n    # note\n    if total > 1_000 and not None:\n        return f"{total * rate:.2f}\\n"\n',
  html: '<!DOCTYPE html>\n<!-- hi -->\n<div class="a b" id=x hidden>Tom &amp; "Jo" don\'t</div>\n<style>.a:hover > b { color: #fff; margin: 0 1.5em }</style>\n<script>const a = 1 < 2;</script>',
  css: '@media (min-width: 700px) {\n  .card[data-x="1"], a:hover { color: var(--main); background: url("a.png") #1e1e1e; margin: -4px auto !important; }\n}\n:root { --main: red; }',
  json: '{ "a": [1, -2.5e3, true, null], "b\\"c": "d" }',
  cpp: '#include <stdio.h>\nint main(void) {\n  /* x */\n  printf("%d\\n", 42);\n  return 0;\n}',
  java: 'public class Main {\n  @Override\n  public static void main(String[] args) { System.out.println("hi"); }\n}',
  sh: '#!/bin/bash\n# go\nfor f in *.txt; do echo "$f" | grep -i --color x; done\nNAME=x npm run build',
  sql: "SELECT id, COUNT(*) FROM users WHERE name = 'O''Neil' -- who\nORDER BY id LIMIT 5;",
  yaml: '# conf\nname: "x"\non:\n  push: true\n  - run: npm test\n[main]\nport = 80',
  go: 'package main\nfunc main() { s := `raw`; fmt.Println(s, 3) }', rust: "fn main() { let x: &'a str = \"y\"; println!(\"{}\", x); }", php: '<?php $a = 1; echo "x"; ?>', ruby: 'def hi(name)\n  puts :ok, @x # c\nend',
  cs: 'public async Task<int> Run() { var s = $"a{b}"; return 1; }', swift: 'func hi() -> String { guard let x = y else { return "" } }', kotlin: 'fun main() { val x = 1 }', diff: '--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same', md: '# T\n- `x` **b**\n```js\na\n```\n'
};
const kindOf = (text, lang, word) => { let at = 0; const want = text.indexOf(word); assert.ok(want >= 0, word); for (const [k, v] of codeParts(text, lang)) { if (want < at + v.length) return k; at += v.length; } return null; };

test('the text is never changed, also while it is still being written', () => {
  for (const [lang, text] of Object.entries(SAMPLES)) {
    for (let i = 0; i <= text.length; i++) assert.equal(codeParts(text.slice(0, i), lang).map((p) => p[1]).join(''), text.slice(0, i), lang + ' ' + i);
    for (const other of Object.keys(SAMPLES)) assert.equal(codeParts(text, other).map((p) => p[1]).join(''), text);
  }
  for (const v of ['', null, undefined]) assert.deepEqual(codeParts(v, 'js'), []);
  assert.deepEqual(codeParts("don't touch", 'txt'), [['', "don't touch"]]);
});

test('JavaScript', () => {
  const k = (w) => kindOf(SAMPLES.js, 'javascript', w);
  assert.deepEqual(['// tip', 'import', "'fs'", 'const', 'MAX_TIP', '0x1F', '/a\\/', 'Bill', 'extends', 'Base', 'add', 'return', 'x.name', '\\n!', '1.5e3', "it's", 'null', 'div', 'className'].map(k),
    ['com', 'ctl', 'str', 'kw', 'con', 'num', 're', 'ty', 'kw', 'ty', 'fn', 'ctl', 'var', 'esc', 'num', 'str', 'kw', 'tag', 'var']);
  assert.equal(k(' / 2 / n'), '', 'dividing isn’t a regular expression');
  assert.equal(kindOf('const a = [x].map((y) => y / 2);', 'ts', 'map'), 'fn');
  assert.equal(kindOf('a.default.class', 'js', 'class'), 'var');
  assert.equal(kindOf('const m: Map<string, number> = x;', 'ts', 'string'), 'ty');
  assert.deepEqual(codeParts('`a${b({ c: "}" })}d`', 'js').map((p) => p[0]), ['str', 'kw', 'fn', 'b1', 'b2', '', 'var', '', 'str', '', 'b2', 'b1', 'kw', 'str']);
});

test('Python, HTML, CSS and the rest', () => {
  const k = (lang, w) => kindOf(SAMPLES[lang], lang, w);
  assert.deepEqual(['@app', 'def', 'tip', 'float', 'the tip', '# note', '1_000', 'None', 'return', 'f"{', 'rate:.2f', 'if'].map((w) => k('py', w)), ['fn', 'kw', 'fn', 'ty', 'str', 'com', 'num', 'kw', 'ctl', 'str', 'var', 'ctl']);
  assert.deepEqual(['<!--', 'div', 'class', '"a b"', 'x hidden', 'hidden', 'Tom', '&amp;', "don't", '.a:hover', 'color', '#fff', '1.5em', 'const'].map((w) => k('html', w)), ['com', 'tag', 'att', 'str', 'str', 'att', '', 'kw', '', 'sel', 'att', 'str', 'num', 'kw']);
  assert.deepEqual(['@media', '.card', 'a:hover', 'color', 'var(', '--main)', '#1e1e1e', '-4px', '!important', '--main: red', 'red'].map((w) => k('css', w)), ['ctl', 'sel', 'sel', 'att', 'fn', 'att', 'str', 'num', 'kw', 'att', 'str']);
  assert.deepEqual(['"a"', '-2.5e3', 'true', '"d"'].map((w) => k('json', w)), ['var', 'num', 'kw', 'str']);
  assert.deepEqual(['#include', '<stdio', 'int', 'main', '/* x', 'printf', '%d', '42', 'return'].map((w) => k('cpp', w)), ['ctl', 'str', 'kw', 'fn', 'com', 'fn', 'str', 'num', 'ctl']);
  assert.deepEqual(['public', 'Main', '@Override', 'String', 'println'].map((w) => k('java', w)), ['kw', 'ty', 'ty', 'ty', 'fn']);
  assert.deepEqual(['# go', 'for', 'echo', '"$f"', 'grep', ' -i', 'npm'].map((w) => k('sh', w)), ['com', 'ctl', 'fn', 'str', 'fn', 'att', '']);
  assert.deepEqual(['SELECT', 'COUNT', "'O''", '-- who', '5'].map((w) => k('sql', w)), ['kw', 'fn', 'str', 'com', 'num']);
  assert.deepEqual(['# conf', 'name', '"x"', 'true', 'port'].map((w) => k('yaml', w)), ['com', 'var', 'str', 'kw', 'var']);
  assert.deepEqual(['-old', '+new', '@@'].map((w) => k('diff', w)), ['del', 'add', 'kw']);
});

test('brackets by depth, and indent steps', () => {
  const b = (text, lang) => codeParts(text, lang).filter((p) => /^b\d$/.test(p[0])).map((p) => p[1] + p[0][1]).join(' ');
  assert.equal(b('f([{ (1) }])', 'js'), '(1 [2 {3 (1 )1 }3 ]2 )1');
  assert.equal(b('f(")") ]', 'js'), '(1 )1'); assert.equal(b('f([1)', 'js'), '');
  assert.equal(b('<p>(hi)</p><script>f(1)</script>', 'html'), '(1 )1'); assert.equal(b('(a)', 'md'), '');
  assert.deepEqual(indentParts(codeParts('a:\n    b\n\n        c', 'py')).filter((p) => p[0] === 'in').map((p) => p[1].length), [4, 4, 4]);
  for (const [lang, text] of Object.entries(SAMPLES)) assert.equal(indentParts(codeParts(text, lang)).map((p) => p[1]).join(''), text);
});

test('a block without a language is recognised, or left alone', () => {
  assert.equal(codeLang('', 'const a = 1;'), 'js'); assert.equal(codeLang('', 'def f(x):\n  return x'), 'py'); assert.equal(codeLang('', '{"a": 1}'), 'json');
  assert.equal(codeLang('', '<!doctype html><p>x'), 'html'); assert.equal(codeLang('', "It's 5 o'clock, class of 2026"), ''); assert.equal(codeLang('text', 'const a = 1;'), ''); assert.equal(codeLang('TSX', ''), 'js');
});

test('long and strange input stays quick', () => {
  const big = { js: SAMPLES.js.repeat(200), css: 'a{b:c}'.repeat(8000), html: SAMPLES.html.repeat(200), odd: 'x '.repeat(30000), open: '`${'.repeat(9000), brackets: '['.repeat(40000), digits: '1_'.repeat(20000), quotes: '"\\'.repeat(20000), lt: '<'.repeat(40000), dash: 'a-'.repeat(20000), spaces: ' '.repeat(40000) };
  for (const [name, text] of Object.entries(big)) for (const lang of ['js', 'css', 'html', 'py', 'yaml', 'sh', 'md', 'sql', 'json']) {
    const t = performance.now(); codeParts(text, lang); const ms = performance.now() - t;
    assert.ok(ms < 700, name + ' as ' + lang + ': ' + Math.round(ms) + ' ms');
  }
});

test('script.js carries an identical copy of web/code-colors.js', () => {
  const mod = fs.readFileSync(new URL('../web/code-colors.js', import.meta.url), 'utf8');
  const lib = mod.slice(mod.indexOf('// ---- Code colors ----'), mod.indexOf('// ---- end of the copied block ----')).trim();
  const script = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
  const a = script.indexOf('// ---- code-colors (copy of web/code-colors.js'), b = script.indexOf('// ---- end code-colors ----');
  assert.ok(a > 0 && b > a, 'markers found in script.js');
  assert.equal(script.slice(script.indexOf('\n', a) + 1, b).split('\n').map((l) => l.replace(/^ {2}/, '')).join('\n').trim(), lib);
});
