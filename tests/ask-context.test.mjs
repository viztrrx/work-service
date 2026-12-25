// Ask AI's memory of the conversation (web/ask-context.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CTX_FULL, CTX_KEEP, CTX_MOST, cutMiddle, keepTools, talkSize, contextUse, oldTurns, talkText, withCheckpoint, talkInput, talkFrom, tooLongError } from '../web/ask-context.js';

const user = (content) => ({ role: 'user', content }), ai = (content, tools) => ({ role: 'assistant', content, ...(tools ? { tools } : {}) });
const chat = (n, size) => Array.from({ length: n }, (_, i) => [user('q' + i + ' ' + 'x'.repeat(size)), ai('a' + i + ' ' + 'y'.repeat(size))]).flat();

test('nothing is dropped from a normal chat: message 1 still goes back after 100', () => {
  const c = chat(100, 200);
  assert.ok(talkSize(c) < CTX_FULL);
  const out = talkInput(c);
  assert.equal(out.length, 200);
  assert.match(out[0].content, /^q0 /);
  assert.deepEqual([...new Set(out.map((m) => m.role))], ['user', 'assistant']);
});

test('a long chat: the newest exchanges stay whole, starting with the user', () => {
  const c = chat(40, 2000), n = oldTurns(c), kept = c.slice(n);
  assert.ok(n > 0 && kept[0].role === 'user');
  assert.ok(talkSize(kept) <= CTX_KEEP && talkSize(kept) > CTX_KEEP - 5000);
  // The last exchange stays even when it alone is over the budget.
  const big = [...chat(2, 10), user('z'.repeat(CTX_KEEP * 2)), ai('ok')];
  assert.equal(oldTurns(big), 4);
  assert.equal(oldTurns(big, { all: true }), 6);
  assert.equal(oldTurns(chat(1, 10)), 0);
  assert.equal(oldTurns(chat(3, 10), { keep: 0 }), 4, '/compact keeps only the last exchange');
  assert.equal(oldTurns([{ role: 'checkpoint', content: 's' }, ...chat(1, 10)], { keep: 0 }), 0, 'a checkpoint alone isn’t condensed again');
});

test('a checkpoint takes the place of the old part, and the next one absorbs it', () => {
  const c = chat(4, 100), one = withCheckpoint(c, 4, '<compacted-summary>The user is planning a trip to Rome.</compacted-summary>');
  assert.equal(one.length, 5);
  assert.deepEqual(one[0], { role: 'checkpoint', content: 'The user is planning a trip to Rome.' });
  assert.match(talkInput(one)[0].content, /automatically generated checkpoint[\s\S]*<compacted-summary>\nThe user is planning/);
  assert.equal(talkInput(one)[0].role, 'user');
  assert.match(talkText(one.slice(0, 3)), /^<compacted-summary>\nThe user is planning[\s\S]*\[User\] q2/);
  assert.equal(withCheckpoint(c, 4, ''), null);
  assert.equal(withCheckpoint(c, 1, 'x'.repeat(500)), null, 'longer than what it replaces');
});

test('tool calls stay with the answer, long ones cut in the middle, failed ones left out', () => {
  const kept = keepTools([
    { name: 'write', args: JSON.stringify({ file_path: 'a.js', content: '😀'.repeat(5000) }), out: 'Created a.js' },
    { name: 'read', args: '{"file_path":"no"}', out: 'Error: There is no file "no".' }, { name: 'read', args: '{bad', out: 'x' }, { name: 'glob', args: '{}', out: 'z'.repeat(9000) }]);
  assert.deepEqual(kept.map((c) => c.name), ['write', 'glob']);
  const a = JSON.parse(kept[0].args);
  assert.equal(a.file_path, 'a.js'); assert.match(a.content, /^😀+\n\[\.\.\. 3016 characters omitted \.\.\.\]\n😀+$/u);
  assert.ok(kept[1].out.length < 2100);
  const inp = talkInput([user('q'), ai('done', kept)], { tools: true });
  assert.deepEqual(inp.map((x) => x.type || x.role), ['user', 'function_call', 'function_call_output', 'function_call', 'function_call_output', 'assistant']);
  assert.equal(inp[1].call_id, inp[2].call_id); assert.notEqual(inp[1].call_id, inp[3].call_id);
  assert.deepEqual(talkInput([user('q'), ai('done', kept)]).map((x) => x.role), ['user', 'assistant']);
  assert.match(talkText([user('q'), ai('done', kept)]), /\[Tool call\] write\([\s\S]*\[Tool result\] Created a.js[\s\S]*\[Assistant\] done/);
  assert.ok(keepTools(Array.from({ length: 40 }, () => ({ name: 'glob', args: '{}', out: 'z'.repeat(9000) }))).length < 14, 'and only so many');
});

test('if condensing never works, the oldest go rather than the request failing', () => {
  const c = chat(100, 5000), out = talkInput(c);
  assert.equal(out[0].content, '[... earlier messages omitted ...]');
  assert.equal(out[1].role, 'user'); assert.match(out.at(-1).content, /^a99 /);
  assert.ok(out.reduce((n, m) => n + m.content.length, 0) <= CTX_MOST + 100);
  assert.ok(talkText(c, false).length <= CTX_MOST + 1000);
  assert.ok(talkText(chat(3, 90000), true).length < 40000);
});

test('a saved chat is checked before use; errors about length are recognised', () => {
  assert.deepEqual(talkFrom(null), []);
  assert.deepEqual(talkFrom([{ role: 'system', content: 'x' }, user('a'), { role: 'checkpoint', content: 'late' }, ai('b', [{ name: 'read', args: '{}', out: 'x', extra: 1 }, { name: 5 }]), ai('')]),
    [user('a'), ai('b', [{ name: 'read', args: '{}', out: 'x' }])]);
  assert.ok(tooLongError(new Error('OpenAI API error (400): This model\'s maximum context length is 128000 tokens.')));
  assert.ok(tooLongError('context_length_exceeded')); assert.ok(!tooLongError(new Error('OpenAI API error (429): Rate limit')));
  assert.equal(cutMiddle('abc'), 'abc');
});

test('script.js carries an identical copy of web/ask-context.js', () => {
  const mod = fs.readFileSync(new URL('../web/ask-context.js', import.meta.url), 'utf8');
  const lib = mod.slice(mod.indexOf('// ---- Ask AI\'s conversation ----'), mod.indexOf('// ---- end of the copied block ----')).trim();
  const script = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
  const a = script.indexOf('// ---- ask-context (copy of web/ask-context.js'), b = script.indexOf('// ---- end ask-context ----');
  assert.ok(a > 0 && b > a, 'markers found in script.js');
  assert.equal(script.slice(script.indexOf('\n', a) + 1, b).split('\n').map((l) => l.replace(/^ {2}/, '')).join('\n').trim(), lib);
});

test('how full a chat is: empty, a little, nearly full, never over 100%', () => {
  assert.deepEqual(contextUse([]), { tokens: 0, most: CTX_FULL / 4, percent: 0, near: false });
  assert.equal(contextUse([user('hi')]).percent, 1);
  const of = (part, more) => contextUse([user('x'.repeat(CTX_FULL * part))], more);
  assert.deepEqual([of(0.5).percent, of(0.5).near, of(0.79).near, of(0.8).near], [50, false, false, true]);
  assert.deepEqual([of(3).percent, of(3).near], [100, true]);
  assert.equal(of(0.5, CTX_FULL * 0.35).percent, 85);
});
