// Ask AI's tools (web/ask-tools.js): the workspace, the closest song, and the
// line a model without tools writes instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ASK_FUNCTIONS, makeWorkspace, repeatGuard, closeness, closestMatch, takeMusicLines, takeThinking, plainUrl, urlsIn, wantsRealPictures, pictureQuery, plainLinks, searchStep } from '../web/ask-tools.js';

test('the tools fit the Worker’s limit of 20 with web search and pictures, and are well formed', () => {
  assert.ok(ASK_FUNCTIONS.length + 2 <= 20);
  for (const t of ASK_FUNCTIONS) {
    assert.equal(t.type, 'function'); assert.match(t.name, /^[a-z_]{3,40}$/); assert.ok(t.description.length > 20);
    assert.ok(t.parameters.required.every((k) => t.parameters.properties[k]), t.name);
  }
});

test('workspace: write, numbered read, exact edit, glob, grep', () => {
  const w = makeWorkspace();
  assert.match(w.write({ file_path: './src//app.js', content: 'let a = 1;\nlet b = 1;\nprint(a);\n' }), /Created src\/app.js \(3 lines\)/);
  assert.equal(w.read({ file_path: 'src/app.js', offset: 2, limit: 1 }), '2\tlet b = 1;\n(1 more lines; read on with offset 3)');
  assert.throws(() => w.edit({ file_path: 'src/app.js', old_string: ' = 1', new_string: ' = 2' }), /appears 2 times/);
  assert.throws(() => w.edit({ file_path: 'src/app.js', old_string: 'nope', new_string: '' }), /isn’t in/);
  assert.match(w.edit({ file_path: 'src/app.js', old_string: 'print(a)', new_string: 'print("$&", b)' }), /Changed/);
  assert.ok(w.text('src/app.js').includes('print("$&", b)'), 'replacement text is literal');
  assert.match(w.edit({ file_path: 'src/app.js', old_string: ' = 1', new_string: ' = 2', replace_all: true }), /2 places/);
  w.write({ file_path: 'index.html', content: '<h1>Hi</h1>' });
  assert.match(w.glob({ pattern: '*.js' }), /^src\/app.js/);
  assert.equal(w.glob({ pattern: 'src/**/*.css' }), 'No files match.');
  assert.equal(w.glob({ pattern: '*.{html,js}' }).split('\n').length, 2);
  assert.equal(w.grep({ pattern: 'let \\w', include: '*.js' }), 'src/app.js:1: let a = 2;\nsrc/app.js:2: let b = 2;');
  assert.throws(() => w.grep({ pattern: '(' }), /valid regular expression/);
  assert.throws(() => w.read({ file_path: 'gone.js' }), /no file "gone.js".*index.html/);
});

test('workspace: paths can’t climb out, and it has a size', () => {
  const w = makeWorkspace();
  for (const p of ['../x', 'a/../../x', '', '/', 'a\u0000b', 'a/..']) assert.throws(() => w.write({ file_path: p, content: '' }), /usable file path/, p);
  w.write({ file_path: '__proto__', content: 'x' });
  assert.equal(({}).x, undefined); assert.deepEqual(w.paths(), ['__proto__']);
  assert.throws(() => w.write({ file_path: 'big', content: 'x'.repeat(400001) }), /too long/);
  for (let i = 0; i < 4; i++) w.write({ file_path: 'b' + i, content: 'x'.repeat(400000) });
  assert.throws(() => { w.write({ file_path: 'b5', content: 'x'.repeat(400000) }); }, /out of space/);
  w.clear();
  for (let i = 0; i < 60; i++) w.write({ file_path: 'f' + i, content: '' });
  assert.throws(() => w.write({ file_path: 'f60', content: '' }), /full/);
});

test('the third identical call in a row gets a nudge', () => {
  const g = repeatGuard();
  assert.equal(g('read', '{}') + g('read', '{}'), '');
  assert.match(g('read', '{}'), /3 times in a row/);
  assert.equal(g('read', '{"a":1}'), '');
});

test('closest match: typos, accents, “feat.”, remasters, the right artist, and no karaoke', () => {
  const pick = (list, t, a) => { const m = closestMatch(list.map(([name, by]) => ({ name, by })), t, a); return m && m.item.name + '|' + m.item.by; };
  assert.equal(pick([['Thriller (Karaoke Version)', 'Sing King'], ['Thriller', 'Michael Jackson'], ['Thriller - Live', 'Michael Jackson']], 'thriler', 'micheal jackson'), 'Thriller|Michael Jackson');
  assert.equal(pick([['Halo', 'Somebody'], ['Halo', 'Beyoncé']], 'Halo', 'beyonce'), 'Halo|Beyoncé');
  assert.equal(pick([['Lights', 'Ellie'], ['Blinding Lights', 'The Weeknd']], 'blinding lights by the weeknd'), 'Blinding Lights|The Weeknd');
  assert.equal(pick([['Halo', 'Tribute Band'], ['Halo (Karaoke)', 'X']], 'Halo karaoke'), 'Halo (Karaoke)|X', 'unless they ask for it');
  assert.equal(closeness('Bohemian Rhapsody', 'Bohemian Rhapsody - Remastered 2011'), 1);
  assert.equal(closeness('Stay', 'Stay (feat. Justin Bieber)'), 1);
  assert.equal(closeness('夜に駆ける', '夜に駆ける'), 1);
  assert.ok(closestMatch([{ name: 'Halo', by: 'Beyoncé' }], 'qqqq zzzz').score < 0.2);
  assert.equal(closestMatch([], 'x'), null);
});

