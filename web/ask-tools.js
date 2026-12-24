// Ask AI's tools: a small workspace of files the AI can write, read, edit and
// search, and picking the song someone meant out of a search.
//
// Which tools there are, and how they behave (unique-match edits, numbered
// reads, a nudge when a call is repeated), follows DeepSeek Harness, dsh:
// https://github.com/deepseek-ai/deepseek-harness (MIT, © 2026 DeepSeek).
// There they work on a computer's disk and shell; here on files that live in
// the conversation, and code runs in a sealed frame of the page (script.js).
//
// This is the tested original; script.js carries an identical copy (one file, no
// imports), kept in step by tests/ask-tools.test.mjs.

// ---- Ask AI's tools ----
const toolObj = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const toolStr = (description) => ({ type: 'string', description });
const MUSIC_ACTIONS = ['pause', 'resume', 'next', 'previous', 'shuffle_on', 'shuffle_off', 'repeat_all', 'repeat_one', 'repeat_off', 'volume', 'volume_up', 'volume_down'];
const ASK_FUNCTIONS = [
  ['write', 'Create or fully replace a text file in the workspace. For Word use .docx (plain text, # headings, - bullets), for Excel .xlsx (comma-separated rows).', toolObj({ file_path: toolStr('For example "index.html" or "src/app.js".'), content: toolStr('The whole file.') }, ['file_path', 'content'])],
  ['read', 'Read a workspace file, with line numbers.', toolObj({ file_path: toolStr('The file.'), offset: { type: 'integer', description: 'First line, from 1.' }, limit: { type: 'integer', description: 'How many lines (up to 2000).' } }, ['file_path'])],
  ['edit', 'Change part of a workspace file by replacing exact text. Read the file first unless you just wrote it. Prefer this over writing a long file again.', toolObj({ file_path: toolStr('The file.'), old_string: toolStr('The exact text to replace. It has to appear once, unless replace_all is true.'), new_string: toolStr('What takes its place (empty: remove it).'), replace_all: { type: 'boolean', description: 'Replace every match.' } }, ['file_path', 'old_string', 'new_string'])],
  ['glob', 'List workspace files whose path matches a pattern, such as "*.js" or "src/**".', toolObj({ pattern: toolStr('"*" lists every file.') }, ['pattern'])],
  ['grep', 'Search inside workspace files with a regular expression.', toolObj({ pattern: toolStr('A JavaScript regular expression.'), include: toolStr('Only files matching this pattern, such as "*.js".') }, ['pattern'])],
  ['run_code', 'Run JavaScript to test code or work something out exactly. It runs alone: no internet, no page, 10 seconds. Print with console.log or return a value. await works. readFile(path) and writeFile(path, text) reach the workspace.', toolObj({ code: toolStr('The JavaScript.') }, ['code'])],
  ['todo_write', 'Keep a checklist the user can see, for work with several steps. Skip it for simple requests. Send the complete list each time.', toolObj({ todos: { type: 'array', items: toolObj({ content: toolStr('A short task.'), status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } }, ['content', 'status']) } }, ['todos'])],
  ['ask_user_question', 'Ask the user one short question and wait for the answer. Only when you can’t go on without it.', toolObj({ question: toolStr('The question.'), options: { type: 'array', items: { type: 'string' }, description: 'Up to 4 short answers to pick from.' } }, ['question'])],
  ['present', 'Hand finished workspace files to the user, with Download and Preview. Call it once the files are done.', toolObj({ files: { type: 'array', items: { type: 'string' }, description: 'Paths, the most important first (up to 6).' } }, ['files'])],
  ['open_page', 'Open a web page and read its text, links and pictures. Use it after a search to read the pages that matter, and for any address the user gives. The user sees which page you opened.', toolObj({ url: toolStr('The full address: from the user, a search result, or a link on a page you opened.'), part: { type: 'integer', description: 'Long pages come in parts: 1 (the default), 2, 3…' } }, ['url'])],
  ['find_images', 'Find real pictures on the web and show them to the user under your answer. For photos, logos, maps, diagrams, artworks, examples of something. For something recent or very specific, search the web first. (To draw something new, create an image instead.)', toolObj({ query: toolStr('What the pictures should show, in a few English words.'), count: { type: 'integer', description: 'How many, 1 to 12. Default 4.' } }, ['query'])],
  ['show_images', 'Show the user particular pictures from pages you opened or from search results, under your answer.', toolObj({ images: { type: 'array', items: toolObj({ url: toolStr('The address of the picture itself.'), caption: toolStr('A few words on what it shows.'), page: toolStr('The page it’s from.') }, ['url']), description: 'Up to 12.' } }, ['images'])],
  ['play_music', 'Play music on the Spotify or Apple Music account the user has connected. It finds the closest match and starts it. Use it whenever the user asks to play or put on a song, album, playlist or artist.', toolObj({ title: toolStr('The name of the song, album or playlist, or of the artist when kind is artist. Fix obvious typos.'), artist: toolStr('Who it’s by, if the user said so or you’re sure.'), kind: { type: 'string', enum: ['song', 'album', 'playlist', 'artist'], description: 'song unless the user means something else.' }, service: { type: 'string', enum: ['spotify', 'apple_music'], description: 'Only if the user named one.' }, device: toolStr('Only if the user named one, such as "phone" or "computer" (Spotify only).'), more: { type: 'boolean', description: 'true only if the user also asked for something besides music in this message.' } }, ['title', 'kind'])],
  ['queue_music', 'Add a song or album to the queue of the user’s Spotify or Apple Music, without stopping what is playing. Use it for “add … to the queue”, “queue …”, “play … next” or “play … after this”. Call it once for each song.', toolObj({ title: toolStr('The name of the song or album. Fix obvious typos.'), artist: toolStr('Who it’s by, if the user said so or you’re sure.'), kind: { type: 'string', enum: ['song', 'album'], description: 'song unless the user means an album.' }, next: { type: 'boolean', description: 'true if it should play right after the current song.' }, service: { type: 'string', enum: ['spotify', 'apple_music'], description: 'Only if the user named one.' }, more: { type: 'boolean', description: 'true only if the user also asked for something besides music in this message.' } }, ['title', 'kind'])],
  ['music_control', 'Control the music: pause, resume, skip, go back, shuffle, repeat, volume.', toolObj({ action: { type: 'string', enum: MUSIC_ACTIONS, description: 'repeat_all for “repeat” or “loop”; repeat_one for “repeat this song”.' }, volume: { type: 'integer', description: '0 to 100, for the action volume.' }, service: { type: 'string', enum: ['spotify', 'apple_music'], description: 'Only if the user named one.' }, more: { type: 'boolean', description: 'true only if the user also asked for something besides music in this message.' } }, ['action'])]
].map(([name, description, parameters]) => ({ type: 'function', name, description, parameters, strict: false }));

