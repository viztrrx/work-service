#!/usr/bin/env python3
"""Saints Service agent: your computer at home, in the console's terminal.

Run this on a computer of yours (a desktop, a laptop, a Raspberry Pi, a
Chromebook's Linux). It connects OUT to the Saints Service Worker and stays
connected, so the owner's or an admin's console can open a real shell on it
(the shell's "ssh"), run programs such as claude there, scan the home network
for devices (an ESP32, a printer, a TV) and make requests to them. Nothing has
to be opened on the router: the connection starts here, like any web page.

  1. In the console's shell, type:  agent add
  2. Here:   python3 saints-agent.py --pair ABCD-EFGH
  3. Later:  python3 saints-agent.py            (stays connected; Ctrl+C stops it)
             python3 saints-agent.py --install  (starts it when you log in)

Only the account that paired this computer can open it, and only while that
account is the owner's or an admin's. The key is kept in the config file
(readable by you only); remove the computer with "agent remove" in the shell,
or delete that file. Every terminal that opens is printed here.

A Wisp server (what the console's Proxy connects through) that you start in one
of those terminals, with Node or Python, gets a wss:// address on the Worker, so
it can be used from anywhere; --no-wisp turns that off. It runs until you shut it
down: closing its terminal doesn't end it, and when it ends by itself (a crash,
this computer restarted, a newer agent) it is started again.

Needs Python 3.8 or newer and nothing else. Linux, macOS and Raspberry Pi OS
have real terminals; on Windows install "pywinpty" (pip install pywinpty) for
one, else you get a simple line-by-line shell.
"""
import argparse
import base64
import codecs
import errno
import getpass
import glob
import hashlib
import hmac
import http.client
import importlib
import ipaddress
import json
import os
import platform
import random
import re
import select
import shlex
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

VERSION = '1.4.0'
DEFAULT_SERVER = ''
WINDOWS = os.name == 'nt'
MAC = sys.platform == 'darwin'
KEEP_DETACHED_S = 15 * 60       # a terminal nobody looks at keeps running this long
REPLAY_BYTES = 256 * 1024       # what a terminal shows again when it is reopened
UNACKED_MAX = 2 * 1024 * 1024   # output in flight before a program has to wait
INPUT_MAX = 1024 * 1024          # typed or pasted, waiting for a program to read it
QUIET_S = 60                    # nothing heard from the Worker for this long: connect again
SESSIONS_MAX = 8
CLOUD_PING_S = 240              # the cloud computer tells its Worker it's in use this often
CLOUD_IDLE_MIN = 30             # and saves itself and stops after this long with nothing happening
WISP_PORTS = (5001, 6001)       # where Wisp servers listen unless told otherwise: Node's, Python's
WISP_AGAIN_S = (3, 10, 30, 60, 120, 300)   # between tries to start one again that ended by itself
WISP_STARTS_S = 120             # how long one may take to start (npx downloads it the first time)
WISP_LINKS_MAX = 40             # connections to one at a time (a browser needs one or two)
WISP_WINDOW = 8 * 1024 * 1024   # on its way to a proxy that says what it has received
WISP_BURST, WISP_RATE = 32 * 1024 * 1024, 4 * 1024 * 1024   # to one that doesn't: this much at once, then this much a second

if not WINDOWS:
    import fcntl
    import pty
    import termios


def log(*a):
    print('[saints-agent]', *a, flush=True)


def config_path():
    if WINDOWS:
        return os.path.join(os.environ.get('APPDATA') or os.path.expanduser('~'), 'saints-agent', 'config.json')
    return os.path.join(os.environ.get('XDG_CONFIG_HOME') or os.path.expanduser('~/.config'), 'saints-agent.json')


def load_config(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_config(path, cfg):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, indent=2)
    os.replace(tmp, path)
    if not WINDOWS:
        os.chmod(path, 0o600)


# ---------------------------------------------------------------------------
# A WebSocket client (RFC 6455), with nothing but the standard library.
# ---------------------------------------------------------------------------
class WSError(Exception):
    def __init__(self, msg, status=0, body=''):
        super().__init__(msg)
        self.status = status
        self.body = body


# Where systems keep the certificate authorities they trust (a Mac: the first).
TRUST_FILES = ['/etc/ssl/cert.pem', '/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/ca-bundle.pem',
               '/opt/homebrew/etc/ca-certificates/cert.pem', '/usr/local/etc/ca-certificates/cert.pem']
MAC_ROOTS = '/System/Library/Keychains/SystemRootCertificates.keychain'


def knows_authorities(ctx):
    if ctx.cert_store_stats().get('x509_ca'):
        return True
    try:   # a folder of them is only read when one is needed
        return any(re.match(r'^[0-9a-f]{8}\.\d+$', n) for n in os.listdir(ssl.get_default_verify_paths().capath or ''))
    except OSError:
        return False


def ssl_context():
    """The server's certificate is always checked. Python from python.org comes to a Mac
    without any list of authorities to check it against (until its “Install
    Certificates.command” is run), and then no secure connection works: so the
    system's own list is used, the one curl goes by."""
    ctx = ssl.create_default_context()
    if os.environ.get('SAINTS_AGENT_CA'):
        ctx.load_verify_locations(os.environ['SAINTS_AGENT_CA'])

    def add(**where):
        try:
            ctx.load_verify_locations(**where)
        except (OSError, ValueError):   # (ssl.SSLError is an OSError)
            pass
    if MAC or not knows_authorities(ctx):
        for f in TRUST_FILES:
            if os.path.isfile(f):
                add(cafile=f)
        pem = run_quiet(['security', 'find-certificate', '-a', '-p', MAC_ROOTS]) if MAC else ''
        if pem:
            add(cadata=pem)
    if not knows_authorities(ctx):   # Mozilla's list, which pip brings
        for name in ('certifi', 'pip._vendor.certifi'):
            try:
                add(cafile=importlib.import_module(name).where())
                break
            except Exception:  # noqa: BLE001 (not here)
                pass
    return ctx


def why(e):
    """What went wrong with a connection, in words."""
    if isinstance(e, urllib.error.URLError) and isinstance(e.reason, Exception):
        e = e.reason
    if isinstance(e, ssl.SSLCertVerificationError):
        return ('this Python can’t confirm the server’s certificate: %s.%s If that doesn’t help, check this computer’s date and time, and whether a filter or an antivirus looks into secure connections'
                % (getattr(e, 'verify_message', '') or e, ' Open Applications → Python %d.%d, double-click “Install Certificates.command”, then try again.' % sys.version_info[:2] if MAC else ''))
    if isinstance(e, socket.gaierror):
        return 'the server’s address wasn’t found. Is this computer online?'
    return str(e) or e.__class__.__name__


def proxy_for(scheme, host):
    """The HTTPS proxy to go through, if the environment names one."""
    no = [h.strip().lower() for h in (os.environ.get('NO_PROXY') or os.environ.get('no_proxy') or '').split(',') if h.strip()]
    h = host.lower()
    if h in ('localhost', '127.0.0.1', '::1') or any(h == n.lstrip('.') or h.endswith('.' + n.lstrip('.')) or n == '*' for n in no):
        return None
    p = os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy') if scheme == 'wss' else os.environ.get('HTTP_PROXY') or os.environ.get('http_proxy')
    return urllib.parse.urlparse(p) if p else None


class WebSocket:
    def __init__(self, sock):
        self.sock = sock
        self.lock = threading.Lock()
        self.closed = False
        self.buf, self.pos = b'', 0

    @classmethod
    def connect(cls, url, headers=None, timeout=20):
        u = urllib.parse.urlparse(url)
        secure = u.scheme == 'wss'
        host, port = u.hostname, u.port or (443 if secure else 80)
        px = proxy_for(u.scheme, host)
        if px:
            raw = socket.create_connection((px.hostname, px.port or 8080), timeout=timeout)
            auth = ''
            if px.username:
                auth = 'Proxy-Authorization: Basic ' + base64.b64encode(('%s:%s' % (urllib.parse.unquote(px.username), urllib.parse.unquote(px.password or ''))).encode()).decode() + '\r\n'
            raw.sendall(('CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n%s\r\n' % (host, port, host, port, auth)).encode())
            resp = b''
            while b'\r\n\r\n' not in resp:
                chunk = raw.recv(4096)
                if not chunk:
                    raise WSError('the proxy closed the connection')
                resp += chunk
            if not re.match(rb'HTTP/1\.[01] 200', resp):
                raise WSError('the proxy refused: ' + resp.split(b'\r\n', 1)[0].decode('latin-1'))
        else:
            raw = socket.create_connection((host, port), timeout=timeout)
        raw.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock = ssl_context().wrap_socket(raw, server_hostname=host) if secure else raw
        key = base64.b64encode(os.urandom(16)).decode()
        path = (u.path or '/') + ('?' + u.query if u.query else '')
        lines = ['GET %s HTTP/1.1' % path, 'Host: %s' % (host if port in (80, 443) else '%s:%d' % ('[%s]' % host if ':' in host else host, port)), 'Upgrade: websocket', 'Connection: Upgrade',
                 'Sec-WebSocket-Key: ' + key, 'Sec-WebSocket-Version: 13', 'User-Agent: saints-agent/' + VERSION]
        for k, v in (headers or {}).items():
            lines.append('%s: %s' % (k, v))
        sock.sendall(('\r\n'.join(lines) + '\r\n\r\n').encode())
        resp = b''
        while b'\r\n\r\n' not in resp:
            chunk = sock.recv(4096)
            if not chunk:
                raise WSError('the server closed the connection')
            resp += chunk
            if len(resp) > 65536:
                raise WSError('the answer was too long')
        head, rest = resp.split(b'\r\n\r\n', 1)
        status_line = head.split(b'\r\n', 1)[0].decode('latin-1')
        m = re.match(r'HTTP/1\.[01] (\d{3})', status_line)
        status = int(m.group(1)) if m else 0
        if status != 101:
            body = rest
            try:
                sock.settimeout(3)
                while len(body) < 4000:
                    c = sock.recv(4096)
                    if not c:
                        break
                    body += c
            except OSError:
                pass
            raise WSError(status_line, status, body.decode('utf-8', 'replace').strip())
        accept = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        if accept.lower().encode() not in head.lower():
            raise WSError('the server did not accept the WebSocket')
        sock.settimeout(None)
        ws = cls(sock)
        ws.buf = rest
        return ws

    def _send(self, opcode, data, wait=-1):
        header = bytearray([0x80 | opcode])
        n = len(data)
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack('!H', n)
        else:
            header.append(0x80 | 127)
            header += struct.pack('!Q', n)
        mask = os.urandom(4)
        header += mask
        # XOR with the mask, fast: as one big integer.
        if n:
            k = (mask * (n // 4 + 1))[:n]
            data = (int.from_bytes(data, 'big') ^ int.from_bytes(k, 'big')).to_bytes(n, 'big')
        # wait: at most this many seconds for another thread that is sending (-1: as long as it takes).
        if not self.lock.acquire(timeout=wait):
            raise WSError('still sending something else')
        try:
            if self.closed:
                raise WSError('closed')
            self.sock.sendall(bytes(header) + data)
        finally:
            self.lock.release()

    def send(self, text, wait=-1):
        self._send(0x1, text.encode('utf-8', 'replace'), wait)

    def send_json(self, obj, wait=-1):
        self.send(json.dumps(obj, separators=(',', ':'), ensure_ascii=False), wait)

    def _read(self, n):
        while len(self.buf) - self.pos < n:
            chunk = self.sock.recv(262144)
            if not chunk:
                raise WSError('connection closed')
            self.buf, self.pos = self.buf[self.pos:] + chunk, 0
        self.pos += n
        return self.buf[self.pos - n:self.pos]

    def recv(self):
        """The next text message, or None when the connection closes."""
        while True:
            m = self.message()
            if m is None:
                return None
            if m[0] == 0x1:
                return m[1].decode('utf-8', 'replace')

    def message(self):
        """The next message as (1 for text or 2 for binary, its bytes), or None when the connection closes."""
        parts, kind = [], None
        while True:
            b1, b2 = self._read(2)
            fin, op, n = b1 & 0x80, b1 & 0x0f, b2 & 0x7f
            if n == 126:
                n = struct.unpack('!H', self._read(2))[0]
            elif n == 127:
                n = struct.unpack('!Q', self._read(8))[0]
            if n > 64 * 1024 * 1024:
                raise WSError('message too big')
            mask = self._read(4) if b2 & 0x80 else None
            data = self._read(n)
            if mask:
                data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
            if op == 0x8:
                code = struct.unpack('!H', data[:2])[0] if len(data) >= 2 else 1005
                try:
                    self._send(0x8, data[:2])
                except (OSError, WSError):
                    pass
                self.closed = True
                self.close_code, self.close_reason = code, data[2:].decode('utf-8', 'replace')
                return None
            if op == 0x9:
                self._send(0xA, data)
                continue
            if op == 0xA:
                continue
            if op in (0x1, 0x2):
                kind, parts = op, [data]
            elif op == 0x0:
                parts.append(data)
            if fin and kind is not None:
                return kind, b''.join(parts)

    def close(self, code=1000):
        # On a connection that died, another thread may be stuck sending: closing
        # the socket is what frees it, so its turn isn't waited for.
        try:
            self._send(0x8, struct.pack('!H', code), 1)
        except (OSError, WSError):
            pass
        self.closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def post_json(url, body, timeout=20):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={'Content-Type': 'application/json', 'User-Agent': 'saints-agent/' + VERSION}, method='POST')
    ctx = ssl_context() if url.startswith('https:') else None
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return r.status, json.loads(r.read().decode('utf-8') or '{}')
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode('utf-8') or '{}')
        except ValueError:
            return e.code, {'error': str(e)}


# ---------------------------------------------------------------------------
# Terminals
# ---------------------------------------------------------------------------
def login_shell():
    if WINDOWS:
        return os.environ.get('COMSPEC') or 'cmd.exe'
    sh = os.environ.get('SHELL')
    if not sh:
        try:
            import pwd
            sh = pwd.getpwuid(os.getuid()).pw_shell
        except (ImportError, KeyError):
            sh = ''
    for c in (sh, '/bin/bash', '/bin/zsh', '/bin/sh'):
        if c and os.path.exists(c):
            return c
    return '/bin/sh'


def utf8_locale(env):
    if any('UTF-8' in (env.get(k) or '').upper() or 'UTF8' in (env.get(k) or '').upper() for k in ('LC_ALL', 'LC_CTYPE', 'LANG')):
        return
    env['LANG'] = 'en_US.UTF-8' if MAC else 'C.UTF-8'


