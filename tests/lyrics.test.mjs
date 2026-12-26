// Lyrics that follow the song: reading timed lyrics, picking the right ones,
// and asking the lyrics library (a stand-in; the real one is lrclib.net).
import test from 'node:test';
import assert from 'node:assert/strict';
import { findLyrics, parseLrc } from '../web/lyrics.js';

const LRC = '[00:10.00]First line\n[00:15.50]Second line\n[00:20.25]Third line';
const song = (o) => ({ id: 1, trackName: 'Paper Boats', artistName: 'The Lanterns', albumName: 'Midnight Drive', duration: 200, instrumental: false, plainLyrics: 'First line\nSecond line', syncedLyrics: LRC, ...o });
const want = { title: 'Paper Boats', artist: 'The Lanterns', album: 'Midnight Drive', ms: 200400 };
async function library({ get, search }, run) {
  const real = globalThis.fetch, seen = [];
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u)); seen.push({ url, init });
    const a = (/\/get$/.test(url.pathname) ? get : search);
    const d = typeof a === 'function' ? a(seen.length) : a;
    if (d instanceof Error) throw d;
    if (typeof d === 'number') return new Response('x', { status: d });
    return d === undefined || d === null ? new Response('{"code":404}', { status: 404 }) : new Response(JSON.stringify(d));
  };
  try { return await run(seen); } finally { globalThis.fetch = real; }
}

test('lyrics: reads timed lyrics of every kind', () => {
  assert.deepEqual(parseLrc('[ti:x]\n[ar:y]\n[01:02.50] Hello\r\n[01:05]\n[2:03.123]Bye'), [[62500, 'Hello'], [65000, ''], [123123, 'Bye']]);
  assert.deepEqual(parseLrc('[00:30.00][00:10.00]Chorus\n[00:20.00]Verse'), [[10000, 'Chorus'], [20000, 'Verse'], [30000, 'Chorus']], 'one line at several times, in order');
  assert.deepEqual(parseLrc('[offset:+500]\n[00:10.00]A\n[00:00.10]B'), [[0, 'B'], [9500, 'A']], 'shifted, never below 0');
  assert.deepEqual(parseLrc('[00:10.00]<00:10.00>One <00:10.50>word'), [[10000, 'One word']], 'times inside a line are left out');
  assert.deepEqual(parseLrc('no times here\n[00:xx]nor here'), []);
  assert.deepEqual(parseLrc(null), []);
  assert.equal(parseLrc(Array.from({ length: 5000 }, (_, i) => `[00:${String(i % 60).padStart(2, '0')}.00]x`).join('\n')).length, 1200, 'a silly amount is cut');
});

test('lyrics: the exact song first; only its name, artist, album and length are sent', () => library({ get: song() }, async (seen) => {
  const d = await findLyrics({}, want);
  assert.deepEqual(d, { found: true, instrumental: false, lines: [[10000, 'First line'], [15500, 'Second line'], [20250, 'Third line']], text: '' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url.host, 'lrclib.net');
  assert.deepEqual([...seen[0].url.searchParams], [['track_name', 'Paper Boats'], ['artist_name', 'The Lanterns'], ['album_name', 'Midnight Drive'], ['duration', '200']]);
  assert.deepEqual(Object.keys(seen[0].init.headers).sort(), ['Accept', 'User-Agent']);
  assert.ok(!/saints|viztrrx|donnajbe/i.test(JSON.stringify(seen[0].init.headers)), 'doesn’t say who asks');
}));

test('lyrics: not under that name? searched, and the one of the right length is taken', () => library({ search: [
  song({ trackName: 'Paper Boats (Live)', duration: 260 }), song({ trackName: 'Paper Planes' }), song({ artistName: 'Somebody Else' }),
  song({ duration: 212, syncedLyrics: '[00:01.00]wrong\n[00:02.00]timing' }), song({ duration: 201, syncedLyrics: '[00:05.00]right\n[00:09.00]timing' })
] }, async (seen) => {
  const d = await findLyrics({}, { ...want, title: 'Paper Boats (feat. Quiet Kid) - Remastered 2011' });
  assert.deepEqual(d.lines, [[5000, 'right'], [9000, 'timing']]);
  assert.equal(seen[1].url.searchParams.get('track_name'), 'Paper Boats');
}));

test('lyrics: another recording gives the words, never wrong times; an instrumental says so', async () => {
  await library({ search: [song({ duration: 210 })] }, async () => assert.deepEqual(await findLyrics({}, want), { found: true, instrumental: false, lines: null, text: 'First line\nSecond line' }));
  await library({ search: [song({ duration: 300 })] }, async () => assert.deepEqual(await findLyrics({}, want), { found: false }));
  await library({ get: song({ instrumental: true, syncedLyrics: null, plainLyrics: null }) }, async (seen) => { assert.equal((await findLyrics({}, want)).instrumental, true); assert.equal(seen.length, 1); });
  await library({ get: song({ syncedLyrics: null }), search: [song()] }, async () => assert.equal((await findLyrics({}, want)).lines.length, 3, 'timed ones found by searching are better than words alone'));
  await library({ get: song({ syncedLyrics: null }), search: 500 }, async () => assert.equal((await findLyrics({}, want)).text, 'First line\nSecond line', 'and the words do when searching fails'));
});

test('lyrics: other alphabets, accents and artist lists still match', async () => {
  await library({ search: [song({ trackName: 'Café del Mar', artistName: 'Beyoncé & Jay-Z' })] }, async () => assert.ok((await findLyrics({}, { ...want, title: 'Cafe Del Mar', artist: 'Beyonce' })).lines));
  await library({ search: [song({ trackName: '夜に駆ける', artistName: 'YOASOBI' })] }, async () => assert.ok((await findLyrics({}, { ...want, title: '夜に駆ける', artist: 'YOASOBI' })).lines));
  await library({ search: [song({ trackName: '別の歌', artistName: 'YOASOBI' })] }, async () => assert.equal((await findLyrics({}, { ...want, title: '夜に駆ける', artist: 'YOASOBI' })).found, false));
});

test('lyrics: trouble at the library is tried again, then said', async () => {
  await library({ get: (n) => (n === 1 ? new Error('network') : song()) }, async (seen) => { assert.equal((await findLyrics({}, want)).lines.length, 3); assert.equal(seen.length, 2); });
  await library({ get: 503, search: 503 }, async () => assert.rejects(findLyrics({}, want), (e) => e.status === 502 && /isn’t answering/.test(e.message)));
  await library({ get: null, search: { not: 'a list' } }, async () => assert.deepEqual(await findLyrics({}, want), { found: false }));
  await library({}, async (seen) => { assert.deepEqual(await findLyrics({}, { title: '', artist: 'x' }), { found: false }); assert.equal(seen.length, 0); });
});