test('a model without tools asks for music in a line of its answer', () => {
  const r = takeMusicLines('Sure!\n\nPLAY_MUSIC: {"title":"Halo","artist":"Beyoncé","kind":"song"}\n\nEnjoy.');
  assert.deepEqual(r.calls, [{ name: 'play_music', args: { title: 'Halo', artist: 'Beyoncé', kind: 'song' } }]);
  assert.equal(r.text, 'Sure!\n\nEnjoy.');
  assert.equal(takeMusicLines('`PLAY_MUSIC: {"title":"Halo"}`').calls[0].args.title, 'Halo');
  assert.deepEqual(takeMusicLines('QUEUE_MUSIC: {"title":"Halo"}\nMUSIC_CONTROL: {"action":"shuffle_on"}'), { calls: [{ name: 'queue_music', args: { title: 'Halo' } }, { name: 'music_control', args: { action: 'shuffle_on' } }], text: '' });
  for (const s of ['no music here', 'PLAY_MUSIC: {broken', 'PLAY_MUSIC: {"title":5}', 'MUSIC_CONTROL: {"title":"x"}']) assert.deepEqual(takeMusicLines(s), { calls: [], text: s });
});

test('script.js carries an identical copy of web/ask-tools.js', () => {
  const mod = fs.readFileSync(new URL('../web/ask-tools.js', import.meta.url), 'utf8');
  const lib = mod.slice(mod.indexOf('// ---- Ask AI\'s tools ----'), mod.indexOf('// ---- end of the copied block ----')).trim();
  const script = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
  const a = script.indexOf('// ---- ask-tools (copy of web/ask-tools.js'), b = script.indexOf('// ---- end ask-tools ----');
  assert.ok(a > 0 && b > a, 'markers found in script.js');
  assert.equal(script.slice(script.indexOf('\n', a) + 1, b).split('\n').map((l) => l.replace(/^ {2}/, '')).join('\n').trim(), lib);
});

test('thinking written before the answer is taken apart, also halfway', () => {
  const all = '<think>I need the area.</think>\n\n6 cm²\n\nBecause.';
  assert.deepEqual(takeThinking(all), { think: 'I need the area.', text: '6 cm²\n\nBecause.' });
  for (let i = 0; i <= all.length; i++) { const p = takeThinking(all.slice(0, i), true); assert.ok(!/<|think>/.test(p.think + p.text), i + JSON.stringify(p)); assert.ok(!p.text || '6 cm²\n\nBecause.'.startsWith(p.text)); }
  assert.deepEqual(takeThinking('Just an answer', true), { think: '', text: 'Just an answer' });
  assert.deepEqual(takeThinking('<table> is a tag', true), { think: '', text: '<table> is a tag' });
  assert.deepEqual(takeThinking('<thinking>The answer is 4'), { think: '', text: 'The answer is 4' });
});

test('addresses, and what a web search did', () => {
  assert.equal(plainUrl('https://a.com/x/?utm_source=openai&b=1#top'), 'https://a.com/x/?b=1');
  assert.equal(plainUrl('javascript:alert(1)'), '');
  assert.deepEqual(urlsIn('see https://a.com/x, and example.org/page. Not e.g. this or 3.5'), ['https://a.com/x', 'https://example.org/page']);
  const s = searchStep({ status: 'completed', action: { type: 'search', query: 'cats', sources: [{ type: 'url', url: 'https://b.com/2' }, { type: 'url', url: 'https://a.com/1' }] }, results: [{ type: 'text_result', url: 'https://a.com/1', title: 'Cats', snippet: 'Cats  sleep.' }, { type: 'image_result', image_url: 'https://a.com/c.jpg', source_website_url: 'https://a.com/1', caption: 'A cat' }, { type: 'image_result', image_url: 'data:x' }] });
  assert.equal(s.text, 'Searched the web for “cats”');
  assert.deepEqual(s.sites, [{ url: 'https://a.com/1', title: 'Cats', text: 'Cats sleep.' }, { url: 'https://b.com/2', title: '', text: '' }]);
  assert.deepEqual(s.images, [{ url: 'https://a.com/c.jpg', thumb: '', title: 'A cat', page: 'https://a.com/1' }]);
  assert.equal(searchStep({ action: { type: 'open_page', url: 'https://www.a.com/1' } }).text, 'Opened a.com');
  assert.equal(searchStep({ action: { type: 'find_in_page', url: 'https://a.com/1', pattern: 'nap' } }).text, 'Looked for “nap” on a.com');
  assert.equal(searchStep({ status: 'completed' }).text, 'Searched the web');
});

test('asked for real pictures, or to draw one', () => {
  for (const q of ['what do red pandas eat? search the web and show me images scrape them', 'find photos of Mars', 'show me a picture of the Eiffel Tower', 'get images from google']) assert.ok(wantsRealPictures(q), q);
  for (const q of ['draw me a picture of a dragon', 'make an image of a cat', 'search the web for the news', 'show me how to factor this', 'what is in this picture?']) assert.ok(!wantsRealPictures(q), q);
  assert.equal(pictureQuery('what do red pandas eat? search the web and show me images scrape them'), 'red pandas eat');
  assert.equal(pictureQuery('A photo of the Eiffel Tower (Paris) https://x.test/a.jpg'), 'Eiffel Tower Paris');
  assert.equal(pictureQuery('images from the web'), '');
});

test('links in thinking read as words', () => {
  assert.equal(plainLinks('Bamboo. ([nationalzoo.si.edu](https://nationalzoo.si.edu/animals/red-panda?utm_source=openai)) Here: [Blog](https://storage.googleapis.com/dem'), 'Bamboo. (nationalzoo.si.edu) Here: Blog');
  assert.equal(plainLinks('[Mars](https://en.wikipedia.org/wiki/Mars_(planet)) a[0](x) f(x)'), 'Mars a[0](x) f(x)');
  assert.equal(plainLinks('no links [x] (y)'), 'no links [x] (y)');
});
