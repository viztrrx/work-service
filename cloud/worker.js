// Saints Service: the cloud computer.
//
// A second Worker, apart from the site's ("donnajbe"), so that the site keeps
// deploying even on an account without containers. It starts one Linux
// container per person (bash, git, node/npm, python/pip, claude …; see the
// Dockerfile) when they type "cloud" in the console's shell. Inside the
// container runs the same agent a computer at home runs: it connects out to the
// site's Worker, and the console's terminal reaches it there. This Worker only
// starts, keeps, saves and resets containers:
//
//   POST /start  {ticket}       the console, with a one-minute ticket from the site
//   POST /reset  {ticket}       the same, to throw the saved files away
//   POST /ping   {box, token}   the agent inside: "still in use"
//   POST /save   {box, token}   the agent inside: save the disk (a snapshot)
//
// Who may start whose container is decided by the site's Worker: this one
// takes the ticket back there (/term/cloud/redeem), which answers with whose
// it is and the key for the agent. No secret is shared between the two.
//
// Needs the Workers Paid plan, and Docker where it's deployed from (wrangler
// builds the Dockerfile). See README.md, "A cloud computer".

const BOX_RE = /^[a-f0-9]{16}$/;
const TOKEN_RE = /^[a-f0-9]{32}$/;
const INSTANCES = ['lite', 'basic', 'standard-1', 'standard-2', 'standard-3', 'standard-4'];
export const KEEP_MS = 10 * 60 * 1000;   // a container nobody pings stops after this
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const server = (env) => String((env && env.SERVER) || '').trim().replace(/\/+$/, '');

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (path === '/' && req.method === 'GET') return json({ ok: true, what: 'saints-cloud', server: server(env), containers: !!(env && env.BOX) });
    if (req.method !== 'POST') return json({ ok: false, error: 'POST' }, 405);
    if (!env.BOX) return json({ ok: false, error: 'This Worker has no BOX binding (see cloud/wrangler.jsonc).' }, 503);
    let b = {}; try { b = await req.json(); } catch (e) { /* empty */ }

    if (path === '/start' || path === '/reset') {
      if (!server(env)) return json({ ok: false, error: 'SERVER is not set in cloud/wrangler.jsonc: the site’s Worker address.' }, 503);
      if (typeof b.ticket !== 'string' || b.ticket.length > 600) return json({ ok: false, error: 'No ticket.' }, 400);
      let r, d;
      try {
        r = await fetch(server(env) + '/term/cloud/redeem', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'saints-cloud/1' },
          body: JSON.stringify({ ticket: b.ticket, purpose: path.slice(1) }), signal: AbortSignal.timeout(15000) });
        d = await r.json();
      } catch (e) { return json({ ok: false, error: 'The site’s Worker (' + server(env) + ') didn’t answer.' }, 502); }
      if (!r.ok || !d || !d.ok || !BOX_RE.test(d.box || '')) return json({ ok: false, error: (d && d.error) || 'The site’s Worker said no (' + r.status + ').' }, r.status >= 400 && r.status < 500 ? r.status : 502);
      const box = env.BOX.get(env.BOX.idFromName(d.box));
      return box.fetch('https://box' + path, { method: 'POST', body: JSON.stringify({
        box: d.box, key: d.key, name: d.name, server: server(env), origin: url.origin, instance: env.INSTANCE, idle: env.IDLE_MINUTES }) });
    }
    if (path === '/ping' || path === '/save') {
      if (!BOX_RE.test(String(b.box || '')) || !TOKEN_RE.test(String(b.token || ''))) return json({ ok: false, error: 'bad request' }, 400);
      return env.BOX.get(env.BOX.idFromName(b.box)).fetch('https://box' + path, { method: 'POST', body: JSON.stringify({ token: b.token }) });
    }
    return json({ ok: false, error: 'not found' }, 404);
  }
};

// One per person: their container, its token, and the snapshot of its disk.
export class CloudBox {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    // The keep-alive time is forgotten when this object restarts (a deploy): set it again.
    const c = ctx.container;
    if (c && c.running) ctx.blockConcurrencyWhile(() => c.setInactivityTimeout(KEEP_MS).catch(() => {}));
  }

  async fetch(req) {
    const path = new URL(req.url).pathname, c = this.ctx.container, st = this.ctx.storage;
    let b = {}; try { b = await req.json(); } catch (e) { /* empty */ }
    if (!c) return json({ ok: false, noContainers: true, error: 'Containers aren’t available to this Worker: they need the Workers Paid plan, and the Worker deployed from cloud/ (where Docker runs).' }, 503);

    if (path === '/start') {
      const token = randHex(16);
      await st.put('token', token);
      if (c.running) { try { await c.destroy(); } catch (e) { /* stopped already */ } }
      const snap = await st.get('snapshot');
      const instance = INSTANCES.includes(b.instance) ? b.instance : 'standard-1';
      const env = { SAINTS_SERVER: b.server, SAINTS_KEY: b.key, SAINTS_NAME: b.name || 'cloud', SAINTS_CLOUD: b.origin, SAINTS_CLOUD_BOX: b.box,
        SAINTS_CLOUD_TOKEN: token, PIP_BREAK_SYSTEM_PACKAGES: '1', ...(Number(b.idle) > 0 ? { SAINTS_CLOUD_IDLE: String(Number(b.idle)) } : {}) };
      let restored = false;
      if (snap && snap.id) {
        try { c.start({ containerSnapshot: { id: snap.id }, enableInternet: true, instance, env }); restored = true; }
        catch (e) { await st.delete('snapshot'); }   // gone (30 days unused): start from the image
      }
      if (!restored) c.start({ image: c.images.box, enableInternet: true, instance, env });
      await c.setInactivityTimeout(KEEP_MS);
      return json({ ok: true, restored, savedAt: restored ? snap.at : 0, newerImage: restored && !!snap.image && snap.image !== c.images.box, instance });
    }
    if (path === '/reset') {
      await st.delete('snapshot');
      if (c.running) { try { await c.destroy(); } catch (e) { /* stopped already */ } }
      return json({ ok: true });
    }
    // From the agent inside: its token says it's the container this object started last.
    const token = await st.get('token');
    if (!token || b.token !== token) return json({ ok: false, error: 'That isn’t the container started last.' }, 403);
    if (path === '/ping') {
      if (c.running) await c.setInactivityTimeout(KEEP_MS).catch(() => {});
      return json({ ok: true, running: c.running });
    }
    if (path === '/save') {
      if (!c.running) return json({ ok: false, error: 'It isn’t running.' }, 409);
      let snap;
      try { snap = await c.snapshotContainer({ name: 'saints-' + randHex(4) }); }
      catch (e) { return json({ ok: false, error: 'The snapshot didn’t work: ' + String((e && e.message) || e).slice(0, 200) }, 502); }
      await st.put('snapshot', { id: snap.id, size: snap.size, at: Date.now(), image: c.images.box });
      return json({ ok: true, size: snap.size });
    }
    return json({ ok: false, error: 'not found' }, 404);
  }
}
