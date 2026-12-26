// The cloud computer's Worker (cloud/worker.js), with a stand-in for
// Cloudflare's container and for the site's Worker it asks: who may start
// one, what the container is started with, keeping it alive, saving its disk
// and starting from the save, and resetting.
// (The whole path, with workerd, the real agent and a browser:
// tests/browser/own-computer.mjs, part "cloud".)
import test from 'node:test';
import assert from 'node:assert/strict';
import cloud, { CloudBox, KEEP_MS } from '../cloud/worker.js';

class FakeContainer {
  constructor() { this.running = false; this.images = { box: 'saints-cloud-box:v1' }; this.starts = []; this.snaps = 0; this.timeout = 0; this.destroyed = 0; this.failRestore = false; }
  start(o) { if (o.containerSnapshot && this.failRestore) throw new Error('snapshot not found'); this.starts.push(o); this.running = true; }
  async destroy() { this.running = false; this.destroyed++; }
  async setInactivityTimeout(ms) { this.timeout = ms; }
  async snapshotContainer(o) { this.snaps++; return { id: 'snap-' + this.snaps, size: 1234567, name: o && o.name }; }
}
class Storage {
  constructor() { this.m = new Map(); }
  async get(k) { return structuredClone(this.m.get(k)); }
  async put(k, v) { this.m.set(k, structuredClone(v)); }
  async delete(k) { return this.m.delete(k); }
}
function world({ container = true } = {}) {
  const boxes = new Map();
  const ns = {
    idFromName: (n) => ({ n }),
    get: ({ n }) => {
      if (!boxes.has(n)) {
        const ctx = { storage: new Storage(), container: container ? new FakeContainer() : undefined, blockConcurrencyWhile: (f) => f() };
        boxes.set(n, { ctx, obj: new CloudBox(ctx, {}) });
      }
      const b = boxes.get(n);
      return { fetch: (url, init) => b.obj.fetch(new Request(url, init)) };
    }
  };
  return { env: { BOX: ns, SERVER: 'https://site.example.workers.dev', INSTANCE: 'standard-2', IDLE_MINUTES: '20' }, boxes };
}
const BOX = '0123456789abcdef';
// The site's Worker: says yes to tickets "ok-…" (once each), no to the rest.
const redeemed = [];
const used = new Set();
globalThis.fetch = async (url, init) => {
  const u = String(url), b = JSON.parse(init.body);
  redeemed.push({ url: u, ...b });
  if (!u.endsWith('/term/cloud/redeem')) return Response.json({ ok: false }, { status: 404 });
  if (!/^ok-/.test(b.ticket)) return Response.json({ ok: false, error: 'The ticket is wrong or older than a minute.' }, { status: 401 });
  if (used.has(b.ticket)) return Response.json({ ok: false, error: 'This ticket was used already.' }, { status: 409 });
  used.add(b.ticket);
  return Response.json({ ok: true, box: BOX, user: 'ivan', name: 'cloud', key: 'c-aXZhbg.' + 'k'.repeat(43), server: 'https://site.example.workers.dev' });
};
const call = (env, path, body, method = 'POST') => cloud.fetch(new Request('https://saints-cloud.example.workers.dev' + path, { method, headers: { 'Content-Type': 'application/json', Origin: 'null' }, body: body ? JSON.stringify(body) : undefined }), env)
  .then(async (r) => ({ status: r.status, cors: r.headers.get('Access-Control-Allow-Origin'), ...(await r.json().catch(() => ({}))) }));

test('it says what it is, and answers the browser’s CORS preflight', async () => {
  const { env } = world();
  const r = await call(env, '/', null, 'GET');
  assert.equal(r.what, 'saints-cloud'); assert.equal(r.server, 'https://site.example.workers.dev'); assert.equal(r.cors, '*');
  const pre = await cloud.fetch(new Request('https://x/start', { method: 'OPTIONS' }), env);
  assert.equal(pre.status, 204); assert.match(pre.headers.get('Access-Control-Allow-Methods'), /POST/);
});

test('start: only with a ticket the site’s Worker takes back, once', async () => {
  const { env, boxes } = world();
  assert.equal((await call(env, '/start', {})).status, 400);
  const bad = await call(env, '/start', { ticket: 'forged' });
  assert.equal(bad.status, 401); assert.match(bad.error, /wrong or older/);
  assert.equal(boxes.size, 0, 'nothing was started');
  const r = await call(env, '/start', { ticket: 'ok-1' });
  assert.equal(r.ok, true); assert.equal(r.restored, false); assert.equal(r.instance, 'standard-2');
  assert.deepEqual(redeemed.at(-1), { url: 'https://site.example.workers.dev/term/cloud/redeem', ticket: 'ok-1', purpose: 'start' });
  const again = await call(env, '/start', { ticket: 'ok-1' });
  assert.equal(again.status, 409, 'the same ticket again');
});

