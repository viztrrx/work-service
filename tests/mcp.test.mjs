// Ask AI's connections, the Worker's half (web/mcp.js, web/mcp-client.js),
// against stand-ins for each kind of MCP server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import rawWorker from '../worker.js';
import { signedIn } from './signed-in.mjs';
import { fakeMcp } from './fixtures/fake-mcp.mjs';
import { headerParams, headerValue, flatten } from '../web/mcp-client.js';

const worker = signedIn(rawWorker), ctx = { waitUntil() {} }, ORIGIN = 'https://worker.test';
function makeKV() {
  const store = new Map();
  return { store, async get(k, t) { const v = store.get(k); return v == null ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { store.set(k, String(v)); }, async delete(k) { store.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; } };
}
const makeEnv = (extra) => ({ TELEMETRY: makeKV(), ADMIN_TOKEN: 'admin-token-very-secret-1234', OWNER: 'boss', ...extra });
async function against(servers, run) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const rq = new Request(input, { ...init, signal: undefined }), u = new URL(rq.url); seen.push(u.href);
    const s = servers[u.origin];
    if (!s) throw new Error('unexpected ' + u.href);
    return s.handler(rq);
  };
  try { return await run(seen); } finally { globalThis.fetch = real; }
}
const raw = (env, path, { user = 'ana', body, origin = 'null' } = {}) => worker.fetch(new Request(ORIGIN + path + '?user=' + user, { method: body ? 'POST' : 'GET', headers: { Origin: origin, 'X-GPA-User': user, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env, ctx);
async function call(env, path, o = {}) {
  const user = o.user || 'ana', key = 'acct:' + user;
  if (!env.TELEMETRY.store.has(key)) { await raw(env, '/mcp/servers', o); env.TELEMETRY.store.set(key, JSON.stringify({ ...JSON.parse(env.TELEMETRY.store.get(key)), role: 'admin' })); }
  const r = await raw(env, path, o);
  return { status: r.status, ...(await r.json()) };
}
const T = 'https://tools.example';

for (const [kind, url, stream] of [['new', '/mcp', false], ['new', '/mcp', true], ['old', '/mcp', false], ['old', '/mcp', true], ['sse', '/sse', false]]) {
  test(`a server of the ${kind} kind${stream ? ', answering in a stream' : ''}: its tools are found and used`, async () => {
    const env = makeEnv(), s = fakeMcp({ kind, stream });
    await against({ [T]: s }, async () => {
      const r = await call(env, '/mcp/save', { body: { name: 'My tools!', url: T + url } });
      assert.equal(r.error, undefined); assert.equal(r.server.error, '');
      assert.equal(r.server.slug, 'my_tools'); assert.ok(r.server.ready);
      assert.deepEqual(r.server.tools.map((t) => [t.name, t.reads]), [['add', true], ['notes.create', false], ['picture', true], ['breaks', true]], 'all pages, without the one marked wrongly');
      const id = r.server.id;
      const sum = await call(env, '/mcp/call', { body: { id, tool: 'add', args: { a: 2, b: 40 } } });
      assert.equal(sum.text, '42'); assert.equal(sum.failed, false);
      const shakes = s.log.filter((x) => x.body && x.body.method === 'initialize').length;
      const note = await call(env, '/mcp/call', { body: { id, tool: 'notes.create', args: { title: 'Héllo' }, state: sum.state } });
      assert.equal(note.text, 'Created note Héllo');
      if (kind === 'new') assert.equal(s.notes[0].header, '=?base64?SMOpbGxv?=');
      if (kind === 'old') assert.equal(s.log.filter((x) => x.body && x.body.method === 'initialize').length, shakes, 'the session goes on');
      const pic = await call(env, '/mcp/call', { body: { id, tool: 'picture' } });
      assert.match(pic.images[0], /^data:image\/png;base64,iVBOR/);
      assert.deepEqual((({ failed, text }) => ({ failed, text }))(await call(env, '/mcp/call', { body: { id, tool: 'breaks' } })), { failed: true, text: 'Error: the disk is on fire' });
      assert.match((await call(env, '/mcp/call', { body: { id, tool: 'wrong_header' } })).error, /no such tool/);
      if (kind !== 'sse') {
        assert.deepEqual((await call(env, '/mcp/resources', { body: { id } })).resources, [{ uri: 'file:///readme.md', name: 'readme.md', about: 'About this server' }]);
        assert.match((await call(env, '/mcp/resources', { body: { id, uri: 'file:///readme.md' } })).text, /# Read me/);
      }
    });
  });
}

test('a session that ended is started again; one person’s session is no use to another', async () => {
  const env = makeEnv(), s = fakeMcp({ kind: 'old' });
  await against({ [T]: s }, async () => {
    const { server } = await call(env, '/mcp/save', { body: { name: 'x', url: T + '/mcp' } });
    const a = await call(env, '/mcp/call', { body: { id: server.id, tool: 'add', args: { a: 1, b: 1 } } });
    s.sessions.clear();
    const b = await call(env, '/mcp/call', { body: { id: server.id, tool: 'add', args: { a: 1, b: 2 }, state: a.state } });
    assert.equal(b.text, '3');
    const other = await call(env, '/mcp/save', { user: 'eve', body: { name: 'x', url: T + '/mcp' } });
    const before = s.log.length;
    await call(env, '/mcp/call', { user: 'eve', body: { id: other.server.id, tool: 'add', args: { a: 1, b: 2 }, state: b.state } });
    assert.ok(s.log.slice(before).some((x) => x.body && x.body.method === 'initialize'), 'the borrowed state is ignored');
    assert.equal((await call(env, '/mcp/call', { user: 'eve', body: { id: server.id, tool: 'add' } })).status, 404);
  });
});

test('a key: kept encrypted, sent only to its address, never given back', async () => {
  const env = makeEnv(), s = fakeMcp({ auth: 'key' });
  await against({ [T]: s, 'https://other.example': fakeMcp({ origin: 'https://other.example' }) }, async () => {
    let r = await call(env, '/mcp/save', { body: { name: 'keyed', url: T + '/mcp', auth: 'key', key: 'bad-key' } });
    assert.match(r.server.error, /didn’t accept the key/); assert.ok(r.server.signIn);
    r = await call(env, '/mcp/save', { body: { id: r.server.id, name: 'keyed', url: T + '/mcp', auth: 'key', key: 'Bearer good-key' } });
    assert.equal(r.server.error, ''); assert.equal(r.server.tools.length, 4);
    const list = await (await raw(env, '/mcp/servers')).text();
    assert.ok(!list.includes('good-key')); assert.ok(![...env.TELEMETRY.store.values()].some((v) => v.includes('good-key')));
    // Changing the address drops the key: it has to be entered again.
    assert.match((await call(env, '/mcp/save', { body: { id: r.server.id, name: 'keyed', url: 'https://other.example/mcp', auth: 'key' } })).error, /Enter the key/);
    for (const header of ['Host', 'Cookie', 'Mcp-Name', 'a b']) assert.match((await call(env, '/mcp/save', { body: { name: 'h', url: T + '/mcp', auth: 'key', key: 'k', header } })).error, /can’t be used/);
  });
});

test('only public https addresses, checked again when a server sends us on', async () => {
  const env = makeEnv();
  await against({ [T]: fakeMcp() }, async (seen) => {
    await call(env, '/mcp/servers');
    for (const url of ['http://tools.example/mcp', 'https://localhost/mcp', 'https://127.0.0.1/', 'https://10.0.0.8/mcp', 'https://[::1]/', 'https://169.254.169.254/latest', 'https://metadata.google.internal/', ORIGIN + '/admin/users', 'https://u:p@tools.example/mcp', 'ftp://x.example', 'nonsense']) assert.equal((await call(env, '/mcp/save', { body: { url } })).status, 400, url);
    assert.equal(seen.length, 0);
    const r = await call(env, '/mcp/save', { body: { url: T + '/moved' } });
    assert.match(r.server.error, /another address/); assert.ok(!seen.some((u) => u.includes('elsewhere')));
  });
});

test('for the owner and admins, in the app and the downloaded file', async () => {
  const env = makeEnv();
  assert.equal((await raw(env, '/mcp/servers', { user: 'bob' })).status, 403);
  await call(env, '/mcp/servers');
  assert.equal((await raw(env, '/mcp/servers', { origin: 'https://some-site.example' })).status, 403);
  assert.equal((await raw(env, '/mcp/servers', { origin: ORIGIN })).status, 200);
  assert.equal((await rawWorker.fetch(new Request(ORIGIN + '/mcp/servers?user=ana'), env, ctx)).status, 401);
});

test('on and off, tools off, removing it and deleting the account', async () => {
  const env = makeEnv(), s = fakeMcp({ auth: 'key' });
  await against({ [T]: s }, async () => {
    const { server: { id } } = await call(env, '/mcp/save', { body: { name: 'a', url: T + '/mcp', auth: 'key', key: 'good-key' } });
    const second = await call(env, '/mcp/save', { body: { name: 'a', url: T + '/mcp', auth: 'key', key: 'good-key' } });
    assert.equal(second.server.slug, 'a_2');
    assert.deepEqual((await call(env, '/mcp/set', { body: { id, off: ['add'], ok: ['notes.create'], ask: 'all' } })).server.off, ['add']);
    assert.match((await call(env, '/mcp/call', { body: { id, tool: 'add', args: {} } })).error, /turned off/);
    await call(env, '/mcp/set', { body: { id, on: false } });
    assert.match((await call(env, '/mcp/call', { body: { id, tool: 'picture' } })).error, /turned off/);
    await call(env, '/mcp/remove', { body: { id } });
    assert.equal((await call(env, '/mcp/servers')).servers.length, 1);
    assert.ok(![...env.TELEMETRY.store.keys()].some((k) => k.startsWith('mcp') && k.endsWith(id)));
    await rawWorker.fetch(new Request(ORIGIN + '/admin/user/action', { method: 'POST', headers: { Authorization: 'Bearer ' + env.ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ u: 'ana', action: 'delete', confirm: 'ana' }) }), env, ctx);
    assert.ok(![...env.TELEMETRY.store.keys()].some((k) => k.startsWith('mcp')), 'nothing of a deleted account is left');
  });
});

// The trip through a server's own sign-in, as a browser makes it.
async function trip(env, s, link, change = (u) => u) {
  const start = await rawWorker.fetch(new Request(link), env, ctx), html = await start.text();
  const nonce = /name="page" value="([^"]+)"/.exec(html)[1], c1 = start.headers.get('Set-Cookie').split(';')[0];
  const go = await rawWorker.fetch(new Request(link, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: c1 }, body: 'page=' + nonce }), env, ctx);
  assert.equal(go.status, 303);
  const to = go.headers.get('Location'), c2 = go.headers.get('Set-Cookie').split(';')[0];
  const back = (await s.handler(new Request(to))).headers.get('Location');
  const end = await rawWorker.fetch(new Request(change(back), { headers: { Cookie: c2 } }), env, ctx);
  return { html, to: new URL(to), status: end.status, text: await end.text(), again: () => rawWorker.fetch(new Request(back, { headers: { Cookie: c2 } }), env, ctx) };
}
test('signing in: found, named, tied to this browser, renewed by itself', async () => {
  const env = makeEnv(), s = fakeMcp({ auth: 'oauth' });
  await against({ [T]: s }, async () => {
    const { server } = await call(env, '/mcp/save', { body: { name: 'Notes <b>', url: T + '/mcp', auth: 'oauth' } });
    assert.ok(server.signIn && !server.ready);
    const { url } = await call(env, '/mcp/link', { body: { id: server.id } });
    const t = await trip(env, s, url);
    assert.match(t.html, /account <b>ana<\/b>/); assert.match(t.html, /tools\.example/); assert.ok(!t.html.includes('Notes <b>'));
    assert.equal(t.to.searchParams.get('code_challenge_method'), 'S256'); assert.equal(t.to.searchParams.get('resource'), T + '/mcp'); assert.equal(t.to.searchParams.get('scope'), 'notes offline_access');
    assert.equal(t.status, 200, t.text); assert.match(t.text, /is connected/);
    assert.equal((await t.again()).status, 400, 'a code works once');
    const { servers } = await call(env, '/mcp/servers');
    assert.ok(servers[0].ready && !servers[0].signIn); assert.equal(servers[0].tools.length, 4);
    assert.ok(![...env.TELEMETRY.store.values()].some((v) => /tok\d|ref\d/.test(v)), 'tokens are encrypted');
    s.good.clear();   // the token ran out
    assert.equal((await call(env, '/mcp/call', { body: { id: server.id, tool: 'add', args: { a: 1, b: 1 } } })).text, '2');
    assert.equal(s.signIn, 1);
  });
});
test('signing in: answers that don’t belong are refused', async () => {
  const env = makeEnv(), s = fakeMcp({ auth: 'oauth' });
  await against({ [T]: s }, async () => {
    const { server } = await call(env, '/mcp/save', { body: { name: 'n', url: T + '/mcp', auth: 'oauth' } });
    const link = async () => (await call(env, '/mcp/link', { body: { id: server.id } })).url;
    assert.match((await trip(env, s, await link(), (u) => u.replace(/iss=[^&]+/, 'iss=https%3A%2F%2Fevil.example'))).text, /another service/);
    assert.match((await trip(env, s, await link(), (u) => u.replace(/&?iss=[^&]+/, ''))).text, /another service/);
    assert.match((await trip(env, s, await link(), (u) => u.replace(/state=[^&]+/, 'state=x'))).text, /didn’t match/);
    // Pressed on another site, without our page and its cookie.
    const bare = await rawWorker.fetch(new Request(await link(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'page=x' }), env, ctx);
    assert.equal(bare.status, 403);
    s.issuer = 'https://honest.example'; assert.match((await call(env, '/mcp/link', { body: { id: server.id } })).error, /no sign-in/);
    s.issuer = ''; s.resource = 'https://bank.example/mcp'; assert.match((await call(env, '/mcp/link', { body: { id: server.id } })).error, /another address/);
  });
  const me = await (await rawWorker.fetch(new Request(ORIGIN + '/mcp/oauth/client.json'), env, ctx)).json();
  assert.equal(me.client_id, ORIGIN + '/mcp/oauth/client.json'); assert.deepEqual(me.redirect_uris, [ORIGIN + '/mcp/oauth/callback']);
});