class Session:
    """One shell, in a pseudo-terminal: what programs such as claude, vim or
    htop need to draw, read keys one at a time and know the window's size."""

    def __init__(self, agent, sid, client, cols, rows, cmd, again=0):
        self.again = again   # not a shell: only runs cmd, a Wisp server started again (the how manieth try: wisp_again), and ends with it
        self.agent, self.sid, self.client = agent, sid, client
        self.cols, self.rows = max(2, min(500, int(cols or 80))), max(1, min(300, int(rows or 24)))
        self.cmd = cmd or ''
        self.started = time.time()
        self.alive = True
        self.code = None
        self.sent = self.acked = 0
        self.ring = []
        self.ring_n = 0
        self.last_out = 0
        self.lock = threading.Condition()
        self.detached_at = None
        self.decoder = codecs.getincrementaldecoder('utf-8')('replace')
        self.mode = 'pty'
        self.line = ''
        self.inbox, self.in_n, self.in_turn = [], 0, 0   # what was typed and not yet taken; in_turn changes when it's thrown away
        self.in_cond = threading.Condition()
        self.stuck = 0   # since when the program hasn't been reading
        self.tail = ''   # the line being printed, looked at for a Wisp server's (spot)
        if again:
            self.detached_at = time.time()
            self.emit('\x1b[2mStarted again by the agent, because the server had ended by itself:\x1b[0m\r\n%s\r\n' % self.cmd)
        self.start()

    # -- starting --
    def start(self):
        env = dict(os.environ)
        env.update({'TERM': 'xterm-256color', 'COLORTERM': 'truecolor', 'TERM_PROGRAM': 'SaintsService', 'SAINTS_AGENT': '1'})
        env.pop('TERM_PROGRAM_VERSION', None)
        utf8_locale(env)
        home = os.path.expanduser('~')
        shell = login_shell()
        if WINDOWS:
            try:
                from winpty import PtyProcess  # pip install pywinpty
                self.proc = PtyProcess.spawn([shell], dimensions=(self.rows, self.cols), cwd=home, env=env)
                self.mode = 'winpty'
            except ImportError:
                self.start_pipes([shell], env, home)
        elif self.agent.no_pty:
            self.start_pipes([shell, '-i'], env, home)
        else:
            argv = ['-' + os.path.basename(shell)]
            if self.again:
                # With what your shell sets up when it starts (the PATH that has node). Every
                # second try without the part for people: it may ask something, and nobody's there.
                if os.path.basename(shell) in ('bash', 'zsh', 'fish', 'ksh'):
                    argv = [shell, '-lic' if self.again % 2 else '-lc', self.cmd]
                else:
                    shell, argv = '/bin/sh', ['/bin/sh', '-c', self.cmd]
            pid, fd = pty.fork()
            if pid == 0:   # the child: becomes the shell
                try:
                    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', self.rows, self.cols, 0, 0))
                    os.chdir(home)
                    os.execvpe(shell, argv, env)
                finally:
                    os._exit(127)
            self.pid, self.fd = pid, fd
            os.set_blocking(fd, False)
        threading.Thread(target=self.pump, daemon=True).start()
        threading.Thread(target=self.feed, daemon=True).start()
        if self.cmd and not (self.again and self.mode == 'pty'):
            threading.Thread(target=self.type_cmd, daemon=True).start()

    def type_cmd(self):
        # Typed in for you, as if you typed it: when it ends, the shell is still
        # there. Once the shell has shown its prompt and gone quiet (at most 3
        # seconds), so the line isn't echoed twice.
        until = time.time() + 3
        while time.time() < until and self.alive:
            if self.ring_n and time.time() - self.last_out > 0.2:
                break
            time.sleep(0.05)
        self.write(self.cmd + ('\r' if self.mode != 'pipes' else '\n'))

    def start_pipes(self, argv, env, home):
        self.mode = 'pipes'
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=home, env=env, bufsize=0,
                                     creationflags=flags, start_new_session=not WINDOWS)
        self.emit('(This computer has no real terminal here, so programs that draw the whole screen won’t work.' + (' Install one: pip install pywinpty' if WINDOWS else '') + ')\r\n')

    # -- output --
    def read_chunk(self):
        if self.mode == 'pty':
            try:
                return os.read(self.fd, 65536)
            except BlockingIOError:
                return None
            except OSError:
                return b''
        if self.mode == 'winpty':
            try:
                s = self.proc.read(65536)
                return s.encode('utf-8') if isinstance(s, str) else s
            except EOFError:
                return b''
        return self.proc.stdout.read1(65536) if hasattr(self.proc.stdout, 'read1') else self.proc.stdout.read(4096)

    def pump(self):
        while True:
            with self.lock:
                since = time.time()
                while self.client and self.sent - self.acked > UNACKED_MAX and self.alive:
                    self.lock.wait(1)
                    if time.time() - since > 10 and self.agent.wisp_in(self):
                        self.detach()   # (a laptop that went to sleep: a Wisp server doesn't wait for it. It asks for the terminal again when it's back)
            if self.mode == 'pty':
                try:
                    r, _, _ = select.select([self.fd], [], [], 1)
                except (OSError, ValueError):
                    break
                if not r:
                    if not self.alive:
                        break
                    continue
            data = self.read_chunk()
            if data is None:
                continue
            if not data:
                break
            text = self.decoder.decode(data)
            if self.mode == 'pipes':
                text = re.sub(r'(?<!\r)\n', '\r\n', text)
            if text:
                self.emit(text)
                self.spot(text)
        self.finish()

    # -- a Wisp server started here --
    def spot(self, text):
        """Looks for a server saying where it listens ("listening on 127.0.0.1:5001").
        Whether it is a Wisp server is then asked of it (wisp_check)."""
        if self.agent.no_wisp:
            return
        text = self.tail + text
        if WISP_SAYS.search(text):
            lines = re.split(r'[\r\n]+', ANSI_MOVE.sub('\n', text))
            for line in lines[:-1]:
                if WISP_SAYS.search(line):
                    for port in WISP_PORT.findall(ANSI.sub('', line[:600]))[:4]:
                        if 0 < int(port) < 65536:
                            self.agent.wisp_spotted(int(port), self)
        self.tail = re.split(r'[\r\n]', text[-600:])[-1]

    def say(self, text):
        """A line of the agent's own in the terminal, unless a program is drawing
        there (claude, vim, tmux, or the shell's own prompt): it would be in its way."""
        if self.mode == 'pty':
            try:
                if not termios.tcgetattr(self.fd)[3] & termios.ICANON:
                    return False
            except (termios.error, OSError, ValueError):
                return False
        self.emit(text)
        return True

    def emit(self, text):
        # Kept for a terminal opened again, and sent in order with what attach() replays.
        with self.lock:
            self.last_out = time.time()
            self.ring.append(text)
            self.ring_n += len(text)
            while self.ring_n > REPLAY_BYTES and len(self.ring) > 1:
                self.ring_n -= len(self.ring.pop(0))
            self.agent.last_active = time.time()
            c = self.client
            if c:
                self.sent += len(text)
                self.agent.send({'t': 'out', 'c': c, 'sid': self.sid, 'd': text})

    def finish(self):
        if self.code is not None:
            return
        code = 0
        try:
            if self.mode == 'pty':
                _, status = os.waitpid(self.pid, 0)
                code = os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else (status >> 8)
            elif self.mode == 'winpty':
                code = self.proc.exitstatus or 0
            else:
                code = self.proc.wait(5)
        except (OSError, ChildProcessError, subprocess.TimeoutExpired):
            pass
        self.code = code
        self.alive = False
        if self.mode == 'pty':
            try:
                os.close(self.fd)
            except OSError:
                pass
        if self.client:
            self.agent.send({'t': 'exit', 'c': self.client, 'sid': self.sid, 'code': code})
        self.agent.forget(self)
        log('terminal %s ended (%s)' % (self.sid[:6], code))

    # -- input --
    def write(self, text):
        """Takes what was typed, and never waits: this runs in the thread that
        reads the connection. A program that isn't reading (a server that runs
        in the terminal, say) would otherwise stop every terminal here, and
        Ctrl+C with them."""
        if not self.alive or not text:
            return
        if '\x03' in text or '\x1c' in text:
            self.agent.wisp_halt(self)
        with self.in_cond:
            stop = text in ('\x03', '\x1c') and self.stuck and time.time() - self.stuck > 0.3
            if stop:   # as a terminal does it: what waits is thrown away, the program is told
                self.inbox, self.in_n, self.in_turn = [], 0, self.in_turn + 1
            elif self.in_n + len(text) > INPUT_MAX:
                return
            else:
                self.inbox.append(text)
                self.in_n += len(text)
            self.in_cond.notify_all()
        if stop and not self.interrupt(text):
            with self.in_cond:
                self.inbox.append(text)
                self.in_n += len(text)
                self.in_cond.notify_all()

    def feed(self):
        while self.alive:
            with self.in_cond:
                while not self.inbox and self.alive:
                    self.in_cond.wait(1)
                if not self.alive:
                    return
                text, turn = self.inbox.pop(0), self.in_turn
                self.in_n -= len(text)
            try:
                self.put(text, turn)
            except (OSError, ValueError, EOFError):
                pass   # it ended

    def put(self, text, turn):
        if self.mode == 'pipes':
            return self.pipe_input(text)
        if self.mode == 'winpty':
            self.proc.write(text)
            return
        data = text.encode('utf-8', 'replace')
        while data and self.alive and turn == self.in_turn:
            try:
                n = os.write(self.fd, data)
                self.stuck = 0
                data = data[n:]
            except BlockingIOError:
                self.stuck = self.stuck or time.time()
                select.select([], [self.fd], [], 0.5)
                time.sleep(0.02)
        self.stuck = 0

    def interrupt(self, key):
        """Ctrl+C (or Ctrl+\\) for a program whose terminal is too full to take
        the key. False where the program wants the key itself (raw mode)."""
        if self.mode != 'pty':
            return False
        try:
            if not termios.tcgetattr(self.fd)[3] & termios.ISIG:
                return False
        except (OSError, termios.error):
            return False
        # First what it never read goes, or the shell would run it.
        try:
            import ctypes
            name = ctypes.CDLL(None).ptsname
            name.restype = ctypes.c_char_p
            fd = os.open(name(self.fd), os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
            try:
                empty = 0
                for _ in range(80):   # Linux keeps up to 64 KB behind the 4 KB that a flush takes
                    termios.tcflush(fd, termios.TCIFLUSH)
                    time.sleep(0.002)
                    empty = 0 if select.select([], [self.fd], [], 0)[1] == [] or self.unread(fd) else empty + 1
                    if empty >= 3:
                        break
            finally:
                os.close(fd)
        except (OSError, TypeError, AttributeError, ImportError, termios.error):
            pass
        try:
            os.killpg(os.tcgetpgrp(self.fd), signal.SIGINT if key == '\x03' else signal.SIGQUIT)
        except OSError:
            return False
        return True

    @staticmethod
    def unread(fd):
        return struct.unpack('i', fcntl.ioctl(fd, termios.FIONREAD, b'\0' * 4))[0]

    def pipe_input(self, text):
        # A line at a time, with the editing a terminal would do: echo, backspace, Ctrl+C.
        for ch in text:
            if ch in '\r\n':
                self.emit('\r\n')
                try:
                    self.proc.stdin.write((self.line + '\n').encode('utf-8'))
                    self.proc.stdin.flush()
                except OSError:
                    pass
                self.line = ''
            elif ch in '\x7f\x08':
                if self.line:
                    self.line = self.line[:-1]
                    self.emit('\b \b')
            elif ch == '\x03':
                self.line = ''
                self.emit('^C\r\n')
                try:
                    if WINDOWS:
                        self.proc.send_signal(signal.CTRL_BREAK_EVENT)
                    else:
                        os.killpg(self.proc.pid, signal.SIGINT)
                except (OSError, AttributeError, NameError):
                    pass
            elif ch == '\x1b' or ord(ch) < 32 and ch != '\t':
                continue
            else:
                self.line += ch
                self.emit(ch)

    def resize(self, cols, rows):
        self.cols, self.rows = max(2, min(500, int(cols or 80))), max(1, min(300, int(rows or 24)))
        if self.mode == 'pty':
            try:
                fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', self.rows, self.cols, 0, 0))
            except OSError:
                pass
        elif self.mode == 'winpty':
            try:
                self.proc.setwinsize(self.rows, self.cols)
            except Exception:
                pass

    def ack(self, n):
        with self.lock:
            self.acked = min(self.sent, self.acked + max(0, int(n or 0)))
            self.lock.notify_all()

    def attach(self, client):
        with self.lock:
            self.client = client
            self.sent = self.acked = 0
            self.detached_at = None
            replay = ''.join(self.ring)
            self.agent.send({'t': 'opened', 'c': client, 'sid': self.sid, 'replay': True, 'cmd': self.cmd, 'mode': self.mode})
            for i in range(0, len(replay), 32768):
                self.agent.send({'t': 'out', 'c': client, 'sid': self.sid, 'd': replay[i:i + 32768], 'replay': True})
            self.lock.notify_all()
        # A full-screen program draws itself again when the size changes.
        if self.mode == 'pty' and self.cols > 2:
            cols = self.cols
            self.resize(cols - 1, self.rows)
            time.sleep(0.05)
            self.resize(cols, self.rows)

    def detach(self):
        with self.lock:
            self.client = None
            self.detached_at = time.time()
            self.lock.notify_all()

    def kill(self):
        if not self.alive:
            return
        try:
            if self.mode == 'pty':
                os.killpg(os.getpgid(self.pid), signal.SIGHUP)
            elif self.mode == 'winpty':
                self.proc.terminate(True)
            elif WINDOWS:
                self.proc.kill()
            else:
                os.killpg(self.proc.pid, signal.SIGHUP)
        except (OSError, AttributeError):
            pass

        def later():
            time.sleep(3)
            if self.alive and self.mode == 'pty':
                try:
                    os.killpg(os.getpgid(self.pid), signal.SIGKILL)
                except OSError:
                    pass
        threading.Thread(target=later, daemon=True).start()


# ---------------------------------------------------------------------------
# The home network
# ---------------------------------------------------------------------------
# The first half of the hardware address names the maker. Espressif makes the
# ESP32 and ESP8266; the others are common on home networks.
ESPRESSIF = '''08:3A:F2 08:B6:1F 0C:8B:95 0C:B8:15 0C:DC:7E 10:06:1C 10:52:1C 10:91:A8 10:97:BD 18:8B:0E 18:FE:34 1C:69:20 1C:9D:C2 24:0A:C4 24:4C:AB
24:58:7C 24:62:AB 24:6F:28 24:A1:60 24:B2:DE 24:D7:EB 24:DC:C3 24:EC:4A 2C:3A:E8 2C:BC:BB 2C:F4:32 30:30:F9 30:83:98 30:AE:A4 30:C6:F7 30:C9:22
34:5F:45 34:85:18 34:86:5D 34:94:54 34:98:7A 34:AB:95 34:B4:72 34:B7:DA 38:18:2B 3C:61:05 3C:71:BF 3C:84:27 3C:E9:0E 40:22:D8 40:4C:CA 40:91:51
40:F5:20 44:17:93 48:27:E2 48:31:B7 48:3F:DA 48:55:19 48:CA:43 48:E7:29 4C:11:AE 4C:75:25 4C:EB:D6 50:02:91 54:32:04 54:43:B2 54:5A:A6 58:BF:25
58:CF:79 5C:01:3B 5C:CF:7F 60:01:94 60:55:F9 64:B7:08 64:E8:33 68:67:25 68:B6:B3 68:C6:3A 70:03:9F 70:04:1D 70:B8:F6 74:4D:BD 78:1C:3C 78:21:84
78:E3:6D 78:EE:4C 7C:2C:67 7C:73:98 7C:87:CE 7C:9E:BD 7C:DF:A1 80:64:6F 80:65:99 80:7D:3A 84:0D:8E 84:CC:A8 84:F3:EB 84:F7:03 84:FC:E6 88:13:BF
8C:4B:14 8C:AA:B5 8C:BF:EA 8C:CE:4E 90:15:06 90:38:0C 90:97:D5 94:3C:C6 94:54:C5 94:B5:55 94:B9:7E 94:E6:86 98:3D:AE 98:CD:AC 98:F4:AB 9C:9C:1F
9C:9E:6E A0:20:A6 A0:76:4E A0:85:E3 A0:B7:65 A0:DD:6C A4:7B:9D A4:CF:12 A8:03:2A A8:42:E3 A8:46:74 A8:48:FA AC:0B:FB AC:15:18 AC:67:B2 AC:D0:74
B0:81:84 B0:A7:32 B0:B2:1C B4:3A:45 B4:8A:0A B4:E6:2D B8:D6:1A B8:F8:62 BC:DD:C2 BC:FF:4D C0:49:EF C0:4E:30 C4:4F:33 C4:5B:BE C4:D8:D5 C4:DD:57
C4:DE:E2 C8:2B:96 C8:2E:18 C8:C9:A3 C8:F0:9E CC:50:E3 CC:7B:5C CC:8D:A2 CC:DB:A7 D0:CF:13 D0:EF:76 D4:8A:FC D4:8C:49 D4:D4:DA D4:F9:8D D8:13:2A
D8:3B:DA D8:A0:1D D8:BC:38 D8:BF:C0 D8:F1:5B DC:06:75 DC:1E:D5 DC:4F:22 DC:54:75 DC:DA:0C E0:5A:1B E0:98:06 E4:65:B8 E4:B0:63 E4:B3:23 E8:06:90
E8:31:CD E8:68:E7 E8:6B:EA E8:9F:6D E8:DB:84 EC:62:60 EC:64:C9 EC:94:CB EC:C9:FF EC:DA:3B EC:E3:34 EC:FA:BC F0:08:D1 F0:24:F9 F0:9E:9E F0:F5:BD
F4:12:FA F4:65:0B F4:CF:A2 FC:01:2C FC:B4:67 FC:E8:C0 FC:F5:C4'''.split()
VENDORS = {p: 'Espressif (ESP32 / ESP8266)' for p in ESPRESSIF}
for p in 'B8:27:EB DC:A6:32 E4:5F:01 D8:3A:DD 2C:CF:67 28:CD:C1'.split():
    VENDORS[p] = 'Raspberry Pi'
for p, name in [('00:17:88', 'Philips Hue'), ('EC:B5:FA', 'Philips Hue'), ('B0:4E:26', 'TP-Link'), ('50:C7:BF', 'TP-Link'), ('98:DA:C4', 'TP-Link'),
                ('F4:F5:D8', 'Google'), ('F4:F5:E8', 'Google'), ('54:60:09', 'Google'), ('48:D6:D5', 'Google'), ('00:0E:58', 'Sonos'), ('5C:AA:FD', 'Sonos'),
                ('78:28:CA', 'Sonos'), ('B8:E9:37', 'Sonos'), ('FC:65:DE', 'Amazon'), ('44:65:0D', 'Amazon'), ('68:54:FD', 'Amazon'), ('74:C2:46', 'Amazon'),
                ('00:1E:C2', 'Apple'), ('3C:22:FB', 'Apple'), ('F0:18:98', 'Apple'), ('A4:83:E7', 'Apple'), ('00:11:32', 'Synology'), ('00:90:A9', 'Western Digital'),
                ('00:24:E4', 'Withings'), ('18:B4:30', 'Nest'), ('64:16:66', 'Nest'), ('00:04:4B', 'NVIDIA'), ('48:B0:2D', 'NVIDIA'), ('3C:A9:F4', 'Intel'),
                ('9C:B6:D0', 'Rivet (Killer)'), ('00:1A:11', 'Google'), ('70:EE:50', 'Netatmo'), ('2C:AA:8E', 'Wyze'), ('D0:3F:27', 'Wyze'), ('7C:78:B2', 'Wyze')]:
    VENDORS[p] = name
# Boards that show up as a serial port over USB (an ESP32 dev board, an Arduino).
USB_SERIAL = {'10c4:ea60': 'CP210x (ESP32 dev boards)', '1a86:7523': 'CH340 (ESP32 / Arduino clones)', '1a86:55d4': 'CH9102 (ESP32 dev boards)',
              '0403:6001': 'FTDI', '0403:6010': 'FTDI', '0403:6015': 'FTDI', '2341:0043': 'Arduino Uno', '2341:0001': 'Arduino Uno', '2e8a:0005': 'Raspberry Pi Pico',
              '303a:1001': 'ESP32-S3 / C3 (built-in USB)', '303a:0002': 'ESP32-S2', '303a:4001': 'ESP32-S2'}
PROBE_FIRST = [80, 443, 22, 6053, 8080, 62078]
PROBE_MORE = [21, 23, 53, 139, 445, 548, 554, 631, 1883, 3000, 3232, 5000, 5900, 7000, 8000, 8008, 8009, 8081, 8123, 8266, 8443, 8883, 9100, 32400]
PORT_NAMES = {21: 'ftp', 22: 'ssh', 23: 'telnet', 53: 'dns', 80: 'http', 139: 'netbios', 443: 'https', 445: 'smb', 548: 'afp', 554: 'rtsp (camera)', 631: 'ipp (printer)',
              1883: 'mqtt', 3000: 'http (dev)', 3232: 'esp32 ota', 5000: 'http', 5900: 'vnc', 6053: 'esphome api', 7000: 'airplay', 8000: 'http', 8008: 'cast', 8009: 'cast',
              8080: 'http', 8081: 'http', 8123: 'home assistant', 8266: 'esp8266 ota', 8443: 'https', 8883: 'mqtt (tls)', 9100: 'printer', 32400: 'plex', 62078: 'iphone sync'}
MDNS_TYPES = ['_services._dns-sd._udp', '_http._tcp', '_esphomelib._tcp', '_arduino._tcp', '_wled._tcp', '_hap._tcp', '_googlecast._tcp', '_airplay._tcp',
              '_raop._tcp', '_ipp._tcp', '_printer._tcp', '_ssh._tcp', '_smb._tcp', '_workstation._tcp', '_device-info._tcp', '_mqtt._tcp', '_home-assistant._tcp',
              '_spotify-connect._tcp', '_companion-link._tcp', '_sonos._tcp', '_matter._tcp', '_hue._tcp', '_shelly._tcp', '_octoprint._tcp']


def run_quiet(argv, timeout=4):
    try:
        return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, errors='replace', stdin=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError):
        return ''


