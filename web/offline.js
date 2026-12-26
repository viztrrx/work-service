// The offline console: ONE .html file with script.js inside it, opened straight
// from disk (double-click, or drag it into Chrome) the way an offline
// Eaglercraft file is. It runs the full console full screen (FILE_MODE in
// script.js) and talks to the Worker with fetch, like the injected console.
//
// Shared by scripts/build-offline.mjs (npm run build:offline) and the Worker,
// which builds it on request: opening the Worker's address downloads it (see
// offlineRoute below). Runs in Node and in Workers: no Buffer, no fs.
//
// script.js goes in as base64 so nothing inside it (a "</script>" in a string,
// an HTML comment) can end the page's <script> early; the page decodes it and
// runs it with the same global eval the bookmarklet uses.

export const OFFLINE_FILENAME = 'saints-service.html';
// The browser tab shows a blank page: the title "about:blank" and a
// transparent 1×1 icon (an empty icon would let Chrome show its default).
export const TAB_TITLE = 'about:blank';
export const BLANK_ICON = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
export const OFFLINE_PATH = '/download/' + OFFLINE_FILENAME;
// The line in script.js that names the Worker; a build for another Worker
// (a test one, a fork) swaps it.
export const LIVE_PROXY_LINE = "const OPENAI_PROXY = 'https://donnajbe.viztrrx.workers.dev';";

// Which version a file is: a fingerprint of everything inside it. Each file
// carries its own (window.__saintsFileVersion); the Worker's /download/version
// says what a file downloaded now would carry, so an older file can say it is
// out of date and fetch the new one. FILE_FORMAT changes with this page's shape.
export const FILE_FORMAT = 'saints-file-2';
export const VERSION_PATH = '/download/version';
let versionMemo = { code: null, local: null, dev: -1, v: '' };
export async function fileVersion(code, localProxy = '', devtoolsLength = 0) {
  if (versionMemo.code === code && versionMemo.local === localProxy && versionMemo.dev === devtoolsLength) return versionMemo.v;
  const parts = [FILE_FORMAT, code, localProxy, String(devtoolsLength)].join('\n\u0000');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts));
  const v = [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  versionMemo = { code, local: localProxy, dev: devtoolsLength, v };
  return v;
}

export function pointAtWorker(code, workerUrl) {
  if (!code.includes(LIVE_PROXY_LINE)) throw new Error('script.js no longer sets OPENAI_PROXY the expected way; update web/offline.js');
  return workerUrl ? code.replace(LIVE_PROXY_LINE, 'const OPENAI_PROXY = ' + JSON.stringify(String(workerUrl).replace(/\/+$/, '')) + ';') : code;
}

// UTF-8 text → base64, in chunks (String.fromCharCode can't take 2 MB at once).
export function textToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// The local proxy engine (viztrrx/frontend local/, built to
// local/saints-local.js) is ~2 MB; the same text comes in on every download,
// so its base64 is kept between requests.
let localMemo = { code: '', b64: '' };
function localProxyBase64(code) {
  if (localMemo.code !== code) localMemo = { code, b64: textToBase64(code + '\n//# sourceURL=saints-local.js\n') };
  return localMemo.b64;
}

