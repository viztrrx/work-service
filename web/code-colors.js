// Colors for code in Ask AI's answers and file previews, like VS Code's
// default themes. codeParts(text, lang) cuts the text into [kind, text] pieces;
// joined, they are always exactly the text again.
//
// This is the tested original; script.js carries an identical copy (one file, no
// imports), kept in step by tests/code-colors.test.mjs.

// ---- Code colors ----
// Kinds: com comment, str string, esc escape, num number, kw keyword, ctl control
// flow, b1 b2 b3 brackets by depth, fn function, ty type, var name, con CONSTANT, re regular expression,
// tag / att markup, sel CSS selector, pun quiet punctuation, add / del diff lines,
// '' plain.
const CODE_LANGS = { javascript: 'js', mjs: 'js', cjs: 'js', node: 'js', jsx: 'js', typescript: 'js', ts: 'js', tsx: 'js', python: 'py', python3: 'py', pyw: 'py', htm: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', xhtml: 'html',
  scss: 'css', less: 'css', jsonc: 'json', json5: 'json', webmanifest: 'json', sh: 'sh', bash: 'sh', shell: 'sh', zsh: 'sh', console: 'sh', yml: 'yaml', toml: 'yaml', ini: 'yaml', cfg: 'yaml', conf: 'yaml', env: 'yaml',
  'c++': 'cpp', cc: 'cpp', cxx: 'cpp', h: 'cpp', hpp: 'cpp', c: 'cpp', arduino: 'cpp', ino: 'cpp', 'c#': 'cs', csharp: 'cs', golang: 'go', rs: 'rust', kt: 'kotlin', kts: 'kotlin', rb: 'ruby', patch: 'diff', markdown: 'md', mysql: 'sql', postgresql: 'sql', postgres: 'sql', sqlite: 'sql', ps1: 'sh', powershell: 'sh', r: 'py' };