def is_home_ip(ip):
    try:
        a = ipaddress.ip_address(ip)
    except ValueError:
        return False
    if isinstance(a, ipaddress.IPv6Address) and a.ipv4_mapped:
        a = a.ipv4_mapped
    return a.is_private or a.is_loopback or a.is_link_local or (isinstance(a, ipaddress.IPv4Address) and a in ipaddress.ip_network('100.64.0.0/10'))


def local_networks(whole=False):
    """[(my ip, network)] for this computer's home networks (private IPv4). A big one
    is cut to the 256 addresses around this computer, unless the whole is asked for."""
    found = []
    if sys.platform.startswith('linux'):
        for line in run_quiet(['ip', '-o', '-4', 'addr', 'show']).splitlines():
            m = re.search(r'^\d+:\s+(\S+)\s+inet\s+([\d.]+)/(\d+)', line)
            if m:
                found.append((m.group(1), m.group(2), int(m.group(3))))
    elif WINDOWS:
        ip = None
        for line in run_quiet(['ipconfig']).splitlines():
            m = re.search(r'IPv4[^:]*:\s*([\d.]+)', line)
            if m:
                ip = m.group(1)
            m = re.search(r'(?:Subnet Mask|Subnetzmaske|Masque)[^:]*:\s*([\d.]+)', line)
            if m and ip:
                found.append(('', ip, ipaddress.ip_network('0.0.0.0/' + m.group(1)).prefixlen))
                ip = None
    else:
        iface = ''
        for line in run_quiet(['ifconfig']).splitlines():
            m = re.match(r'^(\S+?):? ', line)
            if m and not line.startswith(('\t', ' ')):
                iface = m.group(1)
            m = re.search(r'inet ([\d.]+) netmask (0x[0-9a-f]+|[\d.]+)', line)
            if m:
                mask = m.group(2)
                prefix = bin(int(mask, 16)).count('1') if mask.startswith('0x') else ipaddress.ip_network('0.0.0.0/' + mask).prefixlen
                found.append((iface, m.group(1), prefix))
    if not found:   # the address the computer would use to go out
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(('192.0.2.1', 9))
            found.append(('', s.getsockname()[0], 24))
            s.close()
        except OSError:
            pass
    out = []
    for iface, ip, prefix in found:
        a = ipaddress.ip_address(ip)
        if a.is_loopback or a.is_link_local or not a.is_private:
            continue
        if re.match(r'^(docker|br-|veth|virbr|lxc|cni|flannel|tailscale|utun|zt)', iface or ''):
            continue
        net = ipaddress.ip_network('%s/%d' % (ip, prefix), strict=False)
        if net.num_addresses > 1024 and not whole:
            net = ipaddress.ip_network('%s/24' % ip, strict=False)
        out.append((ip, net))
    seen, uniq = set(), []
    for ip, net in out:
        if str(net) not in seen:
            seen.add(str(net))
            uniq.append((ip, net))
    return uniq


# ---- Is the person asking on this network? ----
# A scan is of the Wi-Fi the console is open on, never of wherever this computer
# happens to be. The console can't know its own address, so it proves it is here:
# it opens a WebRTC connection (to nobody) and sends what that says of itself.
#  - A one-time name like 3f2c….local: browsers answer it over multicast DNS,
#    which never leaves the local network. Whoever hears the answer is on it.
#  - Its address, when the page may use the microphone (then browsers don't hide
#    it). 192.168.1.23 exists in a million homes, so this computer checks in
#    with it (an ICE connectivity check): only that browser can sign the answer.

def mdns_lookup(name, ips, timeout=1.2):
    """The IPv4 address `name` answers with on the networks of these addresses of mine."""
    q = struct.pack('!HHHHHH', 0, 0, 1, 0, 0, 0) + b''.join(bytes([len(p)]) + p.encode() for p in name.split('.')) + b'\x00' + struct.pack('!HH', 1, 1)
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # Browsers answer the whole group, on its port: so listen there, beside whoever else does.
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if hasattr(socket, 'SO_REUSEPORT'):
            try:
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
            except OSError:
                pass
        s.bind(('', 5353))
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
        s.settimeout(0.2)
        for ip in ips:
            try:
                s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton('224.0.0.251') + socket.inet_aton(ip))
            except OSError:
                pass
        t0, asked = time.time(), 0
        while time.time() - t0 < timeout:
            if time.time() - t0 >= asked * 0.45:
                asked += 1
                for ip in ips:
                    try:
                        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(ip))
                        s.sendto(q, ('224.0.0.251', 5353))
                    except OSError:
                        pass
            try:
                data, addr = s.recvfrom(9000)
            except socket.timeout:
                continue
            found = {'ptr': {}, 'srv': {}, 'txt': {}, 'a': {}, 'from': {}}
            try:
                parse_mdns(data, addr[0], found)
            except (IndexError, struct.error, UnicodeError):
                pass
            if name in found['a']:
                return found['a'][name]
    except OSError:
        pass
    finally:
        s.close()
    return None


def system_lookup(name):
    """The same through the system (Windows and Macs look .local names up over multicast
    themselves). Not believed where a made-up name gets an address too."""
    def ask(n):
        try:
            return socket.gethostbyname(n)
        except (OSError, UnicodeError):
            return None
    got = ask(name)
    if not got:
        return None
    h = os.urandom(16).hex()
    return None if ask('-'.join((h[:8], h[8:12], h[12:16], h[16:20], h[20:])) + '.local') else got


def ice_check(ip, port, ufrag, pwd, timeout=1.2):
    """True if the browser with this one-time user name and password is at ip:port (RFC 8445 and 8489)."""
    def attr(t, v):
        return struct.pack('!HH', t, len(v)) + v + b'\x00' * (-len(v) % 4)
    key, tid = pwd.encode(), os.urandom(12)

    def head(n):
        return struct.pack('!HHI', 1, n, 0x2112A442) + tid
    body = attr(0x0006, (ufrag + ':saints').encode()) + attr(0x0024, struct.pack('!I', 1845501695)) 
    body += attr(0x8029, os.urandom(8))   # "you lead": the browser made the offer, and refuses who claims its part
    body += attr(0x0008, hmac.new(key, head(len(body) + 24) + body, hashlib.sha1).digest())
    msg = head(len(body) + 8) + body + attr(0x8028, struct.pack('!I', zlib.crc32(head(len(body) + 8) + body) ^ 0x5354554E))
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(timeout / 6)
    t0, sent = time.time(), 0
    try:
        while time.time() - t0 < timeout:
            try:
                if time.time() - t0 >= sent * timeout / 3:
                    sent += 1
                    s.sendto(msg, (ip, port))
                d, addr = s.recvfrom(2048)
            except socket.timeout:
                continue
            except OSError:   # (nobody at that port says so at once)
                time.sleep(timeout / 6)
                continue
            if len(d) < 20 or d[:2] != b'\x01\x01' or d[8:20] != tid:
                continue
            i = 20
            while i + 4 <= len(d):
                t, n = struct.unpack('!HH', d[i:i + 4])
                if t == 0x0008:
                    signed = d[:2] + struct.pack('!H', i + 4) + d[4:i]
                    return hmac.compare_digest(hmac.new(key, signed, hashlib.sha1).digest(), d[i + 4:i + 24])
                i += 4 + n + (-n % 4)
    finally:
        s.close()
    return False


def browser_here(ice):
    """{'ip': the browser's address, 'me': mine, 'net': the network} if the browser that
    sent `ice` is on a network this computer is on too; else None."""
    ice = ice if isinstance(ice, dict) else {}
    nets = local_networks(whole=True)
    for c in (ice.get('cands') or [])[:6]:
        host, port, said = str(c.get('host') or '').lower(), int(c.get('port') or 0), False
        if not nets or not host:
            continue
        if host.endswith('.local'):
            box = {}
            th = threading.Thread(target=lambda: box.__setitem__('ip', system_lookup(host)), daemon=True)
            th.start()
            ip = mdns_lookup(host, [mine for mine, _ in nets])
            if not ip:
                th.join(1.0)
                ip = box.get('ip')
            said = bool(ip)
        else:
            ip = host
        try:
            at = next(((mine, net) for mine, net in nets if ipaddress.ip_address(ip or '') in net), None)
        except ValueError:
            at = None
        if at and (said or ice_check(ip, port, str(ice.get('ufrag') or ''), str(ice.get('pwd') or ''))):
            net = at[1] if at[1].num_addresses <= 1024 else ipaddress.ip_network('%s/24' % ip, strict=False)   # a big network: around the browser
            return {'ip': ip, 'me': at[0], 'net': net}
    return None


def lan_blocked():
    """Does this Mac keep the agent from its local network? macOS lets programs run in
    Terminal use it, but one started at login needs the person's permission. This
    also makes the Mac ask for it."""
    if not MAC:
        return False
    for gw in default_gateways():   # the router is there (the agent is online): "no route" to it means not allowed
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.sendto(b'', (gw, 9))
        except OSError as e:
            if e.errno == errno.EHOSTUNREACH:
                return True
        finally:
            s.close()
    return False


LAN_BLOCKED = 'This Mac doesn\u2019t let the agent use its local network yet. On the Mac, open System Settings \u2192 Privacy & Security \u2192 Local Network, turn on Python, then scan again.'
NOT_HERE = 'This computer isn\u2019t on the Wi-Fi your device is using, so it doesn\u2019t look around for you.'


def neighbours():
    """{ip: mac} from the computer's own table of who answered nearby."""
    table = {}
    if sys.platform.startswith('linux') and os.path.exists('/proc/net/arp'):
        try:
            with open('/proc/net/arp') as f:
                for line in f.read().splitlines()[1:]:
                    p = line.split()
                    if len(p) >= 4 and p[2] != '0x0' and p[3] != '00:00:00:00:00:00':
                        table[p[0]] = p[3].upper()
        except OSError:
            pass
        for line in run_quiet(['ip', 'neigh']).splitlines():
            m = re.match(r'^([\d.]+) .*lladdr ([0-9a-f:]{17})(?! FAILED)', line)
            if m and 'FAILED' not in line and 'INCOMPLETE' not in line:
                table[m.group(1)] = m.group(2).upper()
    else:
        for line in run_quiet(['arp', '-a'] if WINDOWS else ['arp', '-an']).splitlines():
            m = re.search(r'\(?([\d.]+)\)?\s+(?:at\s+)?([0-9a-fA-F]{1,2}(?:[:-][0-9a-fA-F]{1,2}){5})', line)
            if m:
                mac = ':'.join(x.zfill(2) for x in re.split('[:-]', m.group(2))).upper()
                if mac not in ('FF:FF:FF:FF:FF:FF', '00:00:00:00:00:00') and not mac.startswith('01:00:5E'):
                    table[m.group(1)] = mac
    return table


def vendor(mac):
    if not mac:
        return ''
    if int(mac[1], 16) & 2:
        return 'private address (phone or laptop)'
    return VENDORS.get(mac[:8], '')


def open_files_left():
    try:
        import resource
        soft = resource.getrlimit(resource.RLIMIT_NOFILE)[0]
        return soft if soft > 0 else 1024
    except (ImportError, ValueError, OSError):
        return 512


def tcp_probe(hosts, ports, timeout=0.5, width=None):
    """{ip: {'open': [...], 'alive': bool}}: who answers on which port. A
    refusal also shows that something is there."""
    import selectors
    todo = [(h, p) for h in hosts for p in ports]
    res = {h: {'open': [], 'alive': False} for h in hosts}
    width = width or max(16, min(220, open_files_left() - 48))
    sel = selectors.DefaultSelector()
    live = {}
    i = 0
    deadline_of = {}
    while i < len(todo) or live:
        while i < len(todo) and len(live) < width:
            h, p = todo[i]
            i += 1
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.setblocking(False)
            try:
                err = s.connect_ex((h, p))
            except OSError:
                s.close()
                continue
            if err == 0:
                res[h]['open'].append(p)
                res[h]['alive'] = True
                s.close()
                continue
            if err not in (115, 36, 10035, 150, 10036, 11):   # EINPROGRESS, EWOULDBLOCK
                if err in (111, 61, 10061):
                    res[h]['alive'] = True
                s.close()
                continue
            sel.register(s, selectors.EVENT_WRITE, (h, p))
            live[s] = (h, p)
            deadline_of[s] = time.time() + timeout
        for key, _ in sel.select(0.05):
            s = key.fileobj
            h, p = key.data
            err = s.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
            if err == 0:
                res[h]['open'].append(p)
                res[h]['alive'] = True
            elif err in (111, 61, 10061):
                res[h]['alive'] = True
            sel.unregister(s)
            s.close()
            live.pop(s, None)
            deadline_of.pop(s, None)
        now = time.time()
        for s in [s for s, t in deadline_of.items() if t < now]:
            sel.unregister(s)
            s.close()
            live.pop(s, None)
            deadline_of.pop(s, None)
    sel.close()
    for h in res:
        res[h]['open'].sort()
    return res


# -- mDNS (what devices call themselves: esp32-kitchen.local) --
def dns_name(data, i):
    labels, jumped, end = [], False, i
    for _ in range(80):
        if i >= len(data):
            break
        n = data[i]
        if n == 0:
            i += 1
            break
        if n & 0xC0 == 0xC0:
            if not jumped:
                end = i + 2
            i = ((n & 0x3F) << 8) | data[i + 1]
            jumped = True
            continue
        labels.append(data[i + 1:i + 1 + n].decode('utf-8', 'replace'))
        i += 1 + n
    return '.'.join(labels), (end if jumped else i)


def mdns_query(names, timeout=2.0):
    q = bytearray(struct.pack('!HHHHHH', 0, 0, len(names), 0, 0, 0))
    for n in names:
        for part in (n + '.local').split('.'):
            q.append(len(part))
            q += part.encode()
        q += b'\x00' + struct.pack('!HH', 12, 0x8001)   # PTR, and please answer me directly
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(0.3)
    found = {'ptr': {}, 'srv': {}, 'txt': {}, 'a': {}, 'from': {}}
    try:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
        s.bind(('', 0))
        s.sendto(bytes(q), ('224.0.0.251', 5353))
        end = time.time() + timeout
        while time.time() < end:
            try:
                data, addr = s.recvfrom(9000)
            except socket.timeout:
                continue
            try:
                parse_mdns(data, addr[0], found)
            except (IndexError, struct.error, UnicodeError):
                pass
    except OSError:
        pass
    finally:
        s.close()
    return found


def parse_mdns(data, src, found):
    _, flags, qd, an, ns, ar = struct.unpack('!HHHHHH', data[:12])
    i = 12
    for _ in range(qd):
        _, i = dns_name(data, i)
        i += 4
    for _ in range(an + ns + ar):
        name, i = dns_name(data, i)
        rtype, _, _, rdlen = struct.unpack('!HHIH', data[i:i + 10])
        i += 10
        rd = data[i:i + rdlen]
        if rtype == 12:
            target, _ = dns_name(data, i)
            found['ptr'].setdefault(name.lower(), set()).add(target)
        elif rtype == 33:
            port = struct.unpack('!H', rd[4:6])[0]
            target, _ = dns_name(data, i + 6)
            found['srv'][name.lower()] = (target.lower(), port)
        elif rtype == 16:
            items, j = [], 0
            while j < len(rd):
                n = rd[j]
                items.append(rd[j + 1:j + 1 + n].decode('utf-8', 'replace'))
                j += 1 + n
            found['txt'][name.lower()] = [t for t in items if t][:12]
        elif rtype == 1 and rdlen == 4:
            found['a'][name.lower()] = socket.inet_ntoa(rd)
        found['from'].setdefault(src, set()).add(name.lower())
        i += rdlen


