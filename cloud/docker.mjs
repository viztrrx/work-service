#!/usr/bin/env node
// Stands in for "docker" when wrangler deploys this folder (.env says so).
// Everything goes to the real docker, except "push", done here instead:
// Docker gives up on an upload when the registry takes more than 30 seconds
// to confirm a layer (containerd 2.3 and newer, no setting for it), and
// Cloudflare's takes about 22 seconds for 30 MB, so a 50 MB layer never got
// through. This waits as long as it takes, tries again, and skips what's
// there already. When it can't do it, the real "docker push" gets its turn.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const DOCKER = process.env.SAINTS_DOCKER || 'docker';
const AT_ONCE = 3, TRIES = 5, WAIT_MS = 10 * 60 * 1000, CHUNK = 8 * 1024 * 1024;
const PAUSE_MS = Number(process.env.SAINTS_PUSH_PAUSE_MS || 3000);
const say = (s) => console.log(s);
const mb = (n) => (n / 1e6).toFixed(1) + ' MB';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The real docker, with this one's input, output and signals.
function docker(args) {
  return new Promise((done) => {
    const p = spawn(DOCKER, args, { stdio: 'inherit' });
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => p.kill(s));
    p.on('error', (e) => { console.error(DOCKER + ': ' + e.message); done(127); });
    p.on('exit', (code, sig) => done(sig ? 1 : code));
  });
}

// "docker save" into a folder: every layer as Docker has it, compressed.
function save(ref, dir) {
  return new Promise((ok, no) => {
    const a = spawn(DOCKER, ['save', ref], { stdio: ['ignore', 'pipe', 'inherit'] });
    const b = spawn('tar', ['-xf', '-', '-C', dir], { stdio: ['pipe', 'ignore', 'inherit'] });
    let left = 2; const end = (what) => (code) => { if (code) no(new Error(what + ' ended with ' + code)); else if (!--left) ok(); };
    a.on('error', no); b.on('error', no); b.stdin.on('error', () => {}); a.stdout.pipe(b.stdin);
    a.on('exit', end('docker save')); b.on('exit', end('tar'));
  });
}

