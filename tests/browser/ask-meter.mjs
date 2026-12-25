// Ask AI, under the message box: the model's name (the owner and admins pick
// another one there) and the context meter (blue, red when nearly full).
//   node tests/browser/ask-meter.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import { serve, launch, ROOT, HOST_PAGE, fakeAI } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'ask-meter-out');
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

const admin = (p, body) => fetch(env.workerUrl + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-admin-token-0123456789abcdef' }, body: JSON.stringify(body) }).then((r) => r.json());
const foot = async (pg) => { await pg.waitForTimeout(450); return R(pg, (r) => { const f = r.querySelector('#gpx-ask-foot'), m = f.querySelector('#gpx-model-btn'), c = f.querySelector('#gpx-ctx-btn'), i = c.querySelector('i'), box = f.getBoundingClientRect(), dock = r.querySelector('#gpa-ask-input').closest('.gpx-composer').getBoundingClientRect();
  return { model: m.querySelector('b').textContent, tag: m.querySelector('small').textContent, menu: m.getAttribute('aria-haspopup'), effort: f.querySelector('#gpx-effort-btn b').textContent, unused: f.querySelector('#gpx-effort-btn').classList.contains('is-unused'), next: f.querySelector('#gpx-effort-btn').getBoundingClientRect().left - m.getBoundingClientRect().right, num: c.querySelector('.gpx-ctx-num').textContent, width: parseFloat(i.style.width), color: getComputedStyle(i).backgroundColor, under: box.height > 0 && box.top >= dock.bottom - 1 && box.right <= innerWidth + 1 && f.scrollWidth <= f.clientWidth + 1 }; }); };
const menu = (pg) => R(pg, (r) => { const m = r.querySelector('#gpx-model-menu'), b = m.getBoundingClientRect(), p = m.closest('.gpa-pane').getBoundingClientRect(); return { open: !m.hidden, tabs: [...m.querySelectorAll('.gpx-model-tabs button')].map((x) => x.innerText.replace(/\n/g, ': ')), ids: [...m.querySelectorAll('.gpx-model-opt')].map((x) => x.dataset.model), on: [...m.querySelectorAll('[aria-checked="true"]')].map((x) => x.dataset.model).join(), text: m.innerText, inside: b.top >= p.top && b.left >= 0 && b.right <= innerWidth && b.height > 100, focus: (r.activeElement || { dataset: {} }).dataset.model }; });
const BLUE = 'rgb(59, 130, 246)', RED = 'rgb(239, 68, 68)';
const again = async (c) => { await c.load(); await waitFor(c.pg, (r) => getComputedStyle(r.querySelector('#gpa-login')).display === 'none'); await c.pg.waitForTimeout(1200); await c.toAsk(); await c.pg.waitForTimeout(300); };
const run = Date.now().toString(36).slice(-5);
try {
  // ---- 1: a student ----
  const c = await open(true), pg = c.pg;
  await c.signUp('stu' + run);
  let f = await foot(pg);
  check('Under the box: the model’s name, and an empty blue meter', f.under && f.model === 'gpt-6-luna' && f.tag === '+ gpt-6.2-sol' && f.effort === 'Medium' && f.num === '0%' && f.width === 0 && f.color === BLUE, JSON.stringify(f));
  await R(pg, (r) => r.querySelector('#gpx-model-btn').click());
  check('A student sees the name, but can’t change it', !f.menu && !(await menu(pg)).open);
  await pg.evaluate((u) => localStorage.setItem('gpa_ask_model', JSON.stringify({ u, id: 'gpt-6.3-astra' })), 'stu' + run);
  c.answer = () => ({ say: 'Fine.' });
  let a = await c.ask('hello there');
  check('…not by writing it into the browser’s storage either', a.sent[0].model === 'gpt-6-luna', a.sent[0].model);
  await pg.evaluate(() => localStorage.removeItem('gpa_ask_model'));
  await c.ask('x'.repeat(39000)); f = await foot(pg);
  check('It fills up as the chat gets longer, still blue', f.num === '49%' && f.width === 49 && f.color === BLUE, JSON.stringify(f));
  c.answer = () => ({ say: 'y'.repeat(27000) }); await c.ask('a long one'); await pg.waitForTimeout(500); f = await foot(pg);
  check('Near the limit it’s red', f.num === '83%' && f.color === RED, JSON.stringify(f));
  await pg.screenshot({ path: path.join(OUT, '01-red.png') });
  await again(c); f = await foot(pg);
  check('After a reload it still shows how full the chat is', f.num === '83%' && f.color === RED, JSON.stringify(f));
  await R(pg, (r) => r.querySelector('#gpx-ctx-btn').click());
  const pop = await R(pg, (r) => r.querySelector('#gpx-ctx-pop').innerText);
  check('Tapped: how many tokens, and what happens when it’s full', /83% used/.test(pop) && /16,5\d\d of 20,000 tokens/.test(pop) && /condensed into a summary/.test(pop), pop);
  c.answer = (b, chat) => ({ say: chat ? 'The user said hello and sent long texts. Nothing is open.' : 'ok' });
  await R(pg, (r) => [...r.querySelectorAll('#gpx-ctx-pop button')].at(-1).click()); await pg.waitForTimeout(1200); f = await foot(pg);
  check('Condense now makes room', parseInt(f.num, 10) < 40 && f.color === BLUE && /Done/.test(await R(pg, (r) => r.querySelector('#gpx-ctx-pop').innerText)), JSON.stringify([f, await R(pg, (r) => r.querySelector('#gpx-ctx-pop').innerText), c.sent.slice(-1).map((x) => [x.chat, x.model])]));
  c.answer = (b, chat) => ({ say: chat ? 'The user said hello and sent long texts again and again.' : 'z'.repeat(60000) });
  await c.ask('one more'); await waitFor(pg, (r) => parseInt(r.querySelector('.gpx-ctx-num').textContent, 10) < 100); f = await foot(pg);
  check('Full: condensed by itself, and the meter goes down', parseInt(f.num, 10) < 85, JSON.stringify(f));
  await R(pg, (r) => r.querySelector('#gpa-ask-new').click()); f = await foot(pg);
  check('New chat empties it', f.num === '0%' && f.color === BLUE, JSON.stringify(f));
  a = await c.ask('Prove the theorem step by step');
  check('A hard question still goes to the smart model by itself', a.sent[0].model === 'gpt-6.2-sol' && a.sent[0].reasoning.effort === 'medium' && /auto-upgraded/.test(a.text), a.sent[0].model);
  await pg.click(sr('#gpx-effort-btn'));
  const eff = () => R(pg, (r) => { const m = r.querySelector('#gpx-effort-menu'); return { open: !m.hidden, on: [...m.querySelectorAll('[aria-checked="true"]')].map((x) => x.dataset.effort).join(), n: m.querySelectorAll('.gpx-model-opt').length, text: m.innerText, tray: [...r.querySelectorAll('.gpa-reason.primary')].map((x) => x.dataset.reason).join() }; });
  let ef = await eff();
  check('Thinking effort sits next to the model: Low, Medium, High, with a check', ef.open && ef.n === 3 && ef.on === 'medium' && /How long the AI thinks/.test(ef.text) && (await foot(pg)).next < 6, JSON.stringify(ef));
  await pg.screenshot({ path: path.join(OUT, '04-effort.png') });
  await pg.click(sr('#gpx-effort-menu [data-effort="high"]')); f = await foot(pg); ef = await eff();
  a = await c.ask('Prove another theorem step by step');
  check('Picked: shown there and in Study settings, and sent with the question', f.effort === 'High' && !ef.open && ef.tray === 'high' && a.sent[0].reasoning.effort === 'high', JSON.stringify([f, ef.tray, a.sent[0].reasoning]));
  await R(pg, (r) => { r.querySelector('.gpa-reason[data-reason="low"]').click(); });
  check('Changing it in Study settings shows there too', (await foot(pg)).effort === 'Low');

  // ---- 2: an admin ----
  await admin('/admin/user/action', { u: 'stu' + run, action: 'setrole', role: 'admin' });
  await R(pg, (r) => r.querySelector('#gpa-logout-btn').click());
  await pg.waitForTimeout(300);
  await pg.fill(sr('#gpa-login-user'), 'stu' + run); await pg.fill(sr('#gpa-login-pin'), '246810'); await pg.click(sr('#gpa-login-btn'));
  await waitFor(pg, (r) => getComputedStyle(r.querySelector('#gpa-login')).display === 'none'); await pg.waitForTimeout(1500); await c.toAsk(); await pg.waitForTimeout(300);
  c.answer = () => ({ say: 'Fine.' });
  await pg.click(sr('#gpx-model-btn')); let m = await menu(pg);
  check('An admin taps the name: the list opens above it, with a check on the current one', m.open && m.inside && m.ids.length === 13 && m.on === '' && m.ids[0] === '' && m.focus === '' && m.tabs.join() === 'Model: gpt-6-luna,Hard questions: gpt-6.2-sol' && /Default/.test(m.text) && /Strong/.test(m.text), JSON.stringify(m));
  await pg.screenshot({ path: path.join(OUT, '02-menu.png') });
  await pg.keyboard.press('ArrowDown'); await pg.keyboard.press('ArrowDown'); const moved = (await menu(pg)).focus; await pg.keyboard.press('Escape');
  check('Arrow keys move, Escape closes and gives the focus back', moved === 'gpt-6.1-terra' && !(await menu(pg)).open && await R(pg, (r) => r.activeElement.id === 'gpx-model-btn'), moved);
  await pg.click(sr('#gpx-model-btn')); await pg.click(sr('#gpx-model-menu [data-model="gpt-6.1-sol"]')); f = await foot(pg);
  check('Picked: the name changes and the list closes', f.model === 'gpt-6.1-sol' && f.tag === '+ gpt-6.2-sol' && !(await menu(pg)).open, JSON.stringify(f));
  a = await c.ask('hello');
  let b = await c.ask('Prove the theorem step by step');
check('It answers, and hard questions still go to the upgraded one', a.sent[0].model === 'gpt-6.1-sol' && b.sent[0].model === 'gpt-6.2-sol', [a.sent[0].model, b.sent[0].model].join());
  await pg.click(sr('#gpx-model-btn')); await pg.click(sr('#gpx-model-menu [data-which="hard"]')); m = await menu(pg);
  check('The second tab: the model for hard questions', m.open && m.inside && m.ids.length === 14 && m.ids[1] === 'off' && m.on === '' && /Don’t switch for hard questions/.test(m.text), JSON.stringify([m.ids, m.on, m.inside]));
  await pg.screenshot({ path: path.join(OUT, '05-hard.png') });
  await pg.click(sr('#gpx-model-menu [data-model="gpt-5.2"]')); f = await foot(pg);
  b = await c.ask('Prove the theorem step by step');
  check('Picked: hard questions go to it', f.model === 'gpt-6.1-sol' && f.tag === '+ gpt-5.2' && b.sent[0].model === 'gpt-5.2' && b.sent[0].reasoning.effort === 'low' && /gpt-5\.2 · OpenAI · auto-upgraded/.test(b.text), JSON.stringify([f, b.sent[0].model, b.text]));
  await pg.click(sr('#gpx-model-btn')); await pg.keyboard.press('ArrowRight'); const other = (await menu(pg)).on; await pg.click(sr('#gpx-model-menu [data-model="off"]')); f = await foot(pg);
  b = await c.ask('Prove the theorem step by step');
  check('Same model: hard questions stay with the first, with the effort', other === 'gpt-5.2' && f.tag === '' && !f.unused && b.sent[0].model === 'gpt-6.1-sol' && b.sent[0].reasoning.effort === 'low', JSON.stringify([other, f, b.sent[0].model]));
  await pg.click(sr('#gpx-model-btn')); await pg.keyboard.press('ArrowRight'); await pg.click(sr('#gpx-model-menu [data-model="gpt-5.2"]'));
  await again(c); f = await foot(pg);
  check('Both are still picked after a reload', f.model === 'gpt-6.1-sol' && f.tag === '+ gpt-5.2' && f.effort === 'Low', JSON.stringify(f));
  await pg.click(sr('#gpx-model-btn')); await pg.click(sr('#gpa-ask-input'));
  check('A tap elsewhere closes the list', !(await menu(pg)).open);
  for (const [name, w, h] of [['phone', 390, 844], ['small', 320, 568]]) {
    await pg.setViewportSize({ width: w, height: h }); await pg.waitForTimeout(400); await R(pg, (r) => r.querySelector('#gpx-model-btn').click()); m = await menu(pg); f = await foot(pg);
    await pg.screenshot({ path: path.join(OUT, `03-${name}.png`) });
    check(`It fits a ${name} screen (${w} wide)`, f.under && m.open && m.inside, JSON.stringify([f, m.inside]));
    await pg.keyboard.press('Escape');
  }
  await pg.setViewportSize({ width: 1200, height: 900 });
  await pg.click(sr('#gpx-model-btn')); await pg.click(sr('#gpx-model-menu [data-model=""]'));
  a = await c.ask('hello again');
  check('Default puts it back', a.sent[0].model === 'gpt-6-luna' && (await foot(pg)).model === 'gpt-6-luna');

  // ---- 3: an admin the owner gave models to ----
  await pg.click(sr('#gpx-model-btn')); await pg.click(sr('#gpx-model-menu [data-model="gpt-6.3-astra"]'));
  const set = await admin('/admin/models/set', { action: 'user', u: 'stu' + run, base: 'gpt-6-sol', smart: 'gpt-6.1-terra', autoUpgrade: 'on' });
  await again(c); await waitFor(pg, (r) => r.querySelector('#gpx-model-btn b').textContent === 'gpt-6-sol'); f = await foot(pg);
  await pg.click(sr('#gpx-model-btn')); m = await menu(pg);
  check('An admin the owner gave models to picks among those only', set.ok && f.model === 'gpt-6-sol' && m.ids.join() === ',gpt-6-sol,gpt-6.1-terra' && f.tag === '+ gpt-6.1-terra' && /owner chose/.test(m.text), JSON.stringify([set.error, f, m]));
  await pg.click(sr('#gpx-model-menu [data-model="gpt-6.1-terra"]')); a = await c.ask('hi');
  check('…and gets the one picked', a.sent[0].model === 'gpt-6.1-terra', a.sent[0].model);
  await c.ctx.close();
  check('No page errors', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) { check('The run finished', false, String((e && e.stack) || e)); } finally {
  await browser.close(); site.close?.(); await env.close();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