def mdns_devices(timeout=2.0):
    """{ip: {'names': set, 'services': [..]}}"""
    first = mdns_query(MDNS_TYPES, timeout)
    extra = [t[:-len('.local')] for t in first['ptr'].get('_services._dns-sd._udp.local', set()) if t.endswith('.local') and t[:-len('.local')] not in MDNS_TYPES]
    if extra:
        more = mdns_query(extra[:30], timeout * 0.75)
        for k in first:
            for name, v in more[k].items():
                if isinstance(v, set):
                    first[k].setdefault(name, set()).update(v)
                else:
                    first[k][name] = v
    out = {}
    for ip, names in first['from'].items():
        out.setdefault(ip, {'names': set(), 'services': []})
    for host, ip in first['a'].items():
        out.setdefault(ip, {'names': set(), 'services': []})['names'].add(host)
    for stype, instances in first['ptr'].items():
        if stype.startswith('_services.'):
            continue
        for inst in instances:
            srv = first['srv'].get(inst.lower())
            ip = first['a'].get(srv[0]) if srv else None
            if not ip:
                ip = next((k for k, v in first['from'].items() if inst.lower() in v), None)
            if not ip:
                continue
            d = out.setdefault(ip, {'names': set(), 'services': []})
            label = inst[:-len(stype) - 1] if inst.lower().endswith('.' + stype) else inst
            d['services'].append({'type': stype.replace('.local', ''), 'name': label, 'port': srv[1] if srv else None, 'txt': first['txt'].get(inst.lower(), [])})
            if srv:
                d['names'].add(srv[0])
    return out


def ssdp_devices(timeout=2.0):
    """{ip: {'server': str, 'location': str}} from devices that answer UPnP (TVs, routers, speakers)."""
    msg = 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n'.encode()
    out = {}
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(0.3)
    try:
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        s.sendto(msg, ('239.255.255.250', 1900))
        end = time.time() + timeout
        while time.time() < end:
            try:
                data, addr = s.recvfrom(4096)
            except socket.timeout:
                continue
            text = data.decode('utf-8', 'replace')
            h = {k.strip().lower(): v.strip() for k, _, v in (ln.partition(':') for ln in text.split('\r\n')[1:]) if k}
            d = out.setdefault(addr[0], {})
            d['server'] = d.get('server') or h.get('server', '')[:120]
            d['location'] = d.get('location') or h.get('location', '')[:300]
    except OSError:
        pass
    finally:
        s.close()
    return out


