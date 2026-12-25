// Connections for Ask AI: tools from other services, over MCP (Model Context
// Protocol). For the owner and admins, each with their own connections.
//
// The console never talks to those servers itself. It asks the Worker, which
// keeps the keys and sign-ins (encrypted in KV, never sent back) and does the
// requests, so it works the same in the web app and the downloaded file:
//
//   /mcp/servers        this person's connections and the tools they offer
//   /mcp/save           (POST) add or change one, then connect to it
//   /mcp/refresh        (POST) connect again and read its tools again
//   /mcp/set            (POST) on/off, tools on/off, when to ask first
//   /mcp/remove         (POST)
//   /mcp/call           (POST) use a tool
//   /mcp/resources      (POST) what files it offers, or read one
//   /mcp/link           (POST) a link to sign in to a server
//   /mcp/oauth/start    a page naming the account and the server, then theirs
//   /mcp/oauth/callback they send the person back here
//   /mcp/oauth/client.json  who this app is, for servers that look it up
//
// The protocol itself is in web/mcp-client.js. The keys are encrypted with one
// made from ADMIN_TOKEN: a new ADMIN_TOKEN means adding them again.
// MCP_TEST_ORIGIN: extra addresses (http://127.0.0.1:…) for tests.
import { cleanTool, connect, fail, flatten, offers } from './mcp-client.js';
import { connectPage, esc, randomId, readCookie, toB64, vault } from './vault.js';

const MOST = 12, WAIT_MS = 60e3, LINK_MS = 10 * 60e3, EARLY_MS = 2 * 60e3, PER_MINUTE = 90;
const COOKIE = 'mcp_link', PAGE_COOKIE = '__Host-mcp_page';
const { seal, unseal, signLink, readLink } = vault('mcp', (env) => env.ADMIN_TOKEN);
const lower = (who) => String(who).trim().toLowerCase().slice(0, 40);
const listKey = (who) => 'mcp:' + lower(who), secretKey = (who, id) => 'mcps:' + lower(who) + ':' + id, toolsKey = (who, id) => 'mcpt:' + lower(who) + ':' + id;
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const callbackUrl = (origin) => origin + '/mcp/oauth/callback', clientUrl = (origin) => origin + '/mcp/oauth/client.json';

const readList = async (kv, who) => { const v = await kv.get(listKey(who), 'json'); return v && Array.isArray(v.servers) ? v.servers : []; };
const writeList = (kv, who, servers) => kv.put(listKey(who), JSON.stringify({ servers }));
const readSecret = async (env, who, id) => { const t = await env.TELEMETRY.get(secretKey(who, id)); return t ? await unseal(env, t) : null; };
const writeSecret = async (env, who, id, s) => env.TELEMETRY.put(secretKey(who, id), await seal(env, s));
// Everything of one account (it is deleted, or its name is given away).
export async function forgetMcp(kv, who) {
  for (const s of await readList(kv, who)) { await kv.delete(secretKey(who, s.id)); await kv.delete(toolsKey(who, s.id)); }
  await kv.delete(listKey(who));
}

