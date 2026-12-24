// Ask AI's own tools (web/ask-tools.js), end to end in Chromium against
// worker.js in workerd, with a stand-in for OpenAI. Covers: files written,
// read, edited and handed over; code run sealed off (no network, no page, ended
// when it hangs); the checklist; a question back to the user; what goes back to
// the model; models that refuse tools; "play …" for someone without a music
// account; and New chat in the middle of it.
//   node tests/browser/ask-agent.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch, ROOT, HOST_PAGE, fakeAI, toolResults } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'ask-agent-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const env = await startEnv({ extraEnv: { ADMIN_TOKEN: 'test-admin-token-0123456789abcdef' } });
const knocks = [];
const spy = await serve((rq, rs) => { knocks.push(rq.url); rs.setHeader('Access-Control-Allow-Origin', '*'); rs.end('x'); });
const site = await serve((rq, rs) => {
  // A page as strict as many real ones: no inline script, no frames' code.
  if (rq.url === '/strict') rs.setHeader('Content-Security-Policy', "script-src 'none'; frame-src 'none'");
  rs.setHeader('Content-Type', 'text/html'); rs.end(HOST_PAGE);
});
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 15000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);

try {
  await fetch(env.workerUrl + '/admin/config', { method: 'POST', headers: { Authorization: 'Bearer test-admin-token-0123456789abcdef', 'Content-Type': 'application/json' }, body: JSON.stringify({ allowlist: { on: false, users: [] } }) });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
  ctx.setDefaultTimeout(8000);
  let turns = () => ({ say: 'hi' });
  const sent = await fakeAI(ctx, env.workerUrl, (...a) => turns(...a));
  await ctx.addInitScript((u) => { try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, env.workerUrl);
  const pg = await ctx.newPage(), errors = [];
  pg.on('pageerror', (e) => errors.push(String(e)));
  await pg.goto(`http://127.0.0.1:${site.port}/`);
  await pg.evaluate((c) => { (0, eval)(c); }, pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl));
  await pg.waitForFunction(() => !!document.getElementById('gpa-root-host'));
  await pg.fill(sr('#gpa-login-user'), 'code' + Date.now().toString(36).slice(-4));
  await pg.fill(sr('#gpa-login-pin'), '246810');
  await pg.click(sr('#gpa-signup-btn'));
  await pg.waitForTimeout(2500);
  await R(pg, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); r.querySelector('.size-btn[data-size="full"]')?.click(); r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click(); });
  const type = async (words) => { await pg.click(sr('#gpa-ask-input')); await pg.keyboard.type(words); await pg.keyboard.press('Enter'); };
  const answered = () => waitFor(pg, (r) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1); return m && !m.hidden && !r.querySelector('.gpx-think.is-live') && !!m.textContent.trim() && !r.querySelector('#gpa-ask-btn').disabled; }, null, 25000);
  const lastMsg = () => R(pg, (r) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1), t = [...r.querySelectorAll('.gpx-think')].at(-1); return { text: m.innerText, files: [...m.querySelectorAll('.gpx-file')].map((f) => f.dataset.name), steps: t ? [...t.querySelectorAll('.gpx-think-tool')].map((x) => x.textContent) : [], label: t ? t.querySelector('.gpx-think-label').textContent : '' }; });
  const ask = async (words, script) => { const from = sent.length; turns = (b, n, chat) => script[Math.min(n - from, script.length - 1)](b, chat); await type(words); await answered(); return { ...(await lastMsg()), sent: sent.slice(from) }; };
  const call = (...calls) => () => ({ calls });
  const echo = (b) => ({ say: 'DONE ' + toolResults(b).at(-1) });

  // ---- 1: making something ----
  let a = await ask('make me a small web page with a script, and test it', [
    () => ({ say: 'I’ll build it step by step.', calls: [['todo_write', { todos: [{ content: 'Write the page', status: 'in_progress' }, { content: 'Test the maths', status: 'pending' }] }], ['write', { file_path: 'index.html', content: '<h1>Tip</h1><script src="tip.js"></script>' }], ['write', { file_path: 'tip.js', content: 'function tip(x) { return x * 0.1; }' }]] }),
    call(['read', { file_path: 'tip.js' }], ['edit', { file_path: 'tip.js', old_string: '0.1', new_string: '0.2' }], ['edit', { file_path: 'tip.js', old_string: 'gone', new_string: 'x' }], ['grep', { pattern: 'tip' }], ['glob', { pattern: '*.js' }]),
    call(['run_code', { code: 'const tip = new Function(readFile("tip.js") + "; return tip")(); console.log("tip", tip(50), { a: [1, 2] }); writeFile("out.txt", "made by code"); return tip(10);' }], ['todo_write', { todos: [{ content: 'Write the page', status: 'completed' }, { content: 'Test the maths', status: 'completed' }] }]),
    call(['present', { files: ['index.html', 'tip.js'] }]),
    () => ({ say: 'Your page is ready.' })
  ]);
  const res = a.sent.map(toolResults);
  check('The files are written, read with line numbers and edited', /Created index.html/.test(res[1][1]) && res[2][3] === '1\tfunction tip(x) { return x * 0.1; }\n' && /Changed tip.js/.test(res[2][4]), JSON.stringify(res[2]));
  check('A wrong edit comes back as an error the AI can act on', /^Error: old_string isn’t in tip.js/.test(res[2][5]));
  check('Searching: grep and glob', /tip.js:1: function tip\(x\) { return x \* 0.2; }/.test(res[2][6]) && /^tip.js/.test(res[2][7]), JSON.stringify(res[2]));
  check('Code runs, reads and writes the files, and its output comes back', /^tip 10 \{\s*"a"/.test(res[3][8]) && /returned: 2/.test(res[3][8]) && /Files written: out.txt/.test(res[3][8]), res[3] && res[3][8]);
  check('The files are handed over under the answer, which is only the last thing it said', a.files.length === 2 && /index.html/.test(a.files[0]) && /^Your page is ready/.test(a.text), JSON.stringify(a));
  check('The steps are listed, folded into “worked on files, ran code”', a.steps.includes('Wrote index.html') && a.steps.includes('Ran code') && a.steps.includes('I’ll build it step by step.') && /^worked on files, ran code/i.test(a.label) && a.steps.indexOf('I’ll build it step by step.') < a.steps.indexOf('Wrote index.html'), JSON.stringify([a.label, a.steps]));
  const inp = a.sent[1].input;
  check('Going on, the model gets back what it said and called, with the results', inp[0].role === 'user' && inp.filter((x) => x.type === 'function_call').length === 3 && inp.filter((x) => x.type === 'function_call_output').every((o) => inp.some((c) => c.type === 'function_call' && c.call_id === o.call_id)) && inp.some((x) => x.type === 'message') && a.sent.every((s) => s.store === false && !!s.reasoning === (s.include || []).includes('reasoning.encrypted_content')), JSON.stringify(inp).slice(0, 400));
  await R(pg, (r) => { const t = [...r.querySelectorAll('.gpx-think')].at(-1); if (t.classList.contains('is-collapsed')) t.querySelector('.gpx-think-head')?.click(); });
  await pg.waitForTimeout(400);
  await pg.screenshot({ path: path.join(OUT, '01-made.png') });
  const [dl] = await Promise.all([pg.waitForEvent('download'), R(pg, (r) => [...[...r.querySelectorAll('.gpx-file')].at(-1).querySelectorAll('button')].find((b) => /Download/.test(b.textContent + b.title + b.getAttribute('aria-label'))).click())]);
  await dl.saveAs(path.join(OUT, 'tip.js'));
  check('Download gives the edited file', fs.readFileSync(path.join(OUT, 'tip.js'), 'utf8') === 'function tip(x) { return x * 0.2; }\n');

  // ---- 2: code is sealed off ----
  const probe = `const out = {};
    for (const [k, f] of Object.entries({ fetch: () => fetch('http://127.0.0.1:${spy.port}/fetch'), ws: () => new Promise((r, j) => { const w = new WebSocket('ws://127.0.0.1:${spy.port}/ws'); w.onopen = r; w.onerror = () => j(new Error('refused')); }), script: () => importScripts('http://127.0.0.1:${spy.port}/script'), db: () => new Promise((r, j) => { const q = indexedDB.open('x'); q.onsuccess = r; q.onerror = j; }), page: () => { if (typeof document === 'undefined' && typeof localStorage === 'undefined' && typeof parent === 'undefined') throw 0; } })) { try { await f(); out[k] = 'OPEN'; } catch (e) { out[k] = 'shut'; } }
    return out;`;
  a = await ask('probe', [call(['run_code', { code: probe }]), echo]);
  check('Code has no internet, no storage and no page', (a.text.match(/shut/g) || []).length === 5 && !/OPEN/.test(a.text) && knocks.length === 0, a.text + ' ' + knocks.join());
  const t0 = Date.now();
  a = await ask('hang', [call(['run_code', { code: 'console.log("started"); while (true) {}' }]), echo]);
  check('Code that hangs is stopped, and the console goes on', /started[\s\S]*Stopped: it ran longer than 10 seconds/.test(a.text) && Date.now() - t0 < 16000, a.text);
  a = await ask('oops', [call(['run_code', { code: 'const x = 1;\nthrow new TypeError("bad thing");' }]), echo]);
  check('An error in the code comes back', /Error: TypeError: bad thing/.test(a.text) && !/blob:/.test(a.text), a.text);
  check('No frames are left behind', await R(pg, (r) => r.querySelectorAll('iframe[sandbox="allow-scripts"][title="Code"]').length) === 0);
  a = await ask('odd calls', [call(['nope', {}], ['toString', {}], ['read', '{broken'], ['write', { file_path: '../../etc/x', content: 'x' }]), (b) => ({ say: toolResults(b).join(' ; ') })]);
  check('Unknown tools, broken arguments and bad paths are refused', /no tool called nope.*no tool called toString.*valid JSON.*usable file path/s.test(a.text), a.text);

  // ---- 3: it asks the user ----
  const from = sent.length;
  turns = (b, n) => (n === from ? { calls: [['ask_user_question', { question: 'Which colour?', options: ['Blue', 'Green'] }]] } : { say: 'DONE ' + toolResults(b).at(-1) });
  await type('make a poster');
  const asked = await waitFor(pg, (r) => /Which colour\?/.test(r.querySelector('.gpx-ask')?.innerText || ''));
  await pg.screenshot({ path: path.join(OUT, '02-asks.png') });
  await pg.click(sr('.gpx-ask button >> text=Green'));
  await answered();
  check('A question back, answered with a button', asked && /The user answered: Green/.test((await lastMsg()).text));
  const from2 = sent.length;
  turns = (b, n) => (n === from2 ? { calls: [['ask_user_question', { question: 'What name?' }]] } : { say: 'DONE ' + toolResults(b).at(-1) });
  await type('make a card');
  await waitFor(pg, (r) => /What name\?/.test([...r.querySelectorAll('.gpx-ask')].at(-1).innerText));
  await type('For Sam');
  await answered();
  check('…or by typing', /The user answered: For Sam/.test((await lastMsg()).text) && sent.length === from2 + 2);

  // ---- 4: music for someone who has none connected ----
  a = await ask('play halo', [call(['play_music', { title: 'Halo', kind: 'song' }]), echo]);
  check('Someone without their own player is told plainly, and nothing pretends to play', /Nothing is playing/.test(a.text) && /owner and admins/.test(a.text) && a.steps.includes('Couldn’t play it'), a.text);

  // ---- 5: the files stay; New chat clears them ----
  a = await ask('what files are there', [call(['glob', { pattern: '*' }]), echo]);
  check('The files are still there for the next question, which mentions them', /index.html/.test(a.text) && /In your workspace: index.html/.test(JSON.stringify(a.sent[0].input)), a.text);
  const from3 = sent.length;
  turns = (b, n) => (n === from3 ? { calls: [['ask_user_question', { question: 'Still there?' }]] } : { say: 'LATE ANSWER' });
  await type('one more');
  await waitFor(pg, (r) => /Still there\?/.test([...r.querySelectorAll('.gpx-ask')].at(-1)?.innerText || ''));
  await R(pg, (r) => r.querySelector('#gpa-ask-new').click());
  await pg.waitForTimeout(800);
  check('New chat in the middle ends it: no late answer, no further requests', !(await R(pg, (r) => /LATE ANSWER/.test(r.querySelector('#gpa-chat').innerText))) && sent.length === from3 + 1 && await R(pg, (r) => !r.querySelector('#gpa-ask-btn').disabled));
  a = await ask('what files are there', [call(['glob', { pattern: '*' }]), echo]);
  check('…and starts with no files', /No files match/.test(a.text), a.text);

  // ---- 6: models that can't ----
  a = await ask('hello', [() => ({ status: 400, error: 'Hosted tool \'web_search\' is not supported with this model.' }), () => ({ say: 'Hello.' })]);
  check('A model that refuses only OpenAI’s tools keeps ours', a.sent.length === 2 && a.sent[1].tools.every((t) => t.type === 'function') && /^Hello/.test(a.text), a.sent.map((s) => (s.tools || []).length).join());
  a = await ask('play halo', [() => ({ status: 400, error: 'This model does not support tools.' }), () => ({ say: 'Sure.\nPLAY_MUSIC: {"title":"Halo","kind":"song"}' })]);
  check('A model without any tools still asks for music, in words', a.sent.length === 2 && !a.sent[1].tools && /PLAY_MUSIC/.test(a.sent[1].instructions) && /couldn’t play that/.test(a.text) && !/PLAY_MUSIC/.test(a.text), a.text);
  a = await ask('queue halo and shuffle', [() => ({ say: 'QUEUE_MUSIC: {"title":"Halo","kind":"song"}\nMUSIC_CONTROL: {"action":"shuffle_on"}' })]);
  check('…and for the queue and the buttons, without pretending', !a.sent[0].tools && /QUEUE_MUSIC/.test(a.sent[0].instructions) && /Nothing was added to the queue/.test(a.text) && !/QUEUE_MUSIC|MUSIC_CONTROL|Shuffle is on/.test(a.text), a.text);
  a = await ask('play halo again', [(b, chat) => (chat ? { say: 'PLAY_MUSIC: {"title":"Halo"}' } : { status: 404, error: 'no such route' })]);
  check('…also when answers can’t stream', a.sent.at(-1).chat && /couldn’t play that/.test(a.text), a.text);

  // ---- 7: code in color ----
  const PY = '# Works out the tip\ndef tip(total, rate=0.2):\n    """Rounded."""\n    if total <= 0:\n        return None\n    return round(total * rate, 2)\n\nprint(f"Tip: {tip(50)}\\n")';
  const EVIL = '<img src=x onerror="window.__pwned = 1">\n<script>window.__pwned = 2</scr' + 'ipt>';
  a = await ask('write a tip function', [() => ({ say: 'Here it is:\n\n```python\n' + PY + '\n```\n\nAs a page:\n\n```html\n' + EVIL + '\n```\n\nPlain:\n\n```text\ndef not code\n```' })]);
  const look = () => R(pg, (r) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1); return [...m.querySelectorAll('.gpx-code pre')].map((p) => ({ text: p.textContent, bg: getComputedStyle(p).backgroundColor, kids: [...p.querySelectorAll('*')].map((x) => x.tagName).filter((t) => !/^(CODE|SPAN)$/.test(t)), c: Object.fromEntries([...p.querySelectorAll('span')].map((x) => [x.textContent, getComputedStyle(x).color]).reverse()) })); });
  let code = await look();
  check('Code is colored like VS Code', code.length === 3 && code[0].bg === 'rgb(30, 30, 30)' && code[0].c.def === 'rgb(86, 156, 214)' && code[0].c.tip === 'rgb(220, 220, 170)' && code[0].c.return === 'rgb(197, 134, 192)' && code[0].c['0.2'] === 'rgb(181, 206, 168)' && code[0].c['# Works out the tip'] === 'rgb(106, 153, 85)' && code[0].c['"""Rounded."""'] === 'rgb(206, 145, 120)', JSON.stringify(code[0]));
  check('…in a fixed-width font', await R(pg, (r) => [...r.querySelectorAll('.gpx-code pre code, .gpx-code pre span')].every((x) => /monospace/.test(getComputedStyle(x).fontFamily))));
  check('The code itself is untouched, and never runs', code[0].text.trim() === PY && code[1].text.trim() === EVIL && code.every((c) => !c.kids.length) && await pg.evaluate(() => window.__pwned === undefined), JSON.stringify(code[1]));
  check('Plain text stays plain', !Object.keys(code[2].c).length && code[2].text.trim() === 'def not code');
  await R(pg, (r) => [...r.querySelectorAll('.gpx-code')].at(-3).scrollIntoView({ block: 'start' }));
  await pg.screenshot({ path: path.join(OUT, '03-code-dark.png') });
  await R(pg, (r) => r.querySelector('[data-theme="white"]').click());
  await pg.waitForTimeout(800);
  code = await look();
  check('On a light theme, VS Code’s light colors', code[0].bg === 'rgb(255, 255, 255)' && code[0].c.def === 'rgb(0, 0, 255)' && code[0].c['# Works out the tip'] === 'rgb(0, 128, 0)', JSON.stringify([code[0].bg, code[0].c.def]));
  await pg.screenshot({ path: path.join(OUT, '04-code-light.png') });
  a = await ask('make it a file', [call(['write', { file_path: 'tip.py', content: PY }], ['present', { files: ['tip.py'] }]), () => ({ say: 'Done.' })]);
  await R(pg, (r) => [...[...r.querySelectorAll('.gpx-file')].at(-1).querySelectorAll('button')].find((b) => /Preview/.test(b.textContent)).click());
  const filePre = await R(pg, (r) => { const p = [...r.querySelectorAll('.gpx-file-pre')].at(-1); return { text: p.textContent, n: p.querySelectorAll('.c-kw').length }; });
  check('A code file’s preview is colored too', filePre.text === PY && filePre.n > 1, JSON.stringify(filePre));
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { check('Ran to the end', false, String(e.stack || e).slice(0, 700)); }
finally { await browser.close(); await env.close(); site.close?.(); spy.close?.(); }
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
