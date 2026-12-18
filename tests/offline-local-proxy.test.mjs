// The downloaded file (GET /download/saints-service.html) carries the
// frontend's local proxy engine, so its Proxy tab runs on the user's computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { offlineRoute, CONSOLE_SCRIPT_SRC, LOCAL_PROXY_SRC, LOCAL_PROXY_ASSET } from '../web/console/handler.js';

const script = await readFile(new URL('../script.js', import.meta.url), 'utf8');
const committed = await readFile(new URL('../web/proxy/saints-local.js', import.meta.url), 'utf8');
const ENGINE = (tag) => 'window.SaintsLocalProxy = { create() {}, tag: "' + tag + '" };';

async function download(env, remote) {
  const asked = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    asked.push(String(u));
    if (String(u) === CONSOLE_SCRIPT_SRC) return new Response(script);
    if (String(u) === LOCAL_PROXY_SRC) return remote ? remote() : new Response('nope', { status: 404 });
    return new Response('unexpected', { status: 500 });
  };
  try {
    const r = await offlineRoute(new Request('https://w.example/download/saints-service.html'), env);
    assert.equal(r.status, 200);
    const html = await r.text();
    const m = html.match(/<script id="saints-local-code" type="application\/octet-stream">([^<]*)<\/script>/);
    return { asked, engine: m ? Buffer.from(m[1].trim(), 'base64').toString('utf8') : '' };
  } finally { globalThis.fetch = real; }
}

test('local engine: from the deploy\'s built proxy when it has one', async () => {
  const env = { PROXY_ASSETS: { fetch: async (u) => (new URL(u).pathname === LOCAL_PROXY_ASSET ? new Response(ENGINE('assets')) : new Response('', { status: 404 })) } };
  const { asked, engine } = await download(env);
  assert.match(engine, /tag: "assets"/);
  assert.ok(!asked.includes(LOCAL_PROXY_SRC), 'no GitHub fetch needed');
});

test('local engine: from the committed copy when the deploy did not build the proxy', async () => {
  const env = { PROXY_ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
  const { asked, engine } = await download(env, () => new Response(ENGINE('github')));
  assert.ok(asked.includes(LOCAL_PROXY_SRC));
  assert.match(engine, /tag: "github"/);
  assert.match((await download({}, () => new Response(ENGINE('github')))).engine, /tag: "github"/, 'no PROXY_ASSETS binding at all');
});

test('local engine: left out (no Proxy tab) when nothing real is found', async () => {
  assert.equal((await download({})).engine, '', '404');
  assert.equal((await download({}, () => new Response('<html>not found</html>'))).engine, '', 'not the engine');
  assert.equal((await download({}, () => { throw new Error('offline'); })).engine, '', 'fetch error');
});

test('local engine: the committed copy is a built engine', () => {
  assert.ok(committed.includes('SaintsLocalProxy') && committed.includes('saintsLocalFrame'));
  assert.ok(committed.length > 1_000_000 && committed.length < 8 * 1024 * 1024);
});
