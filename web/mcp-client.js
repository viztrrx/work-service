// Talking to an MCP server (Model Context Protocol) from the Worker.
//
// Three kinds of server are out there, and which one it is gets found out by
// asking (the way the protocol describes it):
//   new   2026-07-28 and later: every request stands alone
//   old   2025-03-26 to 2025-11-25: a handshake first, then often a session
//   sse   2024-11-05: answers arrive on a second, open connection
//
// Everything a server says is somebody else's text: sizes are capped here,
// and nothing in it is ever run.
//
// net.fetch(url, init) does the requests; web/mcp.js gives one that only
// reaches public https addresses.

const NEW = '2026-07-28';
const OLD = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const ME = { name: 'saints-service', title: 'Saints Service', version: '1.0.0' };
const META = 'io.modelcontextprotocol/';
const REPLY_MAX = 3 * 1024 * 1024, PAGES = 20, TOOLS = 200, SCHEMA_MAX = 20000;
export const fail = (message, status = 502, extra = {}) => Object.assign(new Error(message), { status, extra });
const cut = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, n);

// ---- Reading answers ----------------------------------------------------------
// The events of a text/event-stream body, one by one: { event, data }.
async function* events(res, most = REPLY_MAX) {
  if (!res.body) return;
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', got = 0, event = '', data = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.byteLength;
      if (got > most) throw fail('The server’s answer is too long.');
      buf += dec.decode(value, { stream: true });
      for (let m; (m = /\r\n|\n|\r(?!$)/.exec(buf));) {
        const line = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
        if (!line) { if (data.length) yield { event: event || 'message', data: data.join('\n') }; event = ''; data = []; continue; }
        const k = line.indexOf(':'), name = k < 0 ? line : line.slice(0, k), v = k < 0 ? '' : line.slice(k + 1).replace(/^ /, '');
        if (name === 'data') data.push(v); else if (name === 'event') event = v;
      }
    }
    if (data.length) yield { event: event || 'message', data: data.join('\n') };
  } finally { try { await reader.cancel(); } catch (e) { /* already over */ } }
}
async function bodyText(res) {
  if (!res.body) return '';
  const reader = res.body.getReader(), dec = new TextDecoder();
  let out = '', got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.byteLength;
    if (got > REPLY_MAX) { try { await reader.cancel(); } catch (e) { /* over */ } throw fail('The server’s answer is too long.'); }
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}
const json = (t) => { try { return JSON.parse(t); } catch (e) { return null; } };
const isReply = (m, id) => !!m && typeof m === 'object' && m.id === id && ('result' in m || 'error' in m);
// The answer to request `id` out of a response, JSON or a stream.
async function replyTo(res, id) {
  if (/text\/event-stream/i.test(res.headers.get('content-type') || '')) {
    for await (const e of events(res)) {
      const m = json(e.data), hit = Array.isArray(m) ? m.find((x) => isReply(x, id)) : isReply(m, id) ? m : null;
      if (hit) return { msg: hit };
    }
    return { msg: null };
  }
  const text = await bodyText(res), m = json(text);
  const hit = Array.isArray(m) ? m.find((x) => isReply(x, id)) : m && (isReply(m, id) || (m.error && m.id == null)) ? m : null;
  return { msg: hit, text };
}

// ---- What goes in headers -------------------------------------------------------
export function headerValue(v) {
  const s = String(v);
  if (/^[\x21-\x7e](?:[\x20-\x7e\t]*[\x21-\x7e])?$/.test(s) && !/^=\?base64\?.*\?=$/.test(s)) return s;
  return '=?base64?' + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + '?=';
}
// Parameters a tool wants repeated in headers (x-mcp-header): [{ name, path }],
// or null when the tool marks them wrongly (such a tool isn't used).
export function headerParams(schema) {
  const out = [], names = new Set();
  let bad = false;
  const walk = (s, path, reach) => {
    if (!s || typeof s !== 'object' || bad || path.length > 12) return;
    if (Array.isArray(s)) { s.forEach((x) => walk(x, path, false)); return; }
    if (path.length && typeof s['x-mcp-header'] !== 'undefined') {
      const n = s['x-mcp-header'];
      if (!reach || typeof n !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(n) || names.has(n.toLowerCase()) || !['string', 'integer', 'boolean'].includes(s.type)) { bad = true; return; }
      names.add(n.toLowerCase()); out.push({ name: n, path });
    }
    for (const [k, v] of Object.entries(s)) {
      if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) for (const [p, x] of Object.entries(v)) walk(x, [...path, p], reach);
      else if (v && typeof v === 'object' && !['enum', 'const', 'default', 'examples'].includes(k)) walk(v, [...path, '\u0000' + k], false);
    }
  };
  walk(schema, [], true);
  return bad ? null : out;
}
function paramHeaders(schema, args) {
  const h = {};
  for (const { name, path } of headerParams(schema) || []) {
    let v = args;
    for (const p of path) v = v && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, p) ? v[p] : undefined;
    if (['string', 'number', 'boolean'].includes(typeof v)) h['Mcp-Param-' + name] = headerValue(v);
  }
  return h;
}