// ---- Requests to other people's servers ------------------------------------------
// Only public https addresses, checked again at every redirect, never this
// Worker itself, and a key never follows a redirect to another address.
function network(env, own, safeUrl) {
  const allowed = (raw) => {
    let u; try { u = new URL(String(raw)); } catch (e) { return null; }
    if (env.MCP_TEST_ORIGIN && env.MCP_TEST_ORIGIN.split(' ').includes(u.origin)) return u;
    if (u.protocol !== 'https:' || u.host === new URL(own).host) return null;
    return safeUrl(u.href);
  };
  const net = {
    allowed,
    async fetch(raw, init = {}) {
      let u = allowed(raw);
      if (!u) throw fail('Only public addresses starting with https:// can be used.', 400);
      const signal = AbortSignal.timeout(init.wait || WAIT_MS);
      for (let hop = 0; hop < 4; hop++) {
        let r;
        try { r = await fetch(u.href, { method: init.method || 'GET', headers: { 'User-Agent': 'SaintsService/1.0 (MCP client)', ...(init.headers || {}) }, body: init.body, redirect: 'manual', signal }); }
        catch (e) { throw fail(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'The server took too long to answer.' : 'The server couldn’t be reached.', 504); }
        const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
        if (!to) return r;
        const next = allowed(new URL(to, u).href), post = (init.method || 'GET') !== 'GET';
        if (!next || (next.origin !== u.origin && (post || (init.headers && init.headers.Authorization) || init.secret)) || (post && r.status !== 307 && r.status !== 308)) throw fail('The server sent us on to another address. Use its final address instead.', 502);
        u = next;
      }
      throw fail('The server sent us in circles.', 502);
    }
  };
  return net;
}
async function getJson(net, url) {
  let r; try { r = await net.fetch(url, { headers: { Accept: 'application/json' }, wait: 10e3 }); } catch (e) { return null; }
  if (!r.ok) { try { await r.body.cancel(); } catch (e) { /* empty */ } return null; }
  const t = await capped(r); try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
}
async function capped(r, most = 300000) {
  if (!r.body) return '';
  const reader = r.body.getReader(), dec = new TextDecoder(); let out = '', got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; got += value.byteLength; if (got > most) { try { await reader.cancel(); } catch (e) { /* over */ } break; } out += dec.decode(value, { stream: true }); }
  return out + dec.decode();
}

