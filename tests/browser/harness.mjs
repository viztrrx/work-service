// Shared Playwright harness for the browser checks in this folder.
// Serves a blank page on 127.0.0.1, injects script.js the way the bookmarklet
// does, and signs in with a fresh local profile. Requests to any other host
// are refused unless a test routes them, so runs are repeatable offline.
//   Needs Playwright: npx playwright (or a global install) + Chromium.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright']) {
    try { return require(p); } catch (e) { /* try next */ }
  }
  throw new Error('Playwright is not installed (npm i -g playwright).');
}
export const { chromium } = loadPlaywright();
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) }));
  });
}

export const HOST_PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>Host page</title></head>'
  + '<body style="font:16px serif;margin:40px"><h1>Some ordinary page</h1><p>The console gets injected here.</p></body></html>';

// The live site is never part of a test: script.js names its address, and where this
// computer can reach it, a test's made-up sign-in would be sent there (and refused:
// "Please sign in again"). So no browser started here finds it, by itself or through a
// proxy. (Tests that stand in for it with route() still do: that comes before.)
const LIVE_HOST = 'donnajbe.viztrrx.workers.dev';
export async function launch(opts = {}) {
  const none = [process.env.NO_PROXY || process.env.no_proxy, LIVE_HOST].filter(Boolean).join(',');
  const args = opts.args || ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
  return chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    ...opts,
    args: [...args, `--host-resolver-rules=MAP ${LIVE_HOST} ~NOTFOUND`],
    env: { ...process.env, ...opts.env, NO_PROXY: none, no_proxy: none }
  });
}

// Opens the host page and injects script.js (optionally rewritten by `patch`).
export async function openConsole(context, hostUrl, { patch, user = 'tester', pin = '123456' } = {}) {
  const page = await context.newPage();
  page.on('pageerror', (e) => { (page._errors || (page._errors = [])).push(String(e && e.stack || e)); });
  await page.goto(hostUrl);
  let code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
  if (patch) code = patch(code);
  await page.evaluate((c) => { (0, eval)(c); }, code);
  await page.waitForFunction(() => !!document.getElementById('gpa-root-host'));
  const sr = (sel) => `#gpa-root-host >> ${sel}`;
  await page.fill(sr('#gpa-login-user'), user);
  await page.fill(sr('#gpa-login-pin'), pin);
  await page.click(sr('#gpa-signup-btn'));
  await page.waitForFunction(() => {
    const r = document.getElementById('gpa-root-host').shadowRoot;
    return r.querySelector('#gpa-login').style.display === 'none';
  });
  const lang = page.locator(sr('#gpa-langpick .gpa-langpick-opt[data-lang="en"]'));
  if (await lang.isVisible().catch(() => false)) await lang.click();
  return page;
}

export async function openTab(page, tab) {
  await page.evaluate((t) => {
    const r = document.getElementById('gpa-root-host').shadowRoot;
    r.querySelector(`.gpa-dropdown-item[data-tab="${t}"]`).click();
  }, tab);
  await page.waitForTimeout(450);   // pane-in animation
}

export function refuseExternal(context, allow = []) {
  return context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || allow.some((a) => u.host === a)) return route.continue();
    return route.abort('blockedbyclient');
  });
}

// A stand-in for OpenAI's streamed answers, in front of the Worker's /v1, for
// tests of Ask AI's tools. turns(body, n) → what the nth request (from 0) gets:
//   { calls: [[name, args], …], say, think } or { status, error }.
// Returns the bodies it was sent.
export async function fakeAI(context, workerUrl, turns) {
  const sent = [], cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  let id = 0;
  await context.route((u) => u.href.startsWith(workerUrl) && /^\/v1\/(responses|chat\/completions)$/.test(u.pathname), async (route) => {
    const rq = route.request();
    if (rq.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(rq.postData() || '{}'), chat = /chat/.test(rq.url());
    sent.push({ ...body, chat });
    const t = await turns(body, sent.length - 1, chat);
    if (t.status) return route.fulfill({ status: t.status, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: { message: t.error } }) });
    if (chat) return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: t.say } }] }) });
    const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const reasoning = body.reasoning ? [{ type: 'reasoning', id: 'rs_' + ++id, summary: [], ...((body.include || []).includes('reasoning.encrypted_content') ? { encrypted_content: 'sealed' + id } : {}) }] : [];
    const message = t.say ? [{ type: 'message', id: 'm_' + ++id, role: 'assistant', content: [{ type: 'output_text', text: t.say, annotations: [] }] }] : [];
    const calls = (t.calls || []).map(([name, args]) => ({ type: 'function_call', id: 'fc_' + ++id, call_id: 'call_' + id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }));
    const out = [...reasoning, ...(t.items || []), ...message, ...calls];
    await route.fulfill({ headers: cors, contentType: 'text/event-stream', body: ev('response.created', { response: {} })
      + (t.say ? ev('response.output_text.delta', { delta: t.say }) : '') + out.map((item) => ev('response.output_item.added', { item: { ...item, arguments: '' } }) + ev('response.output_item.done', { item })).join('') + ev('response.completed', { response: { output: out } }) });
  });
  return sent;
}
// What the tools answered in a request that goes on with a question. (Calls of
// earlier answers in the chat are sent too, as call_past_…; not those.)
export const toolResults = (body) => (body.input || []).filter((x) => x.type === 'function_call_output' && !/^call_past_/.test(x.call_id)).map((x) => x.output);