// ---- A connection -----------------------------------------------------------------
// state: what an earlier connection handed out (kind, version, session), to go
// on without asking again. → { info, call(method, params, opts), state(), close() }
export async function connect(net, { url, headers = {}, state = null }) {
  let n = 0, kind = '', version = '', session = '', info = {}, sse = null;
  const base = () => ({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers });
  const trouble = (r, msg, text) => {
    if (r.status === 401) return fail('The server wants you to sign in.', 401, { auth: true, challenge: r.headers.get('WWW-Authenticate') || '' });
    if (r.status === 403) return fail('The server refused this' + (/insufficient_scope/.test(r.headers.get('WWW-Authenticate') || '') ? ': the sign-in doesn’t allow it. Sign in again.' : '.'), 403, { auth: /insufficient_scope/.test(r.headers.get('WWW-Authenticate') || ''), challenge: r.headers.get('WWW-Authenticate') || '' });
    if (r.status === 429) return fail('The server says it’s too many requests. Try again in a minute.', 429);
    const said = msg && msg.error ? cut(msg.error.message, 300) : /<\w/.test(text || '') ? '' : cut(text, 200).trim();
    return fail('The server answered ' + r.status + (said ? ': ' + said : '.'), 502, { http: r.status });
  };
  const rpcError = (e) => fail(cut(e.message, 500) || 'The server reported an error.', 502, { code: e.code, data: e.data });
  // One request of the new kind: nothing before it, nothing kept after it.
  const askNew = async (method, params, more) => {
    const id = ++n;
    const body = { jsonrpc: '2.0', id, method, params: { ...params, _meta: { [META + 'protocolVersion']: version || NEW, [META + 'clientInfo']: ME, [META + 'clientCapabilities']: {} } } };
    const named = method === 'tools/call' || method === 'prompts/get' ? params.name : method === 'resources/read' ? params.uri : '';
    const r = await net.fetch(url, { method: 'POST', headers: { ...base(), 'MCP-Protocol-Version': version || NEW, 'Mcp-Method': method, ...(named ? { 'Mcp-Name': headerValue(named) } : {}), ...(more || {}) }, body: JSON.stringify(body) });
    const { msg, text } = await replyTo(r, id);
    return { r, msg, text };
  };
  const askOld = async (method, params, notify) => {
    const id = notify ? undefined : ++n;
    const r = await net.fetch(url, { method: 'POST', headers: { ...base(), ...(session ? { 'Mcp-Session-Id': session } : {}), ...(method !== 'initialize' && version ? { 'MCP-Protocol-Version': version } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, ...(params ? { params } : {}) }) });
    if (notify) { try { if (r.body) await r.body.cancel(); } catch (e) { /* nothing in it */ } return { r }; }
    return { r, ...(await replyTo(r, id)) };
  };
  const hello = { protocolVersion: OLD[0], capabilities: {}, clientInfo: ME };
  const agreed = (result) => {
    version = String(result.protocolVersion || '');
    if (!OLD.includes(version)) throw fail('The server speaks a version of MCP this app doesn’t know (' + cut(version, 20) + ').');
    info = { name: (result.serverInfo || {}).name, title: (result.serverInfo || {}).title, instructions: result.instructions, can: result.capabilities || {} };
  };
  // → null, or what went wrong, when it isn't a server of this kind.
  const shakeHands = async () => {
    session = ''; version = '';
    const { r, msg, text } = await askOld('initialize', hello);
    if (r.status === 401 || r.status === 403 || r.status === 429) throw trouble(r, msg, text);
    if (!r.ok || !msg || msg.error) return { r, msg, text };
    session = r.headers.get('Mcp-Session-Id') || '';
    if (session && !/^[\x21-\x7e]{1,2000}$/.test(session)) session = '';
    agreed(msg.result || {});
    kind = 'old';
    await askOld('notifications/initialized', null, true);
    return null;
  };
  // The kind with a second connection: it stays open while we ask.
  const openSse = async () => {
    const r = await net.fetch(url, { method: 'GET', headers: { ...headers, Accept: 'text/event-stream' } });
    if (!r.ok || !/text\/event-stream/i.test(r.headers.get('content-type') || '')) { try { await r.body.cancel(); } catch (e) { /* empty */ } return false; }
    const it = events(r, REPLY_MAX * 4), waiting = new Map();
    const first = await it.next();
    let to = null; try { to = first.value && first.value.event === 'endpoint' ? new URL(first.value.data, url) : null; } catch (e) { /* no address */ }
    if (!to || to.origin !== new URL(url).origin) { await it.return(); return false; }
    let over = null;
    const pump = (async () => { try { for await (const e of it) { const m = json(e.data), w = m && waiting.get(m.id); if (w && isReply(m, m.id)) { waiting.delete(m.id); w.yes(m); } } } catch (e) { over = e; } over = over || fail('The server closed the connection.'); waiting.forEach((w) => w.no(over)); })();
    pump.catch(() => {});
    sse = {
      async send(method, params, notify) {
        if (over) throw over;
        const id = notify ? undefined : ++n;
        const reply = notify ? null : new Promise((yes, no) => { waiting.set(id, { yes, no }); });
        if (reply) reply.catch(() => {});
        const p = await net.fetch(to.href, { method: 'POST', headers: base(), body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, ...(params ? { params } : {}) }) });
        try { if (p.body) await p.body.cancel(); } catch (e) { /* nothing in it */ }
        if (!p.ok) throw trouble(p);
        return reply;
      },
      close: () => it.return().catch(() => {})
    };
    kind = 'sse';
    const m = await sse.send('initialize', hello);
    if (m.error) throw rpcError(m.error);
    agreed(m.result || {});
    await sse.send('notifications/initialized', null, true);
    return true;
  };

  if (state && state.kind === 'new') { kind = 'new'; version = state.version; }
  else if (state && state.kind === 'old' && OLD.includes(state.version)) { kind = 'old'; version = state.version; session = state.session || ''; }
  else if (state && state.kind === 'sse') { if (!(await openSse())) throw fail('The server didn’t answer.'); }
  else {
    const { r, msg, text } = await askNew('server/discover', {});
    if (r.status === 401 || r.status === 429) throw trouble(r, msg, text);
    const d = msg && msg.result, speaks = (d && d.supportedVersions) || (msg && msg.error && msg.error.code === -32022 && msg.error.data && msg.error.data.supported) || [];
    if (d && Array.isArray(speaks) && speaks.includes(NEW)) {
      kind = 'new'; version = NEW;
      const who = ((d._meta || {})[META + 'serverInfo']) || {};
      info = { name: who.name, title: who.title, instructions: d.instructions, can: d.capabilities || {} };
    } else {
      const no = await shakeHands();
      if (no && !(await openSse())) throw no.msg && no.msg.error ? rpcError(no.msg.error) : no.r.ok ? fail('That address isn’t an MCP server.', 502) : trouble(no.r, no.msg, no.text);
    }
  }

  const c = {
    info,
    // → the result. again: false for calls that must not happen twice.
    async call(method, params = {}, { schema, args } = {}) {
      let msg;
      if (kind === 'sse') msg = await sse.send(method, params);
      else {
        const go = () => (kind === 'new' ? askNew(method, params, schema ? paramHeaders(schema, args) : null) : askOld(method, params));
        let a = await go();
        // The session has ended (it did not do anything): start another.
        if (kind === 'old' && session && (a.r.status === 404 || (a.r.status === 400 && /session/i.test(a.text || (a.msg && a.msg.error && a.msg.error.message) || '')))) { const no = await shakeHands(); if (no) throw trouble(no.r, no.msg, no.text); a = await go(); }
        if (!a.msg || (!a.r.ok && !a.msg.error)) throw a.r.ok ? fail('The server stopped before it answered.') : trouble(a.r, a.msg, a.text);
        if (a.r.status === 401 || a.r.status === 403 || a.r.status === 429) throw trouble(a.r, a.msg, a.text);
        msg = a.msg;
      }
      if (msg.error) throw rpcError(msg.error);
      const out = msg.result && typeof msg.result === 'object' ? msg.result : {};
      if (out.resultType === 'input_required') throw fail('The server asks for something this app can’t give it.');
      return out;
    },
    async list(method, key) {
      const all = []; let cursor;
      for (let i = 0; i < PAGES; i++) {
        const r = await c.call(method, cursor ? { cursor } : {});
        all.push(...(Array.isArray(r[key]) ? r[key] : []));
        if (!r.nextCursor || r.nextCursor === cursor || all.length > TOOLS * 2) break;
        cursor = r.nextCursor;
      }
      return all;
    },
    state: () => ({ kind, version, ...(session ? { session } : {}) }),
    close: () => (sse ? sse.close() : null)
  };
  return c;
}