test('header values and marks, and results made small', () => {
  assert.equal(headerValue('us-west1'), 'us-west1'); assert.equal(headerValue(' padded '), '=?base64?IHBhZGRlZCA=?='); assert.equal(headerValue('line1\nline2'), '=?base64?bGluZTEKbGluZTI=?='); assert.equal(headerValue('=?base64?literal?='), '=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=');
  assert.deepEqual(headerParams({ properties: { a: { properties: { b: { type: 'string', 'x-mcp-header': 'B' } } } } }), [{ name: 'B', path: ['a', 'b'] }]);
  for (const bad of [{ properties: { a: { type: 'number', 'x-mcp-header': 'A' } } }, { properties: { a: { type: 'string', 'x-mcp-header': 'A b' } } }, { properties: { a: { type: 'string', 'x-mcp-header': 'A' }, b: { type: 'string', 'x-mcp-header': 'a' } } }, { anyOf: [{ properties: { a: { type: 'string', 'x-mcp-header': 'A' } } }] }]) assert.equal(headerParams(bad), null, JSON.stringify(bad));
  assert.equal(flatten({ structuredContent: { a: 1 } }).text, '{\n "a": 1\n}');
  assert.equal(flatten({ content: [{ type: 'image', mimeType: 'image/svg+xml', data: 'aaaa' }] }).images.length, 0);
  assert.match(flatten({ content: [{ type: 'text', text: 'x'.repeat(200000) }] }).text, /cut here/);
});