// What "docker login" stored for this registry: "user:password" in base64.
async function login(host) {
  let c = {};
  try { c = JSON.parse(readFileSync(path.join(process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker'), 'config.json'), 'utf8')); } catch (e) { return ''; }
  const a = (c.auths || {})[host] || (c.auths || {})['https://' + host] || {};
  if (a.auth) return a.auth;
  const helper = (c.credHelpers || {})[host] || c.credsStore;
  if (!helper) return '';
  return new Promise((done) => {
    const p = spawn('docker-credential-' + helper, ['get'], { stdio: ['pipe', 'pipe', 'ignore'] }); let out = '';
    p.on('error', () => done('')); p.stdin.on('error', () => {}); p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => { try { const d = JSON.parse(out); done(Buffer.from(d.Username + ':' + d.Secret).toString('base64')); } catch (e) { done(''); } });
    p.stdin.end(host);
  });
}

class Registry {
  constructor(host, repo, basic) {
    this.base = (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http://' : 'https://') + host; this.repo = repo; this.basic = basic; this.auth = '';
  }
  // One request. body: a Buffer, or {file, start, end} (a part of a file).
  send(method, url, headers = {}, body = null) {
    const u = new URL(url, this.base), own = u.origin === new URL(this.base).origin;
    return new Promise((ok, no) => {
      const size = !body ? 0 : Buffer.isBuffer(body) ? body.length : body.end - body.start;
      const rq = (u.protocol === 'http:' ? http : https).request(u, { method, agent: false, headers: {
        'User-Agent': 'saints-cloud-push/1', ...(own && this.auth ? { Authorization: this.auth } : {}), ...(method === 'GET' || method === 'HEAD' ? {} : { 'Content-Length': size }), ...headers } });
      const t = setTimeout(() => rq.destroy(new Error('no answer in ' + WAIT_MS / 60000 + ' minutes')), WAIT_MS);
      rq.on('socket', (s) => s.setKeepAlive(true, 15000));
      rq.on('error', (e) => { clearTimeout(t); no(e); });
      rq.on('response', (rs) => {
        const got = []; rs.on('data', (d) => got.push(d)); rs.on('error', (e) => { clearTimeout(t); no(e); });
        rs.on('end', () => { clearTimeout(t); ok({ status: rs.statusCode, headers: rs.headers, text: Buffer.concat(got).toString('utf8'), url: u.href }); });
      });
      if (!size) return rq.end();
      if (Buffer.isBuffer(body)) return rq.end(body);
      createReadStream(body.file, { start: body.start, end: body.end - 1 }).on('error', (e) => rq.destroy(e)).pipe(rq);
    });
  }
  async signIn() {
    this.auth = '';
    const h = (await this.send('GET', '/v2/')).headers['www-authenticate'] || '';
    if (/^bearer/i.test(h)) {
      const f = Object.fromEntries([...h.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]])), u = new URL(f.realm);
      if (f.service) u.searchParams.set('service', f.service);
      u.searchParams.set('scope', 'repository:' + this.repo + ':pull,push');
      const r = await fetch(u, { headers: this.basic ? { Authorization: 'Basic ' + this.basic } : {} }), d = await r.json().catch(() => ({}));
      if (!r.ok || !(d.token || d.access_token)) throw new Error('the registry didn’t sign this in (' + r.status + ')');
      this.auth = 'Bearer ' + (d.token || d.access_token);
    } else if (this.basic) this.auth = 'Basic ' + this.basic;
  }
  // …signed in, and again when that ran out.
  async ask(method, url, headers, body) {
    let r = await this.send(method, url, headers, body);
    if (r.status === 401) { await this.signIn(); r = await this.send(method, url, headers, body); }
    return r;
  }
  need(r, codes, what) {
    if (!codes.includes(r.status)) throw new Error(what + ': the registry said ' + r.status + (r.text ? ' ' + r.text.replace(/\s+/g, ' ').slice(0, 200) : ''));
    return r;
  }
  async has(digest) { return (await this.ask('HEAD', '/v2/' + this.repo + '/blobs/' + digest)).status === 200; }
  async put(digest, file, size, inParts) {
    let r = this.need(await this.ask('POST', '/v2/' + this.repo + '/blobs/uploads/'), [202], 'starting an upload');
    let at = new URL(r.headers.location, r.url).href, sent = 0;
    if (inParts) for (; sent < size; sent = Math.min(size, sent + CHUNK)) {
      const end = Math.min(size, sent + CHUNK);
      r = this.need(await this.ask('PATCH', at, { 'Content-Type': 'application/octet-stream', 'Content-Range': sent + '-' + (end - 1) }, { file, start: sent, end }), [202], 'a part');
      at = new URL(r.headers.location || at, r.url).href;
    }
    const u = new URL(at); u.searchParams.set('digest', digest);
    this.need(await this.ask('PUT', u.href, { 'Content-Type': 'application/octet-stream' }, inParts ? null : { file, start: 0, end: size }), [201, 204], 'the upload');
  }
}

async function push(ref) {
  const m = /^([^/]+[.:][^/]*|localhost)\/(.+?)(?::([\w][\w.-]{0,127}))?$/.exec(ref);
  if (!m) throw new Error('not a registry’s address: ' + ref);
  const [, host, repo, tag = 'latest'] = m, dir = mkdtempSync(path.join(os.tmpdir(), 'saints-push-'));
  try {
    await save(ref, dir);
    const file = (d) => path.join(dir, 'blobs', ...d.split(':')), blobs = new Map(), manifests = [];
    const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8'));
    if (index.manifests.length !== 1) throw new Error('more than one image in it');
    const walk = (d) => {
      const raw = readFileSync(file(d.digest)), j = JSON.parse(raw);
      for (const k of j.manifests || []) walk(k);
      for (const l of j.layers || []) if (!/gzip|zstd/.test(l.mediaType) && /tar/.test(l.mediaType)) throw new Error('its layers aren’t compressed (Docker’s older image store)');
      for (const b of [...(j.layers || []), ...(j.config ? [j.config] : [])]) {
        if (!existsSync(file(b.digest)) || statSync(file(b.digest)).size !== b.size) throw new Error(b.digest + ' isn’t in it');
        blobs.set(b.digest, b.size);
      }
      manifests.push({ digest: d.digest, type: j.mediaType || d.mediaType, raw });   // (the outermost one last)
    };
    walk(index.manifests[0]);

    const reg = new Registry(host, repo, await login(host)); await reg.signIn();
    const todo = [...blobs].sort((a, b) => b[1] - a[1]), t0 = Date.now(); let up = 0, failed = null;
    say('Uploading ' + todo.length + ' pieces, ' + mb(todo.reduce((n, b) => n + b[1], 0)) + ' (the largest ' + mb(todo[0][1]) + '), to ' + host + '/' + repo);
    const one = async ([digest, size]) => {
      const name = digest.slice(7, 19) + ' ' + mb(size).padStart(9), t = Date.now();
      for (let i = 1; ; i++) {
        try {
          if (await reg.has(digest)) { say(name + '  there already'); return; }
          await reg.put(digest, file(digest), size, i === 3 || i === 4);   // (then in small parts, in case that suits it better)
          up += size; say(name + '  uploaded in ' + Math.round((Date.now() - t) / 1000) + ' s'); return;
        } catch (e) {
          if (i >= TRIES) { failed = failed || e; todo.length = 0; }
          if (failed) return;   // (the others stop too, before Docker has its turn)
          say(name + '  try ' + i + ': ' + e.message + '; again'); await sleep(PAUSE_MS * i);
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { while (todo.length) await one(todo.shift()); }));
    if (failed) throw failed;
    for (const [i, x] of manifests.entries()) {
      const at = '/v2/' + repo + '/manifests/' + (i === manifests.length - 1 ? tag : x.digest);
      for (let n = 1; ; n++) {
        try {
          const r = reg.need(await reg.ask('PUT', at, { 'Content-Type': x.type }, x.raw), [200, 201, 202], 'the image’s list of pieces'), got = r.headers['docker-content-digest'];
          if (got && got !== x.digest) throw new Error('the registry has it as ' + got + ', not ' + x.digest);
          break;
        } catch (e) { if (n >= TRIES) throw e; say(e.message + '; again'); await sleep(PAUSE_MS * n); }
      }
    }
    say('Uploaded ' + mb(up) + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + tag + ' ' + manifests.at(-1).digest);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const args = process.argv.slice(2);
if (args[0] === 'push' && args.length === 2 && !args[1].startsWith('-')) {
  try { await push(args[1]); process.exit(0); }
  catch (e) { console.error('This upload didn’t work (' + ((e && e.message) || e) + '). Docker’s own, then:'); }
}
process.exit(await docker(args));
