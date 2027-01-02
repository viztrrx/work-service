"""The viewer's own painting (scDraw in script.js) in real Safari: on a Mac of GitHub's, and on its iPhone simulator.
Safari draws a video picture in its own way, and Chromium, where tests/browser/screen.mjs runs, doesn't show that.

  /usr/bin/python3 tests/mac/real-safari.py [mac] [iphone]
"""
import http.server, json, os, queue, re, subprocess, sys, threading, time  # noqa: E401
sys.dont_write_bytecode = True
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..')
if not os.environ.get('GITHUB_ACTIONS'):
    sys.exit('Only for GitHub’s test machines: it opens Safari and starts a simulator.')
results, answers = [], queue.Queue()


def read(name, mode='r'):
    with open(os.path.join(ROOT, name), mode, **({} if 'b' in mode else {'encoding': 'utf-8'})) as f:
        return f.read()


SCRIPT = read('script.js')
DRAW = re.search(r'\n    function scDraw\(.*?\n    }\n', SCRIPT, re.S).group(0)
PAGE = '''<!doctype html><meta charset="utf-8"><title>paint</title><body><script type="module">
import { screenWire } from '/screenwire.js';
const out = { ua: navigator.userAgent, secure: isSecureContext, checks: {} }, W = screenWire();
const send = () => fetch('/done', { method: 'POST', body: JSON.stringify(out) });
try {
  const sc = {}; const scFit = () => {};
  %s
  const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  // As the viewer makes it. Where Safari can't read such a canvas back (GitHub's Mac has no graphics card), one without it: the drawing is the same.
  let plain = false; { const t = canvas(64, 64).getContext('2d', { alpha: false, desynchronized: true }); t.fillStyle = '#f00'; t.fillRect(0, 0, 64, 64); try { plain = t.getImageData(0, 0, 1, 1).data[0] < 200; } catch (e) { plain = true; } } out.plain = plain;
  const make = (w, h) => { sc.cv = canvas(w, h); sc.ctx = sc.cv.getContext('2d', plain ? { alpha: false, willReadFrequently: true } : { alpha: false, desynchronized: true }); return sc.ctx; };
  const all = (c, w, h) => c.getImageData(0, 0, w, h).data;
  // How much of it is wrong: inside the places it has to be the picture, outside black.
  const wrong = (is, want, w, h, places) => { let n = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = 4 * (y * w + x), on = places.some(([a, b, c, d]) => x >= a && x < a + c && y >= b && y < b + d); if ([0, 1, 2].some((k) => Math.abs(is[i + k] - (on ? want[i + k] : 0)) > 24)) n++; } return Math.round(n / (w * h) * 1e4) / 100; };
  async function each(name, f, w, h) {
    const c0 = make(w, h); c0.drawImage(f, 0, 0); const want = all(c0, w, h).slice(); out.checks[name + ': something to see'] = [new Set(want).size, w, h];
    const few = [[64, 64, 64, 64], [192, 128, 128, 64]], many = [...few, [0, 0, 64, 64], [384, 0, 64, 64], [320, 256, 64, 64], [64, 320, 128, 64]];
    let c = make(w, h); few.forEach(([x, y, a, b]) => c.drawImage(f, x, y, a, b, x, y, a, b)); out.checks[name + ': cut out by drawImage (as it was)'] = wrong(all(c, w, h), want, w, h, few);
    c = make(w, h); c.save(); c.beginPath(); few.forEach((r) => c.rect(...r)); c.clip(); c.drawImage(f, 0, 0); c.restore(); out.checks[name + ': clipped'] = wrong(all(c, w, h), want, w, h, few);
    for (const [n, p] of [['few', few], ['many', many]]) { make(w, h); scDraw(f, w, h, null, p); out.checks[name + ': the viewer, ' + n + ' places'] = wrong(all(sc.ctx, w, h), want, w, h, p); }
    make(w, h); scDraw(f, w, h, null, null); out.checks[name + ': the viewer, all of it'] = wrong(all(sc.ctx, w, h), want, w, h, [[0, 0, w, h]]);
    make(w, h); scDraw(f, w, h, null, []); out.checks[name + ': the viewer, no place'] = wrong(all(sc.ctx, w, h), want, w, h, []);
  }
  const g = canvas(532, 400), gc = g.getContext('2d', plain ? { willReadFrequently: true } : undefined); for (let y = 0; y < 400; y += 16) for (let x = 0; x < 532; x += 16) { gc.fillStyle = `rgb(${x %% 256},${y %% 256},${(x * 7 + y * 3) %% 256})`; gc.fillRect(x, y, 16, 16); }
  // (Safari 27 on a Mac without a real display can refuse to make one. The viewer never does, it only decodes.)
  let made = null; try { made = new VideoFrame(g, { timestamp: 0 }); } catch (e) { out.unmade = e.name + ': ' + e.message; }
  if (made) { await each('a picture made here', made, 532, 400); made.close(); }
  // The same from a real Mac's stream, decoded the way the viewer does it.
  const d = W.promptly(new Uint8Array(await (await fetch('/stream')).arrayBuffer())), codec = W.codec(d); out.codec = codec;
  const at = []; for (let i = 0; i + 4 < d.length; i++) if (!d[i] && !d[i + 1] && !d[i + 2] && d[i + 3] === 1) at.push(i);
  const last = at.findIndex((i) => (d[i + 4] & 31) === 5), cut = at.slice(last + 1).find((i) => [1, 5, 9].includes(d[i + 4] & 31)) || d.length;
  const f = await new Promise((ok, no) => { const v = new VideoDecoder({ output: ok, error: no }); v.configure({ codec, optimizeForLatency: true, colorSpace: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'bt709', fullRange: false } }); v.decode(new EncodedVideoChunk({ type: 'key', timestamp: 1000, data: d.slice(0, cut) })); v.flush().catch(no); });
  await each('a decoded picture', f, f.displayWidth, f.displayHeight); f.close();
  // A piece that came as it is.
  const blob = await new Promise((ok) => g.toBlob(ok)), b = await createImageBitmap(blob), c = make(700, 500); scDraw(b, 700, 500, { x: 100, y: 64, rw: 532, rh: 400 }); const got = c.getImageData(100, 64, 532, 400).data; out.checks['a piece as it is'] = wrong(got, gc.getImageData(0, 0, 532, 400).data, 532, 400, [[0, 0, 532, 400]]);
} catch (e) { out.error = [e && e.name, e && e.message, e && e.stack].join(' | '); }
send();
</script>''' % DRAW


