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
//   POST /stop   {ticket}       the same, when its agent isn't connected (else that one stops it)
//   POST /reset  {ticket}       the same, to throw the saved files away
//   POST /ping   {box, token, wisp}   the agent inside: "still in use", and the
//                               Wisp servers it runs until they're shut down
//   POST /save   {box, token}   the agent inside: save the disk (a snapshot)
//
// With a Wisp server running, the container isn't stopped for being idle, and is
// started again when it ended without being told to (Cloudflare restarts its
// machines now and then): alarm() below looks every minute.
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
export const LOOK_MS = 60 * 1000;        // with a Wisp server on it: is it still running?
// The agent's list of Wisp servers, as far as it's one: given back to it when it's started again.
export const cleanKeep = (x) => (Array.isArray(x) ? x : []).slice(0, 8).filter((k) => k && Number.isInteger(k.port) && k.port > 0 && k.port < 65536)
  .map((k) => ({ port: k.port, kind: k.kind === 'python' ? 'python' : 'node', cmd: String(k.cmd || '').slice(0, 2000), cwd: String(k.cwd || '').slice(0, 1000), plain: k.plain !== false }));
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

    if (path === '/start' || path === '/reset' || path === '/stop') {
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
      return env.BOX.get(env.BOX.idFromName(b.box)).fetch('https://box' + path, { method: 'POST', body: JSON.stringify({ token: b.token, ...(path === '/ping' && Array.isArray(b.wisp) ? { wisp: cleanKeep(b.wisp) } : {}) }) });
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
      const how = { box: b.box, key: b.key, name: b.name, server: b.server, origin: b.origin, instance: b.instance, idle: b.idle };
      await st.put('how', how);
      return json({ ok: true, ...(await this.start(how)) });
    }
    if (path === '/reset' || path === '/stop') {
      if (path === '/reset') await st.delete('snapshot');
      await this.letGo(); await st.delete('how');
      if (c.running) { try { await c.destroy(); } catch (e) { /* stopped already */ } }
      return json({ ok: true });
    }
    // From the agent inside: its token says it's the container this object started last.
    const token = await st.get('token');
    if (!token || b.token !== token) return json({ ok: false, error: 'That isn’t the container started last.' }, 403);
    if (path === '/ping') {
      if (c.running) await c.setInactivityTimeout(KEEP_MS).catch(() => {});
      if (Array.isArray(b.wisp)) {   // (an older agent says nothing of them)
        await st.delete('again');
        if (!b.wisp.length) await this.letGo();
        else {
          if (JSON.stringify(await st.get('keep')) !== JSON.stringify(b.wisp)) await st.put('keep', b.wisp);
          if (!(await st.getAlarm())) await st.setAlarm(Date.now() + LOOK_MS);
        }
      }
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

  // From its save, or from the image: a new container, with a new token.
  async start(how) {
    const c = this.ctx.container, st = this.ctx.storage, token = randHex(16);
    await st.put('token', token);
    if (c.running) { try { await c.destroy(); } catch (e) { /* stopped already */ } }
    const snap = await st.get('snapshot'), keep = await st.get('keep');
    const instance = INSTANCES.includes(how.instance) ? how.instance : 'standard-1';
    const env = { SAINTS_SERVER: how.server, SAINTS_KEY: how.key, SAINTS_NAME: how.name || 'cloud', SAINTS_CLOUD: how.origin, SAINTS_CLOUD_BOX: how.box,
      SAINTS_CLOUD_TOKEN: token, PIP_BREAK_SYSTEM_PACKAGES: '1', ...(Number(how.idle) > 0 ? { SAINTS_CLOUD_IDLE: String(Number(how.idle)) } : {}),
      ...(keep && keep.length ? { SAINTS_WISP: JSON.stringify(keep) } : {}) };
    let restored = false;
    if (snap && snap.id) {
      try { c.start({ containerSnapshot: { id: snap.id }, enableInternet: true, instance, env }); restored = true; }
      catch (e) { await st.delete('snapshot'); }   // gone (30 days unused): start from the image
    }
    if (!restored) c.start({ image: c.images.box, enableInternet: true, instance, env });
    await c.setInactivityTimeout(KEEP_MS);
    return { restored, savedAt: restored ? snap.at : 0, newerImage: restored && !!snap.image && snap.image !== c.images.box, instance };
  }

  async letGo() {
    const st = this.ctx.storage;
    await st.delete('keep'); await st.delete('again'); await st.deleteAlarm();
  }

  // Every minute while a Wisp server is to be kept running.
  async alarm() {
    const c = this.ctx.container, st = this.ctx.storage, keep = await st.get('keep'), how = await st.get('how');
    if (!c || !how || !keep || !keep.length) return;
    let wait = LOOK_MS;
    if (!c.running) {
      // One that keeps ending before it says it's there is tried less and less often (at most every half hour).
      const n = ((await st.get('again')) || 0) + 1;
      await st.put('again', n);
      wait = Math.min(LOOK_MS * 2 ** (n - 1), 30 * 60 * 1000);
      try { await this.start(how); console.log('started again: it had stopped with a Wisp server on it (try ' + n + ')'); }
      catch (e) { console.log('couldn’t start it again: ' + String((e && e.message) || e)); }
    }
    await st.setAlarm(Date.now() + wait);
  }
}