const codeSet = (s) => new Set(s.split(' '));
const CTL = 'if else for while do switch case default break continue return try catch finally throw goto';
const CODE_WORDS = {
  js: [CTL + ' import export from as await yield with', 'const let var function class extends new this super typeof instanceof in of void delete async static get set null undefined true false NaN Infinity interface type enum implements private public protected readonly abstract declare namespace keyof satisfies is infer debugger', 'string number boolean any unknown never object symbol bigint'],
  py: ['if elif else for while break continue return try except finally raise with as import from pass yield await assert match case del', 'def class lambda and or not in is None True False global nonlocal async self cls', 'int str float bool list dict set tuple bytes object type range Exception'],
  java: [CTL + ' import package assert yield', 'class interface enum extends implements new this super instanceof null true false public private protected static final abstract synchronized volatile transient native throws record sealed permits var void int long short byte char float double boolean', ''],
  cpp: [CTL + ' co_await co_return co_yield', 'class struct union enum namespace using template typename new delete this nullptr NULL true false public private protected virtual override final static const constexpr inline extern volatile mutable explicit friend operator sizeof typedef auto register signed unsigned void int long short char float double bool wchar_t noexcept static_cast dynamic_cast const_cast reinterpret_cast', 'string vector map set size_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t'],
  cs: [CTL + ' foreach using yield await', 'class struct interface enum namespace new this base null true false public private protected internal static readonly const abstract virtual override sealed partial async in out ref is as typeof var void int long short byte char float double decimal bool string object get set init record where params delegate event', ''],
  go: ['if else for switch case default break continue return goto fallthrough select defer go range import package', 'func var const type struct interface map chan nil true false iota', 'string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error any'],
  rust: ['if else for while loop match break continue return await use in', 'fn let mut const static struct enum trait impl type pub mod crate self super where as ref move async dyn unsafe extern true false', 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str'],
  swift: [CTL + ' guard import defer repeat where await', 'func let var class struct enum protocol extension init deinit self super nil true false static public private fileprivate internal open override mutating lazy weak in is as inout async throws some any', ''],
  kotlin: [CTL + ' when import package', 'fun val var class object interface data sealed enum override open abstract private public internal protected companion init this super null true false is as in out by lazy suspend inline const constructor', ''],
  php: [CTL + ' foreach endif endforeach endwhile elseif include require include_once require_once use yield match', 'function fn class interface trait extends implements new public private protected static final abstract const echo print array null true false namespace as instanceof isset unset empty global var int string bool float void', ''],
  ruby: ['if elsif else unless case when while until for break next return begin rescue ensure raise end do then yield require require_relative in redo retry', 'def class module self super nil true false and or not attr_accessor attr_reader attr_writer include extend new lambda proc alias', ''],
  sh: ['if then elif else fi for while until do done case esac in return break continue exit', 'function local export declare readonly unset set source alias true false', ''],
  sql: ['', 'select from where and or not in is null insert into values update set delete create table drop alter add column primary key foreign references unique index view join left right inner outer full cross on as group by order having limit offset union all distinct case when then else end exists between like default constraint check if begin commit rollback with returning asc desc true false cascade', 'int integer bigint smallint text varchar char boolean date timestamp datetime decimal numeric real float double serial uuid json jsonb blob']
};
const CODE_END = '(?![\\s\\S])';
const Q2 = '"(?:\\\\[\\s\\S]|[^"\\\\\\n])*"?', Q1 = "'(?:\\\\[\\s\\S]|[^'\\\\\\n])*'?";
const BLOCK_COM = '/\\*[\\s\\S]*?(?:\\*/|' + CODE_END + ')', NUM = '(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\\d[\\d_]*)?\\.?\\d[\\d_]*(?:[eE][+-]?\\d+)?)[a-zA-Z%]{0,4}\\b';
const WORD = '[A-Za-z_$\\u00a1-\\uffff][\\w$\\u00a1-\\uffff]*';
const codeRules = (list) => ({ kinds: list.map((r) => r[0]), re: new RegExp(list.map((r) => '(' + r[1] + ')').join('|'), 'gm') });
const slashes = [['com', '//.*'], ['com', BLOCK_COM]], hash = [['com', '#.*']], rest = [['num', NUM], ['word', WORD]];
const CODE_RULES = {
  js: codeRules([...slashes, ['tpl', '`'], ['str', Q2], ['str', Q1], ['jsx', '</?(?:[A-Za-z][\\w.-]*)?(?=[\\s/>])'], ['re', '/(?![/*])(?:\\\\.|\\[(?:\\\\.|[^\\]\\\\\\n])*\\]|[^/\\\\\\n[])+/[a-z]*'], ['ty', '@' + WORD], ...rest]),
  py: codeRules([...hash, ['str', '[rbfuRBFU]{0,2}(?:"""[\\s\\S]*?(?:"""|' + CODE_END + ")|'''[\\s\\S]*?(?:'''|" + CODE_END + '))'], ['str', '[rbfuRBFU]{0,2}(?:' + Q2 + '|' + Q1 + ')'], ['fn', '^[ \\t]*@[\\w.]+'], ...rest]),
  cpp: codeRules([...slashes, ['ctl', '^[ \\t]*#[ \\t]*\\w+'], ['str', '<[\\w./+-]+\\.?\\w*>(?=[ \\t]*$)'], ['str', Q2], ['str', Q1], ...rest]),
  rust: codeRules([...slashes, ['ctl', '#!?\\[[^\\]\\n]*\\]'], ['str', 'b?' + Q2], ['str', "'(?:\\\\[^\\n']+|[^'\\\\\\n])'"], ['ty', "'\\w+"], ['fn', WORD + '!(?=[\\s([{])'], ...rest]),
  go: codeRules([...slashes, ['str', '`[^`]*`?'], ['str', Q2], ['str', Q1], ...rest]),
  php: codeRules([...slashes, ['com', '#(?!\\[).*'], ['kw', '<\\?(?:php|=)?|\\?>'], ['str', Q2], ['str', Q1], ['var', '\\$\\w+'], ...rest]),
  ruby: codeRules([...hash, ['str', Q2], ['str', Q1], ['var', '[@$]{1,2}\\w+'], ['con', ':[A-Za-z_]\\w*'], ...rest]),
  c: codeRules([...slashes, ['ty', '@' + WORD], ['str', '"""[\\s\\S]*?(?:"""|' + CODE_END + ')'], ['str', '[$@]{0,2}' + Q2], ['str', Q1], ...rest]),
  sh: codeRules([['com', '(?:^|[ \\t])#.*'], ['str', '"(?:\\\\[\\s\\S]|[^"\\\\])*"?'], ['str', "'[^']*'?"], ['var', '\\$(?:\\{[^}\\n]*\\}?|\\w+|[@*#?$!-])'], ['att', '(?:^|[ \\t])--?[A-Za-z][\\w-]*'], ['cmd', '(?:^|[|;&(]|\\$\\()[ \\t]*[A-Za-z_][\\w./-]*(?![\\w./=-])'], ['num', '\\b\\d+\\b'], ['word', '[A-Za-z_][\\w./-]*']]),
  sql: codeRules([['com', '--.*'], ['com', BLOCK_COM], ['str', "'(?:''|[^'])*'?"], ['var', '"[^"\\n]*"?|`[^`\\n]*`?'], ...rest]),
  json: codeRules([...slashes, ['var', '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)'], ['str', Q2], ['num', '-?\\d[\\d.]*(?:[eE][+-]?\\d+)?'], ['kw', '\\b(?:true|false|null)\\b']]),
  yaml: codeRules([['com', '(?:^|[ \\t])[#;].*'], ['ty', '^[ \\t]*\\[[^\\]\\n]*\\]+[ \\t]*$'], ['var', '^[ \\t]*(?:- +)*[\\w"\'][\\w."\'/ -]{0,80}(?=[ \\t]*(?::(?:[ \\t]|$)|=))'], ['str', Q2], ['str', Q1], ['kw', '\\b(?:true|false|null|yes|no|on|off)\\b'], ['num', '\\b\\d[\\d.]*\\b'], ['ctl', '^---$|^\\.\\.\\.$']]),
  css: codeRules([['com', BLOCK_COM], ['com', '(?:^|[ \\t])//.*'], ['ctl', '@[\\w-]+'], ['sel', '[^\\s{};@/,][^{};@]{0,300}(?=\\{)'], ['att', '(?:--|\\$)?[A-Za-z][\\w-]*(?=\\s*:[^{};\\n]{0,400}(?:[;}\\n]|' + CODE_END + '))|--[\\w-]+'], ['str', Q2], ['str', Q1], ['str', '#[\\da-fA-F]{3,8}\\b'], ['num', '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:%|[a-z]+)?'], ['kw', '!important'], ['fn', '[A-Za-z][\\w-]*(?=\\()'], ['str', '[A-Za-z][\\w-]*']]),
  diff: codeRules([['ty', '^(?:diff |index |---|\\+\\+\\+).*'], ['kw', '^@@.*'], ['add', '^\\+.*'], ['del', '^-.*']]),
  md: codeRules([['str', '^[ \\t]*```[\\s\\S]*?(?:^[ \\t]*```|' + CODE_END + ')'], ['kw', '^#{1,6} .*'], ['str', '`[^`\\n]+`'], ['ctl', '^[ \\t]*(?:[-*+]|\\d+\\.) '], ['com', '^> .*'], ['ty', '\\*\\*[^*\\n]+\\*\\*'], ['fn', '\\[[^\\]\\n]{0,200}\\]\\([^)\\n]{0,500}\\)']])
};
const CODE_FAMILY = { java: 'c', cs: 'c', swift: 'c', kotlin: 'c' };
const codeWords = {};
// Which language: what the block says, or a guess when it says nothing.
function codeLang(lang, text) {
  const l = String(lang || '').toLowerCase();
  const id = CODE_LANGS[l] || l;
  if (id === 'html' || CODE_RULES[CODE_FAMILY[id] || id]) return id;
  if (l && l !== 'code') return '';
  const t = String(text || '').slice(0, 3000);
  if (/^\s*<(?:!doctype|html|\?xml|svg|div|head|body|[a-z][\w-]*[\s>][\s\S]*<\/)/i.test(t)) return 'html';
  if (/^\s*[[{]\s*(?:"[^"\n]*"\s*[:,\]]|[[{\d])/.test(t)) return 'json';
  if (/^\s*#include\b/m.test(t)) return 'cpp';
  if (/^\s*(?:def \w+\(.*|class \w+.*|from \w+ import .*|(?:if|for|while) .*:)\s*$/m.test(t)) return 'py';
  if (/^\s*(?:const|let|var) \w+ =|^\s*(?:async )?function\b|=> *[{(]|console\.log\(/m.test(t)) return 'js';
  if (/^\s*(?:SELECT\b[\s\S]*\bFROM|CREATE TABLE|INSERT INTO)\b/i.test(t)) return 'sql';
  if (/^\s*(?:\$ |#!\/bin\/|npm |git |cd |sudo |curl )/m.test(t)) return 'sh';
  return '';
}
function codeParts(text, lang) {
  const src = String(text === undefined || text === null ? '' : text), out = [];
  const put = (k, v) => { if (!v) return; const l = out[out.length - 1]; if (l && l[0] === k) l[1] += v; else out.push([k, v]); };
  const id = codeLang(lang, src);
  if (!id) { put('', src); return out; }
  if (id === 'html') markup(src, put); else inBrackets(src, id, put);
  return out;
}
// Brackets get a color by how deep they are, as in VS Code. One without its
// partner stays plain.
function inBrackets(src, id, put) {
  if (id === 'md' || id === 'diff') { scan(src, id, put); return; }
  const parts = [], open = [];
  scan(src, id, (k, v) => { if (k || !/[()[\]{}]/.test(v)) parts.push([k, v]); else v.split(/([()[\]{}])/).forEach((x) => { if (x) parts.push(['', x]); }); });
  parts.forEach((p) => {
    if (p[0] || p[1].length !== 1) return;
    if ('([{'.includes(p[1])) { p[0] = 'b' + (open.length % 3 + 1); open.push(p); }
    else if (')]}'.includes(p[1]) && open.length && '([{'.indexOf(open[open.length - 1][1]) === ')]}'.indexOf(p[1])) p[0] = open.pop()[0];
  });
  open.forEach((p) => { p[0] = ''; });
  parts.forEach((p) => put(p[0], p[1]));
}
// The spaces a line starts with, cut into steps ("in"), for the indent guides.
function indentParts(parts) {
  const text = parts.map((p) => p[1]).join('');
  let step = 9;
  for (const m of text.matchAll(/^( {2,8})\S/gm)) step = Math.min(step, m[1].length);
  const out = [], cut = new RegExp('\\t| {' + step + '}| +', 'g');
  let start = true;
  for (const [k, v] of parts) {
    v.split(/(\n)/).forEach((x) => {
      if (!x) return;
      if (x === '\n') { out.push(['', x]); start = true; return; }
      const lead = start ? /^[ \t]*/.exec(x)[0] : '';
      if (lead) lead.match(cut).forEach((s) => out.push(['in', s]));
      if (x.length > lead.length) { out.push([k, x.slice(lead.length)]); start = false; }
    });
  }
  return out;
}
// Strings, with their escapes in another color.
function quoted(v, put) {
  let last = 0;
  for (const m of v.matchAll(/\\(?:u\{[\da-fA-F]+\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|[\s\S])/g)) { put('str', v.slice(last, m.index)); put('esc', m[0]); last = m.index + m[0].length; }
  put('str', v.slice(last));
}
// `text ${code} text`: from the backtick at i. Gives back where it ends.
function template(src, i, put, deep) {
  let from = i, k = i + 1;
  while (k < src.length) {
    const c = src[k];
    if (c === '\\') { k += 2; continue; }
    if (c === '`') { quoted(src.slice(from, k + 1), put); return k + 1; }
    if (c === '$' && src[k + 1] === '{') {
      const end = codeEnd(src, k + 2);
      quoted(src.slice(from, k), put); put('kw', '${');
      scan(src.slice(k + 2, end), 'js', put, deep + 1);
      if (end < src.length) put('kw', '}');
      from = k = Math.min(end + 1, src.length); continue;
    }
    k++;
  }
  quoted(src.slice(from), put);
  return src.length;
}
// Python's f"text {code}".
function fString(v, put, deep) {
  let last = 0;
  for (const m of v.matchAll(/\{\{|\{([^{}\n]*)\}/g)) {
    if (m[1] === undefined) continue;
    const spec = /(?:![rsa])?(?::[^:()[\]'"]*)?$/.exec(m[1])[0];
    quoted(v.slice(last, m.index), put); put('kw', '{');
    scan(m[1].slice(0, m[1].length - spec.length), 'py', put, deep + 1);
    put('kw', spec + '}'); last = m.index + m[0].length;
  }
  quoted(v.slice(last), put);
}
// The "}" that closes a ${ whose code starts at k (or the end of the text).
function codeEnd(src, k) {
  const inside = ['{'];   // open braces and templates
  for (; k < src.length; k++) {
    const c = src[k], top = inside[inside.length - 1];
    if (c === '\\') k++;
    else if (top === '`') { if (c === '`') inside.pop(); else if (c === '$' && src[k + 1] === '{') { inside.push('{'); k++; } }
    else if (c === '`' || c === '{') inside.push(c);
    else if (c === '}') { inside.pop(); if (!inside.length) return k; }
    else if (c === '"' || c === "'") { let e = k + 1; while (e < src.length && src[e] !== c && src[e] !== '\n') e += src[e] === '\\' ? 2 : 1; if (src[e] === c) k = e; }
  }
  return src.length;
}
function scan(src, id, put, deep = 0) {
  if (deep > 8) { put('', src); return; }
  const { kinds, re: rule } = CODE_RULES[CODE_FAMILY[id] || id], re = new RegExp(rule.source, rule.flags);
  if (!codeWords[id] && CODE_WORDS[id]) codeWords[id] = CODE_WORDS[id].map(codeSet);
  const words = codeWords[id] || [new Set(), new Set(), new Set()], low = id === 'sql';
  let last = 0, before = '', m;   // before: the last thing that wasn't a space or comment
  const gap = (v) => { put('', v); const t = v.trim(); if (t) before = t; };
  // After a name, a number or a closing bracket, "/" divides and "<" compares.
  const value = (t) => /[\w$)\]"'`]$/.test(t) && !/^(?:return|case|typeof|in|of|do|else|await|yield|default|export)$/.test(t);
  while ((m = re.exec(src))) {
    const v = m[0], kind = kinds[m.findIndex((x, i) => i && x !== undefined) - 1];
    if (!v) { re.lastIndex++; continue; }
    if ((kind === 're' || kind === 'jsx') && value(src.slice(last, m.index).trim() || before)) { re.lastIndex = m.index + 1; continue; }
    gap(src.slice(last, m.index));
    last = m.index + v.length;
    if (kind === 'tpl') { last = re.lastIndex = template(src, m.index, put, deep); before = '`'; continue; }
    if (kind === 'com') { put('com', v); continue; }
    if (kind === 'str' && id === 'py' && /^[rb]?f/i.test(v)) fString(v, put, deep);
    else if (kind === 'str') quoted(v, put);
    else if (kind === 'jsx') { const n = /^<\/?/.exec(v)[0]; put('pun', n); put(/^[A-Z]/.test(v.slice(n.length)) ? 'ty' : 'tag', v.slice(n.length)); }
    else if (kind === 'cmd') { const w = /[A-Za-z_][\w./-]*$/.exec(v)[0]; put('', v.slice(0, -w.length)); put(words[0].has(w) ? 'ctl' : words[1].has(w) ? 'kw' : 'fn', w); before = w; continue; }
    else if (kind === 'word') {
      const w = low ? v.toLowerCase() : v, called = /^\s*\(/.test(src.slice(last, last + 20)), member = /(?:\.|->|::)$/.test(before) && id !== 'sh';
      const plain = id === 'sh' || low;
      put(id === 'sh' && /^(?:if|then|elif|else|while|until|do|sudo|exec|time|xargs)$/.test(before) && !words[0].has(w) ? 'fn' : !member && words[0].has(w) ? 'ctl' : !member && words[1].has(w) ? 'kw' : !member && words[2].has(w) ? 'ty' : /^(?:def|fn|func|function|fun)$/.test(before) ? 'fn'
        : /^(?:class|struct|interface|enum|trait|type|extends|implements|new)$/.test(before) && !plain ? 'ty' : called ? (/^[A-Z]/.test(v) && !low && id !== 'go' && id !== 'cs' ? 'ty' : 'fn') : plain ? '' : /^[A-Z][A-Z\d_]+$/.test(v) ? 'con' : /^[A-Z]/.test(v) ? 'ty' : 'var', v);
    } else put(kind, v);
    before = v.trim() || before;
  }
  gap(src.slice(last));
}
// HTML and XML, with the script and style in them.
function markup(src, put) {
  const re = /<!--[\s\S]*?(?:-->|(?![\s\S]))|<![^>]*>?|<\?[\s\S]*?(?:\?>|(?![\s\S]))|<\/?[A-Za-z][\w:.-]*|&(?:#x?[\da-fA-F]+|\w+);/g;
  let last = 0, m;
  while ((m = re.exec(src))) {
    put('', src.slice(last, m.index)); last = re.lastIndex;
    const v = m[0];
    if (v.startsWith('<!--')) { put('com', v); continue; }
    if (v[0] === '&') { put('kw', v); continue; }
    if (v[1] === '!' || v[1] === '?') { put('pun', v); continue; }
    const n = v[1] === '/' ? 2 : 1, name = v.slice(n);
    put('pun', v.slice(0, n)); put('tag', name);
    const at = /("[^"]*"?|'[^']*'?)|(\/?>)|([^\s"'=<>/]+)|([\s=/]+|<)/g; at.lastIndex = last;
    let a, value = false;
    while ((a = at.exec(src)) && a.index === last) {
      if (a[0] === '<') break;
      last = at.lastIndex;
      if (a[2]) { put('pun', a[2]); break; }
      put(a[1] ? 'str' : a[3] ? (value ? 'str' : 'att') : '', a[0]);
      value = a[4] ? /=\s*$/.test(a[0]) : false;
    }
    if (n === 1 && /^(?:script|style)$/i.test(name) && src[last - 1] === '>' && src[last - 2] !== '/') {
      const end = src.slice(last).search(new RegExp('</' + name, 'i')), inside = end < 0 ? src.slice(last) : src.slice(last, last + end);
      inBrackets(inside, /style/i.test(name) ? 'css' : /^\s*[{[]\s*["[{]/.test(inside) ? 'json' : 'js', put);
      last += inside.length;
    }
    re.lastIndex = last;
  }
  put('', src.slice(last));
}
// ---- end of the copied block ----
export { codeParts, codeLang, indentParts };