// ---- What it offers, made small and safe ---------------------------------------------
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function cleanTool(t) {
  if (!isObj(t) || typeof t.name !== 'string' || !t.name || t.name.length > 128 || /[\u0000-\u001f\u007f]/.test(t.name)) return null;
  let schema = isObj(t.inputSchema) ? t.inputSchema : {};
  if (headerParams(schema) === null) return null;
  if (JSON.stringify(schema).length > SCHEMA_MAX) schema = { type: 'object', properties: {}, description: 'This tool’s parameters are too long to list. Ask the user, or try and read the error.' };
  const a = isObj(t.annotations) ? t.annotations : {};
  // "Only reads" is the server's own word for it.
  return { name: t.name, title: cut(t.title || a.title, 80), about: cut(t.description, 1500).trim(), schema, reads: a.readOnlyHint === true && a.destructiveHint !== true };
}
export async function offers(c) {
  const seen = new Set(), tools = [];
  if (!isObj(c.info.can) || c.info.can.tools || !Object.keys(c.info.can).length) {
    for (const t of (await c.list('tools/list', 'tools')).map(cleanTool)) { if (t && !seen.has(t.name) && tools.length < TOOLS) { seen.add(t.name); tools.push(t); } }
  }
  return { title: cut(c.info.title || c.info.name, 80), instructions: cut(c.info.instructions, 2000).trim(), files: !!(isObj(c.info.can) && c.info.can.resources), tools };
}
// A result as text and pictures.
const PICTURE = /^image\/(?:png|jpe?g|gif|webp)$/i;
export function flatten(result) {
  const text = [], images = [];
  for (const x of Array.isArray(result.content) ? result.content.slice(0, 200) : []) {
    if (!isObj(x)) continue;
    if (x.type === 'text') text.push(String(x.text || ''));
    else if (x.type === 'image' && PICTURE.test(x.mimeType || '') && typeof x.data === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(x.data) && images.length < 6 && x.data.length < 2.6e6) images.push('data:' + x.mimeType.toLowerCase() + ';base64,' + x.data.replace(/\s/g, ''));
    else if (x.type === 'resource_link') text.push('[' + cut(x.title || x.name || 'resource', 120) + '] ' + cut(x.uri, 500));
    else if (x.type === 'resource' && isObj(x.resource)) text.push(typeof x.resource.text === 'string' ? cut(x.resource.uri, 500) + ':\n' + x.resource.text : '(a file that isn’t text: ' + cut(x.resource.uri, 500) + ')');
    else text.push('(' + cut(x.type, 20) + ' that can’t be shown here)');
  }
  if (!text.join('').trim() && result.structuredContent !== undefined) text.push(JSON.stringify(result.structuredContent, null, 1));
  const all = text.join('\n');
  return { text: all.length > 100000 ? all.slice(0, 100000) + '\n(cut here: the result is longer)' : all, images };
}
