// cloud/docker.mjs: what uploads the cloud computer's image, in place of
// "docker push" (which gives up after 30 seconds on Cloudflare's registry).
// Docker is a stand-in here that hands out a small image; the registry is
// tests/fixtures/registry.mjs. (With the real ones: HANDOFF.md.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry } from './fixtures/registry.mjs';

const CLOUD = fileURLToPath(new URL('../cloud/', import.meta.url));
const sha = (b) => 'sha256:' + createHash('sha256').update(b).digest('hex');

// An image as "docker save" writes it, and a docker that saves it and notes what it's asked.
function setup(t, host, { type = 'application/vnd.oci.image.layer.v1.tar+gzip', auth = 'v1:pw' } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'push-test-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const blobs = path.join(dir, 'img/blobs/sha256'); mkdirSync(blobs, { recursive: true }); mkdirSync(path.join(dir, 'tmp')); mkdirSync(path.join(dir, 'home/.docker'), { recursive: true });
  const add = (b) => { writeFileSync(path.join(blobs, sha(b).slice(7)), b); return { digest: sha(b), size: b.length }; };
  const layers = [9_000_000, 500, 1000, 2000].map((n) => ({ mediaType: type, ...add(randomBytes(n)) }));
  const man = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.oci.image.config.v1+json', ...add(Buffer.from('{"os":"linux"}')) }, layers }));
  writeFileSync(path.join(dir, 'img/index.json'), JSON.stringify({ schemaVersion: 2, manifests: [{ mediaType: 'application/vnd.oci.image.manifest.v1+json', ...add(man) }] }));
  writeFileSync(path.join(dir, 'docker'), `#!/bin/sh\necho "$*" >> "${dir}/calls"\ncase "$1" in save) exec tar -cf - -C "${dir}/img" . ;; login) cat > "${dir}/stdin" ;; push) echo "docker's own push"; exit 7 ;; fail) exit 3 ;; esac\n`); chmodSync(path.join(dir, 'docker'), 0o755);
  writeFileSync(path.join(dir, 'home/.docker/config.json'), JSON.stringify({ auths: { [host]: { auth: Buffer.from(auth).toString('base64') } } }));
  const run = (args, input = '') => new Promise((done) => {
    const p = spawn(path.join(CLOUD, 'docker.mjs'), args, { env: { PATH: process.env.PATH, HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), SAINTS_DOCKER: path.join(dir, 'docker'), SAINTS_PUSH_PAUSE_MS: '5' } }); let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', (code) => done({ code, out })); p.stdin.end(input);
  });
  return { dir, run, layers, man, calls: () => { try { return readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n'); } catch (e) { return []; } }, left: () => execFileSync('ls', [path.join(dir, 'tmp')], { encoding: 'utf8' }).trim() };
}
async function world(t, o = {}, image = {}) { const reg = registry(o), host = await reg.listen(); t.after(() => { reg.srv.closeAllConnections(); reg.srv.close(); }); return { reg, host, ...setup(t, host, image) }; }

for (const bearer of [false, true]) test('the image arrives whole, signed in with ' + (bearer ? 'a token' : 'name and password') + '; a second push sends nothing again', async (t) => {
  const w = await world(t, { bearer }), ref = w.host + '/acc/box:wrangler-abc';
  const r = await w.run(['push', ref]); assert.equal(r.code, 0, r.out);
  const got = w.reg.manifests.get('acc/box@wrangler-abc'); assert.deepEqual(got.body, w.man); assert.equal(got.type, 'application/vnd.oci.image.manifest.v1+json');
  for (const l of w.layers) assert.equal(w.reg.blobs.get(l.digest).length, l.size);
  assert.deepEqual(w.calls(), ['save ' + ref]); assert.equal(w.left(), '', 'nothing left behind');
  w.reg.calls.length = 0; const again = await w.run(['push', ref]); assert.equal(again.code, 0); assert.match(again.out, /there already/);
  assert.equal(w.reg.calls.filter((c) => c.startsWith('POST')).length, 0);
});

test('a registry that refuses or hangs up is asked again, then in small parts', async (t) => {
  const n = {}, parts = {};
  const w = await world(t, { onPut: ({ digest, parts: p }) => { n[digest] = (n[digest] || 0) + 1; parts[digest] = p; return digest === w.layers[0].digest ? [524, 'drop', 0][n[digest] - 1] : 0; } });
  const r = await w.run(['push', w.host + '/acc/box:t']); assert.equal(r.code, 0, r.out);
  assert.equal(n[w.layers[0].digest], 3); assert.equal(parts[w.layers[0].digest], 2, '9 MB in parts of 8'); assert.equal(n[w.layers[1].digest], 1);
  assert.match(r.out, /try 1: the upload: the registry said 524/);
});

test('when it can’t: Docker’s own push gets its turn, and its answer counts', async (t) => {
  const w = await world(t, { onPut: () => 500 }), ref = w.host + '/acc/box:t';
  const r = await w.run(['push', ref]); assert.equal(r.code, 7); assert.match(r.out, /didn’t work \(the upload: the registry said 500.*Docker’s own/); assert.deepEqual(w.calls(), ['save ' + ref, 'push ' + ref]); assert.equal(w.left(), '');
  const bad = await world(t, {}, { auth: 'v1:wrong' }); assert.equal((await bad.run(['push', bad.host + '/acc/box:t'])).code, 7); assert.equal(bad.reg.manifests.size, 0);
  const old = await world(t, {}, { type: 'application/vnd.oci.image.layer.v1.tar' }); const o = await old.run(['push', old.host + '/acc/box:t']); assert.equal(o.code, 7); assert.match(o.out, /aren’t compressed/);
});

test('everything else goes to the real docker as it is, with its input and its answer', async (t) => {
  const w = await world(t);
  assert.equal((await w.run(['login', '--password-stdin', '--username', 'v1', 'x'], 'secret')).code, 0);
  assert.equal(readFileSync(path.join(w.dir, 'stdin'), 'utf8'), 'secret');
  assert.equal((await w.run(['fail'])).code, 3); assert.equal((await w.run(['push', '--all-tags', 'x'])).code, 7);
  assert.deepEqual(w.calls(), ['login --password-stdin --username v1 x', 'fail', 'push --all-tags x']);
});

test('wrangler is told to use it, in a file without secrets', () => {
  const env = readFileSync(CLOUD + '.env', 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(env, ['WRANGLER_DOCKER_BIN=./docker.mjs']);
  assert.ok(statSync(CLOUD + 'docker.mjs').mode & 0o100, 'it can be run');
});
