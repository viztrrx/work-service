// A small container registry for tests (the OCI distribution API, in memory):
// signs in with a name and password, checks every digest, and can be slow or
// refuse things, as a real one does.
//   node tests/fixtures/registry.mjs <port> <slow above MB> <seconds>
import http from 'node:http';
import { createHash } from 'node:crypto';

const sha = (b) => 'sha256:' + createHash('sha256').update(b).digest('hex');
export function registry({ user = 'v1', password = 'pw', bearer = false, onPut = null, log = () => {} } = {}) {
  const blobs = new Map(), manifests = new Map(), uploads = new Map(), calls = []; let n = 0;
  const basic = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://' + q.headers.host), p = u.pathname, chunks = [];
    const end = (s, h = {}, b = '') => { r.writeHead(s, { 'Content-Length': Buffer.byteLength(b), ...h }); r.end(q.method === 'HEAD' ? undefined : b); };
    q.on('data', (c) => chunks.push(c)); q.on('error', () => {});
    q.on('end', async () => {
      const body = Buffer.concat(chunks); calls.push(q.method + ' ' + p);
      if (p === '/token') return q.headers.authorization === basic ? end(200, {}, JSON.stringify({ token: 'tok' })) : end(401);
      if (q.headers.authorization !== (bearer ? 'Bearer tok' : basic)) return end(401, { 'WWW-Authenticate': bearer ? `Bearer realm="http://${q.headers.host}/token",service="test"` : 'Basic realm="test"' });
      if (p === '/v2/') return end(200);
      let m = /^\/v2\/(.+)\/blobs\/uploads\/(\w*)$/.exec(p);
      if (m) {
        if (q.method === 'POST') { const id = 'u' + (++n); uploads.set(id, []); return end(202, { Location: `/v2/${m[1]}/blobs/uploads/${id}?_state=s${n}`, Range: '0-0' }); }
        const got = uploads.get(m[2]); if (!got || !u.searchParams.get('_state')) return end(404);
        if (q.method === 'PATCH') { const have = got.reduce((s, b) => s + b.length, 0); if (q.headers['content-range'] !== have + '-' + (have + body.length - 1)) return end(416); got.push(body); return end(202, { Location: p + u.search, Range: '0-' + (have + body.length - 1) }); }
        const all = Buffer.concat([...got, body]), d = u.searchParams.get('digest'); uploads.delete(m[2]);
        const no = onPut && await onPut({ digest: d, size: all.length, parts: got.length, gone: () => r.destroyed || q.destroyed && r.socket?.destroyed });
        if (no) return no === 'drop' ? r.destroy() : end(no, {}, 'not now');
        if (sha(all) !== d) return end(400, {}, 'digest');
        blobs.set(d, all); log((all.length / 1e6).toFixed(1) + ' MB'); return end(201, { Location: `/v2/${m[1]}/blobs/${d}`, 'Docker-Content-Digest': d });
      }
      m = /^\/v2\/(.+)\/blobs\/(sha256:\w+)$/.exec(p);
      if (m) { const b = blobs.get(m[2]); if (!b) return end(404); r.writeHead(200, { 'Content-Length': b.length, 'Docker-Content-Digest': m[2] }); return r.end(q.method === 'HEAD' ? undefined : b); }
      m = /^\/v2\/(.+)\/manifests\/([\w:.-]+)$/.exec(p);
      if (m && q.method === 'PUT') {
        const j = JSON.parse(body), d = sha(body);
        if ([...(j.layers || []), ...(j.config ? [j.config] : [])].some((x) => !blobs.has(x.digest)) || (j.manifests || []).some((x) => !manifests.has(m[1] + '@' + x.digest))) return end(400, {}, 'MANIFEST_BLOB_UNKNOWN');
        for (const k of [m[2], d]) manifests.set(m[1] + '@' + k, { body, type: q.headers['content-type'], d }); return end(201, { 'Docker-Content-Digest': d });
      }
      const x = m && manifests.get(m[1] + '@' + m[2]); if (!x) return end(404, { 'Content-Type': 'application/json' }, '{"errors":[{"code":"MANIFEST_UNKNOWN"}]}');
      r.writeHead(200, { 'Content-Type': x.type, 'Content-Length': x.body.length, 'Docker-Content-Digest': x.d }); r.end(q.method === 'HEAD' ? undefined : x.body);
    });
  });
  srv.requestTimeout = 0;
  return { srv, blobs, manifests, calls, listen: (port = 0) => new Promise((ok) => srv.listen(port, '127.0.0.1', () => ok('127.0.0.1:' + srv.address().port))) };
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()) && process.argv[2]) {
  const [, , port, above, secs] = process.argv;
  const reg = registry({ log: (s) => console.log(s), onPut: async ({ size }) => { if (size > above * 1e6) await new Promise((r) => setTimeout(r, secs * 1000)); return 0; } });
  await reg.listen(Number(port)); console.log('listening on ' + port);
}