// ---- The workspace ----
const WS_FILES = 60, WS_FILE = 400000, WS_TOTAL = 2000000;
const wsPath = (p) => {
  const path = String(p || '').replace(/\\/g, '/').split('/').filter((x) => x && x !== '.').join('/');
  if (!path || path.length > 200 || /(^|\/)\.\.(\/|$)|[\u0000-\u001f"<>|]/.test(path)) throw new Error('"' + String(p).slice(0, 80) + '" isn’t a usable file path.');
  return path;
};
function globToRe(pattern) {
  let re = '';
  const p = String(pattern || '*').replace(/^\.?\//, '');
  for (let k = 0; k < p.length; k++) {
    const c = p[k];
    if (c === '*' && p[k + 1] === '*') { k++; if (p[k + 1] === '/') { k++; re += '(?:.*/)?'; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{' && p.indexOf('}', k) > 0) { const end = p.indexOf('}', k); re += '(?:' + p.slice(k + 1, end).split(',').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'; k = end; }
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  // No "/" in the pattern: match the file's name in any folder.
  return new RegExp('^' + (p.includes('/') ? '' : '(?:.*/)?') + re + '$');
}
function makeWorkspace() {
  const files = new Map();
  const lines = (t) => (t ? t.replace(/\n$/, '').split('\n').length : 0);
  const need = (p) => { const path = wsPath(p); if (!files.has(path)) throw new Error('There is no file "' + path + '".' + (files.size ? ' Files: ' + [...files.keys()].join(', ') : ' The workspace is empty.')); return path; };
  const put = (p, text) => {
    const path = wsPath(p), t = String(text === undefined || text === null ? '' : text);
    if (t.length > WS_FILE) throw new Error('"' + path + '" is too long (' + t.length + ' characters; the most is ' + WS_FILE + ').');
    if (!files.has(path) && files.size >= WS_FILES) throw new Error('The workspace is full (' + WS_FILES + ' files).');
    let total = t.length;
    files.forEach((v, k) => { if (k !== path) total += v.length; });
    if (total > WS_TOTAL) throw new Error('The workspace is out of space.');
    files.set(path, t);
    return path;
  };
  return {
    put,
    has: (p) => { try { return files.has(wsPath(p)); } catch (e) { return false; } },
    text: (p) => files.get(need(p)),
    paths: () => [...files.keys()],
    all: () => Object.fromEntries(files),
    clear: () => files.clear(),
    summary: () => [...files].map(([k, v]) => k + ' (' + lines(v) + (lines(v) === 1 ? ' line)' : ' lines)')).join(', '),
    write(a) {
      const had = this.has(a.file_path), path = put(a.file_path, a.content);
      return (had ? 'Replaced ' : 'Created ') + path + ' (' + lines(files.get(path)) + ' lines).';
    },
    read(a) {
      const path = need(a.file_path), all = files.get(path).replace(/\n$/, '').split('\n');
      if (!files.get(path)) return path + ' is empty.';
      const from = Math.max(1, Math.floor(a.offset) || 1), n = Math.min(2000, Math.max(1, Math.floor(a.limit) || 2000));
      if (from > all.length) throw new Error(path + ' has ' + all.length + ' lines.');
      let out = '', k = from - 1;
      for (; k < all.length && k < from - 1 + n && out.length < 60000; k++) out += (k + 1) + '\t' + all[k].slice(0, 4000) + '\n';
      return out + (k < all.length ? '(' + (all.length - k) + ' more lines; read on with offset ' + (k + 1) + ')' : '');
    },
    edit(a) {
      const path = need(a.file_path), old = String(a.old_string || ''), next = String(a.new_string === undefined ? '' : a.new_string), t = files.get(path);
      if (!old) throw new Error('old_string is empty.');
      if (old === next) throw new Error('old_string and new_string are the same.');
      const n = t.split(old).length - 1;
      if (!n) throw new Error('old_string isn’t in ' + path + '. Read the file and copy the text exactly, spaces included.');
      if (n > 1 && !a.replace_all) throw new Error('old_string appears ' + n + ' times in ' + path + '. Include more of the text around it, or set replace_all.');
      put(path, t.split(old).join(next));
      return 'Changed ' + path + (n > 1 ? ' in ' + n + ' places.' : '.');
    },
    glob(a) {
      const re = globToRe(a.pattern), hit = [...files.keys()].filter((p) => re.test(p));
      return hit.length ? hit.map((p) => p + ' (' + lines(files.get(p)) + ' lines)').join('\n') : 'No files match.';
    },
    grep(a) {
      let re; try { re = new RegExp(a.pattern); } catch (e) { throw new Error('That isn’t a valid regular expression: ' + e.message); }
      const only = a.include ? globToRe(a.include) : null, out = [];
      for (const [p, t] of files) {
        if (only && !only.test(p)) continue;
        t.split('\n').forEach((line, i) => { if (out.length < 250 && re.test(line.slice(0, 2000))) out.push(p + ':' + (i + 1) + ': ' + line.trim().slice(0, 300)); });
      }
      return out.length ? out.join('\n') + (out.length === 250 ? '\n(the first 250)' : '') : 'No matches.';
    }
  };
}
// The same call over and over isn't getting anywhere: say so in its result.
function repeatGuard() {
  let last = '', n = 0;
  return (name, args) => {
    const key = name + ' ' + args;
    n = key === last ? n + 1 : 1; last = key;
    return n < 3 ? '' : '\n\nYou have now made this exact call ' + n + ' times in a row. Look at the result again, and try something different or finish.';
  };
}

// ---- The song they meant ----
const plainName = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\s*[([](?:feat|ft|with|prod)\b[^)\]]*[)\]]/g, ' ').replace(/\s+(?:feat|ft)\.?\s.*$/, ' ').replace(/\s*[([][^)\]]*\bremaster[^)\]]*[)\]]/g, ' ').replace(/\s+-\s+[^-]*\bremaster.*$/, ' ')
  .replace(/&/g, ' and ').replace(/['’`.]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function nearWord(a, b) {   // the same word, give or take a typo
  if (a === b) return true;
  const most = a.length > 7 ? 2 : a.length > 3 ? 1 : 0;
  if (!most || Math.abs(a.length - b.length) > most) return false;
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= most;
}
function closeness(want, have) {   // 0 to 1
  const a = plainName(want), b = plainName(have);
  if (!a || !b) return 0;
  if (a === b || a.replace(/ /g, '') === b.replace(/ /g, '')) return 1;
  const wa = a.split(' '), wb = b.split(' '), left = wb.slice();
  let hit = 0;
  wa.forEach((w) => { const k = left.findIndex((x) => nearWord(w, x)); if (k >= 0) { left.splice(k, 1); hit++; } });
  return Math.min(0.98, (2 * hit) / (wa.length + wb.length));
}
// Versions nobody means unless they say so.
const NOT_IT = /\b(karaoke|tribute|cover|covers|instrumental|lullaby|sped up|slowed|8d|nightcore|made famous|in the style of|ringtone)\b/;
// list: [{ name, by }], in the service's own order. → { item, score } or null.
function closestMatch(list, title, artist) {
  const asked = plainName(title + ' ' + (artist || ''));
  let best = null;
  (list || []).forEach((item, rank) => {
    const names = plainName(item.name + ' ' + (item.by || '')), t = closeness(title, item.name);
    // "Blinding Lights by The Weeknd" may arrive whole in the title.
    let score = artist ? t * 0.65 + Math.max(closeness(artist, item.by), ...String(item.by || '').split(/,|&/).map((x) => closeness(artist, x))) * 0.35 : Math.max(t, closeness(title, item.name + ' ' + (item.by || '')));
    const odd = NOT_IT.exec(String(item.name + ' ' + (item.by || '')).toLowerCase());
    if (odd && !asked.includes(plainName(odd[1]))) score -= 0.3;
    if (/\blive\b/.test(names) && !/\blive\b/.test(asked)) score -= 0.08;
    score -= Math.min(rank, 20) * 0.008;
    if (!best || score > best.score) best = { item, score };
  });
  return best;
}
// A model that can't call tools says it in its answer: PLAY_MUSIC: {"title":…},
// QUEUE_MUSIC: {"title":…} or MUSIC_CONTROL: {"action":…}, one to a line.
function takeMusicLines(text) {
  const calls = [];
  const rest = String(text || '').replace(/^[ \t>*`-]*(PLAY_MUSIC|QUEUE_MUSIC|MUSIC_CONTROL):[ \t]*(.*)$/gim, (all, tool, json) => {
    const name = tool.toLowerCase();
    try { const v = JSON.parse(json.replace(/[`*\s]+$/, '')), x = v && (name === 'music_control' ? v.action : v.title); if (calls.length < 10 && typeof x === 'string' && x.trim()) calls.push({ name, args: v }); } catch (e) { /* not something to do */ }
    return '';
  });
  return { calls, text: calls.length ? rest.replace(/\n{3,}/g, '\n\n').trim() : String(text || '') };
}