test('…the container gets the key, the way back, internet, and a keep-alive time', async () => {
  const { env, boxes } = world();
  await call(env, '/start', { ticket: 'ok-2' });
  const c = boxes.get(BOX).ctx.container, o = c.starts[0];
  assert.equal(o.image, 'saints-cloud-box:v1'); assert.equal(o.enableInternet, true); assert.equal(o.instance, 'standard-2');
  assert.equal(o.env.SAINTS_SERVER, 'https://site.example.workers.dev');
  assert.match(o.env.SAINTS_KEY, /^c-aXZhbg\.k+$/);
  assert.equal(o.env.SAINTS_CLOUD, 'https://saints-cloud.example.workers.dev');
  assert.equal(o.env.SAINTS_CLOUD_BOX, BOX); assert.match(o.env.SAINTS_CLOUD_TOKEN, /^[a-f0-9]{32}$/);
  assert.equal(o.env.SAINTS_CLOUD_IDLE, '20'); assert.equal(o.env.PIP_BREAK_SYSTEM_PACKAGES, '1');
  assert.equal(c.timeout, KEEP_MS);
});

test('ping and save: only from the container started last', async () => {
  const { env, boxes } = world();
  await call(env, '/start', { ticket: 'ok-3' });
  const c = boxes.get(BOX).ctx.container, token = c.starts[0].env.SAINTS_CLOUD_TOKEN;
  assert.equal((await call(env, '/ping', { box: BOX, token: 'f'.repeat(32) })).status, 403);
  assert.equal((await call(env, '/ping', { box: 'nope', token })).status, 400);
  c.timeout = 0;
  const p = await call(env, '/ping', { box: BOX, token });
  assert.equal(p.ok, true); assert.equal(c.timeout, KEEP_MS, 'kept alive again');
  // A second start: the first container's token stops working.
  await call(env, '/start', { ticket: 'ok-4' });
  assert.equal(c.destroyed, 1, 'the older one was stopped');
  assert.equal((await call(env, '/ping', { box: BOX, token })).status, 403);
});

test('save, then the next start comes from the save; a newer image is pointed out', async () => {
  const { env, boxes } = world();
  await call(env, '/start', { ticket: 'ok-5' });
  const c = boxes.get(BOX).ctx.container;
  const s = await call(env, '/save', { box: BOX, token: c.starts[0].env.SAINTS_CLOUD_TOKEN });
  assert.equal(s.ok, true); assert.equal(s.size, 1234567);
  c.running = false;   // it stopped after saving
  const r = await call(env, '/start', { ticket: 'ok-6' });
  assert.equal(r.restored, true); assert.ok(r.savedAt > 0); assert.equal(r.newerImage, false);
  assert.deepEqual(c.starts[1].containerSnapshot, { id: 'snap-1' }); assert.equal(c.starts[1].image, undefined);
  c.images.box = 'saints-cloud-box:v2'; c.running = false;
  assert.equal((await call(env, '/start', { ticket: 'ok-7' })).newerImage, true);
});

test('a save that can’t be restored any more (30 days unused): it starts from the image', async () => {
  const { env, boxes } = world();
  await call(env, '/start', { ticket: 'ok-8' });
  const c = boxes.get(BOX).ctx.container;
  await call(env, '/save', { box: BOX, token: c.starts[0].env.SAINTS_CLOUD_TOKEN });
  c.failRestore = true; c.running = false;
  const r = await call(env, '/start', { ticket: 'ok-9' });
  assert.equal(r.restored, false); assert.equal(c.starts.at(-1).image, 'saints-cloud-box:v1');
  assert.equal(await boxes.get(BOX).ctx.storage.get('snapshot'), undefined, 'the dead save is forgotten');
});

test('reset: with its own ticket; throws the save away and stops it', async () => {
  const { env, boxes } = world();
  await call(env, '/start', { ticket: 'ok-10' });
  const c = boxes.get(BOX).ctx.container;
  await call(env, '/save', { box: BOX, token: c.starts[0].env.SAINTS_CLOUD_TOKEN });
  assert.equal((await call(env, '/reset', { ticket: 'forged' })).status, 401);
  const r = await call(env, '/reset', { ticket: 'ok-11' });
  assert.equal(r.ok, true); assert.equal(redeemed.at(-1).purpose, 'reset');
  assert.equal(c.running, false); assert.equal(await boxes.get(BOX).ctx.storage.get('snapshot'), undefined);
  assert.equal((await call(env, '/start', { ticket: 'ok-12' })).restored, false);
});

test('without containers (no Workers Paid plan, or deployed without Docker): it says so', async () => {
  const { env } = world({ container: false });
  const r = await call(env, '/start', { ticket: 'ok-13' });
  assert.equal(r.status, 503); assert.equal(r.noContainers, true); assert.match(r.error, /Workers Paid plan/);
  assert.equal((await call({ ...env, BOX: undefined }, '/start', { ticket: 'ok-14' })).status, 503);
  assert.match((await call({ ...env, SERVER: '' }, '/start', { ticket: 'ok-15' })).error, /SERVER is not set/);
});

test('cloud/package-lock.json is there and in step: Cloudflare installs with npm ci, which stops without it', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => JSON.parse(readFileSync(new URL('../cloud/' + f, import.meta.url), 'utf8'));
  const pkg = read('package.json'), lock = read('package-lock.json');
  assert.ok(lock.lockfileVersion >= 1); assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
  assert.equal(lock.packages['node_modules/wrangler'].version, pkg.devDependencies.wrangler);
  assert.equal(pkg.devDependencies.wrangler, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies.wrangler, 'the same wrangler as the site');
});
