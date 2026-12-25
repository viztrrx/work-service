// Keeping a person's sign-in to a music service, and making links that can't
// be forged. Shared by web/spotify.js and web/apple.js.
//
// Every key comes from the service's own secret on the Worker, so nothing in
// KV is readable without it. A new secret makes saved sign-ins useless, which
// is right: the service would refuse them too.
//
// name: the service ('spotify', 'apple'); secretOf(env): its secret.

const utf8 = (s) => new TextEncoder().encode(s);
export const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const randomId = (n) => toB64(crypto.getRandomValues(new Uint8Array(n)));

export function vault(name, secretOf) {
  const rawKey = (env, use) => crypto.subtle.digest('SHA-256', utf8('saints-' + name + '|' + use + '|' + secretOf(env)));
  const macKey = async (env) => crypto.subtle.importKey('raw', await rawKey(env, 'link'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  return {
    async seal(env, value) {
      const key = await crypto.subtle.importKey('raw', await rawKey(env, 'store'), 'AES-GCM', false, ['encrypt']);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return toB64(iv) + '.' + toB64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(JSON.stringify(value))));
    },
    async unseal(env, text) {
      try {
        const [iv, data] = String(text).split('.');
        const key = await crypto.subtle.importKey('raw', await rawKey(env, 'store'), 'AES-GCM', false, ['decrypt']);
        return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, key, fromB64(data))));
      } catch (e) { return null; }
    },
    // payload: { u: account, n: random, x: when it ends, k: what it's for }.
    async signLink(env, payload) {
      const body = toB64(utf8(JSON.stringify(payload)));
      return body + '.' + toB64(await crypto.subtle.sign('HMAC', await macKey(env), utf8(body)));
    },
    // `kind` keeps the uses apart: a player ticket is no connect link.
    async readLink(env, text, kind = 'link') {
      try {
        const [body, mac] = String(text || '').split('.');
        if (!(await crypto.subtle.verify('HMAC', await macKey(env), fromB64(mac), utf8(body)))) return null;
        const p = JSON.parse(new TextDecoder().decode(fromB64(body)));
        return p && p.u && p.n && (p.k || 'link') === kind && p.x > Date.now() ? p : null;
      } catch (e) { return null; }
    }
  };
}

// The small pages a browser opens by itself on the way to connecting.
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function connectPage(title, inner, { status = 200, headers = {}, csp }) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:#0b0c0f;color:#e8eaed;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{min-height:100%;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center}
h1{margin:0;font-size:22px;font-weight:650;letter-spacing:-.02em}p{margin:0;color:#9aa3ad;max-width:46ch}b{color:#e8eaed}a{color:#2dd4bf}
button{margin-top:8px;padding:11px 20px;border-radius:12px;border:0;background:#2dd4bf;color:#06201d;font:inherit;font-weight:650;cursor:pointer}button:disabled{opacity:.5;cursor:default}button.plain{background:#23262d;color:#e8eaed}
button:focus-visible{outline:2px solid #e8eaed;outline-offset:2px}</style></head><body><main>${inner}</main></body></html>`, { status, headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': csp, ...headers
  } });
}
export const readCookie = (req, name) => { const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(req.headers.get('Cookie') || ''); return m ? m[1] : ''; };

// Is the player ticket's owner still allowed in, and is it still the same
// sign-in it was made for? Asked for every piece of a song, so the answer is
// kept for a minute. stamp(user): when that person connected, 0 if they aren't.
export function ticketChecker(box, stamp) {
  const memo = new Map();
  return async (env, text, mayUse) => {
    const hit = memo.get(text);
    if (hit && hit.until > Date.now()) return hit.link;
    const t = await box.readLink(env, text, 'player');
    if (!t) return null;
    let link = null;
    for (let i = 0; ; i++) {
      try { const at = await stamp(env, t.u); link = at && at === t.at && (await mayUse(t.u)) ? t : null; break; } catch (e) {
        // Our own storage had a hiccup: a song that was allowed a minute ago
        // goes on, for ten more minutes at most.
        if (hit && hit.link && Date.now() - hit.until < 600e3 && t.x > Date.now()) return hit.link;
        if (i > 1) throw e;
        await new Promise((r) => setTimeout(r, 200 * (i + 1)));
      }
    }
    if (memo.size > 200) memo.clear();
    memo.set(text, { link, until: Math.min(Date.now() + (link ? 60e3 : 5e3), t.x) });
    return link;
  };
}

// Cover art, only from hosts the service keeps pictures on (hostRe) and only
// pictures. testHost: one extra host for tests.
export async function coverArt(url, hostRe, testHost) {
  const no = (status) => new Response(null, { status, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } });
  let u;
  try { u = new URL(url.searchParams.get('u') || ''); } catch (e) { return no(400); }
  const real = u.protocol === 'https:' && !u.port && !u.username && hostRe.test(u.hostname);
  if (!real && !(testHost && u.host === testHost)) return no(400);
  let r;
  try { r = await fetch(u.href, { redirect: 'manual', cf: { cacheTtl: 86400, cacheEverything: true } }); } catch (e) { return no(502); }
  const type = r.headers.get('Content-Type') || '';
  if (!r.ok || !/^image\/(?:jpeg|png|webp|gif|avif)\b/i.test(type)) return no(502);
  return new Response(r.body, { headers: { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' } });
}