def home_fetch(url, method='GET', headers=None, body=None, timeout=4.0, limit=65536):
    """A request to a device at home (never through a proxy)."""
    # Devices at home often have a certificate they made themselves: not checked.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect, urllib.request.HTTPSHandler(context=ssl._create_unverified_context()))
    req = urllib.request.Request(url, data=body, method=method, headers={'User-Agent': 'saints-agent/' + VERSION, **(headers or {})})
    t0 = time.time()
    try:
        r = opener.open(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        r = e
    data = r.read(limit + 1) if r.fp is not None else b''
    out = {'status': r.status if hasattr(r, 'status') else r.code, 'reason': getattr(r, 'reason', '') or '', 'headers': list(r.headers.items())[:40],
           'ms': int((time.time() - t0) * 1000), 'cut': len(data) > limit}
    try:
        r.close()
    except Exception:
        pass
    return out, data[:limit]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None   # shown as it is: a redirect could lead outside the home


def http_identify(ip, port):
    try:
        info, data = home_fetch('%s://%s:%d/' % ('https' if port in (443, 8443) else 'http', ip, port), timeout=2.0, limit=32768)
    except Exception:
        return {}
    text = data.decode('utf-8', 'replace')
    title = re.search(r'<title[^>]*>([^<]{0,120})', text, re.I)
    server = next((v for k, v in info['headers'] if k.lower() == 'server'), '')
    return {'port': port, 'status': info['status'], 'title': (title.group(1).strip() if title else '')[:120], 'server': server[:80], 'body': text[:4000]}


def serial_ports():
    out = []
    pats = ['/dev/ttyUSB*', '/dev/ttyACM*'] if sys.platform.startswith('linux') else ['/dev/cu.usbserial*', '/dev/cu.SLAB_USBtoUART*', '/dev/cu.wchusbserial*', '/dev/cu.usbmodem*'] if MAC else []
    for p in pats:
        for dev in sorted(glob.glob(p)):
            d = {'port': dev, 'what': ''}
            base = os.path.basename(dev)
            sys_dir = '/sys/class/tty/%s/device' % base
            for up in ('/..', '/../..', '/../../..'):
                try:
                    with open(sys_dir + up + '/idVendor') as f:
                        vid = f.read().strip()
                    with open(sys_dir + up + '/idProduct') as f:
                        pid = f.read().strip()
                    d['usb'] = vid + ':' + pid
                    d['what'] = USB_SERIAL.get(d['usb'], '')
                    try:
                        with open(sys_dir + up + '/product') as f:
                            d['product'] = f.read().strip()[:80]
                    except OSError:
                        pass
                    break
                except OSError:
                    continue
            if not d['what']:
                low = dev.lower()
                d['what'] = 'CP210x (ESP32 dev boards)' if 'slab' in low else 'CH340 (ESP32 / Arduino clones)' if 'wch' in low else ''
            out.append(d)
    if WINDOWS:
        for line in run_quiet(['powershell', '-NoProfile', '-Command', 'Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match "\\(COM\\d+\\)" } | ForEach-Object { $_.Name + "|" + $_.DeviceID }'], 8).splitlines():
            m = re.search(r'\((COM\d+)\)\|.*VID_([0-9A-F]{4})&PID_([0-9A-F]{4})', line, re.I)
            if m:
                usb = (m.group(2) + ':' + m.group(3)).lower()
                out.append({'port': m.group(1), 'usb': usb, 'what': USB_SERIAL.get(usb, ''), 'product': line.split('|')[0][:80]})
    return out


def guess(d):
    """What the device most likely is, from everything it said."""
    services = ' '.join(s['type'] for s in d.get('services', []))
    title = (d.get('http') or {}).get('title', '') + ' ' + (d.get('http') or {}).get('server', '') + ' ' + (d.get('upnp') or {}).get('server', '')
    body = (d.get('http') or {}).get('body', '')
    names = ' '.join(d.get('names', [])).lower()
    ports = d.get('open', [])
    v = d.get('vendor', '')
    if '_esphomelib' in services or 6053 in ports or 'esphome' in (title + body).lower():
        return 'ESPHome device (ESP32 / ESP8266)'
    if '_wled' in services or re.search(r'\bWLED\b', title + body):
        return 'WLED lights (ESP32 / ESP8266)'
    if re.search(r'tasmota', title + body, re.I):
        return 'Tasmota device (ESP32 / ESP8266)'
    if '_arduino' in services or 3232 in ports or 8266 in ports:
        return 'ESP32 / ESP8266 with Arduino over-the-air updates'
    if 'Espressif' in v or re.search(r'\besp(32|8266|-?idf)\b|espressif', (title + body + names).lower()):
        return 'ESP32 / ESP8266 (Espressif)'
    if '_shelly' in services or 'shelly' in names:
        return 'Shelly (ESP based)'
    if v == 'Raspberry Pi' or 'raspberrypi' in names:
        return 'Raspberry Pi'
    if 8123 in ports or '_home-assistant' in services:
        return 'Home Assistant'
    if '_googlecast' in services or 8008 in ports and 8009 in ports:
        return 'Chromecast / Google speaker or TV'
    if '_airplay' in services or '_raop' in services or 7000 in ports:
        return 'Apple TV / AirPlay speaker'
    if 62078 in ports or '_companion-link' in services:
        return 'iPhone / iPad / Mac'
    if '_ipp' in services or '_printer' in services or 9100 in ports or 631 in ports:
        return 'Printer'
    if 554 in ports:
        return 'Camera'
    if '_sonos' in services or v == 'Sonos':
        return 'Sonos speaker'
    if d.get('gateway'):
        return 'Router'
    if 1883 in ports or 8883 in ports:
        return 'MQTT broker'
    if 445 in ports or '_smb' in services:
        return 'Computer or file server'
    if 22 in ports:
        return 'Computer (ssh)'
    return v or ''


def default_gateways():
    gws = set()
    if sys.platform.startswith('linux'):
        try:
            with open('/proc/net/route') as f:
                for line in f.read().splitlines()[1:]:
                    p = line.split()
                    if len(p) > 2 and p[1] == '00000000' and p[2] != '00000000':
                        gws.add(socket.inet_ntoa(struct.pack('<I', int(p[2], 16))))
        except (OSError, ValueError):
            pass
        for line in run_quiet(['ip', '-4', 'route']).splitlines():
            m = re.match(r'^default via ([\d.]+)', line)
            if m:
                gws.add(m.group(1))
    elif MAC:
        m = re.search(r'gateway: ([\d.]+)', run_quiet(['route', '-n', 'get', 'default']))
        if m:
            gws.add(m.group(1))
    elif WINDOWS:
        for m in re.finditer(r'Default Gateway[ .]*: ([\d.]+)', run_quiet(['ipconfig'])):
            gws.add(m.group(1))
    return gws


def scan(args, at=None):
    """Who is on the home network, and what each one is. at: browser_here(), for the console's Wi-Fi only."""
    t0 = time.time()
    nets = [(at['me'], at['net'])] if at else local_networks()
    mine = {ip for ip, _ in nets}
    hosts = []
    for ip, net in nets:
        hosts += [str(h) for h in net.hosts() if str(h) not in mine]
    hosts = list(dict.fromkeys(hosts))[:2048]
    box = {}

    def bg(name, fn):
        th = threading.Thread(target=lambda: box.__setitem__(name, fn()), daemon=True)
        th.start()
        return th
    side = [bg('mdns', mdns_devices), bg('ssdp', ssdp_devices), bg('serial', serial_ports), bg('gw', default_gateways)]
    first = tcp_probe(hosts, PROBE_FIRST, timeout=float(args.get('timeout') or 0.5)) if hosts else {}
    for th in side:
        th.join(6)
    arp = neighbours()
    mdns, ssdp, gws = box.get('mdns', {}), box.get('ssdp', {}), box.get('gw', set())
    alive = {h for h, r in first.items() if r['alive']} | {ip for ip in arp if ip in first} | {ip for ip in mdns if ip in first or not hosts} | {ip for ip in ssdp if ip in first}
    alive -= mine
    more = tcp_probe(sorted(alive), PROBE_MORE, timeout=0.8) if alive else {}
    devices = []
    for ip in sorted(alive, key=lambda x: tuple(int(p) for p in x.split('.')) if re.match(r'^[\d.]+$', x) else (999,)):
        d = {'ip': ip, 'mac': arp.get(ip, ''), 'open': sorted(set(first.get(ip, {}).get('open', []) + more.get(ip, {}).get('open', [])))}
        d['vendor'] = vendor(d['mac'])
        m = mdns.get(ip)
        d['names'] = sorted(m['names']) if m else []
        d['services'] = m['services'] if m else []
        if ip in ssdp:
            d['upnp'] = ssdp[ip]
        if ip in gws:
            d['gateway'] = True
        if at and ip == at['ip']:
            d['you'] = True
        devices.append(d)
    # Their web pages' titles (an ESP32's own page names it), at the same time.
    def ident(d):
        for p in (80, 8080, 8081, 3000, 5000, 8000, 443):
            if p in d['open']:
                h = http_identify(d['ip'], p)
                if h:
                    d['http'] = h
                    return
    ths = [threading.Thread(target=ident, args=(d,), daemon=True) for d in devices]
    for th in ths:
        th.start()
    # Names the router knows (from DHCP), where it answers.
    def rname(d):
        try:
            n = socket.gethostbyaddr(d['ip'])[0]
            if n and not re.match(r'^[\d.]+$', n):
                d['names'] = sorted(set(d['names']) | {n.lower()})
        except (OSError, UnicodeError):
            pass
    rths = [threading.Thread(target=rname, args=(d,), daemon=True) for d in devices]
    for th in rths:
        th.start()
    end = time.time() + 4
    for th in ths + rths:
        th.join(max(0.05, end - time.time()))
    for d in devices:
        d['kind'] = guess(d)
        d['ports'] = [{'port': p, 'name': PORT_NAMES.get(p, '')} for p in d['open']]
        if d.get('http'):
            d['http'].pop('body', None)
    return {'networks': [{'ip': ip, 'net': str(net)} for ip, net in nets], 'devices': devices, 'serial': box.get('serial', []),
            'me': {'host': socket.gethostname(), 'ips': sorted(mine)}, 'ms': int((time.time() - t0) * 1000), 'scanned': len(hosts)}


def lan_request(args):
    url = str(args.get('url') or '')
    u = urllib.parse.urlparse(url if '://' in url else 'http://' + url)
    if u.scheme not in ('http', 'https') or not u.hostname:
        raise ValueError('Like: http://192.168.1.50/ or http://esp32-kitchen.local/')
    try:
        addrs = {a[4][0] for a in socket.getaddrinfo(u.hostname, u.port or (443 if u.scheme == 'https' else 80), proto=socket.IPPROTO_TCP)}
    except OSError:
        raise ValueError('%s doesn’t answer to its name on this network.' % u.hostname)
    if not addrs or not all(is_home_ip(a) for a in addrs):
        raise ValueError('Only devices on the home network (192.168.x.x, 10.x.x.x, *.local …). For the internet, use curl.')
    method = str(args.get('method') or 'GET').upper()
    if method not in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'):
        raise ValueError('That method isn’t allowed.')
    body = None
    if args.get('body64'):
        body = base64.b64decode(args['body64'])
    elif args.get('body') is not None:
        body = str(args['body']).encode('utf-8')
    headers = {str(k)[:100]: str(v)[:2000] for k, v in (args.get('headers') or {}).items()} if isinstance(args.get('headers'), dict) else {}
    if body is not None and not any(k.lower() == 'content-type' for k in headers):
        headers['Content-Type'] = 'application/json' if body[:1] in (b'{', b'[') else 'text/plain; charset=utf-8'
    info, data = home_fetch(u.geturl(), method, headers, body, timeout=min(20.0, float(args.get('timeout') or 8)), limit=600 * 1024)
    try:
        info['body'] = data.decode('utf-8')
    except UnicodeDecodeError:
        info['body64'] = base64.b64encode(data).decode()
    info['url'] = u.geturl()
    return info

# ---------------------------------------------------------------------------
# Command-line tools: what is installed here, and how to install more
# ---------------------------------------------------------------------------
# (commands to look for, the first one found counts; what it is; group; how it tells its version)
TOOLS = [
    (['bash'], 'Bash', 'Shells', ['--version']), (['zsh'], 'Zsh', 'Shells', ['--version']), (['fish'], 'fish', 'Shells', ['--version']),
    (['pwsh'], 'PowerShell', 'Shells', ['--version']),
    (['git'], 'Git', 'Code', ['--version']), (['gh'], 'GitHub CLI', 'Code', ['--version']), (['claude'], 'Claude Code', 'Code', ['--version']),
    (['wrangler'], 'Wrangler (Cloudflare)', 'Code', ['--version']),
    (['node'], 'Node.js', 'JavaScript', ['--version']), (['npm'], 'npm', 'JavaScript', ['--version']), (['pnpm'], 'pnpm', 'JavaScript', ['--version']),
    (['yarn'], 'Yarn', 'JavaScript', ['--version']), (['bun'], 'Bun', 'JavaScript', ['--version']), (['deno'], 'Deno', 'JavaScript', ['--version']),
    (['tsc'], 'TypeScript', 'JavaScript', ['--version']),
    (['python3', 'python', 'py'], 'Python', 'Python', ['--version']), (['pip3', 'pip'], 'pip', 'Python', ['--version']),
    (['pipx'], 'pipx', 'Python', ['--version']), (['uv'], 'uv', 'Python', ['--version']),
    (['go'], 'Go', 'More languages', ['version']), (['cargo'], 'Rust (cargo)', 'More languages', ['--version']),
    (['java'], 'Java', 'More languages', ['-version']), (['ruby'], 'Ruby', 'More languages', ['--version']),
    (['gcc', 'cc'], 'C compiler', 'Building', ['--version']), (['make'], 'make', 'Building', ['--version']), (['cmake'], 'CMake', 'Building', ['--version']),
    (['docker'], 'Docker', 'Building', ['--version']), (['sqlite3'], 'SQLite', 'Building', ['--version']),
    (['esptool', 'esptool.py'], 'esptool (ESP32 flashing)', 'Boards', ['version']), (['arduino-cli'], 'Arduino CLI', 'Boards', ['version']),
    (['pio', 'platformio'], 'PlatformIO', 'Boards', ['--version']), (['mpremote'], 'mpremote (MicroPython)', 'Boards', ['version']),
    (['idf.py'], 'ESP-IDF', 'Boards', ['--version']),
    (['curl'], 'curl', 'Everyday', ['--version']), (['wget'], 'wget', 'Everyday', ['--version']), (['ssh'], 'ssh', 'Everyday', ['-V']),
    (['jq'], 'jq', 'Everyday', ['--version']), (['rg'], 'ripgrep', 'Everyday', ['--version']), (['tmux'], 'tmux', 'Everyday', ['-V']),
    (['vim', 'nvim'], 'Vim', 'Everyday', ['--version']), (['nano'], 'nano', 'Everyday', ['--version']), (['htop'], 'htop', 'Everyday', ['--version']),
    (['ffmpeg'], 'FFmpeg', 'Everyday', ['-version']),
    (['brew'], 'Homebrew', 'Installers', ['--version']), (['apt-get'], 'apt', 'Installers', ['--version']), (['dnf'], 'dnf', 'Installers', ['--version']),
    (['pacman'], 'pacman', 'Installers', ['--version']), (['zypper'], 'zypper', 'Installers', ['--version']), (['apk'], 'apk', 'Installers', ['--version']),
    (['winget'], 'winget', 'Installers', ['--version']), (['choco'], 'Chocolatey', 'Installers', ['--version']), (['scoop'], 'Scoop', 'Installers', ['--version']),
]
LINUX_PMS = ('apt', 'dnf', 'yum', 'pacman', 'zypper', 'apk')
PM_CMD = {'apt': 'apt-get'}

# How to install a tool. Package names per installer: 'linux' is the name on
# every Linux installer unless one of them is named; 'brew', 'winget' (an id),
# 'choco', 'scoop'. Other ways: 'npm' (npm install -g), 'pip' (pipx, else pip),
# 'mac' / 'unix' (a command for macOS / macOS and Linux), 'ps' (PowerShell).
# 'prefer' puts the ways in another order. 'check': the commands that mean it's
# installed already.
RECIPES = {
    'git': {'linux': 'git', 'brew': 'git', 'mac': 'xcode-select --install', 'winget': 'Git.Git', 'choco': 'git', 'scoop': 'git'},
    'node': {'also': ['nodejs', 'node.js', 'npm', 'npx'], 'linux': 'nodejs npm', 'brew': 'node', 'winget': 'OpenJS.NodeJS.LTS', 'choco': 'nodejs-lts', 'scoop': 'nodejs-lts'},
    'python': {'also': ['python3', 'py'], 'check': ['python3', 'python', 'py'], 'apt': 'python3 python3-pip python3-venv', 'linux': 'python3 python3-pip',
               'pacman': 'python python-pip', 'apk': 'python3 py3-pip', 'brew': 'python', 'winget': 'Python.Python.3.13', 'choco': 'python', 'scoop': 'python'},
    'pip': {'also': ['pip3'], 'check': ['pip3', 'pip'], 'linux': 'python3-pip', 'pacman': 'python-pip', 'apk': 'py3-pip', 'brew': 'python',
            'winget': 'Python.Python.3.13', 'choco': 'python', 'scoop': 'python'},
    'pipx': {'linux': 'pipx', 'pacman': 'python-pipx', 'brew': 'pipx', 'pip': 'pipx'},
    'uv': {'brew': 'uv', 'pip': 'uv', 'prefer': ['pm', 'pip']},
    'bash': {'linux': 'bash', 'brew': 'bash', 'winget': 'Git.Git', 'note': 'On Windows, Bash comes with Git for Windows (Git Bash).'},
    'zsh': {'linux': 'zsh', 'brew': 'zsh'}, 'fish': {'linux': 'fish', 'brew': 'fish'},
    'tmux': {'linux': 'tmux', 'brew': 'tmux'}, 'htop': {'linux': 'htop', 'brew': 'htop'}, 'tree': {'linux': 'tree', 'brew': 'tree'},
    'vim': {'linux': 'vim', 'brew': 'vim', 'choco': 'vim', 'scoop': 'vim'}, 'nano': {'linux': 'nano', 'brew': 'nano', 'choco': 'nano', 'scoop': 'nano'},
    'jq': {'linux': 'jq', 'brew': 'jq', 'choco': 'jq', 'scoop': 'jq'}, 'curl': {'linux': 'curl', 'brew': 'curl', 'choco': 'curl', 'scoop': 'curl'},
    'wget': {'linux': 'wget', 'brew': 'wget', 'choco': 'wget', 'scoop': 'wget'}, 'ffmpeg': {'linux': 'ffmpeg', 'brew': 'ffmpeg', 'choco': 'ffmpeg', 'scoop': 'ffmpeg'},
    'unzip': {'linux': 'unzip', 'brew': 'unzip'}, 'zip': {'linux': 'zip', 'brew': 'zip'},
    'ripgrep': {'also': ['rg'], 'check': ['rg'], 'linux': 'ripgrep', 'brew': 'ripgrep', 'choco': 'ripgrep', 'scoop': 'ripgrep'},
    'fd': {'check': ['fd', 'fdfind'], 'apt': 'fd-find', 'linux': 'fd', 'brew': 'fd'},
    'sqlite': {'also': ['sqlite3'], 'check': ['sqlite3'], 'apt': 'sqlite3', 'linux': 'sqlite', 'brew': 'sqlite'},
    'make': {'linux': 'make', 'brew': 'make', 'mac': 'xcode-select --install', 'prefer': ['mac', 'pm']}, 'cmake': {'linux': 'cmake', 'brew': 'cmake', 'choco': 'cmake', 'scoop': 'cmake'},
    'gcc': {'also': ['build-essential', 'cc', 'g++', 'compiler'], 'check': ['gcc', 'cc'], 'apt': 'build-essential', 'linux': 'gcc gcc-c++ make',
            'pacman': 'base-devel', 'apk': 'build-base', 'mac': 'xcode-select --install', 'prefer': ['mac', 'pm']},
    'gh': {'also': ['github', 'github-cli'], 'linux': 'gh', 'pacman': 'github-cli', 'apk': 'github-cli', 'brew': 'gh', 'winget': 'GitHub.cli', 'choco': 'gh', 'scoop': 'gh'},
    'docker': {'apt': 'docker.io', 'dnf': 'moby-engine', 'pacman': 'docker', 'zypper': 'docker', 'apk': 'docker', 'winget': 'Docker.DockerDesktop',
               'note': 'On a Mac, download Docker Desktop from docker.com.'},
    'go': {'also': ['golang'], 'apt': 'golang', 'dnf': 'golang', 'yum': 'golang', 'linux': 'go', 'brew': 'go', 'winget': 'GoLang.Go', 'choco': 'golang', 'scoop': 'go'},
    'rust': {'also': ['cargo', 'rustc', 'rustup'], 'check': ['cargo', 'rustc'], 'unix': "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh",
             'prefer': ['unix'], 'note': 'On Windows, download rustup-init.exe from https://win.rustup.rs/x86_64 and run it.'},
    'java': {'also': ['jdk', 'openjdk'], 'apt': 'default-jdk', 'dnf': 'java-21-openjdk', 'yum': 'java-21-openjdk', 'zypper': 'java-21-openjdk',
             'pacman': 'jdk-openjdk', 'apk': 'openjdk21', 'brew': 'openjdk', 'winget': 'Microsoft.OpenJDK.21'},
    'claude': {'also': ['claude-code', 'claudecode'], 'unix': 'curl -fsSL https://claude.ai/install.sh | bash', 'winget': 'Anthropic.ClaudeCode',
               'ps': 'irm https://claude.ai/install.ps1 | iex', 'npm': '@anthropic-ai/claude-code@latest', 'prefer': ['unix', 'win', 'ps', 'npm']},
    'pnpm': {'npm': 'pnpm', 'brew': 'pnpm', 'prefer': ['npm', 'pm']}, 'yarn': {'npm': 'yarn', 'prefer': ['npm']},
    'bun': {'npm': 'bun', 'prefer': ['npm']}, 'deno': {'brew': 'deno', 'npm': 'deno', 'prefer': ['brew', 'npm']},
    'typescript': {'also': ['tsc', 'ts'], 'check': ['tsc'], 'npm': 'typescript', 'prefer': ['npm']},
    'wrangler': {'also': ['cloudflare'], 'npm': 'wrangler', 'prefer': ['npm']},
    'esptool': {'also': ['esptool.py'], 'check': ['esptool', 'esptool.py'], 'pip': 'esptool', 'prefer': ['pip']},
    'platformio': {'also': ['pio'], 'check': ['pio', 'platformio'], 'pip': 'platformio', 'prefer': ['pip']},
    'mpremote': {'also': ['micropython'], 'pip': 'mpremote', 'prefer': ['pip']},
    'arduino-cli': {'also': ['arduino'], 'brew': 'arduino-cli', 'note': 'For other systems: arduino.github.io/arduino-cli'},
    'kubectl': {'brew': 'kubectl', 'winget': 'Kubernetes.kubectl'},
    'brew': {'also': ['homebrew'], 'unix': '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"', 'prefer': ['unix']},
}
ALIASES = {a: k for k, r in RECIPES.items() for a in [k] + r.get('also', [])}
PKG_RE = re.compile(r'^[A-Za-z0-9@][A-Za-z0-9@._+/:=~-]{0,99}$')
WAYS = ('npm', 'pip', 'pipx', 'apt', 'dnf', 'yum', 'pacman', 'zypper', 'apk', 'brew', 'winget', 'choco', 'scoop', 'cargo', 'go')


def tool_version(path, args):
    argv = [path] + list(args)
    if WINDOWS and path.lower().endswith(('.cmd', '.bat')):
        argv = ['cmd', '/c'] + argv
    try:
        r = subprocess.run(argv, capture_output=True, timeout=5, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return ''
    for text in (r.stdout, r.stderr):
        for line in text.decode('utf-8', 'replace').splitlines():
            line = line.strip()
            if line and not line.startswith('Picked up '):
                m = re.search(r'(?<![\w.])v?(\d+\.\d+(?:\.\d+)*)', line) or re.search(r'(\d+\.\d+(?:\.\d+)*)', line)
                return m.group(1) if m else line[:60]
    return ''


# On a Mac without Apple's Command Line Tools these only open a window that offers
# them (and Java's says there is none): not installed, then, and best not run.
MAC_STUBS = {'git', 'python3', 'pip3', 'gcc', 'cc', 'g++', 'make', 'java'}
MAC_BIN = '/usr/bin'
BARE_PATH = {'/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin', '/usr/games', '/usr/local/games', '/snap/bin'}


def wide_path():
    """Started at login, a program gets a bare PATH (on a Mac /usr/bin:/bin:/usr/sbin:/sbin):
    no Homebrew, node or claude in it. So this adds what your own terminal has and
    where their installers put things. Terminals opened here get it too."""
    if WINDOWS:
        return
    dirs = [d for d in os.environ.get('PATH', '').split(os.pathsep) if d]
    if set(dirs) <= BARE_PATH:
        said = re.findall(r'^PATH=(/.*)$', run_quiet([login_shell(), '-lc', 'printf "\\nPATH=%s\\n" "$PATH"']), re.M)
        if said:
            dirs = said[-1].split(os.pathsep) + dirs
    home = os.path.expanduser('~')
    dirs += ['/opt/homebrew/bin', '/usr/local/bin'] if MAC else []
    dirs += [os.path.join(home, d) for d in ('.local/bin', '.cargo/bin')]
    num = lambda p: [int(n) for n in re.findall(r'\d+', p[len(home):])]   # noqa: E731 (the newest version first)
    for pat in ('.nvm/versions/node/*/bin', 'Library/Python/*/bin'):
        dirs += sorted(glob.glob(os.path.join(glob.escape(home), pat)), key=num, reverse=True)
    os.environ['PATH'] = os.pathsep.join(dict.fromkeys(d for d in dirs if d))


def find_cmd(c):
    p = shutil.which(c)
    if p and MAC and c in MAC_STUBS and os.path.dirname(p) == MAC_BIN:
        there = run_quiet(['/usr/libexec/java_home'] if c == 'java' else ['xcode-select', '-p']).strip()
        if not there or not os.path.isdir(there):
            return None
    return p


def which_first(cmds):
    for c in cmds:
        p = find_cmd(c)
        if p:
            return c, p
    return '', ''


def package_manager():
    order = ['winget', 'choco', 'scoop'] if WINDOWS else (['brew'] if MAC else list(LINUX_PMS) + ['brew'])
    for pm in order:
        if shutil.which(PM_CMD.get(pm, pm)):
            return pm
    return ''


def is_root():
    try:
        return not WINDOWS and os.geteuid() == 0
    except AttributeError:
        return False


def sudo_word():
    return '' if WINDOWS or is_root() or not shutil.which('sudo') else 'sudo '


def tools():
    """What's installed here, with versions (looked up side by side: a few seconds at most)."""
    wide_path()
    found, missing, lock = [], [], threading.Lock()

    def look(t):
        cmds, name, group, args = t
        cmd, path = which_first(cmds)
        with lock:
            if not path:
                missing.append({'cmd': cmds[0], 'name': name, 'group': group})
                return
        v = tool_version(path, args)
        with lock:
            found.append({'cmd': cmd, 'name': name, 'group': group, 'path': path, 'version': v})
    threads = [threading.Thread(target=look, args=(t,), daemon=True) for t in TOOLS]
    for i in range(0, len(threads), 12):
        for th in threads[i:i + 12]:
            th.start()
        for th in threads[i:i + 12]:
            th.join(8)
    order = {t[1]: i for i, t in enumerate(TOOLS)}
    found.sort(key=lambda x: order.get(x['name'], 999))
    missing.sort(key=lambda x: order.get(x['name'], 999))
    return {'tools': found, 'missing': missing, 'pm': package_manager(), 'root': is_root(), 'sudo': bool(sudo_word()),
            'system': 'windows' if WINDOWS else ('mac' if MAC else 'linux')}


def pm_line(pm, pkgs, sudo):
    p = ' '.join(pkgs)
    if pm == 'apt':
        return '%sapt-get update && %sapt-get install -y %s' % (sudo, sudo, p)
    if pm in ('dnf', 'yum'):
        return '%s%s install -y %s' % (sudo, pm, p)
    if pm == 'pacman':
        return '%spacman -S --needed --noconfirm %s' % (sudo, p)
    if pm == 'zypper':
        return '%szypper --non-interactive install %s' % (sudo, p)
    if pm == 'apk':
        return '%sapk add %s' % (sudo, p)
    if pm == 'brew':
        return 'brew install %s' % p
    if pm == 'winget':
        return ' && '.join('winget install --id %s -e --accept-source-agreements --accept-package-agreements' % x for x in pkgs)
    if pm == 'choco':
        return 'choco install -y %s' % p
    if pm == 'scoop':
        return 'scoop install %s' % p
    raise ValueError('unknown installer')


def python_cmd():
    return which_first(['py', 'python', 'python3'] if WINDOWS else ['python3', 'python'])[0] or ('py' if WINDOWS else 'python3')


def pip_line(pkg, pm, sudo):
    """A command-line program from PyPI: pipx keeps each one apart (and works where pip is "externally managed")."""
    if shutil.which('pipx'):
        return 'pipx install %s' % pkg, 'pipx'
    if pm in LINUX_PMS or pm == 'brew':
        pipx_pkg = 'python-pipx' if pm == 'pacman' else 'pipx'
        return '%s && pipx ensurepath && pipx install %s' % (pm_line(pm, [pipx_pkg], sudo), pkg), 'pipx'
    # Python from python.org is the person's own, and its folder is one terminals
    # look in; what --user installs on a Mac lands where they don't.
    at = os.path.dirname(os.path.realpath(find_cmd('python3') or '/'))
    own = MAC and '/Python.framework/Versions/' in at and os.access(at, os.W_OK)
    return '%s -m pip install %s%s' % (python_cmd(), '' if own else '--user ', pkg), 'pip'


def npm_line(pkg, sudo):
    """npm install -g, with sudo where npm's folder belongs to the system (Node from nodejs.org, apt …)."""
    lib = os.path.join(run_quiet(['npm', 'prefix', '-g'], 8).strip() or '/nowhere', 'lib')
    lib = os.path.join(lib, 'node_modules') if os.path.isdir(os.path.join(lib, 'node_modules')) else lib
    return '%snpm install -g %s' % (sudo if os.path.isdir(lib) and not os.access(lib, os.W_OK) else '', pkg)


NO_BREW = 'On a Mac %s comes from Homebrew, which isn’t installed here. Get that first: get brew'


def plan(args):
    """How to install something on this computer: a command to run in its terminal (where any password is typed)."""
    raw = str(args.get('name') or '').strip()
    force = bool(args.get('force'))
    if not raw:
        raise ValueError('Install what? For example: get git, get node, get pip:esptool, get npm:typescript')
    wide_path()
    pm, sudo = package_manager(), sudo_word()
    system = 'windows' if WINDOWS else ('mac' if MAC else 'linux')
    way, _, pkg = raw.partition(':') if ':' in raw and raw.split(':', 1)[0].lower() in WAYS else ('', '', raw)
    way = way.lower()
    if not PKG_RE.match(pkg):
        raise ValueError('That name has characters a package name doesn’t: %s' % raw[:60])
    out = {'name': pkg, 'system': system, 'pm': pm, 'have': '', 'note': '', 'guess': False}

    if way:   # get npm:typescript, get pip:esptool, get apt:ffmpeg …
        if way == 'npm':
            if not shutil.which('npm'):
                raise ValueError('npm isn’t installed here. Get it first: get node')
            out.update(cmd=npm_line(pkg, sudo), how='npm')
        elif way in ('pip', 'pipx'):
            line, how = pip_line(pkg, pm, sudo)
            out.update(cmd=line, how=how)
        elif way == 'cargo':
            if not shutil.which('cargo'):
                raise ValueError('cargo isn’t installed here. Get it first: get rust')
            out.update(cmd='cargo install %s' % pkg, how='cargo')
        elif way == 'go':
            if not shutil.which('go'):
                raise ValueError('Go isn’t installed here. Get it first: get go')
            out.update(cmd='go install %s' % (pkg if '@' in pkg else pkg + '@latest'), how='go')
        else:
            if not shutil.which(PM_CMD.get(way, way)):
                raise ValueError('%s isn’t on this computer.%s' % (way, (' It uses %s: get %s:%s' % (pm, pm, pkg)) if pm else ''))
            out.update(cmd=pm_line(way, [pkg], '' if way == 'brew' else sudo), how=way)
        return out

    key = ALIASES.get(pkg.lower())
    r = RECIPES.get(key) if key else None
    if not r:   # not one we know: ask the installer for a package of that name
        if not pm:
            if system == 'mac':
                raise ValueError(NO_BREW % pkg)
            raise ValueError('There’s no installer on this computer that this knows (apt, dnf, pacman, brew, winget …).')
        out.update(cmd=pm_line(pm, [pkg], '' if pm == 'brew' else sudo), how=pm, guess=True,
                   note='Not one this knows: asking %s for a package called “%s”. Other ways: get npm:%s, get pip:%s' % (pm, pkg, pkg, pkg))
        return out
    out['name'] = key
    cmd, path = which_first(r.get('check') or [key])
    if path:
        args_v = next((t[3] for t in TOOLS if cmd in t[0]), ['--version'])
        out['have'] = tool_version(path, args_v) or path
        out['path'] = path
        if not force:
            out['cmd'] = ''
            return out
    out['note'] = r.get('note', '')
    for w in r.get('prefer') or ['pm', 'npm', 'pip', 'mac', 'unix', 'ps']:
        if w in ('pm', 'brew', 'win') and pm:
            if w == 'brew' and pm != 'brew':
                continue
            if w == 'win' and pm != 'winget':
                continue
            names = r.get(pm) or (r.get('linux') if pm in LINUX_PMS else None)
            if names:
                out.update(cmd=pm_line(pm, names.split(), '' if pm in ('brew', 'winget', 'choco', 'scoop') else sudo), how=pm)
                return out
        elif w == 'npm' and r.get('npm') and shutil.which('npm'):
            out.update(cmd=npm_line(r['npm'], sudo), how='npm')
            return out
        elif w == 'pip' and r.get('pip'):
            line, how = pip_line(r['pip'], pm, sudo)
            out.update(cmd=line, how=how)
            return out
        elif w == 'mac' and r.get('mac') and system == 'mac':
            out.update(cmd=r['mac'], how='macOS')
            if 'xcode-select' in r['mac']:
                out['note'] = 'A window opens on the Mac itself: press Install there. It brings git, make and a C compiler.'
            return out
        elif w == 'unix' and r.get('unix') and not WINDOWS:
            out.update(cmd=r['unix'], how='its installer')
            return out
        elif w == 'ps' and r.get('ps') and WINDOWS:
            out.update(cmd='powershell -NoProfile -ExecutionPolicy Bypass -Command "%s"' % r['ps'], how='its installer')
            return out
    if r.get('npm') and not shutil.which('npm'):
        raise ValueError('%s comes from npm, which isn’t installed here. Get it first: get node' % key)
    if system == 'mac' and not pm and r.get('brew'):
        raise ValueError(NO_BREW % key)
    raise ValueError(r.get('note') or ('This doesn’t know how to install %s on this computer%s.' % (key, (' (it has %s)' % pm) if pm else '')))


# ---------------------------------------------------------------------------
# A Wisp server on this computer, for the console's Proxy
# ---------------------------------------------------------------------------
# It listens on 127.0.0.1, which only this computer can reach. The Worker has a
# wss:// address for it; for each connection there it sends "wisp-open", and a
# WispLink connects out to the Worker and to the server here, and passes the
# messages on. Only to a port where a Wisp server was found: one that printed
# where it listens in a terminal here, or that the console's "wisp" asked about.
WISP_SAYS = re.compile(r'listen|running|serving|start|server|ready|wisp|port\b|://', re.I)
WISP_PORT = re.compile(r'(?::|\bport[ =:]+|\bon )(\d{3,5})\b(?!\.\d)', re.I)   # (not the 127 of an address)
ANSI_MOVE = re.compile(r'\x1b\[[0-9;?]*[A-HJKfd]')   # to another place on the screen: as good as a new line
ANSI = re.compile(r'\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\^_])')


def wisp_check(port, timeout=3.0):
    """Where a Wisp server answers on this port: {host, path}. {} when something
    else does, None when nothing does."""
    there = False
    for host in ('127.0.0.1', '::1'):
        for path in ('/', '/wisp/'):
            try:
                ws = WebSocket.connect('ws://%s:%d%s' % ('[%s]' % host if ':' in host else host, port, path), timeout=timeout)
            except WSError:
                there = True
                continue
            except (OSError, ValueError) as e:
                there = there or isinstance(e, socket.timeout)
                break
            there = True
            try:
                ws.sock.settimeout(timeout)
                m = ws.message()
            except (OSError, WSError):
                m = None
            ws.close()
            # Its first message is about the connection itself (stream 0): how much
            # it takes at once (CONTINUE, 3) or, in version 2, what it can do (INFO, 5).
            if m and m[0] == 2 and len(m[1]) >= 5 and m[1][0] in (3, 5) and m[1][1:5] == bytes(4):
                return {'host': host, 'path': path}
    return {} if there else None


def port_free(host, port):
    """Nothing listens there any more. Found out without connecting, which the server would print."""
    def taken(at, again):
        try:
            with socket.socket(socket.AF_INET6 if ':' in at else socket.AF_INET, socket.SOCK_STREAM) as k:
                if again:
                    k.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                k.bind((at, port))
        except OSError as e:
            return at == host or e.errno == errno.EADDRINUSE
    if WINDOWS or sys.platform.startswith('linux'):
        return not taken(host, not WINDOWS)
    # A Mac: connections that a server closed hold its port for a while after it ended. SO_REUSEADDR
    # looks past those, but also past a server that listens on all addresses, so these are asked too.
    return not taken(host, False) or not any(taken(at, True) for at in (host, '0.0.0.0', '::'))


def wisp_start(kind='', port=0):
    """The command that starts a Wisp server on this computer, as you'd type it."""
    def free(p):
        while not port_free('127.0.0.1', p):
            p += 1
        return p
    if kind != 'python':
        if which_first(['npx'])[0]:
            return 'npx -y @mercuryworkshop/wisp-js --port %d' % (port or free(WISP_PORTS[0]))
        if kind == 'node':
            raise ValueError('Node isn’t installed here. Get it first: get node')
    port = port or free(WISP_PORTS[1])
    if WINDOWS:
        return 'py -m pip install -q wisp-python; py -m wisp.server --port %d' % port
    # In a folder of its own: a system's Python doesn't take packages from pip any more.
    home = os.path.expanduser('~/.saints-wisp')
    run = '~/.saints-wisp/bin/python -m wisp.server --port %d' % port
    if os.path.isdir(os.path.join(home, 'lib')) and glob.glob(os.path.join(glob.escape(home), 'lib/python*/site-packages/wisp/server')):
        return run
    for c in ['python3.%d' % n for n in range(16, 10, -1)] + ['python3', 'python']:
        p = find_cmd(c)
        if p and run_quiet([p, '-c', 'import sys; print(sys.version_info >= (3, 11))'], 8).strip() == 'True':
            return '%s -m venv ~/.saints-wisp && ~/.saints-wisp/bin/pip install -q wisp-python && %s' % (c, run)
    raise ValueError(('Python’s Wisp server needs Python 3.11 or newer, and this computer has %s. ' % platform.python_version() if kind == 'python'
                      else 'A Wisp server needs Node, or Python 3.11 or newer. ') + 'Get Node: get node')


def listeners(port):
    """The processes that listen on this port here (of those this user may see)."""
    if WINDOWS:
        return []
    if not sys.platform.startswith('linux'):
        said = run_quiet([shutil.which('lsof') or '/usr/sbin/lsof', '-nP', '-t', '-iTCP:%d' % port, '-sTCP:LISTEN'], 10)
        return [int(p) for p in said.split() if p.isdigit()]
    want = set()
    for f in ('/proc/net/tcp', '/proc/net/tcp6'):
        try:
            with open(f) as h:
                for r in (line.split() for line in h.read().splitlines()[1:]):
                    if r[3] == '0A' and int(r[1].rsplit(':', 1)[1], 16) == port:
                        want.add('socket:[%s]' % r[9])
        except (OSError, ValueError, IndexError):
            pass
    pids = []
    for d in glob.glob('/proc/[0-9]*/fd') if want else []:
        try:
            if any(os.readlink(os.path.join(d, n)) in want for n in os.listdir(d)):
                pids.append(int(d.split('/')[2]))
        except OSError:
            continue
    return pids


def mac_args(raw):
    """The arguments in what macOS answers to KERN_PROCARGS2: how many, the
    program's path, zeros, then each of them (and after them the environment)."""
    n = struct.unpack('i', raw[:4])[0]
    rest = raw[4:].split(b'\0', 1)[1].lstrip(b'\0')
    return [a.decode('utf-8', 'surrogateescape') for a in rest.split(b'\0')[:n]]


def program_of(pid):
    """What this process was started with, and in which folder: (args, folder)."""
    if sys.platform.startswith('linux'):
        try:
            with open('/proc/%d/cmdline' % pid, 'rb') as f:
                args = [os.fsdecode(a) for a in f.read().split(b'\0')[:-1]]
            return args, os.readlink('/proc/%d/cwd' % pid)
        except OSError:
            return [], ''
    args = []
    try:
        import ctypes
        libc, mib, size = ctypes.CDLL(None), (ctypes.c_int * 3)(1, 49, pid), ctypes.c_size_t(0)   # CTL_KERN, KERN_PROCARGS2
        if libc.sysctl(mib, 3, None, ctypes.byref(size), None, 0) == 0 and size.value > 4:
            buf = ctypes.create_string_buffer(size.value)
            if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) == 0:
                args = mac_args(buf.raw[:size.value])
    except (OSError, AttributeError, ImportError, IndexError, struct.error):
        pass
    if not args:
        args = run_quiet(['ps', '-ww', '-o', 'args=', '-p', str(pid)]).split()
    cwd = re.findall(r'^n(/.*)$', run_quiet([shutil.which('lsof') or '/usr/sbin/lsof', '-a', '-p', str(pid), '-d', 'cwd', '-Fn'], 10), re.M)
    return args, cwd[0] if cwd else ''


def wisp_kind(args):
    """Node's or Python's; and is it started with nothing but where it listens?
    (Then the usual command does the same, should this one stop working.)"""
    kind = 'python' if any(a == 'wisp.server' or a.endswith('wisp/server/__main__.py') for a in args) else 'node'
    rest = args[args.index('wisp.server') + 1:] if 'wisp.server' in args else args[2:] if os.path.basename((args or [''])[0]) == 'node' else args[1:]
    plain, i = True, 0
    while i < len(rest):
        a = rest[i].split('=', 1)
        plain = plain and a[0] in ('--port', '-p', '--host', '-H')
        i += 1 if len(a) > 1 else 2
    return kind, plain


class WispLink:
    """One connection from a proxy to the Wisp server here, by way of the Worker."""

    def __init__(self, agent):
        self.agent = agent
        self.local = self.remote = None
        self.cond = threading.Condition()
        self.sent = self.acked = 0
        self.acks = False                     # does the proxy say what it has received?
        self.room, self.at = WISP_BURST, time.time()
        self.closed = False

    def run(self, cid, proto):
        a = self.agent
        try:
            self.local = a.wisp_dial(proto)
            self.remote = WebSocket.connect(a.ws_url + '/term/wisp?c=' + cid, a.auth)
            if not self.local:
                self.remote.close(1013)
                return
            with a.wlock:
                if len(a.links) >= WISP_LINKS_MAX:
                    raise WSError('too many connections at once')
                a.links.add(self)
            threading.Thread(target=self.back, daemon=True).start()
            while True:
                m = self.remote.message()
                if m is None:
                    break
                if m[0] == 1:
                    with self.cond:
                        self.acks = True
                        self.acked += int(m[1][1:] or 0)
                        self.cond.notify_all()
                    continue
                a.last_active = time.time()
                self.local._send(2, m[1])
        except (OSError, WSError, ValueError) as e:
            if not self.remote:
                log('a connection to the Wisp server here didn’t work: %s' % why(e))
        finally:
            self.close()

    def back(self):
        try:
            while True:
                m = self.local.message()
                if m is None:
                    break
                if m[0] == 2:
                    self.wait(len(m[1]))
                    self.agent.last_active = time.time()
                    self.remote._send(2, m[1])
        except (OSError, WSError):
            pass
        finally:
            self.close()

    def wait(self, n):
        # The Worker can't say when a proxy is slower than this computer: what it
        # can't pass on it would have to keep, and that isn't much.
        with self.cond:
            now = time.time()
            self.room, self.at = min(WISP_BURST, self.room + (now - self.at) * WISP_RATE), now
            while not self.closed and (self.sent - self.acked > WISP_WINDOW if self.acks else self.room < 0):
                self.cond.wait(0.5 if self.acks else min(0.5, -self.room / WISP_RATE + 0.005))
                now = time.time()
                self.room, self.at = min(WISP_BURST, self.room + (now - self.at) * WISP_RATE), now
            self.room -= n
            self.sent += n

    def close(self):
        with self.cond:
            if self.closed:
                return
            self.closed = True
            self.cond.notify_all()
        with self.agent.wlock:
            self.agent.links.discard(self)
        for ws in (self.local, self.remote):
            if ws:
                ws.close()


# ---------------------------------------------------------------------------
# The agent: one connection to the Worker, many terminals
# ---------------------------------------------------------------------------
class Agent:
    def __init__(self, cfg, no_pty=False, no_shell=False, no_lan=False, no_wisp=False, cloud=None):
        self.cfg, self.no_pty, self.no_shell, self.no_lan, self.no_wisp = cfg, no_pty, no_shell, no_lan, no_wisp
        self.cloud = cloud   # the cloud computer: {url, box, token, idle, ping}; None on your own computer
        self.ws = None
        self.sessions = {}
        self.slock = threading.Lock()
        self.last_heard = time.time()
        self.last_active = time.time()
        self.stop = False
        self.stopping = False
        self.ws_url = re.sub(r'^http', 'ws', cfg.get('server', '').rstrip('/'))
        self.auth = {'Authorization': 'Bearer %s.%s' % (cfg.get('id'), cfg.get('key'))}
        self.wisps = {}          # the Wisp servers here: port → {host, path, port, sid (of the terminal it was started in), at}
        self.wisp_url = ''       # their address on the Worker
        self.links = set()
        self.wlock = threading.RLock()
        self.trying, self.not_wisp, self.told = set(), {}, {}
        # Those to keep running until they're shut down: port → {port, kind, cmd, cwd, plain,
        # sid, tries, next}. Kept on disk, or by the cloud Worker for the cloud computer.
        self.keeps = {}
        self.keep_file = ''
        self.tell = threading.Lock()
        self.met = False         # has it been connected yet?
        self.coffee = None       # keeps a Mac awake while one runs (caffeinate)

    def send(self, obj, wait=-1):
        ws = self.ws
        if not ws:
            return False
        try:
            ws.send_json(obj, wait)
            return True
        except (OSError, WSError):
            return False

    def forget(self, s):
        with self.slock:
            if self.sessions.get(s.sid) is s:
                del self.sessions[s.sid]

    def hello(self):
        ips = []
        for ip, _ in local_networks():
            ips.append(ip)
        osname = platform.system()
        if MAC:
            osname = 'macOS ' + platform.mac_ver()[0]
        elif sys.platform.startswith('linux'):
            try:
                with open('/etc/os-release') as f:
                    m = re.search(r'^PRETTY_NAME="?([^"\n]+)', f.read(), re.M)
                    if m:
                        osname = m.group(1)
            except OSError:
                pass
        else:
            osname = osname + ' ' + platform.release()
        try:
            user = getpass.getuser()
        except Exception:
            user = ''
        pty_ok = (not WINDOWS and not self.no_pty)
        if WINDOWS:
            try:
                import winpty  # noqa: F401
                pty_ok = True
            except ImportError:
                pass
        self.send({'t': 'hello', 'v': VERSION, 'host': socket.gethostname(), 'os': osname, 'user': user, 'shell': os.path.basename(login_shell()),
                   'pty': pty_ok and not self.no_shell, 'ips': [] if self.cloud else ips, 'cloud': bool(self.cloud)})

    def handle(self, m):
        t, c, sid = m.get('t'), m.get('c'), str(m.get('sid') or '')[:40]
        if t in ('open', 'in', 'attach', 'size', 'ask'):
            self.last_active = time.time()
        if t == 'ask':
            threading.Thread(target=self.answer, args=(m,), daemon=True).start()
            return
        if t == 'wisp-open':
            cid = str(m.get('id') or '')
            if not self.no_wisp and re.fullmatch(r'[a-f0-9]{32}', cid):
                threading.Thread(target=WispLink(self).run, args=(cid, str(m.get('p') or '')[:60]), daemon=True).start()
            return
        if t == 'wisp':
            self.wisp_named(str(m.get('url') or '')[:300], bool(m.get('drop')))
            return
        if t == 'shutdown':
            threading.Thread(target=self.cloud_stop, args=(bool(m.get('save')), 'the console asked'), daemon=True).start()
            return
        if t == 'detach':
            with self.slock:
                for s in self.sessions.values():
                    if s.client == c:
                        s.detach()
            return
        if t == 'list':
            with self.slock:
                items = [{'sid': s.sid, 'cmd': s.cmd, 'started': int(s.started), 'attached': bool(s.client)} for s in self.sessions.values() if s.alive]
            self.send({'t': 'sessions', 'c': c, 'list': items})
            return
        if not sid:
            return
        with self.slock:
            s = self.sessions.get(sid)
        if t == 'open':
            if self.no_shell:
                self.send({'t': 'err', 'c': c, 'sid': sid, 'error': 'Terminals are turned off on this computer (--no-shell).'})
                return
            if s:
                s.attach(c)
                return
            with self.slock:
                n = sum(1 for x in self.sessions.values() if x.alive)
            if n >= SESSIONS_MAX:
                self.send({'t': 'err', 'c': c, 'sid': sid, 'error': 'This computer has %d terminals open already. Close one (exit).' % n})
                return
            cmd = str(m.get('cmd') or '')[:2000]
            try:
                s = Session(self, sid, c, m.get('cols'), m.get('rows'), cmd)
            except Exception as e:  # noqa: BLE001 (any reason a shell can't start)
                self.send({'t': 'err', 'c': c, 'sid': sid, 'error': 'The shell didn’t start: %s' % e})
                return
            with self.slock:
                self.sessions[sid] = s
            log('terminal %s opened from the console%s' % (sid[:6], (': ' + cmd) if cmd else ''))
            self.send({'t': 'opened', 'c': c, 'sid': sid, 'mode': s.mode})
        elif t == 'attach':
            if s and s.alive:
                s.attach(c)
            else:
                self.send({'t': 'gone', 'c': c, 'sid': sid})
        elif not s or s.client != c:
            return
        elif t == 'in':
            s.write(str(m.get('d') or ''))
        elif t == 'size':
            s.resize(m.get('cols'), m.get('rows'))
        elif t == 'ack':
            s.ack(m.get('n'))
        elif t == 'close':
            if self.wisp_in(s):   # (its Wisp server is shut down with wisp stop)
                s.detach()
            else:
                s.kill()

    def here(self, args):
        """Where the console asking is on this computer's networks; refused when it isn't on them."""
        if self.cloud:
            raise ValueError('The cloud computer is in a data center: it can\u2019t see your Wi-Fi.')
        at = browser_here(args.get('ice'))
        if not at:
            raise ValueError(LAN_BLOCKED if lan_blocked() else NOT_HERE)
        return at

    def answer(self, m):
        op, args = m.get('op'), m.get('args') or {}
        try:
            if op == 'scan':
                if self.no_lan:
                    raise ValueError('Scanning is turned off on this computer (--no-lan).')
                at = self.here(args)
                log('scanning %s for the console at %s' % (at['net'], at['ip']))
                result = scan(args, at)
            elif op == 'near':
                at = None if self.no_lan or self.cloud else browser_here(args.get('ice'))
                result = {'near': bool(at), **({'ip': at['ip'], 'me': at['me'], 'net': str(at['net'])} if at else {})}
                if not at and not self.no_lan and lan_blocked():
                    result['blocked'] = LAN_BLOCKED
            elif op == 'http':
                if self.no_lan:
                    raise ValueError('Requests to devices are turned off on this computer (--no-lan).')
                self.here(args)
                result = lan_request(args)
                log('request to %s (%s)' % (result.get('url'), result.get('status')))
            elif op == 'sessions':
                with self.slock:
                    result = [{'sid': s.sid, 'cmd': s.cmd, 'started': int(s.started), 'attached': bool(s.client)} for s in self.sessions.values() if s.alive]
            elif op == 'info':
                result = {'v': VERSION, 'host': socket.gethostname(), 'python': platform.python_version(), 'networks': [str(n) for _, n in local_networks()]}
            elif op == 'tools':
                result = tools()
            elif op == 'plan':
                result = plan(args)
            elif op in ('wisp', 'wisp-stop'):
                if self.no_wisp:
                    raise ValueError('Wisp servers are turned off on this computer (--no-wisp).')
                result = self.wisp_stop() if op == 'wisp-stop' else self.wisp_state(args)
            elif op == 'save':
                if not self.cloud:
                    raise ValueError('Only the cloud computer saves itself: your own computer keeps its files anyway.')
                result = self.cloud_save()
            else:
                raise ValueError('unknown')
            self.send({'t': 'answer', 'id': m.get('id'), 'ok': True, 'result': result})
        except Exception as e:  # noqa: BLE001 (any failure goes back as text)
            self.send({'t': 'answer', 'id': m.get('id'), 'ok': False, 'error': str(e)[:500] or e.__class__.__name__})

    # -- Wisp servers --
    def wisp_spotted(self, port, s):
        with self.wlock:
            if port in self.trying or len(self.trying) >= 4 or time.time() < self.not_wisp.get(port, 0):
                return
            self.trying.add(port)
        threading.Thread(target=self.wisp_try, args=(port, s), daemon=True).start()

    def wisp_try(self, port, s):
        # (It may say so a moment before it does listen.)
        try:
            until = time.time() + 20
            while s.alive and not self.stop and time.time() < until:
                at = wisp_check(port)
                if at:
                    self.wisp_found(port, at, s)
                    return
                if at is not None:
                    self.not_wisp[port] = time.time() + 5
                    return
                time.sleep(0.4)
        finally:
            with self.wlock:
                self.trying.discard(port)

    def wisp_found(self, port, at, s=None):
        with self.wlock:
            was = self.wisps.get(port) or {}
            if s and was.get('sid') == s.sid and not was.get('halt'):
                return   # (it only printed its port again)
            sid = s.sid if s else was.get('sid') or (self.keeps.get(port) or {}).get('sid') or ''
            self.wisps[port] = dict(at, port=port, sid=sid if sid in self.sessions else '', at=time.time() if s or not was else was['at'])
        if not was:
            log('a Wisp server is running here on port %d' % port)
        self.wisp_tell()
        if s:
            self.wisp_say(port, s)
            self.wisp_keep(port, s)

    def wisp_say(self, port, s, new=False):
        # In the terminal it was started in, under what it printed itself.
        with self.wlock:
            url = self.wisp_url
            if not url or (not new and time.time() - self.told.get((port, s.sid), 0) < 8):
                return
            self.told[(port, s.sid)] = time.time()
        s.say('\r\n\x1b[1;32m● %s\x1b[0m Use this address in the Proxy instead of 127.0.0.1:%d:\r\n\r\n\x1b[1m%s\x1b[0m\r\n\r\n'
              '\x1b[2mIt runs until you shut it down, also with this terminal closed. Whoever has the address can browse through this computer’s internet.\x1b[0m\r\n\r\n'
              % ('Your Wisp server has a new address.' if new else 'Your Wisp server is online.', port, url))

    def wisp_named(self, url, drop):
        with self.wlock:
            was, self.wisp_url = self.wisp_url, url
            mine = [(w['port'], w['sid']) for w in self.wisps.values() if w['sid']]
        if drop:   # the old address was given up: whoever used it is cut off
            self.wisp_drop()
        if url and url != was:
            for port, sid in mine:
                s = self.sessions.get(sid)
                if s and s.alive:
                    self.wisp_say(port, s, bool(was))

    def wisp_drop(self):
        with self.wlock:
            links = list(self.links)
        for k in links:
            threading.Thread(target=k.close, daemon=True).start()

    def wisp_list(self):
        with self.wlock:
            return [{'port': w['port'], 'sid': w['sid'], 'at': int(w['at'] * 1000)} for w in sorted(self.wisps.values(), key=lambda w: -w['at'])]

    def wisp_tell(self):
        self.send({'t': 'wisp', 'list': self.wisp_list()})

    def wisp_dial(self, proto):
        """A connection to the Wisp server started last, or None."""
        with self.wlock:
            wisps = sorted(self.wisps.values(), key=lambda w: -w['at'])
        for w in wisps:
            try:
                return WebSocket.connect('ws://%s:%d%s' % ('[%s]' % w['host'] if ':' in w['host'] else w['host'], w['port'], w['path']),
                                         {'Sec-WebSocket-Protocol': proto} if proto else None, timeout=5)
            except (OSError, WSError):
                if port_free(w['host'], w['port']) or wisp_check(w['port']) == {}:   # (or it was only busy)
                    self.wisp_gone(w)
        return None

    def wisp_gone(self, w):
        with self.wlock:
            if self.wisps.get(w['port']) is not w:
                return
            del self.wisps[w['port']]
        log('the Wisp server on port %d has stopped' % w['port'])
        s = self.sessions.get(w['sid'])
        if s and s.detached_at:   # its terminal stayed open for it: from now on, only as long as any other
            s.detached_at = time.time()
        if time.time() - w.get('halt', 0) < 30:
            self.wisp_unkeep([w['port']])   # Ctrl+C in its terminal: you ended it
        elif w['port'] in self.keeps and not self.stopping:
            log('…by itself: starting it again')
            if s and not s.again:
                s.say('\r\n\x1b[2mThe Wisp server ended by itself, so it’s started again, in the background. “wisp stop” in the shell shuts it down.\x1b[0m\r\n')
        self.wisp_tell()

    # -- …kept running until it's shut down --
    def wisp_halt(self, s):
        with self.wlock:
            for w in self.wisps.values():
                if w['sid'] == s.sid:
                    w['halt'] = time.time()

    def wisp_keep(self, port, s):
        """From now on it runs until it's shut down (wisp stop, or Ctrl+C in its terminal)."""
        with self.wlock:
            k = self.keeps.get(port)
            if k and s.again:
                k['sid'] = s.sid
                return
            k = self.keeps[port] = {'port': port, 'kind': 'python' if 'wisp.server' in s.cmd else 'node', 'cmd': '', 'cwd': '', 'plain': True, 'sid': s.sid}
        self.keep_save()

        def look():   # with what was it started? (asking takes a moment)
            args, cwd = [], ''
            for pid in listeners(port)[:1]:
                args, cwd = program_of(pid)
            kind, plain = wisp_kind(args) if args else (k['kind'], True)
            cmd = s.cmd if 'wisp' in s.cmd and str(port) in s.cmd else ' '.join(shlex.quote(a) for a in args)
            if not cmd or len(cmd) > 2000:
                return
            with self.wlock:
                if self.keeps.get(port) is not k:   # shut down in the meantime
                    return
                k.update(kind=kind, plain=plain, cmd=cmd, cwd=cwd)
            self.keep_save()
        threading.Thread(target=look, daemon=True).start()

    def wisp_unkeep(self, ports=None):
        with self.wlock:
            gone = [self.keeps.pop(p) for p in list(self.keeps) if ports is None or p in ports]
        if gone:
            self.keep_save()
        for k in gone:   # one on its way up
            s = self.sessions.get(k.get('sid') or '')
            if s and s.again and k['port'] not in self.wisps:
                s.kill()
        return gone

    def keep_list(self):
        with self.wlock:
            return [{x: k[x] for x in ('port', 'kind', 'cmd', 'cwd', 'plain')} for k in self.keeps.values()]

    def keep_save(self):
        if self.cloud:
            threading.Thread(target=self.cloud_tell, daemon=True).start()
        elif self.keep_file:
            with self.tell:
                try:
                    save_config(self.keep_file, {'wisp': self.keep_list()})
                except OSError as e:
                    log('couldn’t write %s: %s' % (self.keep_file, e))

    def keep_load(self, keep):
        for k in keep if isinstance(keep, list) else []:
            try:
                port = int(k['port'])
                if 0 < port < 65536 and len(self.keeps) < 8:
                    self.keeps[port] = {'port': port, 'kind': 'python' if k.get('kind') == 'python' else 'node', 'cmd': str(k.get('cmd') or '')[:2000],
                                        'cwd': str(k.get('cwd') or '')[:1000], 'plain': bool(k.get('plain', True)), 'sid': ''}
            except (KeyError, TypeError, ValueError, AttributeError):
                continue

    def wisp_again(self, k):
        """Starts one again that ended without being shut down."""
        port, now = k['port'], time.time()
        w = self.wisps.get(port)
        if w:
            if k.get('tries') and now - w['at'] > 60:
                k['tries'] = 0
            return
        if self.stopping or self.no_shell or now < k.get('next', 0):
            return
        s = self.sessions.get(k.get('sid') or '')
        trying = s and s.again and s.alive
        if trying and now - s.started < 10:
            return
        if not port_free('127.0.0.1', port):
            at = wisp_check(port, 2.0)
            if at:
                self.wisp_found(port, at)
            else:
                k['next'] = now + 10   # (something else has the port, or it isn't ready)
            return
        if trying:
            if now - s.started > WISP_STARTS_S:
                s.kill()
            return
        n = k['tries'] = k.get('tries', 0) + 1
        k['next'] = now + WISP_AGAIN_S[min(n, len(WISP_AGAIN_S)) - 1]
        wide_path()
        try:
            cmd = k['cmd']
            if not cmd or (k['plain'] and n % 2 == 0):   # as it was, then the usual way
                cmd = wisp_start(k['kind'], port)
            elif k['cwd'] and os.path.isdir(k['cwd']) and k['cwd'] != os.path.expanduser('~'):
                cmd = 'cd %s && %s' % (shlex.quote(k['cwd']), cmd)
            s = Session(self, os.urandom(12).hex(), None, 100, 30, cmd, again=n)
        except (ValueError, OSError) as e:
            log('the Wisp server on port %d can’t be started again: %s' % (port, e))
            return
        with self.wlock:
            if self.keeps.get(port) is not k:
                s.kill()
                return
            k['sid'] = s.sid
        with self.slock:
            self.sessions[s.sid] = s
        log('starting the Wisp server on port %d again (try %d)' % (port, n))

    def stay_awake(self):
        # A Mac that goes to sleep is off the internet, and the server with it.
        if not MAC or self.coffee is False:
            return
        want = bool(self.wisps or any(k.get('tries', 0) < 10 for k in self.keeps.values()))
        if want and (not self.coffee or self.coffee.poll() is not None):
            try:
                self.coffee = subprocess.Popen([shutil.which('caffeinate') or '/usr/bin/caffeinate', '-i', '-s', '-w', str(os.getpid())],
                                               stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                log('this Mac stays awake while a Wisp server runs')
            except OSError:
                self.coffee = False
        elif not want and self.coffee:
            self.coffee.terminate()
            self.coffee.wait()
            self.coffee = None

    def wisp_in(self, s):
        with self.wlock:
            return any(w['sid'] == s.sid for w in self.wisps.values())

    def wisp_state(self, args):
        """What runs here (also one started outside the console), or how to start one."""
        port, kind = int(args.get('port') or 0), str(args.get('kind') or '')
        with self.wlock:
            known = set(self.wisps)
        for p in dict.fromkeys(([port] if port else []) + list(WISP_PORTS)):
            if 0 < p < 65536 and p not in known and not port_free('127.0.0.1', p):
                at = wisp_check(p, 2.0)
                if at:
                    self.wisp_found(p, at)
        out = {'url': self.wisp_url, 'list': self.wisp_list()}
        if args.get('start') and not out['list']:
            self.wisp_unkeep()   # (one that isn't up: the new one takes its place)
            wide_path()          # (started at login, it wouldn't find Homebrew's npx)
            out['cmd'] = wisp_start(kind, port)
        return out

    def wisp_stop(self):
        """Shuts them all down: the ones started in a terminal here, and any other that was found."""
        with self.wlock:
            wisps = list(self.wisps.values())
        down = {k['port'] for k in self.wisp_unkeep()} - {w['port'] for w in wisps}

        def up(w):
            return not port_free(w['host'], w['port'])

        def wait(s, some):
            until = time.time() + s
            while time.time() < until and any(up(w) for w in some):
                time.sleep(0.2)
        mine = [(w, s) for w, s in ((w, self.sessions.get(w['sid'])) for w in wisps) if s and s.alive]
        for w, s in mine:
            s.write('\x03')
        wait(5, [w for w, s in mine])
        for w, s in mine:
            if up(w) and s.alive and (s.again or WINDOWS):
                s.kill()
        wait(2, [w for w, s in mine])
        for sig in () if WINDOWS else (signal.SIGINT, signal.SIGTERM, signal.SIGKILL):   # in the background there, without a terminal, or started elsewhere
            rest = [w for w in wisps if up(w) and wisp_check(w['port'], 1.5)]
            for w in rest:
                for pid in listeners(w['port']):
                    try:
                        os.kill(pid, sig)
                    except OSError:
                        pass   # (not this user's)
            wait(3, rest)
        for w in wisps:
            if not up(w):
                self.wisp_gone(w)
        self.wisp_unkeep()
        return {'stopped': [w['port'] for w in wisps if w['port'] not in self.wisps] + sorted(down), 'left': [w['port'] for w in wisps if w['port'] in self.wisps]}

    def wisp_watch(self):
        beat = 0
        while not self.stop:
            time.sleep(3)
            try:
                for w in list(self.wisps.values()):
                    if port_free(w['host'], w['port']):
                        self.wisp_gone(w)
                for k in list(self.keeps.values()) if self.met else []:
                    self.wisp_again(k)
                self.stay_awake()
            except Exception as e:  # noqa: BLE001 (this goes on whatever happens: servers depend on it)
                log('looking after the Wisp servers: %s' % why(e))
            if time.time() - beat > 25:   # so nothing on the way forgets a connection that is quiet
                beat = time.time()
                for k in list(self.links):
                    try:
                        k.remote._send(0x9, b'', 1)
                    except (OSError, WSError):
                        k.close()

    # -- the cloud computer --
    def cloud_post(self, path, timeout=30, **more):
        c = self.cloud
        return post_json(c['url'] + path, dict(more, box=c['box'], token=c['token']), timeout=timeout)

    def cloud_tell(self):
        # "In use", and the Wisp servers to keep running: with any, the cloud Worker
        # starts this computer again when it stopped without being told to.
        try:
            with self.tell:
                self.cloud_post('/ping', wisp=self.keep_list())
            return True
        except Exception as e:  # noqa: BLE001 (it is told again in a few minutes)
            log('the cloud Worker didn’t answer: %s' % e)
            return False

    def cloud_save(self):
        log('saving the files (a snapshot of the disk)…')
        status, d = self.cloud_post('/save', timeout=900)
        if status != 200 or not d.get('ok'):
            raise ValueError(d.get('error') or 'The cloud Worker said %d.' % status)
        log('saved (%s bytes)' % d.get('size', '?'))
        return {'size': d.get('size'), 'at': int(time.time() * 1000)}

    def cloud_stop(self, save, why, back=False):
        """back: it isn't meant to stop, so the cloud Worker starts it again when a Wisp server ran."""
        if self.stopping:
            return
        self.stopping = True
        log('stopping: %s' % why)
        if not back:
            self.cloud_let_go()
        with self.slock:
            live = list(self.sessions.values())
        for s in live:
            s.kill()
        if save and self.cloud:
            try:
                self.cloud_save()
            except Exception as e:  # noqa: BLE001 (stop anyway)
                log('couldn’t save: %s' % e)
        self.stop = True
        ws = self.ws
        if ws:
            try:
                ws.close()
            except (OSError, WSError):
                pass

    def cloud_let_go(self):
        with self.wlock:
            self.keeps.clear()
        for _ in range(3):   # (it has to know, or it starts this computer again)
            if self.cloud_tell():
                return
            time.sleep(2)

    def cloud_keeper(self):
        # The cloud Worker stops a computer nobody uses; this says it's in use,
        # until nothing has happened for a while: then it saves and stops. With a
        # Wisp server running it doesn't stop.
        c = self.cloud
        self.cloud_tell()
        while not self.stop:
            time.sleep(c['ping'])
            if self.stop:
                return
            if self.wisps:
                self.last_active = time.time()
            if time.time() - self.last_active > c['idle']:
                self.cloud_stop(True, 'nothing happened for %d minutes' % round(c['idle'] / 60))
                return
            self.cloud_tell()

    def reaper(self):
        while not self.stop:
            time.sleep(30)
            now = time.time()
            with self.slock:
                old = [s for s in self.sessions.values() if s.detached_at and now - s.detached_at > KEEP_DETACHED_S and not self.wisp_in(s)]
            for s in old:
                log('terminal %s closed: nobody looked at it for %d minutes' % (s.sid[:6], KEEP_DETACHED_S // 60))
                s.kill()

    def heartbeat(self, ws):
        # Looked at every few seconds, so a computer that slept is back soon after it wakes.
        asked = 0
        while not self.stop and self.ws is ws:
            time.sleep(5)
            if self.ws is not ws:
                return
            now = time.time()
            if now - self.last_heard > QUIET_S:
                log('the connection went quiet; connecting again')
                self.wisp_drop()   # (theirs went the same way)
                ws.close()
                return
            if now - asked >= 20:
                asked = now
                self.send({'t': 'ping'}, 4)

    def run(self):
        threading.Thread(target=self.reaper, daemon=True).start()
        if self.cloud:
            threading.Thread(target=self.cloud_keeper, daemon=True).start()
        if not self.no_wisp:
            threading.Thread(target=self.wisp_watch, daemon=True).start()
        server = self.cfg['server'].rstrip('/')
        url = self.ws_url + '/term/agent'
        delay = 1
        first = True
        while not self.stop:
            try:
                ws = WebSocket.connect(url, self.auth)
            except WSError as e:
                if e.status in (401, 403):
                    log('the Worker said no: %s' % (e.body or e))
                    if self.cloud:
                        self.cloud_let_go()
                        return 2
                    log('pair this computer again: python3 %s --pair CODE   (the code comes from “agent add” in the shell)' % os.path.basename(sys.argv[0]))
                    return 2
                log('can’t connect (%s); trying again in %ds' % (e, delay))
                time.sleep(delay + random.random())
                delay = min(60, delay * 2)
                continue
            except (OSError, ssl.SSLError) as e:
                log('can’t connect (%s); trying again in %ds' % (why(e), delay))
                time.sleep(delay + random.random())
                delay = min(60, delay * 2)
                continue
            self.ws, self.last_heard, delay, self.met = ws, time.time(), 1, True
            log(('connected to %s as “%s”. Open the shell in the console and type: ssh' if first else 'connected again to %s (“%s”)') % (server, self.cfg.get('name', '')))
            if first and not self.no_lan:
                threading.Thread(target=lambda: lan_blocked() and log(LAN_BLOCKED), daemon=True).start()
            first = False
            self.hello()
            if self.wisps:
                self.wisp_tell()
            threading.Thread(target=self.heartbeat, args=(ws,), daemon=True).start()
            # Terminals that were open come back to whoever opens them again.
            try:
                while True:
                    text = ws.recv()
                    if text is None:
                        break
                    self.last_heard = time.time()
                    try:
                        m = json.loads(text)
                    except ValueError:
                        continue
                    if isinstance(m, dict) and m.get('t') != 'pong':
                        self.handle(m)
            except (OSError, WSError):
                pass
            code = getattr(ws, 'close_code', None)
            self.ws = None
            ws.close()
            with self.slock:
                for s in self.sessions.values():
                    s.detach()
            if code == 4001:
                log('this computer was removed in the console (agent remove). Pair it again to use it.')
                if self.cloud:
                    self.cloud_let_go()
                else:
                    self.wisp_unkeep()
                return 3
            if code == 4000:
                # Two copies would take the connection from each other every second,
                # and a new shell would open each time.
                log('a newer cloud computer was started in its place: this one stops' if self.cloud
                    else 'another copy of this agent has connected from this computer (it may start by itself at login): this one stops')
                return 0
            if self.stop:
                break
            log('disconnected; connecting again')
            time.sleep(1 + random.random())
        return 0


# ---------------------------------------------------------------------------
# Starting it when you log in
# ---------------------------------------------------------------------------
def install(cfg_path):
    script = os.path.abspath(sys.argv[0])
    py = sys.executable
    if sys.platform.startswith('linux'):
        unit_dir = os.path.expanduser('~/.config/systemd/user')
        os.makedirs(unit_dir, exist_ok=True)
        unit = os.path.join(unit_dir, 'saints-agent.service')
        with open(unit, 'w') as f:
            f.write('[Unit]\nDescription=Saints Service agent\nAfter=network-online.target\n\n[Service]\nExecStart=%s %s --config %s\nRestart=always\nRestartSec=10\n\n[Install]\nWantedBy=default.target\n' % (py, script, cfg_path))
        ok = subprocess.run(['systemctl', '--user', 'daemon-reload']).returncode == 0 and subprocess.run(['systemctl', '--user', 'enable', 'saints-agent']).returncode == 0 \
            and subprocess.run(['systemctl', '--user', 'restart', 'saints-agent']).returncode == 0   # (restart: an older one may be running)
        log('installed %s%s' % (unit, '' if ok else ' (systemctl didn’t start it: start it with  systemctl --user start saints-agent)'))
        log('to keep it running while you are logged out:  loginctl enable-linger %s' % getpass.getuser())
    elif MAC:
        plist = os.path.expanduser('~/Library/LaunchAgents/com.saints-service.agent.plist')
        os.makedirs(os.path.dirname(plist), exist_ok=True)
        # What starts at login may not read these folders: then it runs from a copy.
        if any(script.startswith(os.path.expanduser(d)) for d in ('~/Downloads/', '~/Documents/', '~/Desktop/')):
            copy = os.path.join(os.path.dirname(os.path.abspath(cfg_path)), 'saints-agent.py')
            os.makedirs(os.path.dirname(copy), exist_ok=True)
            shutil.copyfile(script, copy)
            script = copy
        with open(plist, 'w') as f:
            f.write('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
                    '<plist version="1.0"><dict><key>Label</key><string>com.saints-service.agent</string><key>ProgramArguments</key><array>'
                    '<string>%s</string><string>%s</string><string>--config</string><string>%s</string></array>'
                    '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>StandardOutPath</key><string>/tmp/saints-agent.log</string>'
                    '<key>StandardErrorPath</key><string>/tmp/saints-agent.log</string></dict></plist>\n' % (py, script, cfg_path))
        subprocess.run(['launchctl', 'unload', plist], capture_output=True)
        subprocess.run(['launchctl', 'load', '-w', plist])
        log('installed %s (its log: /tmp/saints-agent.log)' % plist)
        log('if the Mac asks whether Python may find devices on your local network, press Allow: scan needs it. (Later: System Settings → Privacy & Security → Local Network.)')
    elif WINDOWS:
        startup = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'saints-agent.bat')
        pyw = py.replace('python.exe', 'pythonw.exe') if os.path.exists(py.replace('python.exe', 'pythonw.exe')) else py
        with open(startup, 'w') as f:
            f.write('@echo off\r\nstart "" "%s" "%s" --config "%s"\r\n' % (pyw, script, cfg_path))
        log('installed %s: it starts when you sign in to Windows' % startup)
    else:
        log('this system isn’t known here: start the agent yourself when the computer starts')


def uninstall():
    if sys.platform.startswith('linux'):
        subprocess.run(['systemctl', '--user', 'disable', '--now', 'saints-agent'])
        p = os.path.expanduser('~/.config/systemd/user/saints-agent.service')
    elif MAC:
        p = os.path.expanduser('~/Library/LaunchAgents/com.saints-service.agent.plist')
        subprocess.run(['launchctl', 'unload', p], capture_output=True)
    elif WINDOWS:
        p = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'saints-agent.bat')
    else:
        return
    if os.path.exists(p):
        os.remove(p)
    log('it no longer starts by itself')


def run_cloud():
    # Started by the cloud Worker in its container: the key, the Worker and the
    # way back to the cloud Worker come in the environment. They're taken out of
    # it again, so programs run in its terminals don't see the key.
    env = os.environ
    key, server = env.pop('SAINTS_KEY', ''), (env.get('SAINTS_SERVER') or DEFAULT_SERVER or '').rstrip('/')
    if '.' not in key or not server:
        log('the cloud computer has no key or no server (SAINTS_KEY, SAINTS_SERVER)')
        return 1
    aid, k = key.split('.', 1)
    cfg = {'server': server, 'id': aid, 'key': k, 'name': env.get('SAINTS_NAME') or 'cloud'}
    try:
        idle = float(env.get('SAINTS_CLOUD_IDLE') or CLOUD_IDLE_MIN) * 60
        ping = float(env.get('SAINTS_CLOUD_PING') or CLOUD_PING_S)
    except ValueError:
        idle, ping = CLOUD_IDLE_MIN * 60, CLOUD_PING_S
    cloud = {'url': (env.get('SAINTS_CLOUD') or '').rstrip('/'), 'box': env.get('SAINTS_CLOUD_BOX', ''), 'token': env.pop('SAINTS_CLOUD_TOKEN', ''),
             'idle': max(30, idle), 'ping': max(5, ping)}
    agent = Agent(cfg, no_lan=True, cloud=cloud)
    try:
        agent.keep_load(json.loads(env.pop('SAINTS_WISP', '') or '[]'))
    except ValueError:
        pass
    # Cloudflare restarts its machines now and then, and says so some minutes before.
    signal.signal(signal.SIGTERM, lambda *a: threading.Thread(target=agent.cloud_stop, args=(True, 'Cloudflare is stopping this machine', True), daemon=True).start())
    try:
        return agent.run()
    except KeyboardInterrupt:
        return 0


def main():
    ap = argparse.ArgumentParser(description='Your computer at home, in the Saints Service console’s terminal.')
    ap.add_argument('--pair', metavar='CODE', help='pair this computer with the code from “agent add” in the shell')
    ap.add_argument('--server', help='the Worker’s address (normally built in)')
    ap.add_argument('--name', help='what to call this computer in the console')
    ap.add_argument('--config', default=config_path(), help='where the key is kept (default: %(default)s)')
    ap.add_argument('--install', action='store_true', help='start the agent whenever you log in to this computer')
    ap.add_argument('--uninstall', action='store_true', help='stop starting it by itself')
    ap.add_argument('--forget', action='store_true', help='delete this computer’s key from this computer')
    ap.add_argument('--no-shell', action='store_true', help='no terminals: only the network scan and requests to devices')
    ap.add_argument('--no-lan', action='store_true', help='no network scan and no requests to devices: only terminals')
    ap.add_argument('--no-wisp', action='store_true', help='no wss:// address for a Wisp server started in a terminal here')
    ap.add_argument('--no-pty', action='store_true', help=argparse.SUPPRESS)
    ap.add_argument('--scan', action='store_true', help='scan the home network here and print what was found, then stop')
    ap.add_argument('--json', action='store_true', help='with --scan: print the result as JSON (for programs, and for Claude Code on this computer)')
    ap.add_argument('--tools', action='store_true', help='list the command-line tools installed here, then stop (with --json: as JSON)')
    ap.add_argument('--plan', metavar='NAME', help='print how “get NAME” would install it here, then stop')
    ap.add_argument('--cloud', action='store_true', help=argparse.SUPPRESS)   # inside the cloud computer: the key comes from the environment
    ap.add_argument('--version', action='version', version='saints-agent ' + VERSION)
    a = ap.parse_args()

    if a.tools:
        r = tools()
        if a.json:
            print(json.dumps(r, indent=2, ensure_ascii=False))
            return 0
        for t in r['tools']:
            print('%-26s %-12s %s' % (t['name'], t['cmd'], t['version']))
        print('installer: %s' % (r['pm'] or 'none found'))
        return 0
    if a.plan:
        try:
            print(json.dumps(plan({'name': a.plan}), indent=2, ensure_ascii=False))
            return 0
        except ValueError as e:
            print(json.dumps({'error': str(e)}, ensure_ascii=False))
            return 1
    if a.cloud:
        return run_cloud()

    if a.scan:
        r = scan({})
        if a.json:
            print(json.dumps(r, indent=2, ensure_ascii=False))
            return 0
        for d in r['devices']:
            print('%-15s %-17s %-34s %s %s' % (d['ip'], d['mac'] or '-', (d['kind'] or '')[:34], ', '.join(d['names'][:2]), ' '.join(str(p) for p in d['open'])))
        for s in r['serial']:
            print('serial: %s %s' % (s['port'], s['what']))
        print('%d devices on %s in %.1f s' % (len(r['devices']), ', '.join(n['net'] for n in r['networks']) or 'no network', r['ms'] / 1000))
        return 0
    if a.uninstall:
        uninstall()
        return 0
    if a.forget:
        for f in (a.config, os.path.splitext(os.path.abspath(a.config))[0] + '-wisp.json'):
            if os.path.exists(f):
                os.remove(f)
        log('forgot the key (%s). Also remove the computer in the console: agent remove' % a.config)
        return 0

    cfg = load_config(a.config)
    server = (a.server or cfg.get('server') or DEFAULT_SERVER or '').rstrip('/')
    if a.pair:
        if not server:
            log('which Worker? Add --server https://…workers.dev')
            return 1
        try:
            status, d = post_json(server + '/term/pair', {'code': a.pair, 'host': socket.gethostname(), 'os': platform.system(), 'v': VERSION, 'name': a.name or ''})
        except (OSError, http.client.HTTPException, ValueError) as e:
            log('pairing didn’t work, and the code isn’t used up: %s' % why(e))
            return 1
        if status != 200 or not d.get('ok'):
            log('pairing didn’t work: %s' % (d.get('error') or 'HTTP %d' % status))
            return 1
        cfg = {'server': d.get('server') or server, 'id': d['id'], 'key': d['key'], 'name': d.get('name', ''), 'user': d.get('user', ''), 'paired': int(time.time())}
        save_config(a.config, cfg)
        log('paired as “%s” for %s. The key is in %s.' % (cfg['name'], cfg['user'], a.config))
    elif not cfg.get('id'):
        log('this computer isn’t paired yet. In the console’s shell, type “agent add”, then run:')
        log('  python3 %s --pair CODE' % os.path.basename(sys.argv[0]))
        return 1
    elif a.server:
        cfg['server'] = server
    if a.install:
        install(a.config)
        return 0
    agent = Agent(cfg, no_pty=a.no_pty, no_shell=a.no_shell, no_lan=a.no_lan, no_wisp=a.no_wisp)
    agent.keep_file = os.path.splitext(os.path.abspath(a.config))[0] + '-wisp.json'
    agent.keep_load(load_config(agent.keep_file).get('wisp'))
    try:
        return agent.run()
    except KeyboardInterrupt:
        agent.stop = True
        log('stopped')
        return 0


if __name__ == '__main__':
    sys.exit(main() or 0)
