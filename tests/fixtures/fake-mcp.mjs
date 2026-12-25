// A small MCP server for tests, of each kind there is: 'new' (2026-07-28,
// every request alone), 'old' (a handshake and a session) and 'sse' (answers on
// a second connection). handler: (Request) → Response. `log` holds what it got.
//   auth: 'key'   wants "Bearer good-key"
//   auth: 'oauth' has its own sign-in at the same address (code, PKCE, refresh)
const TOOLS = [
  { name: 'add', title: 'Add numbers', description: 'Adds two numbers.', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }, annotations: { readOnlyHint: true } },
  { name: 'notes.create', description: 'Creates a note with a title.', inputSchema: { type: 'object', properties: { title: { type: 'string', 'x-mcp-header': 'Title' } }, required: ['title'] } },
  { name: 'picture', description: 'Draws a small red square.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'breaks', description: 'Always fails.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'wrong_header', description: 'Marked wrongly; must be left out.', inputSchema: { type: 'object', properties: { list: { type: 'array', items: { type: 'string', 'x-mcp-header': 'X' } } } } }
];
const RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
export function fakeMcp({ kind = 'new', auth = '', origin = 'https://tools.example', stream = false, name = 'Test tools', extra = [] } = {}) {
  const log = [], notes = [], sessions = new Set(), codes = new Map(), good = new Set(['good-key']);
  const st = { log, notes, sessions, good, tools: [...TOOLS, ...extra], signIn: 0 };
  let n = 0, sseSend = null;
  const J = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const answer = (m, headers) => {
    const p = m.params || {};
    if (m.method === 'tools/list') { const from = Number(p.cursor) || 0, some = st.tools.slice(from, from + 3); return { tools: some, ...(from + 3 < st.tools.length ? { nextCursor: String(from + 3) } : {}) }; }
    if (m.method === 'resources/list') return { resources: [{ uri: 'file:///readme.md', name: 'readme.md', description: 'About this server' }] };
    if (m.method === 'resources/read') return { contents: [{ uri: p.uri, mimeType: 'text/markdown', text: '# Read me' }] };
    if (m.method !== 'tools/call') return null;
    const a = p.arguments || {}, text = (t, more) => ({ content: [{ type: 'text', text: t }], ...more });
    if (p.name === 'add') return text(String(a.a + a.b));
    if (p.name === 'notes.create') { notes.push({ title: a.title, header: headers.get('Mcp-Param-Title') }); return text('Created note ' + a.title); }
    if (p.name === 'picture') return { content: [{ type: 'image', mimeType: 'image/png', data: RED }] };
    return text('Error: the disk is on fire', { isError: true });
  };
  const reply = (m, result) => (result ? { jsonrpc: '2.0', id: m.id, result } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  const wrap = (o, headers = {}) => (stream ? new Response(': hi\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}\r\n\r\ndata: ' + JSON.stringify(o) + '\r\n\r\n', { headers: { 'Content-Type': 'text/event-stream', ...headers } }) : J(o, 200, headers));
  st.handler = async (req) => {
    const u = new URL(req.url), form = u.pathname === '/token' ? new URLSearchParams(await req.text()) : null;
    const body = !form && req.method === 'POST' ? await req.json().catch(() => null) : null;
    log.push({ method: req.method, path: u.pathname, headers: req.headers, body: body || (form && Object.fromEntries(form)) });
    if (auth === 'oauth') {
      if (u.pathname === '/.well-known/oauth-protected-resource/mcp') return J({ resource: st.resource || origin + '/mcp', authorization_servers: [origin], scopes_supported: ['notes'] });
      if (u.pathname === '/.well-known/oauth-authorization-server') return J({ issuer: st.issuer || origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token', registration_endpoint: origin + '/register', code_challenge_methods_supported: ['S256'], scopes_supported: ['notes', 'offline_access'], authorization_response_iss_parameter_supported: true });
      if (u.pathname === '/register') return J({ client_id: 'app-1', token_endpoint_auth_method: 'none' }, 201);
      if (u.pathname === '/authorize') { const code = 'code' + ++n, q = u.searchParams; codes.set(code, q.get('code_challenge')); const to = new URL(q.get('redirect_uri')); to.search = new URLSearchParams({ code, state: q.get('state'), iss: origin }); return new Response(null, { status: 302, headers: { Location: to.href } }); }
      if (u.pathname === '/token') {
        const give = () => { const t = 'tok' + ++n; good.add(t); return J({ access_token: t, token_type: 'Bearer', refresh_token: 'ref' + n, expires_in: 3600 }); };
        if (form.get('grant_type') === 'refresh_token') { st.signIn++; return form.get('refresh_token').startsWith('ref') ? give() : J({ error: 'invalid_grant' }, 400); }
        const want = codes.get(form.get('code')); codes.delete(form.get('code'));
        const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(form.get('code_verifier') || ''))).toString('base64url');
        return want && want === hash && form.get('resource') === origin + '/mcp' ? give() : J({ error: 'invalid_grant' }, 400);
      }
    }
    if (u.pathname === '/moved') return new Response(null, { status: 307, headers: { Location: 'https://elsewhere.example/mcp' } });
    if (auth && !good.has((req.headers.get('Authorization') || '').replace('Bearer ', ''))) return J({ error: 'no' }, 401, { 'WWW-Authenticate': auth === 'oauth' ? `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="notes"` : 'Bearer' });
    if (kind === 'sse') {
      if (u.pathname === '/sse' && req.method === 'GET') {
        const enc = new TextEncoder();
        return new Response(new ReadableStream({ start(c) { c.enqueue(enc.encode('event: endpoint\ndata: /messages?s=1\n\n')); sseSend = (o) => c.enqueue(enc.encode('event: message\ndata: ' + JSON.stringify(o) + '\n\n')); } }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (u.pathname !== '/messages') return new Response('Cannot POST', { status: 404 });
      if (body.id !== undefined) sseSend(reply(body, body.method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name } } : answer(body, req.headers)));
      return new Response('Accepted', { status: 202 });
    }
    if (u.pathname !== '/mcp' || !body) return new Response('nope', { status: 404 });
    const info = { name, version: '1' }, can = { tools: {}, resources: {} }, instructions = 'Use add for sums.';
    if (kind === 'new') {
      const meta = (body.params || {})._meta || {}, v = req.headers.get('MCP-Protocol-Version');
      if (body.method === 'initialize' || !meta['io.modelcontextprotocol/protocolVersion']) return J({ jsonrpc: '2.0', id: body.id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28'] } } }, 400);
      if (v !== '2026-07-28' || req.headers.get('Mcp-Method') !== body.method || (body.method === 'tools/call' && req.headers.get('Mcp-Name') !== body.params.name)) return J({ jsonrpc: '2.0', id: body.id, error: { code: -32020, message: 'Header mismatch' } }, 400);
      if (body.method === 'server/discover') return wrap(reply(body, { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: can, instructions, _meta: { 'io.modelcontextprotocol/serverInfo': info } }));
      return wrap(reply(body, { resultType: 'complete', ...answer(body, req.headers) }));
    }
    if (body.method === 'initialize') { const s = 'sess-' + ++n; sessions.add(s); return wrap(reply(body, { protocolVersion: '2025-06-18', capabilities: can, serverInfo: info, instructions }), { 'Mcp-Session-Id': s }); }
    const s = req.headers.get('Mcp-Session-Id');
    if (!s) return J({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: Server not initialized' } }, 400);
    if (!sessions.has(s)) return J({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Session not found' } }, 404);
    if (body.id === undefined) return new Response(null, { status: 202 });
    return wrap(reply(body, answer(body, req.headers)));
  };
  return st;
}