// ---- Signing in to a server (OAuth) -------------------------------------------------
const fromChallenge = (h, name) => { const m = new RegExp('(?:^|[\\s,])' + name + '\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))', 'i').exec(h || ''); return m ? m[1] !== undefined ? m[1] : m[2] : ''; };
const wellKnown = (base, name) => { const u = new URL(base), p = u.pathname.replace(/\/+$/, ''); return p ? [u.origin + '/.well-known/' + name + p, u.origin + '/.well-known/' + name] : [u.origin + '/.well-known/' + name]; };
// Where people sign in for this server, and what it wants.
async function findSignIn(net, serverUrl, challenge) {
  const at = new URL(serverUrl); at.hash = '';
  let meta = null;
  const told = fromChallenge(challenge, 'resource_metadata');
  for (const u of told ? [told] : wellKnown(at.href, 'oauth-protected-resource')) { meta = await getJson(net, u); if (meta && Array.isArray(meta.authorization_servers)) break; meta = null; }
  // It has to be about this very server, or the sign-in would be for another.
  if (meta && meta.resource) {
    let res = null; try { res = new URL(meta.resource); } catch (e) { /* not an address */ }
    const p = res && res.pathname.replace(/\/+$/, '');
    if (!res || res.origin !== at.origin || !(at.pathname === p || at.pathname.startsWith(p + '/'))) throw fail('The server’s sign-in belongs to another address, so it isn’t used.');
  }
  const issuer = meta ? String(meta.authorization_servers[0] || '') : at.origin;
  let auth = null;
  if (net.allowed(issuer)) {
    const u = new URL(issuer), p = u.pathname.replace(/\/+$/, '');
    const tries = p ? [u.origin + '/.well-known/oauth-authorization-server' + p, u.origin + '/.well-known/openid-configuration' + p, u.origin + p + '/.well-known/openid-configuration'] : [u.origin + '/.well-known/oauth-authorization-server', u.origin + '/.well-known/openid-configuration'];
    for (const t of tries) {
      const v = await getJson(net, t);
      if (!v || !v.authorization_endpoint || !v.token_endpoint) continue;
      // Must say it is who we asked (an older server without the first file: give or take a slash).
      if (v.issuer !== issuer && !(!meta && String(v.issuer).replace(/\/$/, '') === issuer)) continue;
      auth = v; break;
    }
  }
  if (!auth) throw fail('This server has no sign-in this app can use. Try a key instead.', 400);
  if (!(auth.code_challenge_methods_supported || []).includes('S256')) throw fail('This server’s sign-in is too old to be safe. Try a key instead.', 400);
  if (![auth.authorization_endpoint, auth.token_endpoint].every((x) => net.allowed(x))) throw fail('The server’s sign-in has an address that isn’t allowed.');
  const supported = Array.isArray(auth.scopes_supported) ? auth.scopes_supported : [];
  let scope = fromChallenge(challenge, 'scope') || (meta && Array.isArray(meta.scopes_supported) ? meta.scopes_supported.join(' ') : '');
  if (supported.includes('offline_access') && !scope.split(' ').includes('offline_access')) scope = (scope + ' offline_access').trim();
  return { issuer: auth.issuer, auth, scope: scope.slice(0, 2000), resource: (meta && meta.resource) || at.href.replace(/\/$/, at.pathname === '/' ? '' : '/') };
}
// Who we are to that sign-in: an app the person registered themselves, our own
// page about this app, or one registered on the spot.
async function whoWeAre(net, origin, found, own) {
  if (own && own.clientId) return { clientId: own.clientId, clientSecret: own.clientSecret || '' };
  if (found.auth.client_id_metadata_document_supported === true) return { clientId: clientUrl(origin), clientSecret: '' };
  if (!found.auth.registration_endpoint) throw fail('This server only takes apps it knows. Register one there with the address ' + callbackUrl(origin) + ' and enter its client ID, or use a key.', 400, { needsApp: true });
  const r = await net.fetch(found.auth.registration_endpoint, { method: 'POST', wait: 15e3, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ client_name: 'Saints Service', client_uri: origin, redirect_uris: [callbackUrl(origin)], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', application_type: 'web' }) });
  let d = null; try { d = JSON.parse(await capped(r)); } catch (e) { /* below */ }
  if (!r.ok || !d || !d.client_id) throw fail('The server didn’t accept this app' + (d && d.error_description ? ': ' + clean(d.error_description, 200) : '.'), 502);
  return { clientId: String(d.client_id), clientSecret: d.client_secret ? String(d.client_secret) : '', method: clean(d.token_endpoint_auth_method, 40) };
}
async function tokenCall(net, s, form) {
  const h = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, f = { ...form, client_id: s.clientId, resource: s.resource };
  if (s.clientSecret) {
    if (s.method === 'client_secret_post') f.client_secret = s.clientSecret;
    else { h.Authorization = 'Basic ' + btoa(encodeURIComponent(s.clientId) + ':' + encodeURIComponent(s.clientSecret)); delete f.client_id; }
  }
  const r = await net.fetch(s.tokenUrl, { method: 'POST', headers: h, secret: true, wait: 20e3, body: new URLSearchParams(f).toString() });
  let d = null; try { d = JSON.parse(await capped(r)); } catch (e) { /* below */ }
  if (r.ok && d && typeof d.access_token === 'string' && /^bearer$/i.test(d.token_type || 'bearer')) return d;
  if (d && (d.error === 'invalid_grant' || d.error === 'invalid_client')) throw fail('The sign-in has ended. Sign in again.', 401, { auth: true });
  throw fail('The sign-in didn’t work' + (d && (d.error_description || d.error) ? ': ' + clean(d.error_description || d.error, 200) : ' (' + r.status + ').'));
}
const kept = (s, d) => ({ ...s, access: d.access_token, refresh: d.refresh_token || s.refresh || '', until: Date.now() + (Number(d.expires_in) || 3600) * 1000 });

// ---- One connection, ready to use -----------------------------------------------------
// The headers that let us in. force: the server just refused the ones we had.
async function letIn(env, net, who, server, force) {
  if (server.auth === 'none') return {};
  let s = await readSecret(env, who, server.id);
  if (server.auth === 'key') {
    if (!s || !s.key) throw fail('Enter the key for ' + server.name + ' again.', 401, { auth: true });
    return { [server.header || 'Authorization']: server.header ? s.key : 'Bearer ' + s.key };
  }
  if (!s || !s.access) throw fail('Sign in to ' + server.name + ' first.', 401, { auth: true });
  if (force || s.until - EARLY_MS < Date.now()) {
    if (!s.refresh) { if (force || s.until < Date.now()) throw fail('The sign-in to ' + server.name + ' has ended. Sign in again.', 401, { auth: true }); }
    else {
      try { s = kept(s, await tokenCall(net, s, { grant_type: 'refresh_token', refresh_token: s.refresh })); await writeSecret(env, who, server.id, s); }
      catch (e) {
        // Another request may have renewed it a moment before.
        const now = e.extra && e.extra.auth ? await readSecret(env, who, server.id) : null;
        if (now && now.refresh !== s.refresh && now.until > Date.now()) s = now; else throw e;
      }
    }
  }
  return { Authorization: 'Bearer ' + s.access };
}
// fn(connection), signed in, with one more try when the sign-in had run out.
async function using(env, net, who, server, state, fn) {
  for (let again = false; ; again = true) {
    const headers = await letIn(env, net, who, server, again);
    let c = null;
    try { c = await connect(net, { url: server.url, headers, state }); return await fn(c); }
    catch (e) {
      if (server.auth === 'oauth' && !again && e.status === 401) continue;
      if (e.status === 401 && server.auth === 'key') throw fail(server.name + ' didn’t accept the key.', 401, { ...e.extra, auth: true });
      throw e;
    } finally { if (c) c.close(); }
  }
}
// Reads its tools and keeps them, or why that didn't work.
async function learn(env, net, who, server) {
  let v;
  try { v = await using(env, net, who, server, null, async (c) => ({ ok: true, ...(await offers(c)), kind: c.state().kind })); }
  catch (e) {
    const had = await env.TELEMETRY.get(toolsKey(who, server.id), 'json');
    v = { ...(had && had.tools ? had : { tools: [] }), ok: false, error: e.extra ? e.message : 'Something went wrong with this server.', signIn: !!(e.extra && e.extra.auth), challenge: clean(e.extra && e.extra.challenge, 1000) };
  }
  v.at = Date.now();
  await env.TELEMETRY.put(toolsKey(who, server.id), JSON.stringify(v));
  return v;
}
const shown = (s, t) => ({ id: s.id, name: s.name, slug: s.slug, url: s.url, auth: s.auth, header: s.header || '', on: s.on !== false, ask: s.ask || 'changes', off: s.off || [], ok: s.ok || [],
  ready: !!(t && t.ok), error: (t && t.error) || '', signIn: !!(t && t.signIn), title: (t && t.title) || '', instructions: (t && t.instructions) || '', files: !!(t && t.files), tools: (t && t.tools) || [], at: (t && t.at) || 0 });

const seen = new Map();   // name → how many calls this minute, on this instance
function tooMany(who) {
  const now = Math.floor(Date.now() / 60e3), v = seen.get(who);
  if (seen.size > 500) seen.clear();
  if (!v || v.at !== now) { seen.set(who, { at: now, n: 1 }); return false; }
  return ++v.n > PER_MINUTE;
}

// ---- Routes for signed-in people ---------------------------------------------------------
// `who` is the verified account (worker.js checks the session, the role and
// blocks). safeUrl: the Worker's own check for public addresses.
export async function mcpApi(req, env, url, { who, json, safeUrl }) {
  const kv = env.TELEMETRY, path = url.pathname, net = network(env, url.origin, safeUrl);
  const oops = (e) => json({ ok: false, error: e.extra ? e.message : 'Something went wrong. Try again.', ...(e.extra && e.extra.auth ? { signIn: true } : {}), ...(e.extra && e.extra.needsApp ? { needsApp: true, redirect: callbackUrl(url.origin) } : {}) }, e.extra ? (e.status === 401 ? 200 : e.status) : 500);
  try {
    if (!env.ADMIN_TOKEN) return json({ ok: false, setup: true, error: 'Connections need ADMIN_TOKEN on the Worker (it protects the keys).' }, 503);
    if (tooMany(lower(who))) return json({ ok: false, error: 'That’s a lot of requests. Wait a minute.' }, 429);
    if (path === '/mcp/servers' && req.method === 'GET') {
      const list = await readList(kv, who);
      return json({ ok: true, servers: await Promise.all(list.map(async (s) => shown(s, await kv.get(toolsKey(who, s.id), 'json')))), redirect: callbackUrl(url.origin) });
    }
    if (req.method !== 'POST') return json({ ok: false, error: 'Not found' }, 404);
    const b = await req.json().catch(() => null);
    if (!b || typeof b !== 'object') return json({ ok: false, error: 'bad request' }, 400);
    const list = await readList(kv, who);

    if (path === '/mcp/save') {
      const had = b.id ? list.find((s) => s.id === b.id) : null;
      if (b.id && !had) throw fail('That connection is gone.', 404);
      if (!had && list.length >= MOST) throw fail('That’s the most connections there can be (' + MOST + '). Remove one first.', 400);
      const to = net.allowed(String(b.url || '').trim().slice(0, 2000));
      if (!to) throw fail('Enter the server’s public address, starting with https://.', 400);
      to.hash = '';
      const auth = ['key', 'oauth'].includes(b.auth) ? b.auth : 'none';
      const header = auth === 'key' ? clean(b.header, 60) : '';
      if (header && (!/^[A-Za-z0-9-]+$/.test(header) || /^(?:host|cookie|content-|accept|mcp-|connection|transfer-encoding|origin|user-agent|cf-|x-forwarded)/i.test(header))) throw fail('That header can’t be used for a key.', 400);
      const s = had || { id: randomId(6).replace(/[^A-Za-z0-9]/g, 'x'), on: true, ask: 'changes', off: [], ok: [], at: Date.now() };
      const moved = !!had && (had.url !== to.href || had.auth !== auth);
      s.name = clean(b.name, 40) || to.hostname.replace(/^(?:www|mcp|api)\./, '').slice(0, 40);
      if (!had) { let slug = s.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) || 'server', n = 1; const base = slug; while (list.some((x) => x.slug === slug)) slug = base + '_' + (++n); s.slug = slug; list.push(s); }
      s.url = to.href; s.auth = auth; s.header = /^authorization$/i.test(header) ? '' : header;
      // A key is only for the address it was entered for.
      if (moved) { await kv.delete(secretKey(who, s.id)); await kv.delete(toolsKey(who, s.id)); s.ok = []; }
      const key = String(b.key || '').trim().replace(/^Bearer\s+/i, '');
      if (auth === 'key' && key) { if (!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(key) || key.length > 6000) throw fail('That key has characters a key can’t have.', 400); await writeSecret(env, who, s.id, { key }); }
      else if (auth === 'key' && (!had || moved)) throw fail('Enter the key.', 400);
      if (auth === 'oauth' && b.clientId) await writeSecret(env, who, s.id, { app: { clientId: clean(b.clientId, 500), clientSecret: clean(b.clientSecret, 500) } });
      await writeList(kv, who, list);
      return json({ ok: true, server: shown(s, await learn(env, net, who, s)) });
    }
    const s = list.find((x) => x.id === b.id);
    if (!s) throw fail('That connection is gone.', 404);
    if (path === '/mcp/remove') {
      await writeList(kv, who, list.filter((x) => x !== s));
      await kv.delete(secretKey(who, s.id)); await kv.delete(toolsKey(who, s.id));
      return json({ ok: true });
    }
    if (path === '/mcp/refresh') return json({ ok: true, server: shown(s, await learn(env, net, who, s)) });
    if (path === '/mcp/set') {
      const names = (v) => [...new Set(v.map((x) => String(x).slice(0, 128)))].slice(0, 200);
      if (typeof b.on === 'boolean') s.on = b.on;
      if (['changes', 'all', 'never'].includes(b.ask)) s.ask = b.ask;
      if (Array.isArray(b.off)) s.off = names(b.off);
      if (Array.isArray(b.ok)) s.ok = names(b.ok);
      await writeList(kv, who, list);
      return json({ ok: true, server: shown(s, await kv.get(toolsKey(who, s.id), 'json')) });
    }
    if (path === '/mcp/call' || path === '/mcp/resources') {
      if (s.on === false) throw fail(s.name + ' is turned off.', 400);
      // Where the last call left off. Sealed: it can hold the server's session.
      const was = b.state ? await unseal(env, String(b.state).slice(0, 8000)) : null;
      const state = was && was.id === s.id && was.who === lower(who) ? was.at : null;
      const give = async (c, more) => json({ ok: true, ...more, state: await seal(env, { id: s.id, who: lower(who), at: c.state() }) });
      if (path === '/mcp/resources') return await using(env, net, who, s, state, async (c) => {
        if (!b.uri) return give(c, { resources: (await c.list('resources/list', 'resources')).slice(0, 100).map((x) => ({ uri: clean(x && x.uri, 1000), name: clean(x && (x.title || x.name), 120), about: clean(x && x.description, 300) })).filter((x) => x.uri) });
        const r = await c.call('resources/read', { uri: String(b.uri).slice(0, 2000) });
        return give(c, flatten({ content: (Array.isArray(r.contents) ? r.contents : []).map((x) => (x && typeof x.blob === 'string' && /^image\//.test(x.mimeType || '') ? { type: 'image', mimeType: x.mimeType, data: x.blob } : { type: 'resource', resource: x })) }));
      });
      const known = ((await kv.get(toolsKey(who, s.id), 'json')) || {}).tools || [], tool = known.find((x) => x.name === b.tool);
      if (!tool || (s.off || []).includes(tool.name)) throw fail(s.name + ' has no such tool, or it’s turned off.', 400);
      const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
      if (JSON.stringify(args).length > 300000) throw fail('That’s too much to send to a tool.', 400);
      return await using(env, net, who, s, state, async (c) => {
        const r = await c.call('tools/call', { name: tool.name, arguments: args }, { schema: tool.schema, args });
        return give(c, { ...flatten(r), failed: r.isError === true });
      });
    }
    if (path === '/mcp/link') {
      const t = (await kv.get(toolsKey(who, s.id), 'json')) || {}, had = await readSecret(env, who, s.id);
      const found = await findSignIn(net, s.url, t.challenge);
      const app = had && had.app, me = await whoWeAre(net, url.origin, found, app);
      const n = randomId(18), verifier = randomId(48);
      const challenge = toB64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const to = new URL(found.auth.authorization_endpoint);
      for (const [k, v] of Object.entries({ response_type: 'code', client_id: me.clientId, redirect_uri: callbackUrl(url.origin), scope: found.scope, state: n, code_challenge: challenge, code_challenge_method: 'S256', resource: found.resource })) if (v) to.searchParams.set(k, v);
      if (found.scope.split(' ').includes('offline_access')) to.searchParams.set('prompt', 'consent');
      await kv.put('mcpo:' + n, await seal(env, { id: s.id, who: lower(who), to: to.href, verifier, issuer: found.issuer, says: found.auth.authorization_response_iss_parameter_supported === true, secret: { ...(app ? { app } : {}), ...me, issuer: found.issuer, tokenUrl: found.auth.token_endpoint, resource: found.resource } }), { expirationTtl: 900 });
      const link = await signLink(env, { u: who, n, x: Date.now() + LINK_MS, s: s.name, h: to.host });
      return json({ ok: true, url: url.origin + '/mcp/oauth/start?t=' + encodeURIComponent(link) });
    }
    return json({ ok: false, error: 'Not found' }, 404);
  } catch (e) { return oops(e); }
}

// ---- Pages a browser opens by itself ----------------------------------------------------------
const cookie = (value, age) => `${COOKIE}=${value}; Path=/mcp; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
export async function mcpPages(req, env, url, { mayUse, safeUrl }) {
  const path = url.pathname;
  if (path === '/mcp/oauth/client.json' && req.method === 'GET') return new Response(JSON.stringify({ client_id: clientUrl(url.origin), client_name: 'Saints Service', client_uri: url.origin, redirect_uris: [callbackUrl(url.origin)], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', application_type: 'web' }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  if (path !== '/mcp/oauth/start' && path !== '/mcp/oauth/callback') return null;
  // (form-action has to name where the form's redirect goes, too.)
  const page = (title, inner, o = {}) => connectPage(title, inner, { ...o, csp: `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'${o.to ? ' ' + o.to : ''}` });
  if (!env.TELEMETRY || !env.ADMIN_TOKEN) return page('Connections', '<h1>Not set up yet</h1><p>The Worker needs its ADMIN_TOKEN first.</p>', { status: 503 });

  // Names the account and the server first, and ties the rest of the trip to
  // this browser: nobody can send you a link that lands on their account.
  if (path === '/mcp/oauth/start') {
    const token = url.searchParams.get('t'), link = await readLink(env, token);
    const raw = link && await env.TELEMETRY.get('mcpo:' + link.n), p = raw && await unseal(env, raw);
    if (!p || p.who !== lower(link.u)) return page('Connections', '<h1>This link has ended</h1><p>Go back to Ask AI and press Sign in again.</p>', { status: 400 });
    if (req.method === 'POST') {
      const form = await req.formData().catch(() => null), sent = String((form && form.get('page')) || '');
      if (sent && sent === readCookie(req, PAGE_COOKIE)) return new Response(null, { status: 303, headers: { Location: p.to, 'Set-Cookie': cookie(token, LINK_MS / 1000), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
    }
    const nonce = randomId(18);
    return page('Connect ' + link.s, `<h1>Connect ${esc(link.s)}</h1><p>You’ll sign in at <b>${esc(link.h)}</b>. Ask AI can then use it for the Saints Service account <b>${esc(link.u)}</b>.</p><p>Not your account, or not a service you know? Close this window.</p><form method="post"><input type="hidden" name="page" value="${nonce}"><button>Continue</button></form>`,
      { to: new URL(p.to).origin, status: req.method === 'POST' ? 403 : 200, headers: { 'Set-Cookie': `${PAGE_COOKIE}=${nonce}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${LINK_MS / 1000}` } });
  }
  const done = { headers: { 'Set-Cookie': cookie('', 0) } }, no = (why, status = 400) => page('Connections', `<h1>Not connected</h1><p>${esc(why)}</p>`, { ...done, status });
  const link = await readLink(env, readCookie(req, COOKIE)), q = url.searchParams;
  if (!link || q.get('state') !== link.n) return no('That didn’t match. Go back to Ask AI and press Sign in again, in this same browser.');
  const key = 'mcpo:' + link.n, raw = await env.TELEMETRY.get(key), p = raw && await unseal(env, raw);
  await env.TELEMETRY.delete(key);   // works once
  if (!p || p.who !== lower(link.u)) return no('This sign-in has ended. Go back to Ask AI and press Sign in again.');
  // An answer from another sign-in service than the one we sent them to.
  if (q.has('iss') ? q.get('iss') !== p.issuer : p.says) return no('The answer came from another service, so it wasn’t used.');
  if (q.get('error')) return no('Permission wasn’t given. You can close this window.', 200);
  try {
    if (!(await mayUse(link.u))) return no('This account can’t use connections.', 403);
    const server = (await readList(env.TELEMETRY, link.u)).find((x) => x.id === p.id);
    if (!server) return no('That connection was removed.');
    const net = network(env, url.origin, safeUrl);
    const d = await tokenCall(net, p.secret, { grant_type: 'authorization_code', code: q.get('code') || '', redirect_uri: callbackUrl(url.origin), code_verifier: p.verifier });
    await writeSecret(env, link.u, server.id, kept(p.secret, d));
    const t = await learn(env, net, link.u, server);
    if (!t.ok) return no('You’re signed in, but the server didn’t answer as it should: ' + t.error, 502);
    return page(server.name + ' is connected', `<h1>${esc(server.name)} is connected</h1><p>Ask AI can use its ${t.tools.length} tool${t.tools.length === 1 ? '' : 's'} now, here and in the downloaded file.</p><p><a href="/console/#tab=ask">Back to Saints Service</a></p><p>You can also just close this window.</p>`, done);
  } catch (e) { return no(e.extra ? e.message : 'Something went wrong. Try again.', e.status || 500); }
}
export { cleanTool };
