// Ask AI's memory of the conversation (web/ask-context.js), end to end in
// Chromium against worker.js in workerd, with a stand-in for OpenAI: every
// message goes back, a long chat is condensed instead of forgotten, /compact,
// a chat that is too long for the model, reloads, New chat and signing out.
//   node tests/browser/ask-context.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch, ROOT, HOST_PAGE, fakeAI } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'ask-context-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const env = await startEnv({ extraEnv: { ADMIN_TOKEN: 'test-admin-token-0123456789abcdef' } });
const site = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/html'); rs.end(HOST_PAGE); });
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 12000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const script = pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl);
const errors = [];

// A console on its own page (app) or on a website; answer(body) plays the AI.
async function open(app) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  ctx.setDefaultTimeout(8000);
  const c = { ctx, answer: () => ({ say: 'ok' }) };
  c.sent = await fakeAI(ctx, env.workerUrl, (b, n, chat) => c.answer(b, chat));
  await ctx.addInitScript(([u, a]) => { if (a) window.__agentConsoleApp = true; try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, [env.workerUrl, app]);
  const pg = c.pg = await ctx.newPage();
  pg.on('pageerror', (e) => errors.push(String(e)));
  c.load = async () => {
    await pg.goto(`http://127.0.0.1:${site.port}/`);
    await pg.evaluate((s) => { (0, eval)(s); }, script);
    await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'));
  };
  c.toAsk = () => R(pg, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); r.querySelector('.gpa-dropdown-item[data-tab="ask"]')?.click(); });
  c.signUp = async (name) => {
    await pg.fill(sr('#gpa-login-user'), name); await pg.fill(sr('#gpa-login-pin'), '246810'); await pg.click(sr('#gpa-signup-btn'));
    await waitFor(pg, (r) => getComputedStyle(r.querySelector('#gpa-login')).display === 'none'); await pg.waitForTimeout(1500); await c.toAsk();
  };
  c.ask = async (words) => {
    const n = await R(pg, (r) => r.querySelectorAll('#gpa-chat .gpa-msg.ai').length), from = c.sent.length;
    await pg.fill(sr('#gpa-ask-input'), words); await pg.press(sr('#gpa-ask-input'), 'Enter');
    await waitFor(pg, (r, k) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')]; return m.length > k && !m.at(-1).hidden && !r.querySelector('.gpx-typing-dots, .gpx-think.is-live') && !(m.at(-1).querySelector('.gpa-term-head') || { dataset: {} }).dataset.status; }, n);
    return { text: await R(pg, (r) => [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1).innerText), sent: c.sent.slice(from) };
  };
  c.saved = () => pg.evaluate(() => JSON.parse(localStorage.getItem('gpa_ask_chat') || 'null'));
  await c.load();
  return c;
}
const isCondense = (b) => b.chat && /CONTEXT CHECKPOINT COMPACTION/.test(b.messages[0].content);
const textOf = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).map((p) => p.text || '').join(''));
const said = (b) => b.input.map((m) => m.type || m.role).join(' ');