class Site(http.server.BaseHTTPRequestHandler):
    def give(self, kind, data):
        self.send_response(200)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = self.path.split('?')[0]
        if p == '/':
            self.give('text/html; charset=utf-8', PAGE.encode())
        elif p == '/screenwire.js':
            self.give('text/javascript', read('web/screenwire.js', 'rb'))
        elif p == '/stream':
            self.give('application/octet-stream', read('tests/fixtures/apple-screen.h264', 'rb'))
        else:
            self.send_error(404)

    def do_POST(self):
        answers.put(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
        self.give('text/plain', b'ok')

    def log_message(self, *a):
        pass


def ok(name, good, detail=''):
    results.append(bool(good))
    print(('PASS  ' if good else 'FAIL  ') + name + ('  — ' + str(detail) if detail != '' else ''), flush=True)


def run(*a, timeout=240):
    r = subprocess.run(a, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    return (r.stdout + r.stderr).strip()


def see(where, s):
    try:
        r = answers.get(timeout=s)
    except queue.Empty:
        ok(where + ': the page answered', False)
        return
    print(where, r.get('ua'), 'secure', r.get('secure'), r.get('codec'), 'canvas without a graphics card' if r.get('plain') else '', flush=True)
    if r.get('unmade'):
        print('told  %s: no picture could be made here — %s' % (where, r['unmade']), flush=True)
    ok(where + ': the page ran to the end', 'error' not in r, r.get('error', ''))
    ok(where + ': a decoded picture was tried', any(n.startswith('a decoded picture: the viewer') for n in r['checks']))
    for name, v in r['checks'].items():
        if 'something to see' in name:
            ok('%s, %s' % (where, name), v[0] > 2, v)
        elif 'cut out' in name or 'clipped' in name:
            print('told  %s, %s: %s %% wrong' % (where, name, v), flush=True)
        else:
            ok('%s, %s' % (where, name), v < 0.5, '%s %% wrong' % v)


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Site)
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = 'http://localhost:%d/' % server.server_port
want = sys.argv[1:] or ['mac', 'iphone']
if 'mac' in want:
    print(run('open', '-a', 'Safari', URL))
    see('Safari on the Mac', 60)
if 'iphone' in want:
    at = time.time()
    have = json.loads(run('xcrun', 'simctl', 'list', 'devices', 'available', '-j') or '{}').get('devices', {})
    phones = [(rt, d) for rt in sorted(have) for d in have[rt] if 'iOS' in rt and d['name'].startswith('iPhone')]
    print(len(phones), 'iPhones to choose from', phones[-1:] and (phones[-1][0], phones[-1][1]['name']))
    if phones:
        udid = phones[-1][1]['udid']
        print(run('xcrun', 'simctl', 'bootstatus', udid, '-b')[-300:], '%.0f s' % (time.time() - at))
        print(run('xcrun', 'simctl', 'openurl', udid, URL))
        see('Safari on an iPhone', 90)
    else:
        ok('There is an iPhone to try it on', False)
print('\n%d/%d checks passed' % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
