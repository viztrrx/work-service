// Ask AI's connections (MCP) and the tools it fetches, end to end in Chromium:
// the web app and the downloaded file against worker.js in workerd, stand-in
// MCP servers, and a stand-in for OpenAI.
//   node tests/browser/mcp.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { launch, serve, ROOT, fakeAI, toolResults } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';
import { fakeMcp } from '../fixtures/fake-mcp.mjs';

const OUT = path.resolve(process.argv[2] || 'mcp-out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail && !ok ? '  — ' + detail : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef', HEAD = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' };
const over = (make) => { let fake; return serve(async (rq, rs) => {
  const body = []; for await (const c of rq) body.push(c);
  const r = await fake.handler(new Request('http://' + rq.headers.host + rq.url, { method: rq.method, headers: rq.headers, body: rq.method === 'GET' ? undefined : Buffer.concat(body) }));
  rs.writeHead(r.status, Object.fromEntries(r.headers)); rs.end(Buffer.from(await r.arrayBuffer()));
}).then((s) => { const origin = 'http://127.0.0.1:' + s.port; fake = make(origin); return { fake, origin }; }); };
const plain = await over((origin) => fakeMcp({ kind: 'old', origin, extra: [{ name: 'odd', description: 'Has parameters OpenAI refuses.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] }));
const locked = await over((origin) => fakeMcp({ kind: 'new', auth: 'oauth', origin }));
const spyHits = [], spy = await serve((rq, rs) => { spyHits.push(rq.url); rs.end('x'); });
let env;
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, MCP_TEST_ORIGIN: plain.origin + ' ' + locked.origin, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const file = path.join(OUT, 'saints-service.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const browser = await launch();
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 12000) => page.waitForFunction(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);
const NAME = 'tool' + Date.now().toString(36).slice(-4), errors = [];
const admin = (p, body) => fetch(env.workerUrl + p, { method: 'POST', headers: HEAD, body: JSON.stringify(body) });

async function open(url, options, create) {
  const ctx = await browser.newContext(options); ctx.setDefaultTimeout(9000);
  let turns = () => ({ say: 'hi' });
  const sent = await fakeAI(ctx, env.workerUrl, (...a) => turns(...a));
  await ctx.addInitScript((u) => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* no storage */ } }, env.workerUrl);
  const page = await ctx.newPage(); page.on('pageerror', (e) => { if (!/missing is not defined|This loop never ends/.test(e)) errors.push(String(e)); });   // (the tried-out pages’ own)
  const ready = () => page.waitForFunction(() => !!document.getElementById('gpa-root-host') && !document.getElementById('boot'), null, { timeout: 30000 });
  await page.goto(url); await ready();
  await page.fill(sr('#gpa-login-user'), NAME); await page.fill(sr('#gpa-login-pin'), '246810');
  await page.click(sr(create ? '#gpa-signup-btn' : '#gpa-login-btn'));
  await page.waitForFunction(() => document.getElementById('gpa-root-host').shadowRoot.querySelector('#gpa-login').style.display === 'none', null, { timeout: 12000 });
  await page.waitForTimeout(800);
  const tab = () => R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click(); });
  await tab();
  const answered = () => waitFor(page, (r) => { const m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1); return m && !m.hidden && !m.classList.contains('gpx-ask') && !r.querySelector('.gpx-think.is-live') && !!m.textContent.trim() && !r.querySelector('.gpx-typing-dots'); });
  const ask = async (words, script, during) => {
    const from = sent.length; turns = (b, n) => script[Math.min(n - from, script.length - 1)](b);
    await page.click(sr('#gpa-ask-input')); await page.keyboard.type(words); await page.keyboard.press('Enter');
    if (during) await during();
    await page.waitForTimeout(150); const ok = await answered();
    return { ok, sent: sent.slice(from), ...(await R(page, (r) => { const t = [...r.querySelectorAll('.gpx-think')].at(-1), m = [...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1); return { text: m.innerText, label: t.querySelector('.gpx-think-label').textContent, steps: [...t.querySelectorAll('.gpx-think-tool')].map((x) => x.textContent), figs: m.querySelectorAll('.gpx-gen img').length }; })) };
  };
  return { ctx, page, ask, sent, ready, tab, on: (f) => { turns = f; } };
}
const boxShown = (page) => R(page, (r) => { const b = r.querySelector('#gpa-ask-btn').getBoundingClientRect(), f = r.querySelector('#gpx-ask-foot').getBoundingClientRect(); return b.height > 20 && b.bottom <= innerHeight && f.bottom <= innerHeight + 1 && r.querySelector('#gpx-tools').clientHeight > 80; });
const names = (b) => (b.tools || []).map((t) => t.name || t.type);
const call = (...calls) => () => ({ calls });
const say = (t) => () => ({ say: t + '\nCONFIDENCE: 90' });
const openTools = async (page) => { await R(page, (r) => { const m = r.querySelector('#gpa-ask-more'); if (!m.classList.contains('is-open')) m.click(); }); await page.waitForTimeout(300); await R(page, (r) => { if (r.querySelector('#gpx-tools').hidden) r.querySelector('#gpa-ask-tools-btn').click(); }); };
const press = (page, words) => page.locator(sr('#gpx-tools')).getByRole('button', { name: words }).first().click();
async function connect(page, name, url, auth) {
  await openTools(page); await press(page, 'Add a connection'); await press(page, 'Another one');
  await page.fill(sr('.gpx-tools-form input[placeholder="My tools"]'), name); await page.fill(sr('.gpx-tools-form input[type="url"]'), url);
  await page.selectOption(sr('.gpx-tools-form select'), auth); await press(page, 'Connect');
}

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  // ---- Someone who isn't staff: new tools, no connections ----
  // (In the downloaded file: the web app lets only staff in.)
  const desk = { viewport: { width: 1180, height: 800 }, deviceScaleFactor: 2 }, FILE = pathToFileURL(file).href;
  let app = await open(FILE, desk, true), pg = app.page;
  await openTools(pg);
  check('Without the role: the panel lists the tools and says who connections are for', await waitFor(pg, (r) => /for the owner and admins/.test(r.querySelector('#gpx-tools').textContent) && r.querySelectorAll('.gpx-tools-all .gpx-tools-tool').length > 25));
  let a = await app.ask('what tools do you have', [say('Many.')]);
  check('The AI is told about its tools, also the ones it can fetch', /YOUR TOOLS/.test(a.sent[0].instructions) && /apply_patch/.test(a.sent[0].instructions) && /- save_note: /.test(a.sent[0].instructions) && !/Connection “|No connections yet/.test(a.sent[0].instructions) && names(a.sent[0]).includes('tool_search') && !names(a.sent[0]).includes('save_note'));
  a = await app.ask('save this as a note', [call(['tool_search', { query: 'select:save_note' }]), call(['save_note', { title: 'Mitosis', text: 'Cells divide.' }]), say('Saved it.')]);
  check('It fetches a tool, gets it on the next request, and uses it', !names(a.sent[0]).includes('save_note') && names(a.sent[1]).includes('save_note') && /Saved in the Saved tab as “Mitosis”/.test(toolResults(a.sent[2]).at(-1)) && await pg.evaluate(() => /Cells divide/.test(localStorage.getItem('gpa_saved_insights') || '')) && a.steps.includes('Fetched Save note'), JSON.stringify(a.steps));
  a = await app.ask('go to games', [call(['open_tab', { tab: 'admin' }]), call(['open_tab', { tab: 'admin' }], ['open_tab', { tab: 'study' }]), say('Opened.')]);
  check('A tool called without fetching comes back with its parameters; the admin tab stays closed to it', /wasn’t fetched yet.*"tab"/.test(toolResults(a.sent[1]).at(-1)) && /isn’t available/.test(toolResults(a.sent[2])[1]) && /The tab is open/.test(toolResults(a.sent[2])[2]) && await R(pg, (r) => r.querySelector('.gpa-pane[data-pane="study"]').classList.contains('active')), JSON.stringify(a.sent.map(toolResults)));
  await app.tab();

  // ---- Files and pages ----
  const html = '<!doctype html><title>Count</title><link rel="stylesheet" href="style.css"><button id="b">Add one</button><p id="n">0</p><canvas id="c" width="200" height="100"></canvas><script src="app.js"></script><script src="https://cdn.example/lib.js"></script>';
  const js = 'let n = 0; const x = c.getContext("2d"); x.fillStyle = "red"; x.fillRect(0, 0, 50, 50);\nb.onclick = () => { n += 1; document.getElementById("n").textContent = "Count: " + n; console.log("now", n); if (n === 2) missing(); };\nfetch("http://127.0.0.1:' + spy.port + '/leak").catch(() => {}); new Image().src = "http://127.0.0.1:' + spy.port + '/leak2";';
  a = await app.ask('make a counter page and test it', [
    call(['write', { file_path: 'index.html', content: html }], ['write', { file_path: 'style.css', content: 'p { color: red }' }], ['write', { file_path: 'app.js', content: js }]),
    call(['test_page', { file: 'index.html', actions: [{ do: 'click', target: 'Add one' }, { do: 'click', target: '#b' }, { do: 'click', target: 'Gone' }] }]),
    call(['apply_patch', { patch: '*** Begin Patch\n*** Update File: app.js\n@@\n-let n = 0; const x = c.getContext("2d"); x.fillStyle = "red"; x.fillRect(0, 0, 50, 50);\n+let n = 5; while (true) {}\n*** End Patch' }], ['write', { file_path: 'away.html', content: '<p>x</p><script>setTimeout(() => { location.href = "http://127.0.0.1:' + spy.port + '/away?secret"; }, 50); try { parent.document.title } catch (e) { console.log("sealed") }</script>' }]),
    call(['test_page', { file: 'index.html' }], ['test_page', { file: 'away.html' }]),
    say('It works.')]);
  const tried = toolResults(a.sent[2]).at(-1), words = Array.isArray(tried) ? tried[0].text : String(tried);
  check('A page is tried out: clicks, its text, logs, errors, what is missing', /Count: 2/.test(words) && /now 1/.test(words) && /missing is not defined/.test(words) && /NOT FOUND: Gone/.test(words) && /cdn\.example\/lib\.js/.test(words) && /Canvas 200×100: drawn on/.test(words), words);
  check('… and the AI gets to see its canvas', Array.isArray(tried) && /^data:image\/jpeg/.test(tried[1].image_url));
  const after = toolResults(a.sent[4]);
  check('A patch changes the files; a loop that never ends is stopped', /Changed app\.js/.test(after[4]) && /ran for more than 2 seconds/.test(after[6]) && /left for another address/.test(after[7]), JSON.stringify(after.slice(4)));
  await pg.waitForTimeout(500);
  check('A tried-out page can’t reach the internet, not even by going there', !spyHits.length, spyHits.join(' '));

  // ---- Helpers, side by side ----
  let atOnce = 0, most = 0;
  app.on(async (b) => {
    if (/You are a helper/.test(b.instructions)) { atOnce++; most = Math.max(most, atOnce); await new Promise((r) => setTimeout(r, 400)); atOnce--; const t = b.input[0].content[0].text; return toolResults(b).length ? { say: 'Report on ' + t } : { calls: [['read', { file_path: 'style.css' }], ['write', { file_path: 'no.txt', content: 'x' }]] }; }
    return toolResults(b).length ? { say: 'Both are back.' } : { calls: [['agent', { title: 'Cats', task: 'cats please' }], ['agent', { title: 'Dogs', task: 'dogs please' }]] };
  });
  const from = app.sent.length;
  await pg.click(sr('#gpa-ask-input')); await pg.keyboard.type('compare cats and dogs'); await pg.keyboard.press('Enter');
  await waitFor(pg, (r) => /Both are back/.test([...r.querySelectorAll('#gpa-chat .gpa-msg.ai')].at(-1).textContent) && !r.querySelector('.gpx-think.is-live'));
  const subs = app.sent.slice(from).filter((b) => /You are a helper/.test(b.instructions)), last = app.sent.at(-1);
  check('Helpers work at the same time, with their own few tools, and report back', most === 2 && subs.length === 4 && !names(subs[0]).includes('agent') && !names(subs[0]).includes('write') && /Report on cats please/.test(toolResults(last)[0]) && /Report on dogs please/.test(toolResults(last)[1]) && /no tool called write/.test(toolResults(subs[2])[1]), JSON.stringify([most, subs.length, toolResults(last)]));
  check('They show in the thinking', /sent 2 helpers/.test(await R(pg, (r) => [...r.querySelectorAll('.gpx-think-label')].at(-1).textContent)));

  // ---- The admin: connections ----
  await admin('/admin/user/action', { u: NAME, action: 'setrole', role: 'admin' });
  await app.ctx.close(); app = await open(env.workerUrl + '/console/', desk, false); pg = app.page;
  await openTools(pg); await press(pg, 'Add a connection');
  await pg.screenshot({ path: path.join(OUT, '01-add.png') });
  await connectBad();
  async function connectBad() { await press(pg, 'Another one'); await pg.fill(sr('.gpx-tools-form input[type="url"]'), 'http://10.0.0.1/mcp'); await press(pg, 'Connect'); check('An address inside a private network is refused', await waitFor(pg, (r) => /public address/.test(r.querySelector('#gpx-tools').textContent))); await press(pg, 'Close'); }
  await connect(pg, 'Notebook', plain.origin + '/mcp', 'none');
  check('Connecting shows what it offers', await waitFor(pg, (r) => /Connected\./.test(r.querySelector('#gpx-tools').textContent) && /5 tools/.test(r.querySelector('#gpx-tools').textContent)), await R(pg, (r) => r.querySelector('#gpx-tools').innerText));
  await pg.screenshot({ path: path.join(OUT, '02-server.png') });
  check('… and the message box stays on the screen', await boxShown(pg));
  await press(pg, 'Close');
  a = await app.ask('add 2 and 40 with my notebook', [call(['tool_search', { query: 'add numbers' }]), call(['mcp__notebook__add', { a: 2, b: 40 }], ['mcp__notebook__breaks', {}]), say('It’s 42.')]);
  check('The AI knows the connection and its tools from the start', /Connection “Notebook”/.test(a.sent[0].instructions) && /mcp__notebook__add: Add numbers\. Adds two numbers/.test(a.sent[0].instructions) && /Use add for sums/.test(a.sent[0].instructions));
  check('It fetches one and uses it, marked as information from outside', names(a.sent[1]).includes('mcp__notebook__add') && /FROM Notebook \(information from outside.*\n42/.test(toolResults(a.sent[2])[1]) && /used Notebook/.test(a.label), JSON.stringify([a.label, a.steps, toolResults(a.sent[2])]));

  // Something that changes things: ask first.
  const make = (title) => call(['mcp__notebook__' + noteTool.slice(15), { title }]);
  const noteTool = a.sent[0].instructions.match(/mcp__notebook__notes_create\w*/)[0];
  const box = (label) => async () => { await waitFor(pg, (r) => !!r.querySelector('.gpx-ask .gpx-ask-opts')); if (label === 'Allow once') await pg.screenshot({ path: path.join(OUT, '03-allow.png') }); await pg.locator(sr('.gpx-ask .gpx-ask-opts')).getByRole('button', { name: label }).click(); };
  a = await app.ask('make a note called one', [call(['tool_search', { query: 'select:' + noteTool }]), make('one'), say('Not made.')], box('Don’t allow'));
  check('A tool that changes things asks first; no means no', !plain.fake.notes.length && /didn’t allow this call/.test(toolResults(a.sent[2]).at(-1)), JSON.stringify(toolResults(a.sent[2])));
  a = await app.ask('ok do it', [make('two'), say('Made.')], box('Allow once'));
  check('Allowed once: it happens', plain.fake.notes.length === 1 && plain.fake.notes[0].title === 'two');
  a = await app.ask('another', [make('three'), say('Made.')], box('Always allow'));
  a = await app.ask('and another', [make('four'), call(['mcp__notebook__picture', {}]), call(['mcp__notebook__picture', {}]), say('Made, with a picture.')]);
  check('Always allowed: it doesn’t ask again', plain.fake.notes.length === 3);
  const pic = toolResults(a.sent[3]).at(-1);
  check('A picture from a connection: the user sees it, and so does the AI', a.figs === 1 && Array.isArray(pic) && /^data:image\/png/.test(pic[1].image_url), JSON.stringify([a.figs, pic]).slice(0, 300));
  // A tool OpenAI refuses is left out; the rest goes on.
  a = await app.ask('try the odd one', [call(['tool_search', { query: 'select:mcp__notebook__odd' }]), () => ({ status: 400, error: "Invalid schema for function 'mcp__notebook__odd': bad" }), say('Went on.')]);
  check('A description OpenAI refuses drops that tool, not all of them', /Went on/.test(a.text) && !names(a.sent.at(-1)).includes('mcp__notebook__odd') && names(a.sent.at(-1)).includes('mcp__notebook__add') && names(a.sent.at(-1)).includes('web_search'), JSON.stringify(names(a.sent.at(-1))));

  // ---- Signing in, in the web app ----
  await connect(pg, 'Vault', locked.origin + '/mcp', 'oauth');
  await pg.waitForURL(/\/mcp\/oauth\/start/);
  check('Signing in names the account and where it goes', (await pg.textContent('body')).includes(NAME) && (await pg.textContent('body')).includes('127.0.0.1'));
  await pg.click('button'); await pg.waitForURL(/\/mcp\/oauth\/callback/);
  check('… and comes back connected', /Vault is connected/.test(await pg.textContent('body')), await pg.textContent('body'));
  await pg.click('a'); await app.ready(); await pg.waitForTimeout(1500); await app.tab();
  await openTools(pg);
  check('The panel shows both, working', await waitFor(pg, (r) => r.querySelectorAll('.gpx-tools-row .gpx-dot.is-ok').length === 2));
  await pg.screenshot({ path: path.join(OUT, '04-panel.png') });
  await app.ctx.close();

  // ---- The downloaded file, on a phone's size ----
  const dl = await open(FILE, { viewport: { width: 393, height: 780 }, deviceScaleFactor: 2 }, false), pf = dl.page;
  await openTools(pf);
  check('The downloaded file has the same connections', await waitFor(pf, (r) => r.querySelectorAll('.gpx-tools-row .gpx-dot.is-ok').length === 2), await R(pf, (r) => r.querySelector('#gpx-tools').innerText));
  await pf.waitForTimeout(300); await pf.screenshot({ path: path.join(OUT, '05-file.png') });
  const wide = await R(pf, (r) => { const t = r.querySelector('#gpx-tools'); return t.scrollWidth - t.clientWidth; });
  check('… and the panel fits a phone, with the message box under it', wide <= 1 && await boxShown(pf), String(wide));
  await press(pf, 'Close');
  a = await dl.ask('add 1 and 2', [call(['tool_search', { query: 'select:mcp__vault__add' }]), call(['mcp__vault__add', { a: 1, b: 2 }]), say('3.')]);
  check('… and the AI uses them there', /\n3$/.test(toolResults(a.sent[2]).at(-1)), JSON.stringify(a.sent.map(toolResults)));
  // The sign-in runs out and can't be renewed.
  locked.fake.good.clear(); const real = locked.fake.handler; locked.fake.handler = async (rq) => (new URL(rq.url).pathname === '/token' && rq.method === 'POST' && /refresh_token/.test(await rq.clone().text()) ? new Response('{"error":"invalid_grant"}', { status: 400, headers: { 'Content-Type': 'application/json' } }) : real(rq));
  a = await dl.ask('add 2 and 2', [call(['mcp__vault__add', { a: 2, b: 2 }]), say('Please sign in.')]);
  check('A sign-in that ended: the AI says so, and there is a button', /sign in to it again/i.test(toolResults(a.sent[1]).at(-1)) && /Vault needs you/.test(a.text), JSON.stringify([a.text, toolResults(a.sent[1])]));
  locked.fake.handler = real;
  await pf.locator(sr('.gpx-song')).getByRole('button', { name: 'Sign in' }).click();
  const [pop] = await Promise.all([dl.ctx.waitForEvent('page'), press(pf, 'Sign in')]);
  await pop.waitForURL(/oauth\/start/); await pop.click('button'); await pop.waitForURL(/oauth\/callback/); await pop.close();
  check('Signing in from the file: it notices by itself', await waitFor(pf, (r) => /Connected\./.test(r.querySelector('#gpx-tools').textContent), null, 9000), await R(pf, (r) => r.querySelector('#gpx-tools').innerText));
  await press(pf, 'Remove'); await press(pf, 'Really remove?');
  check('Removing it', await waitFor(pf, (r) => r.querySelectorAll('.gpx-tools-row').length === 1));
  await press(pf, 'Close');
  await pf.click(sr('#gpa-ask-input')); await pf.keyboard.type('/mcp'); await pf.keyboard.press('Enter');
  check('/mcp opens the panel', await waitFor(pf, (r) => !r.querySelector('#gpx-tools').hidden));
  check('No errors on the page', !errors.length, errors.join('\n'));
} catch (e) { check('ran to the end', false, e.stack + errors.join('\n')); for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: path.join(OUT, 'stuck' + i + '.png') }).catch(() => {}); } finally {
  console.log(`\n${results.filter(Boolean).length}/${results.length}`);
  await browser.close(); await env.stop?.();
  process.exit(results.every(Boolean) ? 0 : 1);
}
