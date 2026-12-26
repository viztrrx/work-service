// Saints Service home-screen web app, served by the Worker at /console/.
// The page is a small shell (web/console/public) that loads the same
// script.js the bookmarklet injects, in app mode. script.js is fetched from
// the repository's main branch and served same-origin with a JavaScript type,
// so the app always runs the current console and the service worker can keep
// a copy for offline launches.
import assets from './assets.generated.js';
import { offlineHtml, pointAtWorker, downloadPage, fileVersion, OFFLINE_PATH, OFFLINE_FILENAME, VERSION_PATH } from '../offline.js';
import devtools from '../devtools.generated.js';

export const CONSOLE_SCRIPT_SRC = 'https://raw.githubusercontent.com/viztrrx/work-service/main/script.js';
const MAX_SCRIPT_BYTES = 8 * 1024 * 1024;
const baseHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};
const plain = (text, status) => new Response(text, { status, headers: { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

// The current script.js (the repository's main branch, or CONSOLE_SCRIPT_URL),
// checked to really be the console. Returns { code } or { error: Response }.
async function consoleScript(env) {
  // Owners can pin a different build (e.g. a fork) with CONSOLE_SCRIPT_URL.
  const src = (env && env.CONSOLE_SCRIPT_URL) || CONSOLE_SCRIPT_SRC;
  let upstream;
  try {
    upstream = await fetch(src, { cf: { cacheTtl: 60, cacheEverything: true }, redirect: 'follow' });
  } catch (e) {
    return { error: plain('The console script could not be fetched.', 502) };
  }
  if (!upstream.ok) return { error: plain('The console script could not be fetched (' + upstream.status + ').', 502) };
  const code = await upstream.text();
  // A 404 page or HTML error must never be served as the app's code.
  if (code.length > MAX_SCRIPT_BYTES || !/^[\s\S]{0,20000}\(function\s*\(\)/.test(code)) return { error: plain('The console script looks wrong.', 502) };
  return { code };
}

// The frontend's local proxy engine (viztrrx/frontend local/). It goes into
// the downloaded file so its Proxy tab runs on the user's own computer. From
// this Worker's static assets when the deploy built the proxy (npm run
// build:proxy -> proxy-dist/px/local/saints-local.js); otherwise the copy
// committed at web/proxy/saints-local.js (npm run sync:proxy), fetched from
// the main branch like script.js, or LOCAL_PROXY_URL. '' when neither is
// there: the file then has no Proxy tab.
export const LOCAL_PROXY_ASSET = '/px/local/saints-local.js';
export const LOCAL_PROXY_SRC = 'https://raw.githubusercontent.com/viztrrx/work-service/main/web/proxy/saints-local.js';
const MAX_LOCAL_PROXY_BYTES = 8 * 1024 * 1024;
const isLocalProxy = (code) => code.length < MAX_LOCAL_PROXY_BYTES && code.includes('SaintsLocalProxy');
async function localProxyCode(env) {
  if (env && env.PROXY_ASSETS) {
    try {
      const res = await env.PROXY_ASSETS.fetch('https://assets.local' + LOCAL_PROXY_ASSET);
      if (res.ok) { const code = await res.text(); if (isLocalProxy(code)) return code; }
    } catch (e) { /* not built: use the committed copy */ }
  }
  try {
    const res = await fetch((env && env.LOCAL_PROXY_URL) || LOCAL_PROXY_SRC, { cf: { cacheTtl: 300, cacheEverything: true }, redirect: 'follow' });
    if (!res.ok) return '';
    const code = await res.text();
    return isLocalProxy(code) ? code : '';
  } catch (e) { return ''; }
}

// Opening the Worker's own address downloads the offline console
// (web/offline.js): "/" is a tiny page that starts the download at once, and
// /download/saints-service.html is the file itself, built from the current
// script.js and pointed at this Worker.
// The file's own update check (script.js, FILE_MODE): GET /download/version
// ?have=<the file's version> says which version a file downloaded now would be,
// and whether the one asking is older. The file then fetches the new file
// itself (with CORS, below) and saves it, without opening a page or a link.
const FILE_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Length, X-Saints-File-Version' };
async function currentFile(env, origin) {
  const got = await consoleScript(env);
  if (got.error) return got;
  let code;
  try { code = pointAtWorker(got.code, origin); } catch (e) { return { error: plain('The console script looks wrong.', 502) }; }
  const localProxy = await localProxyCode(env);
  return { code, localProxy, version: await fileVersion(code, localProxy, devtools.length) };
}

export async function offlineRoute(req, env) {
  const url = new URL(req.url), path = url.pathname;
  if (path !== '/' && path !== OFFLINE_PATH && path !== VERSION_PATH) return null;
  if (!['GET', 'HEAD'].includes(req.method)) return null;   // CORS preflights etc. keep their old answers
  if (path === VERSION_PATH) {
    const f = await currentFile(env, url.origin);
    if (f.error) return new Response(JSON.stringify({ ok: false, error: 'The newest file can’t be made right now.' }), { status: 502, headers: { ...baseHeaders, ...FILE_CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    const have = String(url.searchParams.get('have') || '').slice(0, 40);
    return new Response(JSON.stringify({ ok: true, version: f.version, file: OFFLINE_PATH, filename: OFFLINE_FILENAME, outdated: have ? have !== f.version : null }), { headers: {
      ...baseHeaders, ...FILE_CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Saints-File-Version': f.version } });
  }
  if (path === '/') {
    return new Response(req.method === 'HEAD' ? null : downloadPage(), { headers: {
      ...baseHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    } });
  }
  const f = await currentFile(env, url.origin);
  if (f.error) { for (const k in FILE_CORS) f.error.headers.set(k, FILE_CORS[k]); return f.error; }   // (readable too, so the file can say what went wrong)
  const icon = assets['/console/icon-192.png'];
  const html = offlineHtml(f.code, { iconBase64: icon && icon.base64 ? icon.body : '', built: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', devtools, localProxy: f.localProxy, version: f.version });
  // Readable from the file itself (CORS), so an older file can fetch this one.
  return new Response(req.method === 'HEAD' ? null : html, { headers: {
    ...baseHeaders, ...FILE_CORS, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
    'Content-Disposition': 'attachment; filename="' + OFFLINE_FILENAME + '"', 'X-Saints-File-Version': f.version
  } });
}

export async function consoleApp(req, env) {
  const url = new URL(req.url), path = url.pathname;
  if (path !== '/console' && !path.startsWith('/console/')) return null;
  if (path === '/console') return new Response(null, { status: 308, headers: { ...baseHeaders, Location: '/console/' } });
  if (!['GET', 'HEAD'].includes(req.method)) return plain('Method not allowed', 405);

  if (path === '/console/script.js') {
    const got = await consoleScript(env);
    if (got.error) return got.error;
    const code = got.code;
    return new Response(req.method === 'HEAD' ? null : code, { headers: {
      ...baseHeaders, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache'
    } });
  }

  const asset = assets[path];
  if (!asset) return plain('Not found', 404);
  const headers = { ...baseHeaders, 'Content-Type': asset.type, 'Cache-Control': 'no-cache' };
  if (path === '/console/sw.js') headers['Service-Worker-Allowed'] = '/console/';
  const body = asset.base64 ? Uint8Array.from(atob(asset.body), (c) => c.charCodeAt(0)) : asset.body;
  return new Response(req.method === 'HEAD' ? null : body, { headers });
}