try {
  await fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: { Authorization: 'Bearer test-admin-token-0123456789abcdef', 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlist: { on: false, users: [] } }) });
  const name = 'ctx' + Date.now().toString(36).slice(-5);
  const c = await open(true), { pg } = c;
  await c.signUp(name);

  // ---- 1: nothing is forgotten ----
  await c.ask('my dog is called Biscuit');
  for (let i = 0; i < 9; i++) await c.ask('short question ' + i);
  let a = await c.ask('what is my dog called?');
  let b = a.sent[0];
  check('After ten exchanges the first message still goes back, as real turns', b.input.length === 21 && b.input[0].role === 'user' && b.input[0].content === 'my dog is called Biscuit' && b.input[1].role === 'assistant', said(b));
  check('The new message comes last, with the date', /^what is my dog called\?[\s\S]*\(Sent \w+day, \w+ \d+, 20\d\d at .*\)$/.test(textOf(b.input.at(-1))), textOf(b.input.at(-1)));
  c.answer = (body) => (body.input.at(-1).type === 'function_call_output' ? { say: 'Saved it.' } : { calls: [['write', { file_path: 'plan.txt', content: 'walk Biscuit at 7' }], ['read', { file_path: 'nope.txt' }]] });
  await c.ask('write my plan');
  c.answer = () => ({ say: 'ok' });
  b = (await c.ask('thanks')).sent[0];
  const calls = b.input.filter((x) => x.type === 'function_call');
  check('What it did with its tools is remembered too (without the call that failed)', calls.length === 1 && calls[0].name === 'write' && /walk Biscuit/.test(calls[0].arguments) && b.input.some((x) => x.type === 'function_call_output' && x.call_id === calls[0].call_id && /Created plan.txt/.test(x.output)), said(b));

  // ---- 2: /compact ----
  a = await c.ask('/compact');
  check('/compact in a short chat: nothing to do, and nothing is sent', /Nothing to condense yet/.test(a.text) && !a.sent.length, a.text);

  // ---- 3: a long chat ----
  const LONG = 'fact '.repeat(5000);   // 25,000 characters an answer
  c.answer = (body, chat) => (chat ? { status: 500, error: 'busy' } : { say: LONG });
  for (let i = 0; i < 4; i++) { await c.ask('long ' + i); await pg.waitForTimeout(150); }
  c.answer = (body, chat) => (chat ? { status: 500, error: 'busy' } : { say: 'ok' });
  const tries = c.sent.filter(isCondense).length;
  a = await c.ask('still there?');
  check('When condensing fails, the whole chat still goes back', tries >= 1 && a.sent[0].input[0].content === 'my dog is called Biscuit', tries + ' ' + said(a.sent[0]));
  await pg.waitForTimeout(300);
  for (let i = 0; i < 3; i++) { await c.ask('more ' + i); await pg.waitForTimeout(150); }
  check('After three failures it stops trying', c.sent.filter(isCondense).length === 3, String(c.sent.filter(isCondense).length));
  c.answer = (body, chat) => (chat ? { say: '<compacted-summary>The dog is called Biscuit. plan.txt was made.</compacted-summary>' } : { say: 'ok' });
  a = await c.ask('/compact');
  const asked = a.sent[0];
  check('/compact condenses on the small model, tool calls included, and reports it', isCondense(asked) && asked.model === 'gpt-4.1-mini' && /my dog is called Biscuit/.test(textOf(asked.messages.at(-1))) && /\[Tool call\] write\(/.test(textOf(asked.messages.at(-1))) && /Condensed \d+ messages, about [\d,]+ tokens saved/.test(a.text), a.text);
  a = await c.ask('what is my dog called?');
  b = a.sent[0];
  check('From then on the summary stands for the old part; the last exchange is whole', b.input.length === 4 && /<compacted-summary>\nThe dog is called Biscuit/.test(b.input[0].content) && b.input[1].content === 'more 2', said(b));

  // On its own, in the background.
  const before = c.sent.length;
  c.answer = (body, chat) => (chat ? { say: 'Second checkpoint: Biscuit the dog, plan.txt, four long lists of facts.' } : { say: LONG });
  for (let i = 0; i < 4; i++) await c.ask('again ' + i);
  await waitFor(pg, (r) => r.querySelectorAll('#gpa-chat > .gpx-condensed').length > 0);
  const auto = c.sent.slice(before).filter(isCondense);
  check('A long chat condenses itself, once, building on the earlier checkpoint', auto.length === 1 && /<conversation>\n<compacted-summary>\nThe dog is called Biscuit/.test(textOf(auto[0].messages.at(-1))), String(auto.length));
  check('The chat shows it, with the summary to open', await R(pg, (r) => /Second checkpoint/.test(r.querySelector('#gpa-chat > .gpx-condensed').textContent)));
  c.answer = () => ({ say: 'ok' });
  b = (await c.ask('go on')).sent[0];
  const size = JSON.stringify(b.input).length;
  check('The next request is small again and keeps the newest answer word for word', /Second checkpoint/.test(b.input[0].content) && b.input.some((m) => m.role === 'assistant' && textOf(m).startsWith('fact fact')) && size < 40000, size + ' ' + said(b));
  await pg.screenshot({ path: path.join(OUT, '01-condensed.png') });

  // ---- 4: too long for the model ----
  let refused = 0;
  c.answer = (body, chat) => (chat ? { say: 'Third checkpoint: still Biscuit.' } : !refused++ ? { status: 400, error: 'Your input exceeds the context window of this model.' } : { say: 'made it' });
  a = await c.ask('one more');
  check('When the model says it is too long: condensed, asked again, answered', /made it/.test(a.text) && a.sent.length === 3 && isCondense(a.sent[1]) && /Third checkpoint/.test(a.sent[2].input[0].content) && a.sent[2].input.length === 2, a.sent.map((x) => (x.chat ? 'chat' : said(x))).join(' | '));

  // ---- 5: a reload ----
  await c.load();
  await waitFor(pg, (r) => getComputedStyle(r.querySelector('#gpa-login')).display === 'none'); await pg.waitForTimeout(800); await c.toAsk();
  const back = await R(pg, (r) => r.querySelector('#gpa-chat').innerText);
  check('After a reload the chat is back on screen', /Earlier messages condensed/.test(back) && /one more/.test(back) && /made it/.test(back), back.slice(0, 200));
  c.answer = () => ({ say: 'ok' });
  b = (await c.ask('are you still with me?')).sent[0];
  check('…and the AI still knows it, files included', /Third checkpoint/.test(b.input[0].content) && b.input.some((m) => textOf(m) === 'made it') && /plan\.txt \(1 line\)/.test(textOf(b.input.at(-1))), JSON.stringify(b.input).slice(0, 400));
  await pg.screenshot({ path: path.join(OUT, '02-reloaded.png') });

  // ---- 5b: it opens at the newest message ----
  const place = () => R(pg, (r) => { const e = r.querySelector('#gpa-chat'); return { from: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight), room: e.scrollHeight - e.clientHeight, h: e.clientHeight }; });
  const atEnd = (x) => x.h > 0 && x.room > 200 && x.from < 3;
  const tab = async (t) => { await R(pg, (r, n) => r.querySelector(`.gpa-dropdown-item[data-tab="${n}"]`).click(), t); await pg.waitForTimeout(250); };
  const scrollUp = async () => { await R(pg, (r) => { r.querySelector('#gpa-chat').scrollTop = 20; }); await pg.waitForTimeout(100); };
  c.answer = () => ({ say: 'Long answer.\n\n' + 'A line of the answer.\n\n'.repeat(30) + 'The very end.' });
  await c.ask('tell me a lot');
  for (const [name, size] of [['computer', { width: 1200, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await pg.setViewportSize(size);
    await c.load();
    await waitFor(pg, (r) => getComputedStyle(r.querySelector('#gpa-login')).display === 'none'); await pg.waitForTimeout(800); await c.toAsk(); await pg.waitForTimeout(300);
    let x = await place();
    check(`Opening the tab after a reload shows the newest message (${name})`, atEnd(x), JSON.stringify(x));
    await tab('study'); await tab('ask'); x = await place();
    check(`…and coming back from another tab (${name})`, atEnd(x), JSON.stringify(x));
    await scrollUp(); await tab('study'); await tab('ask'); x = await place();
    check(`…also after scrolling up before (${name})`, atEnd(x), JSON.stringify(x));
    await pg.setViewportSize({ ...size, height: size.height - 250 }); await pg.waitForTimeout(250); x = await place();
    check(`It stays there when the screen gets smaller, as with a phone’s keyboard (${name})`, atEnd(x), JSON.stringify(x));
    await scrollUp(); await pg.setViewportSize(size); await pg.waitForTimeout(250); x = await place();
    check(`Someone who scrolled up to read isn’t moved (${name})`, x.from > 100, JSON.stringify(x));
    await tab('study'); await tab('ask'); await pg.screenshot({ path: path.join(OUT, `03-opens-at-end-${name}.png`) });
  }
  await pg.setViewportSize({ width: 1200, height: 900 });

  // ---- 6: gone when it should be ----
  check('It is saved for this person only, and stays out of the synced profile', (await c.saved()).user === name && !(await pg.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('gpa_profile_')).some((k) => /gpa_ask_chat/.test(localStorage.getItem(k))))));
  await R(pg, (r) => r.querySelector('#gpa-ask-new').click());
  check('New chat deletes it', (await c.saved()) === null && await R(pg, (r) => !r.querySelector('#gpa-chat').children.length));
  b = (await c.ask('a secret for my eyes')).sent[0];
  check('…and starts from nothing', b.input.length === 1);
  await R(pg, (r) => r.querySelector('#gpa-logout-btn').click());
  check('Signing out deletes it, on screen too', (await c.saved()) === null && !/a secret/.test(await R(pg, (r) => r.querySelector('#gpa-chat').textContent)));
  await c.signUp(name + 'b');
  b = (await c.ask('hello')).sent[0];
  check('The next person gets none of it', b.input.length === 1 && !/secret/.test(JSON.stringify(b.input)));
  await c.ctx.close();

  // ---- 7: on somebody else's website ----
  const w = await open(false);
  await w.signUp(name + 'w');
  await w.ask('hello there');
  b = (await w.ask('and again')).sent[0];
  check('On another website it works the same, but nothing is stored there', b.input.length === 3 && (await w.saved()) === null);
  await w.ctx.close();
  check('No page errors', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) { check('The run finished', false, String((e && e.stack) || e)); } finally {
  await browser.close(); site.close?.(); await env.close();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