// code: script.js's text (already pointed at its Worker). iconBase64: the
// app icon PNG as base64. built: a label for when it was made. devtools:
// Eruda's code (web/devtools.generated.js), the dev tools behind the ⋮ in the
// console's header; it runs first, so its console sees everything the
// console logs. Left out, the file has no dev tools (and no ⋮).
// localProxy: the frontend's local engine (local/saints-local.js), which
// gives the file its Proxy tab: Saints Search running on the computer that
// opened the file, through the Wisp server, with no web origin in between.
// Left out, the file has no Proxy tab.
// The loading screen's sky, stars and planet are the ones inside script.js
// (scripts/embed-planet.mjs), so the console opens over the same picture.
// version: fileVersion() of the same parts, which the file checks against the Worker's.
export function offlineHtml(code, { iconBase64 = '', built = '', devtools = '', localProxy = '', version = '' } = {}) {
  const b64 = textToBase64(code + '\n//# sourceURL=saints-service.js\n');
  const devB64 = devtools ? textToBase64(devtools + '\n//# sourceURL=eruda.js\n') : '';
  const localB64 = localProxy ? localProxyBase64(localProxy) : '';
  const pic = (name) => (code.match(new RegExp(`const ${name} = '(data:image/webp;base64,[A-Za-z0-9+/=]+)'`)) || [])[1] || '';
  const sky = pic('PLANET_NIGHT'), stars = pic('PLANET_STARS'), planet = pic('PLANET_STILL');
  const icon = planet || (iconBase64 ? 'data:image/png;base64,' + iconBase64 : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<meta name="generator" content="saints-service offline file${built ? ' (' + built + ')' : ''}">
${version ? `<meta name="saints-file-version" content="${version}">\n` : ''}
<title>${TAB_TITLE}</title>
<link rel="icon" type="image/gif" href="${BLANK_ICON}">
<style>
  :root { color-scheme: dark; background: #0d1030${sky ? ` url(${sky}) 50% 100% / 100% 100% no-repeat fixed` : ''}; }
  html, body { margin: 0; height: 100%; color: #f3f2ff; overflow: hidden;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  .boot { min-height: 100%; box-sizing: border-box; display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 10px; padding: 24px; text-align: center; }
  .boot img { width: ${planet ? '184px' : '72px'}; height: auto; }
${stars ? `  .boot::before, .boot::after { content: ""; position: fixed; inset: 0; z-index: -1; pointer-events: none; background: url(${stars}) 0 0 / 420px;
    -webkit-mask-image: linear-gradient(#000 55%, transparent 88%); mask-image: linear-gradient(#000 55%, transparent 88%); }
  .boot::after { background-size: 560px; background-position: 130px 60px; }
  @media (prefers-reduced-motion: no-preference) {
    .boot::before { animation: glow 2.6s ease-in-out infinite alternate; }
    .boot::after { animation: glow 3.4s ease-in-out -3.4s infinite alternate-reverse; }
    @keyframes glow { from { opacity: 0.2; } to { opacity: 1; } }
  }
` : ''}  .boot h1, .boot p { text-shadow: 0 1px 12px rgba(8, 7, 30, 0.7); }
  .boot h1 { margin: 6px 0 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; }
  .boot p { margin: 0; color: #c6c5ea; max-width: 46ch; }
  .boot pre { margin: 6px 0 0; max-width: 90vw; white-space: pre-wrap; color: #f2a39b; font-size: 12px; }
</style>
</head>
<body>
<main class="boot" id="boot" aria-live="polite">
  ${icon ? `<img src="${icon}" alt="">` : ''}
  <h1>Saints Service</h1>
  <p id="boot-msg">Loading…</p>
</main>
<noscript><p class="boot">Saints Service needs JavaScript.</p></noscript>
${devB64 ? `<script id="saints-devtools-code" type="application/octet-stream">${devB64}</script>\n` : ''}${localB64 ? `<script id="saints-local-code" type="application/octet-stream">${localB64}</script>\n` : ''}<script id="saints-service-code" type="application/octet-stream">${b64}</script>
<script>
(function () {
  'use strict';
  // Full-screen console, no page underneath (see FILE_MODE in script.js).
  window.__agentConsoleFile = true;
  // Which version this file is, so the console can tell when a newer one is out.
  window.__saintsFileVersion = ${JSON.stringify(version)};
  window.__saintsFileBuilt = ${JSON.stringify(built)};
  var boot = document.getElementById('boot');
  var msg = document.getElementById('boot-msg');
  function fail(e) {
    msg.textContent = 'The console didn\\u2019t start.';
    var pre = document.createElement('pre');
    pre.textContent = String(e && (e.stack || e.message) || e);
    boot.appendChild(pre);
  }
  function decode(id) {
    var bin = atob(document.getElementById(id).textContent.trim()), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  // The loading screen is painted first: reading the console keeps the page busy.
  var gone = false;
  function start() {
    if (gone) return;
    gone = true;
    // The dev tools (Eruda) first; the console sets them up behind its ⋮.
    // They're extra: if they fail, the console still starts.
    if (document.getElementById('saints-devtools-code')) {
      try { (0, eval)(decode('saints-devtools-code')); } catch (e) { try { console.warn('Dev tools failed to load', e); } catch (_) {} }
    }
    // The local proxy engine (window.SaintsLocalProxy) before the console, which
    // shows its Proxy tab only when the engine is there. Also extra.
    if (document.getElementById('saints-local-code')) {
      try { (0, eval)(decode('saints-local-code')); } catch (e) { try { console.warn('The local proxy failed to load', e); } catch (_) {} }
    }
    try {
      (0, eval)(decode('saints-service-code'));
      if (document.getElementById('gpa-root-host')) boot.remove();
      else fail('script.js ran but did not mount the console.');
    } catch (e) { fail(e); }
  }
  requestAnimationFrame(function () { setTimeout(start, 0); });
  setTimeout(start, 300);   // a background tab paints nothing
})();
</script>
</body>
</html>
`;
}

// The page at the Worker's own address: it starts the download the moment it
// opens, and keeps a link in case the browser held the automatic one back.
export function downloadPage() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${TAB_TITLE}</title>
<link rel="icon" type="image/gif" href="${BLANK_ICON}">
<style>
  :root { background: #0d1030 url(/console/night.webp) 50% 100% / 100% 100% no-repeat fixed; }
  html, body { margin: 0; height: 100%; color: #f3f2ff;
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  main { min-height: 100%; box-sizing: border-box; display: flex; flex-direction: column; align-items: center;
    justify-content: center; gap: 10px; padding: 24px; text-align: center; }
  h1 { margin: 0; font-size: 22px; font-weight: 650; letter-spacing: -0.02em; }
  main::before { content: ""; position: fixed; inset: 0; z-index: -1; pointer-events: none; background: url(/console/stars.webp) 0 0 / 420px;
    -webkit-mask-image: linear-gradient(#000 55%, transparent 88%); mask-image: linear-gradient(#000 55%, transparent 88%); }
  @media (prefers-reduced-motion: no-preference) { main::before { animation: glow 3s ease-in-out infinite alternate; } @keyframes glow { from { opacity: 0.25; } to { opacity: 1; } } }
  main img { width: 184px; height: auto; }
  p { margin: 0; color: #c6c5ea; max-width: 48ch; }
  a { color: #b0a9ff; }
  .btn { display: inline-block; margin-top: 8px; padding: 10px 18px; border-radius: 12px; border: 1px solid rgba(178, 172, 255, 0.3);
    background: rgba(24, 23, 66, 0.82); color: #f3f2ff; text-decoration: none; font-weight: 600; }
  .btn:focus-visible { outline: 2px solid #b0a9ff; outline-offset: 2px; }
</style>
</head>
<body>
<main>
  <img src="/console/planet.webp" alt="" width="184" height="103">
  <h1>Saints Service</h1>
  <p id="msg">Downloading <b>${OFFLINE_FILENAME}</b>…</p>
  <p>When it's done, open the file (double-click it, or drag it into Chrome).</p>
  <a class="btn" id="dl" href="${OFFLINE_PATH}" download="${OFFLINE_FILENAME}">Didn't start? Download it</a>
</main>
<script>document.getElementById('dl').click();</script>
</body>
</html>
`;
}
