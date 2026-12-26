// Builds the offline console (see web/offline.js): ONE .html file with
// script.js inside it, opened straight from disk. The Worker builds the same
// file on request at its own address; this makes it locally.
//
//   npm run build:offline                      → build/saints-service.html
//   node scripts/build-offline.mjs --out x.html
//   node scripts/build-offline.mjs --worker http://127.0.0.1:8787   (tests)
//   node scripts/build-offline.mjs --local ../frontend/dist/local/saints-local.js
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { offlineHtml, pointAtWorker, fileVersion, OFFLINE_FILENAME } from '../web/offline.js';
import devtools from '../web/devtools.generated.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const out = path.resolve(arg('out') || path.join(ROOT, 'build', OFFLINE_FILENAME));
const worker = arg('worker');

const code = pointAtWorker(await readFile(path.join(ROOT, 'script.js'), 'utf8'), worker);
const iconBase64 = (await readFile(path.join(ROOT, 'web/console/public/icon-192.png'))).toString('base64');
const built = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
// The proxy's local engine: --local <file>, else the built proxy (npm run
// build:proxy), else the copy committed at web/proxy/saints-local.js (npm run
// sync:proxy); --no-local leaves the Proxy tab out.
const localPaths = arg('local') ? [arg('local')] : [path.join(ROOT, 'proxy-dist/px/local/saints-local.js'), path.join(ROOT, 'web/proxy/saints-local.js')];
let localProxy = '';
if (!process.argv.includes('--no-local')) {
  for (const p of localPaths) {
    try { localProxy = await readFile(p, 'utf8'); break; } catch (e) { if (arg('local')) throw e; }
  }
  if (!localProxy) console.warn('No local proxy engine (run npm run build:proxy or sync:proxy): the file will have no Proxy tab.');
}
// --version x: a file that says it is version x (tests of the update notice).
const version = arg('version') || await fileVersion(code, localProxy, devtools.length);
const html = offlineHtml(code, { iconBase64, built, devtools, localProxy, version });

await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, html);
console.log(`Wrote ${path.relative(process.cwd(), out) || out} (${(html.length / 1048576).toFixed(1)} MB${worker ? ', Worker ' + worker : ', live Worker'}${localProxy ? ', with the local proxy' : ''})`);
console.log('Open it from disk: double-click it, or drag it into a Chrome window.');