// ---- Thinking and the web ----
// Models that don't share their reasoning write a short note first, between
// <think> and </think>. → { think, text }: that note, and the answer after it.
// While it's still being written, half a tag counts as neither.
function takeThinking(raw, live) {
  const s = String(raw || ''), open = /^\s*<think(?:ing)?>\s*/i.exec(s);
  if (!open) return live && /^\s*<(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?)?)?)?)?$/i.test(s) ? { think: '', text: '' } : { think: '', text: s };
  const rest = s.slice(open[0].length), end = /<\/think(?:ing)?>\s*/i.exec(rest);
  if (end) return { think: rest.slice(0, end.index).trim(), text: rest.slice(end.index + end[0].length) };
  // Never closed: it wrote its answer in there.
  return live ? { think: rest.replace(/<\/?[a-z]*$/i, ''), text: '' } : { think: '', text: rest };
}
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
// An address without what only counts visits, to compare and to show.
function plainUrl(url) {
  try {
    const u = new URL(String(url).trim());
    if (!/^https?:$/.test(u.protocol)) return '';
    u.hash = ''; [...u.searchParams.keys()].forEach((k) => { if (/^utm_/i.test(k)) u.searchParams.delete(k); });
    return u.href.replace(/\/$/, '');
  } catch (e) { return ''; }
}
const urlsIn = (text) => (String(text || '').match(/(?:https?:\/\/|\b(?:[a-z\d-]+\.)+[a-z]{2,}(?=[\/\s,;:!?)]|\.?$))[^\s<>"'`]*/gi) || []).map((x) => plainUrl((/^https?:/i.test(x) ? '' : 'https://') + x.replace(/[.,;:!?)\]]+$/, ''))).filter(Boolean);
// What OpenAI's web search did, as a step to show: the words it searched for,
// the sites and what they say, pictures, or the page it opened.
function searchStep(item) {
  const a = item.action || {}, fail = item.status === 'failed', cut = (x, n) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, n);
  if (a.type === 'open_page' || a.type === 'find_in_page') {
    const url = plainUrl(a.url), site = siteOf(url) || 'a page';
    return { kind: 'page', text: fail ? 'Couldn’t open ' + site : a.type === 'open_page' ? 'Opened ' + site : 'Looked for “' + cut(a.pattern, 80) + '” on ' + site, sites: url ? [{ url, title: '', text: '' }] : [], images: [], query: '' };
  }
  const sites = new Map(), images = [];
  for (const r of item.results || []) {
    if (r && r.type === 'image_result' && plainUrl(r.image_url)) images.push({ url: r.image_url, thumb: plainUrl(r.thumbnail_url) ? r.thumbnail_url : '', title: cut(r.caption, 160), page: plainUrl(r.source_website_url) });
    else if (r && plainUrl(r.url)) sites.set(plainUrl(r.url), { url: plainUrl(r.url), title: cut(r.title, 120), text: cut(r.snippet, 300) });
  }
  for (const x of a.sources || []) { const url = plainUrl(x && x.url); if (url && !sites.has(url)) sites.set(url, { url, title: '', text: '' }); }
  const all = (Array.isArray(a.queries) && a.queries.length ? a.queries : [a.query]).map((x) => cut(x, 120)).filter(Boolean);
  return { kind: 'search', text: fail ? 'The web search didn’t work' : 'Searched the web' + (all.length ? ' for ' + all.slice(0, 4).map((x) => '“' + x + '”').join(', ') : ''), sites: [...sites.values()], images, query: all[0] || '' };
}
// Pictures that exist, not ones to draw: "show me images of red pandas from the web".
const PICTURE_WORD = /\b(?:images?|pictures?|photos?|photographs?|pics?|logos?|wallpapers?)\b/i;
const wantsRealPictures = (q) => PICTURE_WORD.test(q) && /\b(?:web|internet|online|google|sites?|websites?|search|scrap\w+|scrape|find|fetch|look\s*up|real|actual|show\s+me|get\s+me)\b/i.test(q)
  && !/\b(?:draw|drawing|paint|create|generate|design|make|imagine|sketch|illustrate|edit|ai[- ](?:image|picture|art))\b/i.test(q);
// What to look for, out of a request or a caption.
const pictureQuery = (text) => String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(/\b(?:images?|pictures?|photos?|photographs?|pics?|wallpapers?|search|scrape|scraping|find|fetch|get|show|give|look\s*up|web|internet|online|google|please|can|could|you|me|them|us|and|also|of|from|the|some|a|an|for|on|in|at|to|what|which|who|do|does|is|are|with)\b/gi, ' ').replace(/[^\p{L}\p{N}'’ -]+/gu, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ');
// Markdown links as their words, also one that is still being written.
const plainLinks = (text) => String(text || '').replace(/!?\[([^\]\n]*)\]\((?:https?:\/\/)[^()\s]*(?:\([^()\s]*\)[^()\s]*)*(?:\)|$)/g, '$1').replace(/\(\(([^()]*)\)\)/g, '($1)');
// ---- end of the copied block ----
export { ASK_FUNCTIONS, makeWorkspace, repeatGuard, closeness, closestMatch, takeMusicLines, MUSIC_ACTIONS, takeThinking, plainUrl, urlsIn, siteOf, searchStep, wantsRealPictures, pictureQuery, plainLinks };
