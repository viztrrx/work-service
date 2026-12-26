// The admin shell (the >_ in the header): who gets it, what it does, and that
// the Worker decides. Against worker.js in workerd, in the downloaded file, in
// the web app, and on an (emulated) iPhone; each on its own Worker.
// (Its music commands with a song playing are in spotify-sound.mjs, app-2.)
//   node tests/browser/admin-shell.mjs [outDir] [file | app | phone]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, serve, ROOT } from './harness.mjs';
import { startEnv } from './env.mjs';
import { pointAtWorker } from '../../web/offline.js';

const OUT = path.resolve(process.argv[2] || 'admin-shell-out'), PART = process.argv[3] || '';
fs.mkdirSync(OUT, { recursive: true });
if (!PART) {
  const runs = await Promise.all(['file', 'app', 'phone'].map((p) => new Promise((done) => {
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), OUT, p], { stdio: ['ignore', 'pipe', 'inherit'] }); let text = '';
    c.stdout.on('data', (d) => { text += d; }); c.on('close', (code) => done({ code, text }));
  })));
  runs.forEach((r) => console.log(r.text.trim()));
  const n = runs.map((r) => /(\d+)\/(\d+) checks passed/.exec(r.text) || [0, 0, 1]);
  console.log(`${n.reduce((s, x) => s + Number(x[1]), 0)}/${n.reduce((s, x) => s + Number(x[2]), 0)} checks passed in all`);
  process.exit(runs.every((r) => r.code === 0) ? 0 : 1);
}
const { devices: PHONES } = createRequire(path.join(ROOT, 'package.json'))('playwright');
const results = [], errors = []; let paused = '';
const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  [${PART}] ${name}${!ok && detail ? '  — ' + String(detail).replace(/\n/g, ' ⏎ ').slice(-600) : ''}`); };
const TOKEN = 'test-admin-token-0123456789abcdef', OWNER_CODE = 'owner-code-test-0123456789', PIN = '246810', run = Date.now().toString(36).slice(-4);
const ADA = 'ada' + run, MOD = 'mod' + run, SAM = 'sam' + run;
const scriptHost = await serve((rq, rs) => { rs.setHeader('Content-Type', 'text/plain'); rs.end(pointAtWorker(fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8'), env.workerUrl)); });
const env = await startEnv({ appGate: true, extraEnv: { ADMIN_TOKEN: TOKEN, OWNER_CODE, CONSOLE_SCRIPT_URL: `http://127.0.0.1:${scriptHost.port}/script.js` } });
const admin = (p, b) => fetch(env.workerUrl + p, { method: b ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.json());
const register = async (user, headers = {}) => {
  const verifier = crypto.pbkdf2Sync(`gpa-server|${user}|${PIN}`, 'gpa-server-salt|' + user, 210000, 32, 'sha256').toString('hex');
  const r = await fetch(env.workerUrl + '/auth/register', { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body: JSON.stringify({ user, verifier, device: crypto.randomBytes(16).toString('hex') }) });
  if (!r.ok) throw new Error('register ' + user + ' ' + r.status + ' ' + await r.text());
};
const browser = await launch();
const file = path.join(OUT, PART + '.html');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-offline.mjs'), '--out', file, '--worker', env.workerUrl], { stdio: 'ignore' });
const FILE = pathToFileURL(file).href, APP = env.workerUrl + '/console/';
const R = (page, fn, arg) => page.evaluate(([f, a]) => (0, eval)(f)(document.getElementById('gpa-root-host').shadowRoot, a), [String(fn), arg]);
const sr = (sel) => `#gpa-root-host >> ${sel}`;
const waitFor = (page, fn, arg, ms = 10000) => page.waitForFunction(([f, a]) => { const h = document.getElementById('gpa-root-host'); return !!h && (0, eval)(f)(h.shadowRoot, a); }, [String(fn), arg], { timeout: ms, polling: 50 }).then(() => true, () => false);

async function signIn(page, user) {
  await page.fill(sr('#gpa-login-user'), user); await page.fill(sr('#gpa-login-pin'), PIN); await page.click(sr('#gpa-login-btn'));
  if (!(await waitFor(page, (r) => r.querySelector('#gpa-login').style.display === 'none', null, 20000))) throw new Error('sign-in ' + user + ': ' + await R(page, (r) => r.querySelector('#gpa-login-msg').textContent));
  await page.waitForTimeout(900);
  await R(page, (r) => { const b = r.querySelector('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'); if (b && b.offsetParent) b.click(); });
}
async function open(where, user, opts = { viewport: { width: 1200, height: 820 } }) {
  const ctx = await browser.newContext(opts); ctx.setDefaultTimeout(8000);
  await ctx.addInitScript((u) => { if (/^http/.test(location.protocol)) Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); try { localStorage.setItem('gpa_admin_tele_endpoint', u); localStorage.setItem('gpa_openai_key_skip', '1'); } catch (e) { /* ignore */ } }, env.workerUrl);
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(user + ': ' + e));
  await page.goto(where); await page.waitForFunction(() => !!document.getElementById('gpa-root-host'), null, { timeout: 30000 });
  await signIn(page, user);
  return page;
}
const button = (page) => R(page, (r) => { const b = r.querySelector('#gpa-shell'); return !!b && !!b.offsetParent; });
const isOpen = (page) => R(page, (r) => !r.querySelector('#gsh').hidden);
const text = (page) => R(page, (r) => r.querySelector('.gsh-out').innerText);
const ready = (page) => waitFor(page, (r) => / · (owner|admin)$/.test(r.querySelector('.gsh-who').textContent));
// Types a command as a person would and gives back what it said.
async function cmd(page, line, { ask } = {}) {
  const n = await R(page, (r) => r.querySelector('.gsh-out').childElementCount);
  await page.fill(sr('.gsh-i'), line); await page.press(sr('.gsh-i'), 'Enter');
  if (ask) return (await waitFor(page, (r) => /yes or no/.test(r.querySelector('.gsh-ps').textContent))) ? R(page, (r) => r.querySelector('.gsh-l.ask:last-child').textContent) : 'no question: ' + await text(page);
  await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true', null, 20000);
  return R(page, (r, k) => [...r.querySelectorAll('.gsh-out > *')].slice(k).filter((e) => !e.matches('.cmd')).map((e) => e.innerText).join('\n'), n);
}
const answer = async (page, a) => { await page.fill(sr('.gsh-i'), a); await page.press(sr('.gsh-i'), 'Enter'); await waitFor(page, (r) => r.querySelector('#gsh').dataset.busy !== 'true' && r.querySelector('.gsh-ps').textContent === '$', null, 20000); return R(page, (r) => r.querySelector('.gsh-out').lastElementChild.innerText); };
const chips = (page) => R(page, (r) => [...r.querySelectorAll('.gsh-chips button')].map((b) => b.textContent));
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${PART}-${name}.png`) });
const state = async (u) => (await admin('/admin/users')).users.find((x) => x.key === u);

try {
  await admin('/admin/config', { allowlist: { on: false, users: [] } });
  await register('ivan', { 'X-GPA-Owner': OWNER_CODE });
  for (const u of [ADA, MOD, SAM]) await register(u);
  await admin('/admin/user/action', { u: ADA, action: 'setrole', role: 'admin' }); await admin('/admin/user/action', { u: MOD, action: 'setrole', role: 'moderator' });

  if (PART === 'file') {
    for (const [u, who] of [[SAM, 'Someone without a role'], [MOD, 'A moderator']]) {
      const p = await open(FILE, u);
      check(`${who} has no button for it…`, !(await button(p)));
      await p.keyboard.press('Control+Backquote'); await p.waitForTimeout(200);
      check('…and Ctrl+` does nothing', !(await isOpen(p)));
      await R(p, (r) => { r.querySelector('#gpa-shell').hidden = false; r.querySelector('#gpa-shell').click(); });
      check('…nor does the button, put back by hand', !(await isOpen(p)));
      await p.context().close();
    }
    const p = await open(FILE, 'ivan');
    check('The owner has the button', await button(p));
    await p.keyboard.press('Control+Backquote');
    check('Ctrl+` opens it, ready to type', await isOpen(p) && await R(p, (r) => r.activeElement === r.querySelector('.gsh-i')));
    check('The server says who it is', await ready(p) && /^ivan · owner$/.test(await R(p, (r) => r.querySelector('.gsh-who').textContent)));
    const help = await cmd(p, 'help');
    check('help lists every command', ['play', 'skip', 'theme', 'online', 'mute', 'banner', 'feature', 'exit'].every((c) => new RegExp('(^|\\n)' + c + '\\b').test(help)), help);
    check('…from its start, however long it is', await R(p, (r) => { const o = r.querySelector('.gsh-out'), c = o.querySelector('.cmd:last-of-type') || [...o.querySelectorAll('.cmd')].at(-1); return o.scrollHeight > o.clientHeight && Math.abs(c.getBoundingClientRect().top - o.getBoundingClientRect().top) < 20; }));
    await shot(p, 'help');
    check('An unknown command says so', /no command called “fly”/.test(await cmd(p, 'fly')));
    check('It never runs code', /no command called/.test(await cmd(p, 'window.__ran=1')) && !(await p.evaluate(() => window.__ran)));
    check('…nor shows typed HTML as HTML', /no command called/.test(await cmd(p, '<img/src=x/onerror=window.__ran=1>')) && !(await p.evaluate(() => window.__ran)) && await R(p, (r) => !r.querySelector('.gsh-out img')));
    // the site
    const st = await cmd(p, 'status'); check('status', /People\s+\d+ (person|people) online now, 4 accounts/.test(st) && /version/.test(st), st);
    const us = await cmd(p, 'users ' + run); check('users finds by part of a name', [ADA, MOD, SAM].every((u) => us.includes(u)) && /admin/.test(us) && /3 accounts/.test(us), us);
    const one = await cmd(p, 'user ' + SAM); check('user shows one account', one.includes(SAM + ' (user)') && /Warnings\s+0/.test(one), one);
    check('A name that isn’t there is not acted on, only a near one suggested', new RegExp('no account called “sam”.*Did you mean ' + SAM).test(await cmd(p, 'block sam')) && (await state(SAM)).state === 'active');
    // mute: asks first
    const q = await cmd(p, `mute ${SAM} 30m`, { ask: true }); check('mute asks first, with the name and how long', q.startsWith(`Mute ${SAM} for 30 minutes?`), q);
    check('…as Yes and No to press', (await chips(p)).join() === 'Yes,No');
    await shot(p, 'question');
    check('Enter alone is a no', /Nothing was changed/.test(await answer(p, '')) && !(await state(SAM)).muted);
    await cmd(p, `mute ${SAM} 30m`, { ask: true }); const y = await answer(p, 'y');
    const muted = await state(SAM), d = await admin('/admin/user?u=' + SAM), left = ((d.moderation || {}).mutedUntil || 0) - Date.now();
    check('yes does it, for that long', y === `${SAM} is muted for 30 minutes.` && muted.muted && left > 28 * 60e3 && left <= 30 * 60e3, JSON.stringify([y, muted, left]));
    check('unmute', /isn’t muted/.test(await cmd(p, 'unmute ' + SAM)) && !(await state(SAM)).muted);
    await cmd(p, 'warn ' + SAM, { ask: true }); await answer(p, 'yes'); check('warn', (await state(SAM)).strikes === 1 || (await admin('/admin/user?u=' + SAM)).moderation.strikes === 1);
    await cmd(p, 'block ' + SAM, { ask: true }); await answer(p, 'yes'); check('block', (await state(SAM)).state === 'blocked');
    await cmd(p, 'unblock ' + SAM); check('unblock', (await state(SAM)).state === 'active');
    check('Not yourself', /That’s you/.test(await cmd(p, 'block ivan')));
    // for everyone
    await cmd(p, 'banner "Exam week && good luck"', { ask: true }); await answer(p, 'y');
    check('banner, with && in quotes as text', (await admin('/admin/config/view')).config.broadcast === 'Exam week && good luck', JSON.stringify((await admin('/admin/config/view')).config.broadcast));
    await cmd(p, 'announce Back at 9', { ask: true }); await answer(p, 'y'); const an = (await admin('/admin/config/view')).config.announcement;
    await cmd(p, 'announce off'); check('announce, and off again', an && an.text === 'Back at 9' && !(await admin('/admin/config/view')).config.announcement, JSON.stringify(an));
    await cmd(p, 'kick ' + SAM, { ask: true }); check('kick', /is being signed out/.test(await answer(p, 'yes')) && (await admin('/admin/user?u=' + SAM)).moderation.kickNonce === 1);
    await R(p, (r) => r.querySelectorAll('.gpa-ann-card button, #gpa-ann button').forEach((b) => b.offsetParent && b.click())).catch(() => {});
    await cmd(p, 'banner off'); check('banner off', !(await admin('/admin/config/view')).config.broadcast);
    await cmd(p, 'feature eaglercraft off', { ask: true }); await answer(p, 'y');
    const f1 = (await admin('/admin/config/view')).config.features; check('feature off, and nothing else with it', f1.eaglercraft === false && f1.games !== false && f1.spotify !== false, JSON.stringify(f1));
    check('…the list shows it', /eaglercraft\s+off/.test(await cmd(p, 'feature')));
    await cmd(p, 'feature eaglercraft on'); check('feature on', (await admin('/admin/config/view')).config.features.eaglercraft !== false);
    const log = await cmd(p, 'audit 30'); check('Everything is in the Audit log, by name', /ivan/.test(log) && log.includes(SAM) && /mute/.test(log), log);
    const ck = await cmd(p, 'check'); check('check tests the server', /Storage\s+fine/.test(ck), ck);
    // the console
    await cmd(p, 'theme aurora && open notes');
    check('Two in a row: a theme and a section', await R(p, (r) => r.querySelector('.gpa-dropdown-item[data-tab="notes"]').classList.contains('active') || !!r.querySelector('.gpa-pane[data-pane="notes"].active')) && /Aurora/.test(await cmd(p, 'theme')), await text(p));
    check('One that fails stops the rest', /no theme called/.test(await cmd(p, 'theme nope && open games')) && !/Opened/.test((await text(p)).split('theme nope').pop()));
    check('Music with nothing connected says what to do', /No music account is connected|isn’t playing/.test(await cmd(p, 'play blinding lights')), await text(p));
    check('…and nothing playing', /Nothing is playing/.test(await cmd(p, 'now')) && /playing/i.test(paused = await cmd(p, 'pause')), paused);
    // the player for songs on this device
    await R(p, (r) => { const b = r.querySelector('.gpa-dropdown-item[data-tab="music"]'); b.click(); r.querySelector('.gpx-src[data-src="library"]').click(); });
    await p.setInputFiles(sr('#gpa-local-file-input'), ['Nova - Midnight Drive.mp3', 'Quiet Kid - Late Bus Home.mp3'].map((f) => path.join(ROOT, 'tests/browser/fixtures/music', f)));
    await waitFor(p, (r) => /Late Bus Home/.test(r.querySelector('#gpa-local-playlist').textContent));
    await R(p, (r) => [...r.querySelectorAll('#gpa-local-playlist > *')].find((e) => /Midnight Drive/.test(e.textContent)).click()); await waitFor(p, (r) => r.querySelector('#gpa-local-playpause').dataset.on === 'true');
    const l1 = await cmd(p, 'now'), l2 = await cmd(p, 'pause'), off = String(!(await waitFor(p, (r) => r.querySelector('#gpa-local-playpause').dataset.on === 'false', null, 1500))), l3 = await cmd(p, 'resume'), l4 = await cmd(p, 'seek 0:05'), l5 = await cmd(p, 'vol 35'), l6 = await cmd(p, 'skip');
    check('Songs on this device: now, pause, resume, seek, vol, skip', /▶ .*Midnight Drive/.test(l1) && /This device/.test(l1) && /^Paused .*Midnight/.test(l2) && off === 'false' && /Now playing .*Midnight/.test(l3) && /0:05/.test(l4) && /35%/.test(l5) && await R(p, (r) => r.querySelector('#gpa-local-volume').value === '35') && /Late Bus Home/.test(l6), JSON.stringify([l1, l2, off, l3, l4, l5, l6]));
    await cmd(p, 'pause');
    // every other command answers in words, not with a mistake of ours
    const odd = []; for (const c of ['whoami', 'history', 'help play', 'help mute', 'help eq', 'sleep', 'sleep 30', 'eq', 'eq nope', 'mono', 'lyrics', 'open', 'open nowhere', 'theme', 'seek', 'vol', 'vol up', 'repeat all', 'shuffle', 'queue', 'ask', 'user', 'mute', 'banner', 'announce', 'feature nope', 'audit', 'fullscreen', 'fullscreen']) { const a = await cmd(p, c); if (!a.trim() !== (c === 'fullscreen') || /undefined|\[object|not a function|not defined|null|NaN/.test(a)) odd.push([c, a]); }
    check('Every command answers in words', !odd.length, JSON.stringify(odd));
    // keys
    await p.fill(sr('.gsh-i'), 'the'); await p.press(sr('.gsh-i'), 'Tab'); check('Tab finishes a word', await p.inputValue(sr('.gsh-i')) === 'theme ');
    await p.fill(sr('.gsh-i'), 'unmute ' + SAM.slice(0, 5)); check('…and suggests names', await waitFor(p, (r, n) => [...r.querySelectorAll('.gsh-chips button')].some((b) => b.textContent === n), SAM));
    await p.fill(sr('.gsh-i'), ''); await p.press(sr('.gsh-i'), 'ArrowUp'); check('↑ brings back the last one', await p.inputValue(sr('.gsh-i')) === 'fullscreen'); await p.press(sr('.gsh-i'), 'ArrowDown');
    await p.press(sr('.gsh-i'), 'Control+l'); check('Ctrl+L empties the screen', !(await text(p)).trim());
    await p.route('**/admin/overview', () => {}); await p.fill(sr('.gsh-i'), 'status'); await p.press(sr('.gsh-i'), 'Enter'); await p.waitForTimeout(150); await shot(p, 'waiting'); await p.press(sr('.gsh-i'), 'Control+c');
    check('Ctrl+C stops waiting', await R(p, (r) => r.querySelector('#gsh').dataset.busy === 'false') && /Stopped waiting/.test(await text(p))); await p.unroute('**/admin/overview');
    await p.route('**/admin/**', (r) => r.abort());
    check('Without the server: said, and the rest still works', /can’t be reached/.test(await cmd(p, 'status')) && /theme is Horizon/.test(await cmd(p, 'theme horizon')), await text(p)); await p.unroute('**/admin/**');
    await p.press(sr('.gsh-i'), 'Escape'); check('Esc closes it', !(await isOpen(p)));
    await p.click(sr('#gpa-shell')); check('Opened again, it still shows what was there', await isOpen(p) && /Horizon/.test(await text(p)));
    await p.context().close();
  } else if (PART === 'app') {
    const p = await open(APP, ADA);
    check('An admin has the button in the web app', await button(p));
    await p.click(sr('#gpa-shell')); check('…and the shell opens as admin', await ready(p));
    check('Only the owner’s commands aren’t listed…', !/\b(banner|announce|feature)\b/.test(await cmd(p, 'help')));
    check('…and don’t run', /Only the owner/.test(await cmd(p, 'banner hello')) && !(await admin('/admin/config/view')).config.broadcast);
    check('The server itself also refuses them', await p.evaluate(async (u) => { const t = JSON.parse(localStorage.getItem('gpa_session_token') || 'null'); const r = await fetch(u + '/admin/config', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GPA-Session': t ? t.token : 'x' }, body: JSON.stringify({ broadcast: 'x' }) }); return r.status; }, env.workerUrl) === 403);
    const on = await cmd(p, 'online'); check('online', /\d+ (person|people) online|Nobody is online/.test(on), on);
    await cmd(p, 'block ivan', { ask: true }); const no = await answer(p, 'y'); check('The owner can’t be blocked: the server’s own answer is shown', !/is blocked\.$/.test(no) && (await state('ivan')).state !== 'blocked', no);
    await cmd(p, 'theme aurora'); await p.waitForTimeout(400); await cmd(p, 'status'); await cmd(p, 'users'); await shot(p, 'aurora');
    await p.click(sr('.gsh-big')); await p.waitForTimeout(200); check('Bigger', await R(p, (r) => r.querySelector('#gsh').offsetHeight > 650)); await p.click(sr('.gsh-big'));
    // Ask AI's /shell, and the other way round
    await p.press(sr('.gsh-i'), 'Escape'); await p.evaluate(() => 0);
    await R(p, (r) => r.querySelector('.gpa-dropdown-item[data-tab="ask"]').click()); await p.fill(sr('#gpa-ask-input'), '/shell'); await p.press(sr('#gpa-ask-input'), 'Enter');
    check('/shell in Ask AI opens it', await waitFor(p, (r) => !r.querySelector('#gsh').hidden, null, 3000));
    await cmd(p, 'open notes'); await cmd(p, 'ask what is 2 plus 2'); check('ask sends the question to Ask AI and makes way for the answer', !(await isOpen(p)) && await waitFor(p, (r) => /what is 2 plus 2/.test((r.querySelector('.gpa-pane[data-pane="ask"]') || r).textContent), null, 4000));
    // A role taken away while it's open elsewhere
    await cmdOpen(p); await cmd(p, 'user ' + SAM);
    await admin('/admin/user/action', { u: ADA, action: 'setrole', role: 'user' });
    await R(p, (r) => { r.querySelector('.gsh-x').click(); r.querySelector('#gpa-shell').click(); });
    check('No longer an admin: the server says no, and it closes, empties and goes away', await waitFor(p, (r) => r.querySelector('#gsh').hidden && r.querySelector('#gpa-shell').hidden) && !(await R(p, (r) => r.querySelector('.gsh-out').textContent)));
    await p.context().close();
    // Signing out
    const o = await open(APP, 'ivan'); await o.click(sr('#gpa-shell')); await ready(o); await cmd(o, 'user ' + SAM);
    await R(o, (r) => { r.querySelector('#gpa-logout-btn').click(); });
    await waitFor(o, (r) => r.querySelector('#gpa-login').style.display !== 'none', null, 8000);
    check('Signing out closes it and nothing is left', !(await isOpen(o)) && !(await button(o)) && !(await R(o, (r) => r.querySelector('.gsh-out').textContent)));
    await o.keyboard.press('Control+Backquote'); check('…and it can’t be opened from the sign-in screen', !(await isOpen(o)));
    await o.context().close();
  } else {
    const { defaultBrowserType: _b, ...dev } = PHONES['iPhone 15'] || PHONES['iPhone 14'];
    const p = await open(APP, 'ivan', dev);
    check('The button is there on a phone', await button(p));
    await p.tap(sr('#gpa-shell')); await ready(p); await p.waitForTimeout(400);
    check('It opens without the keyboard over it', await R(p, (r) => r.activeElement !== r.querySelector('.gsh-i')));
    check('Everything can be tapped: buttons at least 40 px high', await R(p, (r) => [...r.querySelectorAll('#gsh button, .gsh-i')].filter((b) => b.offsetParent).every((b) => b.getBoundingClientRect().height >= 40)));
    await p.tap(sr('.gsh-chips button >> text="status"')); await waitFor(p, (r) => /MODERATION|Moderation/.test(r.querySelector('.gsh-out').innerText)); await p.tap(sr('.gsh-chips button >> text="online"')); await p.waitForTimeout(700);
    await shot(p, 'shell');
    check('One tap runs a suggestion', /People/.test(await text(p)));
    check('Nothing sticks out', await R(p, (r) => { const w = r.querySelector('#gsh').getBoundingClientRect(); return w.right <= innerWidth + 1 && w.bottom <= innerHeight + 1 && [...r.querySelectorAll('.gsh-out *, .gsh-h *, .gsh-f *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1); }));
    check('No zoom on typing (16 px)', await R(p, (r) => parseFloat(getComputedStyle(r.querySelector('.gsh-i')).fontSize) >= 16));
    await cmd(p, 'help'); await shot(p, 'help');
    await p.tap(sr('.gsh-x')); check('× closes it', !(await isOpen(p)));
  }
  check('No errors', !errors.length, errors.join(' | '));
} catch (e) { check('ran to the end', false, String(e && e.stack) + errors.join(' | ')); }
finally { await browser.close(); await scriptHost.close(); await env.close(); }
async function cmdOpen(p) { if (!(await isOpen(p))) await p.click(sr('#gpa-shell')); await ready(p); }
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
