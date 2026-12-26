// Lyrics that follow the song, for the Spotify tab (GET /spotify/lyrics).
//
// Spotify doesn't give lyrics to other apps, so they come from LRCLIB
// (lrclib.net), a free library kept up by its users. It needs no key. It is
// asked by this Worker, with the song's title, artist, album and length and
// nothing else: not who is listening, and nothing from their account. Nothing
// is stored here.

const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
const err = (message, status) => Object.assign(new Error(message), { status });

const API = 'https://lrclib.net/api';
const TRIES = 2, ASK_MS = 9000;
const NEAR_MS = 3000;    // timed lyrics made for a song this much longer or shorter still fit
const FAR_MS = 20000;    // the words alone, without times, do for other recordings too

// "[01:02.50] words" lines → [[ms, words], …] in order. One line may carry
// several times (a chorus). Times inside a line (<01:02.50>) are left out.
export function parseLrc(text) {
  const out = [];
  let shift = 0;
  for (const raw of String(text || '').slice(0, 200e3).split(/\r?\n/)) {
    const off = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (off) { shift = Number(off[1]); continue; }
    const times = [];
    let rest = raw.trim(), m;
    while ((m = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*/.exec(rest))) {
      times.push(Number(m[1]) * 60000 + Number(m[2]) * 1000 + (m[3] ? Math.round(Number('0.' + m[3]) * 1000) : 0));
      rest = rest.slice(m[0].length);
    }
    if (!times.length) continue;
    const words = clean(rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, ' ').replace(/\s+/g, ' '), 300);
    for (const t of times) out.push([t, words]);
  }
  return out.map(([t, w]) => [Math.max(0, t - shift), w]).sort((a, b) => a[0] - b[0]).slice(0, 1200);
}

// Titles as people write them: without "(feat. …)", "- Remastered 2011" and so on.
const bare = (t) => String(t || '')
  .replace(/\s*[([](?:feat|ft|featuring|with|prod)\b[^)\]]*[)\]]/gi, '')
  .replace(/\s+-\s+[^-]*\b(?:remaster(?:ed)?|version|edit|mix|mono|stereo|live|single|bonus|deluxe|anniversary|from|feat|ft)\b.*$/i, '')
  .replace(/\s*[([][^)\]]*\b(?:remaster(?:ed)?|version|edit|mono|stereo|bonus|deluxe|anniversary)\b[^)\]]*[)\]]/gi, '')
  .trim();
const flat = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const sameTitle = (a, b) => { const x = flat(bare(a)) || flat(a), y = flat(bare(b)) || flat(b); return !!x && x === y; };
const sameArtist = (a, b) => { const x = flat(a), y = flat(b); return !!x && !!y && ((' ' + x + ' ').includes(' ' + y + ' ') || (' ' + y + ' ').includes(' ' + x + ' ')); };

async function ask(env, path, query) {
  const u = new URL(String((env && env.LYRICS_API) || API).replace(/\/+$/, '') + path);
  for (const [k, v] of Object.entries(query)) if (v) u.searchParams.set(k, v);
  for (let i = 1; ; i++) {
    let r = null;
    try {
      r = await fetch(u.href, { headers: { Accept: 'application/json', 'User-Agent': 'lyrics-panel/1.0' }, signal: AbortSignal.timeout(ASK_MS), ...(i === 1 ? { cf: { cacheTtl: 3600, cacheEverything: true } } : {}) });
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
    } catch (e) { /* once more */ }
    if (i >= TRIES || (r && r.status < 500 && r.ok === false)) throw err('The lyrics library isn’t answering right now.', 502);
  }
}

// → { found, instrumental, lines: [[ms, words], …] or null, text }
export async function findLyrics(env, { title, artist, album, ms }) {
  title = clean(title, 200); artist = clean(artist, 200); album = clean(album, 200); ms = Math.max(0, Number(ms) || 0);
  if (!title || !artist) return { found: false };
  const off = (x) => (ms && x.duration ? Math.abs(x.duration * 1000 - ms) : 0);
  const pick = (list) => {
    const fits = (Array.isArray(list) ? list : []).filter((x) => x && sameTitle(x.trackName || x.name, title) && sameArtist(x.artistName, artist)).sort((a, b) => off(a) - off(b));
    const timed = fits.find((x) => x.syncedLyrics && off(x) <= NEAR_MS && parseLrc(x.syncedLyrics).length > 1);
    if (timed) return { found: true, instrumental: false, lines: parseLrc(timed.syncedLyrics), text: '' };
    const none = fits.find((x) => x.instrumental && off(x) <= NEAR_MS);
    if (none) return { found: true, instrumental: true, lines: null, text: '' };
    const words = fits.find((x) => (x.plainLyrics || x.syncedLyrics) && off(x) <= FAR_MS);
    if (words) return { found: true, instrumental: false, lines: null, text: clip(words.plainLyrics || parseLrc(words.syncedLyrics).map((l) => l[1]).join('\n')) };
    return null;
  };
  const clip = (t) => String(t).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').slice(0, 20000).trim();
  let first = null, failed = null;
  try { const x = await ask(env, '/get', { track_name: title, artist_name: artist, album_name: album, duration: ms ? String(Math.round(ms / 1000)) : '' }); first = x && pick([x]); } catch (e) { failed = e; }
  if (first && (first.lines || first.instrumental)) return first;
  let second = null;
  try { second = pick(await ask(env, '/search', { track_name: bare(title) || title, artist_name: artist })); failed = null; } catch (e) { failed = failed || e; }
  if (second && (second.lines || !first)) return second;
  if (first) return first;
  if (failed) throw failed;
  return { found: false };
}
