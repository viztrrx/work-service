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

On a Mac, --messages lets the owner read and send that Mac's own texts from the
console (iMessage and SMS). It's off until you set it up at the Mac, where macOS
asks you for two permissions; --messages off removes it.

On a Mac, --screen lets the owner see and use that Mac's screen from the console,
also while it's locked. It's off until you set it up at the Mac; what's on the
screen and what you type is encrypted between the Mac and your device with a key
that only those two have; --screen off removes it.

Needs Python 3.8 or newer and nothing else. Linux, macOS and Raspberry Pi OS
have real terminals; on Windows install "pywinpty" (pip install pywinpty) for
one, else you get a simple line-by-line shell.
"""
import argparse
import base64
import codecs
import collections
import errno
import getpass
import glob
import hashlib
import hmac
import http.client
import importlib
import ipaddress
import json
import math
import os
import platform
import plistlib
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
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zlib
try:
    import sqlite3
except ImportError:   # (some small Linux systems; it's for a Mac's messages)
    sqlite3 = None

VERSION = '1.8.0'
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
# Texts: this Mac's own Messages (iMessage and SMS), for the owner's console
# ---------------------------------------------------------------------------
# No Apple developer account and no private Apple service: the Mac keeps every
# message in a database of its own, and the Messages app sends what a script on
# the same Mac hands it. macOS asks the person at the Mac for both, once:
#   Full Disk Access        to read ~/Library/Messages/chat.db
#   Automation → Messages   to send
# Those switches belong to a program, so there is one just for this: "Saints
# Messages", a tiny app compiled on the Mac itself (nothing is downloaded), which
# macOS starts at login and which runs this file with --messages-serve. It only
# lists, reads and sends texts, over a socket that only this user can open. So
# the terminals and the rest of the agent never get Full Disk Access. The app is
# built once and then left alone: macOS ties the switches to that exact program,
# and a newer agent only replaces the script it runs.
# It's off until someone at the Mac runs --messages. The Worker passes the
# owner's requests on and nobody else's (web/term.js), and keeps nothing of them;
# neither does this file: no name, number or text is ever printed to the log.
TEXTS_DIR = '~/Library/Application Support/Saints Messages'
TEXTS_APP = '~/Applications/Saints Messages.app'
TEXTS_ID = 'com.saints-service.messages'
TEXTS_BUILD = '1'               # of the little app; a new number means the switches have to be set again
TEXTS_DB = '~/Library/Messages/chat.db'
TEXTS_BOOK = '~/Library/Application Support/AddressBook'
TEXTS_LONGEST = 10000           # characters in one text to send
TEXTS_ANSWER = 600 * 1024       # an answer's size: older messages are left for the next page
OSASCRIPT = '/usr/bin/osascript'
APPLE_2001 = 978307200          # Apple counts time from 2001
TAPBACKS = {2000: '\u2764\ufe0f', 2001: '\U0001f44d', 2002: '\U0001f44e', 2003: '\U0001f602', 2004: '\u203c\ufe0f', 2005: '\u2753'}
NO_DISK = 'macOS doesn’t let Saints Messages read the texts yet. On the Mac: System Settings → Privacy & Security → Full Disk Access, turn on Saints Messages.'
NO_SEND = 'macOS doesn’t let Saints Messages send yet. On the Mac: System Settings → Privacy & Security → Automation → Saints Messages, turn on Messages.'

# What the Messages app is told. The text comes from a file and everything else
# as arguments, so nothing anyone writes is ever part of the script.
TEXTS_SEND = '''
on run argv
	set thePhase to "before"
	try
		set theText to do shell script "/bin/cat " & quoted form of (item 1 of argv) without altering line endings
		set theWho to item 2 of argv
		set theService to item 3 of argv
		set theIds to {}
		if (count of argv) > 3 then set theIds to items 4 thru -1 of argv
		set theWay to ""
		tell application "Messages"
			repeat with i from 1 to (count of theIds)
				set theId to item i of theIds
				try
					set theTarget to get chat id theId
					set theWay to "chat"
					exit repeat
				on error theError number theNumber
					if theNumber is in {-1743, -1712, -600, -609} then error theError number theNumber
				end try
			end repeat
			if theWay is "" then
				if theWho is "" then error "There is no such conversation." number -1728
				if theService is "SMS" then
					set theAccounts to (every account whose service type is SMS)
				else
					set theAccounts to (every account whose service type is iMessage)
				end if
				if (count of theAccounts) is 0 then error "No account." number 20001
				set theAccount to item 1 of theAccounts
				repeat with i from 1 to (count of theAccounts)
					set isOn to true
					try
						set isOn to enabled of (item i of theAccounts)
					end try
					if isOn then
						set theAccount to item i of theAccounts
						exit repeat
					end if
				end repeat
				set theTarget to participant theWho of theAccount
				set theWay to "person"
			end if
			set thePhase to "after"
			send theText to theTarget
		end tell
		return "ok" & tab & theWay
	on error theError number theNumber
		return "error" & tab & thePhase & tab & (my plainNumber(theNumber)) & tab & theError
	end try
end run

on plainNumber(n)
	if n < 0 then return "-" & ((0 - n) as text)
	return n as text
end plainNumber
'''
TEXTS_ALLOW = 'tell application "Messages" to count accounts'
# Its accounts, without their names: a line each, "sms|imessage|other <tab> on|off|? <tab> up|down|?".
TEXTS_ACCOUNTS = '''
set theOut to ""
tell application "Messages"
	set theAccounts to every account
	repeat with i from 1 to (count of theAccounts)
		set theAccount to item i of theAccounts
		set theKind to "other"
		try
			if service type of theAccount is SMS then set theKind to "sms"
			if service type of theAccount is iMessage then set theKind to "imessage"
		end try
		set isOn to "?"
		try
			if enabled of theAccount then
				set isOn to "on"
			else
				set isOn to "off"
			end if
		end try
		set isUp to "?"
		try
			if connection status of theAccount is connected then
				set isUp to "up"
			else
				set isUp to "down"
			end if
		end try
		set theOut to theOut & theKind & tab & isOn & tab & isUp & linefeed
	end repeat
end tell
return theOut
'''

# The little app: it starts one script and waits for it.
TEXTS_C = '''#include <errno.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
/* Saints Messages. Made on this Mac by saints-agent.py --messages. macOS gives
   its permissions to this program, and what it starts works under them. */
static volatile pid_t kid = 0;
static void stop(int s) { if (kid > 0) kill(kid, s); }
int main(void) {
  signal(SIGTERM, stop); signal(SIGINT, stop); signal(SIGHUP, stop);
  kid = fork();
  if (kid < 0) return 71;
  if (kid == 0) { execl("/bin/sh", "sh", START, (char *)0); _exit(127); }
  int st = 0;
  while (waitpid(kid, &st, 0) < 0) if (errno != EINTR) return 1;
  return WIFEXITED(st) ? WEXITSTATUS(st) : 1;
}
'''


class TextsError(Exception):
    def __init__(self, text, **more):
        super().__init__(text)
        self.more = more


# -- what another app shows, and pressing its buttons --
class Seen:
    """Something another app shows (a window, a list, a button), through macOS's Accessibility: the
    way screen readers do it, with that permission. Plain functions of Apple's own libraries."""
    ax = cf = up = None
    words = {}

    @classmethod
    def load(cls):
        global ctypes
        import ctypes
        if cls.ax:
            return
        cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        ax = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
        p, n = ctypes.c_void_p, ctypes.c_long
        for lib, name, takes, gives in (
                (cf, 'CFRetain', [p], p), (cf, 'CFRelease', [p], None), (cf, 'CFGetTypeID', [p], ctypes.c_ulong), (cf, 'CFEqual', [p, p], ctypes.c_ubyte), (cf, 'CFHash', [p], ctypes.c_ulong),
                (cf, 'CFStringGetTypeID', [], ctypes.c_ulong), (cf, 'CFArrayGetTypeID', [], ctypes.c_ulong), (cf, 'CFBooleanGetTypeID', [], ctypes.c_ulong), (cf, 'CFNumberGetTypeID', [], ctypes.c_ulong),
                (cf, 'CFStringCreateWithCString', [p, ctypes.c_char_p, ctypes.c_uint32], p), (cf, 'CFStringGetLength', [p], n), (cf, 'CFStringGetCString', [p, ctypes.c_char_p, n, ctypes.c_uint32], ctypes.c_ubyte),
                (cf, 'CFArrayGetCount', [p], n), (cf, 'CFArrayGetValueAtIndex', [p, n], p), (cf, 'CFBooleanGetValue', [p], ctypes.c_ubyte), (cf, 'CFNumberGetValue', [p, n, p], ctypes.c_ubyte),
                (cf, 'CFDictionaryCreate', [p, p, p, n, p, p], p),
                (ax, 'AXUIElementGetTypeID', [], ctypes.c_ulong), (ax, 'AXIsProcessTrusted', [], ctypes.c_ubyte), (ax, 'AXIsProcessTrustedWithOptions', [p], ctypes.c_ubyte),
                (ax, 'AXUIElementCreateApplication', [ctypes.c_int], p), (ax, 'AXUIElementCreateSystemWide', [], p), (ax, 'AXUIElementSetMessagingTimeout', [p, ctypes.c_float], ctypes.c_int),
                (ax, 'AXUIElementCopyAttributeValue', [p, p, p], ctypes.c_int), (ax, 'AXUIElementSetAttributeValue', [p, p, p], ctypes.c_int), (ax, 'AXUIElementCopyActionNames', [p, p], ctypes.c_int),
                (ax, 'AXUIElementPerformAction', [p, p], ctypes.c_int), (ax, 'AXUIElementGetPid', [p, p], ctypes.c_int)):
            f = getattr(lib, name)
            f.argtypes, f.restype = takes, gives
        cls.cf, cls.ax = cf, ax

    @classmethod
    def text(cls, s):
        """A word for Apple's functions. The few there are stay for as long as this runs."""
        if s not in cls.words:
            cls.words[s] = cls.cf.CFStringCreateWithCString(None, s.encode('utf-8'), 0x08000100)
        return cls.words[s]

    @classmethod
    def allowed(cls, ask=False):
        """May this program do this? With ask, macOS puts it in the list in System Settings and says so on the screen."""
        cls.load()
        if not ask:
            return bool(cls.ax.AXIsProcessTrusted())
        key = (ctypes.c_void_p * 1)(cls.text('AXTrustedCheckOptionPrompt'))
        yes = (ctypes.c_void_p * 1)(ctypes.c_void_p.in_dll(cls.cf, 'kCFBooleanTrue').value)
        how = [ctypes.byref(ctypes.c_char.in_dll(cls.cf, x)) for x in ('kCFTypeDictionaryKeyCallBacks', 'kCFTypeDictionaryValueCallBacks')]
        return bool(cls.ax.AXIsProcessTrustedWithOptions(cls.cf.CFDictionaryCreate(None, key, yes, 1, *how)))

    @classmethod
    def app(cls, pid):
        cls.load()
        return cls(cls.ax.AXUIElementCreateApplication(pid), True)

    @classmethod
    def front(cls):
        """The app in front, or None."""
        cls.load()
        a = cls(cls.ax.AXUIElementCreateSystemWide(), True).get('AXFocusedApplication')
        return a if isinstance(a, cls) else None

    def __init__(self, ref, mine=False):
        self.ref = ref if mine else self.cf.CFRetain(ref)
        self.ax.AXUIElementSetMessagingTimeout(self.ref, 2.0)

    def __del__(self):
        if self.ref:
            self.cf.CFRelease(self.ref)
            self.ref = None

    def __eq__(self, other):
        return isinstance(other, Seen) and bool(self.cf.CFEqual(self.ref, other.ref))

    def __hash__(self):
        return self.cf.CFHash(self.ref)

    def pid(self):
        n = ctypes.c_int(0)
        return n.value if self.ax.AXUIElementGetPid(self.ref, ctypes.byref(n)) == 0 else 0

    def value(self, v):
        cf, kind = self.cf, self.cf.CFGetTypeID(v)
        if kind == cf.CFStringGetTypeID():
            size = cf.CFStringGetLength(v) * 4 + 1
            b = ctypes.create_string_buffer(size)
            return b.value.decode('utf-8', 'replace') if cf.CFStringGetCString(v, b, size, 0x08000100) else ''
        if kind == cf.CFBooleanGetTypeID():
            return bool(cf.CFBooleanGetValue(v))
        if kind == cf.CFNumberGetTypeID():
            d = ctypes.c_double(0)
            return d.value if cf.CFNumberGetValue(v, 13, ctypes.byref(d)) else 0
        if kind == cf.CFArrayGetTypeID():
            return [self.value(cf.CFArrayGetValueAtIndex(v, i)) for i in range(cf.CFArrayGetCount(v))]
        return type(self)(v) if kind == self.ax.AXUIElementGetTypeID() else None

    def get(self, name):
        v = ctypes.c_void_p()
        if self.ax.AXUIElementCopyAttributeValue(self.ref, self.text(name), ctypes.byref(v)) != 0 or not v.value:
            return None
        try:
            return self.value(v.value)
        finally:
            self.cf.CFRelease(v.value)

    def set(self, name):
        return self.ax.AXUIElementSetAttributeValue(self.ref, self.text(name), ctypes.c_void_p.in_dll(self.cf, 'kCFBooleanTrue').value) == 0

    def actions(self):
        v = ctypes.c_void_p()
        if self.ax.AXUIElementCopyActionNames(self.ref, ctypes.byref(v)) != 0 or not v.value:
            return []
        try:
            return self.value(v.value)
        finally:
            self.cf.CFRelease(v.value)

    def do(self, action='AXPress'):
        return self.ax.AXUIElementPerformAction(self.ref, self.text(action)) == 0

    def kids(self):
        out = [k for k in self.get('AXChildren') or [] if isinstance(k, Seen)]
        for k in out:
            k.up = self
        return out

    def walk(self, whole=None, most=6000, deep=40):
        """Everything in it, itself first. What whole(el) is true for isn't taken apart."""
        line = [(self, 0)]
        while line and most > 0:
            el, d = line.pop()
            most -= 1
            yield el
            if d < deep and not (whole and whole(el)):
                line += [(k, d + 1) for k in reversed(el.kids())]

    def label(self):
        for name in ('AXDescription', 'AXTitle', 'AXValue'):
            v = self.get(name)
            if isinstance(v, str) and v:
                return v
        return ''


NO_ACCESS = 'macOS doesn’t let Saints Messages look into Find My or press Hide Alerts yet. On the Mac: System Settings → Privacy & Security → Accessibility, turn on Saints Messages.'
LOCKED = 'The Mac’s screen is locked, and then no app there shows anything. Unlock it once (Screen Sharing works too).'


def app_pid(name):
    r = run_quiet(['pgrep', '-x', '-U', str(os.getuid()), name]).split()
    return int(r[0]) if r else 0


def soon(good, seconds, nap=0.2):
    """What good() gives, once it gives something; or its last answer when the time is up."""
    until = time.time() + seconds
    while True:
        r = good()
        if r or time.time() >= until:
            return r
        time.sleep(nap)


def screen_locked():
    try:
        r = plistlib.loads(subprocess.run(['/usr/sbin/ioreg', '-n', 'Root', '-d1', '-a'], capture_output=True, timeout=5).stdout)
        return any(u.get('CGSSessionScreenIsLocked') for u in r.get('IOConsoleUsers') or [])
    except Exception:  # noqa: BLE001 (it can't be told: then it's tried)
        return False


def hands_off():
    """Seconds since anyone touched this Mac's keyboard or mouse."""
    m = re.search(r'"HIDIdleTime"\s*=\s*(\d+)', run_quiet(['/usr/sbin/ioreg', '-r', '-d1', '-c', 'IOHIDSystem']))
    return int(m.group(1)) / 1e9 if m else 1e9


def front_pid():
    # ("pid"=1365, and from macOS 27 among other things: pid = 1365 !cgsConnection)
    m = re.search(r'\bpid"?\s*=\s*(\d+)', run_quiet(['/usr/bin/lsappinfo', 'info', '-only', 'pid', run_quiet(['/usr/bin/lsappinfo', 'front']).strip()]))
    return int(m.group(1)) if m else 0


def give_back(was, pid):
    """The app that was in front before is in front again."""
    if was and was != pid:
        Seen.app(was).set('AXFrontmost')


FOCUS_DB = '~/Library/DoNotDisturb/DB'
FOCUS_SHORTCUT = 'Saints Focus'


def focus_read():
    """This Mac's Focuses (Do Not Disturb, Sleep, the ones people make themselves) and which one is on: {modes, on, since}."""
    def load(name):
        with open(os.path.join(os.path.expanduser(FOCUS_DB), name), encoding='utf-8') as f:
            return [d for d in json.load(f).get('data') or [] if isinstance(d, dict)]
    try:
        modes, plans = {}, []
        for d in load('ModeConfigurations.json'):
            for key, c in (d.get('modeConfigurations') or {}).items():
                m = c.get('mode') or {}
                if m.get('visibility') == 1 or not m.get('name'):   # (one that isn't offered)
                    continue
                modes[key] = {'id': m.get('modeIdentifier') or key, 'name': m['name'][:60], 'icon': str(m.get('symbolImageName') or '')[:40], 'tint': str(m.get('tintColorName') or '')[:40]}
                plans += [(key, t) for t in (c.get('triggers') or {}).get('triggers') or [] if t.get('class') == 'DNDModeConfigurationScheduleTrigger' and t.get('enabledSetting') == 2]
    except FileNotFoundError:
        raise TextsError('There’s no Focus on this Mac (they came with macOS 12).')
    except (OSError, ValueError, AttributeError):
        raise TextsError('The Mac’s Focuses can’t be read.')
    on, off = [], 0
    try:
        for d in load('Assertions.json'):
            for r in d.get('storeAssertionRecords') or []:
                on.append((r.get('assertionStartDateTimestamp') or 0, (r.get('assertionDetails') or {}).get('assertionDetailsModeIdentifier')))
            for r in d.get('storeInvalidationRequestRecords') or []:
                if (r.get('invalidationRequestPredicate') or {}).get('invalidationPredicateType') == 'any':
                    off = max(off, r.get('invalidationRequestDateTimestamp') or 0)
    except (OSError, ValueError, AttributeError):
        pass   # (none was ever on)
    now = time.localtime()
    for key, t in plans:   # one that turns itself on at a time of day isn't written down there
        a, b = ((t.get('timePeriod%sTimeHour' % x) or 0) * 60 + (t.get('timePeriod%sTimeMinute' % x) or 0) for x in ('Start', 'End'))
        for back in (0, 1):   # (since yesterday, when it goes past midnight)
            begun = time.mktime((now.tm_year, now.tm_mon, now.tm_mday - back, a // 60, a % 60, 0, 0, 0, -1))
            ends = time.mktime((now.tm_year, now.tm_mon, now.tm_mday - back + (b <= a), b // 60, b % 60, 0, 0, 0, -1))
            if begun <= time.time() < ends and (t.get('timePeriodWeekdays') or 0) >> time.localtime(begun).tm_wday & 1 and begun - APPLE_2001 > off:
                on.append((begun - APPLE_2001, key))
    since, key = max(((s, k) for s, k in on if k in modes), default=(0, ''))
    return {'modes': list(modes.values()), 'on': modes[key]['id'] if key else '', 'since': int((since + APPLE_2001) * 1000) if key else 0}


def focus_shortcut():
    """The one way Apple gives to switch a Focus: a shortcut with its “Set Focus” step. This one is told
    which and whether by {"focus": name, "on": true, "until": when} and does nothing else.
    (Its steps are those of github.com/arraypress/swift-apple-shortcuts, MIT licence.)"""
    steps, group = [], str(uuid.uuid4()).upper()

    def step(what, **how):
        steps.append({'WFWorkflowActionIdentifier': 'is.workflow.actions.' + what, 'WFWorkflowActionParameters': dict(how, UUID=str(uuid.uuid4()).upper())})
    given = lambda v: {'Value': v, 'WFSerializationType': 'WFTextTokenAttachment'}   # noqa: E731
    var = lambda n: given({'Type': 'Variable', 'VariableName': n})   # noqa: E731
    last = lambda n: given({'Type': 'ActionOutput', 'OutputUUID': steps[-1]['WFWorkflowActionParameters']['UUID'], 'OutputName': n})   # noqa: E731
    step('detect.dictionary', WFInput=given({'Type': 'ExtensionInput'}))
    step('setvariable', WFVariableName='given', WFInput=last('Dictionary'))
    for key in ('focus', 'on', 'until'):
        step('getvalueforkey', WFGetDictionaryValueType='Value', WFDictionaryKey=key, WFInput=var('given'))
        step('setvariable', WFVariableName=key, WFInput=last('Dictionary Value'))
    step('conditional', GroupingIdentifier=group, WFControlFlowMode=0, WFCondition=100, WFInput={'Type': 'Variable', 'Variable': var('until')})
    step('dnd.set', Operation='Turn', Enabled=var('on'), FocusModes=var('focus'), AssertionType='Time', Time=var('until'))
    step('conditional', GroupingIdentifier=group, WFControlFlowMode=1)
    step('dnd.set', Operation='Turn', Enabled=var('on'), FocusModes=var('focus'), AssertionType='Turned Off')
    step('conditional', GroupingIdentifier=group, WFControlFlowMode=2)
    step('nothing')
    return {'WFWorkflowActions': steps, 'WFWorkflowClientVersion': '2700.0.0', 'WFWorkflowMinimumClientVersion': 900, 'WFWorkflowMinimumClientVersionString': '900',
            'WFWorkflowIcon': {'WFWorkflowIconStartColor': 946986751, 'WFWorkflowIconGlyphNumber': 59418}, 'WFWorkflowTypes': [], 'WFWorkflowImportQuestions': [],
            'WFWorkflowHasShortcutInputVariables': True, 'WFWorkflowInputContentItemClasses': ['WFGenericFileContentItem', 'WFRichTextContentItem', 'WFStringContentItem']}


class FindMy:
    """The People in the Mac's own Find My app. Apple gives programs no other way to them,
    so this reads the list the app shows, the way a screen reader would. It works in the
    background, and only ever opens a person's own entry and closes it again: Stop Sharing
    and Remove are in there too, and are never pressed.
    (How that window is laid out in each macOS, and how it behaves while it's starting or
    asleep, is thanks to the notes of github.com/nixfred/blip, MIT licence.)"""
    FAR = re.compile(r'(?:\d[\d.,]*\s?(?:mi|ft|km|m|yd)|Nearby)', re.I)
    AGE = re.compile(r'now|just now|live|paused|yesterday|last seen .*|.*\bago', re.I)
    NOWHERE = re.compile(r'no location|unavailable|not available|not found|locating|not sharing', re.I)

    def __init__(self):
        self.app, self.fresh = None, False

    @classmethod
    def row(cls, text, title='', more=()):
        """One row's words, as each macOS writes them, taken apart; None for one that shares nothing with me.
        27: "Ada Byron · 1 mi · Boston, MA · 2 min. ago" or "Ada Byron, 1 mi, Boston, MA · Now"; before: "Ada Byron, Boston, MA, Now, 1 mi"."""
        neat = lambda t: re.sub(r'\s+', ' ', re.sub('[\u200e\u200f\u202a-\u202e\u2066-\u2069]', '', str(t or ''))).strip()   # noqa: E731
        text, first = neat(text), None
        if title:
            name, bits = neat(title), [b for t in more for b in re.split(r'\s*·\s*|,\s+', neat(t))]
        elif text.count('·') >= 2:
            name, *bits = [b.strip() for b in text.split('·')]
        else:
            first = re.fullmatch(r'(.+?), (%s), (.+)' % cls.FAR.pattern, text, re.I)   # (a name can have a comma in it)
            name, bits = (first.group(1), [first.group(2)] + re.split(r'\s*·\s*|,\s+', first.group(3))) if first else (lambda x: (x[0], x[1:]))(re.split(r'\s*·\s*|,\s+', text))
        out = {'name': name[:80], 'place': '', 'away': '', 'age': ''}
        words = []
        for b in bits:
            if b and not out['away'] and cls.FAR.fullmatch(b):
                out['away'] = b
            elif b and not out['age'] and cls.AGE.fullmatch(b):
                out['age'] = b
            elif b:
                words.append(b)
        if not name or name in ('Me', 'You') or 'can see your' in ' '.join([name, *words]):
            return None
        place = ', '.join(words)[:120]
        out['place'] = '' if cls.NOWHERE.search(place) else place
        return out

    # -- the window --
    def start(self):
        if not Seen.allowed():
            raise TextsError(NO_ACCESS, need='access')
        if screen_locked():
            raise TextsError(LOCKED, need='unlock')
        pid = app_pid('FindMy')
        if not pid or not self.windows(pid):
            self.fresh = True
            r = subprocess.run(['/usr/bin/open', '-g', '-b', 'com.apple.findmy'], capture_output=True, text=True, errors='replace', timeout=20)
            if r.returncode:
                raise TextsError('The Find My app doesn’t open on this Mac: %s' % (r.stderr or '').strip()[-200:])
            if not soon(lambda: self.windows(app_pid('FindMy')), 10):
                raise TextsError('The Find My app opened without a window on the Mac. Open it there once.')

    def windows(self, pid=0):
        if pid:
            self.app = Seen.app(pid)
        elif self.app is None:
            return []
        return [w for w in self.app.get('AXWindows') or [] if isinstance(w, Seen)]

    @staticmethod
    def is_row(el):
        return bool(re.match(r'ListEntityRow|HomeElementCell$', str(el.get('AXIdentifier') or '')))

    def look(self):
        """What the window shows now: (the People tab, its rows, whether it wants a sign-in, a sheet)."""
        tabs, rows, signed_out, sheet = [], [], False, None
        for w in self.windows():
            for el in w.walk(self.is_row):
                role = el.get('AXRole')
                if self.is_row(el):
                    rows.append(el)
                elif role == 'AXRadioButton':
                    tabs.append(el)
                elif role in ('AXSheet', 'AXPopover'):
                    sheet = el
                elif role in ('AXStaticText', 'AXButton') and el.label() == 'Sign In':
                    signed_out = True
        buttons = [r for r in rows if r.get('AXRole') != 'AXStaticText']
        people = next((t for t in tabs if t.label() == 'People'), tabs[0] if tabs else None)   # (it's the first, in any language)
        return people, buttons or rows, signed_out, sheet

    def said(self, el):
        parts = {}
        if el.get('AXIdentifier') == 'HomeElementCell':
            for k in el.walk(most=40):
                key = str(k.get('AXIdentifier') or '')
                if key.startswith('HomeCell') and k.label():
                    parts.setdefault(key, k.label())
        if parts.get('HomeCellTitleLabel'):
            return self.row('', parts['HomeCellTitleLabel'], (parts.get('HomeCellSubtitleLabel'), parts.get('HomeCellDistance')))
        return self.row(el.label())

    def people_tab(self):
        """The rows of the People tab; None when it can't be got to."""
        people, rows, signed_out, sheet = self.look()
        if signed_out and not rows:
            raise TextsError('The Find My app on the Mac isn’t signed in. Open it there, and sign in with your Apple Account.', need='findmy')
        if sheet is not None:   # (it asks about notifications the first time)
            no = next((b for b in sheet.walk() if b.get('AXRole') == 'AXButton' and b.label() == 'Not Now'), None)
            if no is not None:
                no.do()
                time.sleep(0.5)
        if people is None:
            return None
        if not people.get('AXValue'):
            people.do()
            soon(lambda: people.get('AXValue'), 3)
            time.sleep(0.4)
            people, rows, _, _ = self.look()
            if people is None or not people.get('AXValue'):
                return None
        return rows

    def pages(self):
        """The rows, a screenful at a time from the top: a long list only has the ones in view."""
        rows = self.people_tab()
        if rows is None:
            raise TextsError('The Find My app on the Mac doesn’t show its People list. Open it there once and look.')
        el = rows[-1] if rows else None
        while el is not None and not {'AXScrollDownByPage', 'AXScrollUpByPage'} & set(el.actions()):
            el = el.up
        if el is None:
            yield rows
            return
        for _ in range(20):
            if 'AXScrollUpByPage' not in el.actions():
                break
            el.do('AXScrollUpByPage')
            time.sleep(0.15)
        for _ in range(20):
            yield self.people_tab() or []
            if 'AXScrollDownByPage' not in el.actions():
                return
            el.do('AXScrollDownByPage')
            time.sleep(0.35)

    def people(self, wake=False):
        self.start()
        rows = soon(lambda: self.placed(self.people_tab()), 9 if self.fresh else 3, 0.4)
        if rows and self.fresh:
            time.sleep(1.5)   # (the others' places come in one by one)
        out, busy = self.whole(), False
        # Left alone in the background, it stops asking where people are. A few seconds in front wake it,
        # when it's asked for and nobody is using the Mac.
        if wake and out and not any(re.fullmatch('now|live|just now', p['age'], re.I) for p in out):
            busy = hands_off() < 30
            if not busy:
                was = front_pid()
                self.app.set('AXFrontmost')
                time.sleep(4)
                give_back(was, self.app.pid())
                out = self.whole()
        return {'people': out, **({'busy': True} if busy else {})}

    def placed(self, rows):
        return rows if any((self.said(r) or {}).get('place') for r in rows or []) else None

    def whole(self):
        out = {}
        for rows in self.pages():
            new, here = 0, {}
            for p in (self.said(r) for r in rows):
                if p:
                    here[p['name']] = here.get(p['name'], 0) + 1
                    new += p['name'] not in out
                    out[p['name']] = dict(p, **({'twice': True} if here[p['name']] > 1 or (out.get(p['name']) or {}).get('twice') else {}))
            if not new:
                break
        return list(out.values())

    def details(self, name):
        """The address in a person's own entry ('' when it has none). It's opened, read and closed again."""
        self.start()
        soon(lambda: self.placed(self.people_tab()), 9 if self.fresh else 3, 0.4)
        mine = lambda rows: [r for r in rows if (self.said(r) or {}).get('name') == name]   # noqa: E731
        row = next((mine(rows)[0] for rows in self.pages() if len(mine(rows)) == 1), None)
        if row is None:
            raise TextsError('That person isn’t in Find My’s list any more.')
        new = str(row.get('AXIdentifier') or '').startswith('ListEntityRow')
        was = new and row.get('AXSelected')
        if not was:
            row.do() or (row.up is not None and row.up.do())
        try:
            return self.sheet(name, mine) if new else self.card(name)
        finally:
            if new and not was:
                again = mine(self.people_tab() or [])
                if len(again) == 1 and again[0].get('AXSelected'):
                    again[0].do()

    def sheet(self, name, mine):
        def opened():
            for r in mine(self.people_tab() or []):
                for el in (r, r.up):
                    how = next((a for a in el.actions() if a.startswith('Name:Open Details')), None) if el is not None else None
                    if how:
                        return el.do(how)
        if not soon(opened, 4, 0.3):
            return ''
        sheet = soon(lambda: self.look()[3], 5)
        if sheet is None:
            return ''
        try:
            words = {}

            def read():
                for el in sheet.walk():
                    key = str(el.get('AXIdentifier') or '')
                    if key in ('PrimaryLabel', 'SecondaryLabel'):
                        words[key] = next((x.label() for x in el.walk(most=10) if x.label()), '')
                return words.get('PrimaryLabel')
            soon(read, 4)
            return self.address([words.get('SecondaryLabel')]) if (self.row(words.get('PrimaryLabel') or '') or {}).get('name') == name else ''
        finally:
            for el in sheet.walk():
                if el.get('AXRole') == 'AXButton' and el.get('AXIdentifier') == 'Close':
                    el.do()
                    break
            soon(lambda: self.look()[3] is None, 4)

    def card(self, name):
        def info():
            return next((el for w in self.windows() for el in w.walk(self.is_row) if el.get('AXRole') == 'AXButton' and el.label() == 'More Info'), None)
        time.sleep(1)
        b = soon(info, 4, 0.4)
        if b is None or not b.do():
            return ''
        card = soon(lambda: self.look()[3], 5)
        if card is None:
            return ''
        time.sleep(0.3)
        words = [el.label() for el in card.walk() if el.get('AXRole') == 'AXStaticText']
        card.do('AXCancel')
        time.sleep(0.5)
        return self.address([w for w in words if w != name])

    @classmethod
    def address(cls, words):
        for w in words:
            w = re.sub(r'\s*\n\s*', ', ', re.sub(r'[ \u00a0\u202f]+', ' ', str(w or ''))).strip(' ,')
            if len(w) > 5 and re.search(r'[^\W\d_]', w) and re.search(r'\d|,', w) and not (cls.AGE.fullmatch(w) or cls.FAR.fullmatch(w) or cls.NOWHERE.search(w)):
                return w[:200]
        return ''


def messages_press(q):
    """Chooses a conversation in the Messages app and presses one item of its Conversation menu. Nothing
    is pressed until the app itself says that this conversation, and no other, is the one chosen."""
    if not Seen.allowed():
        raise TextsError(NO_ACCESS, need='access')
    if screen_locked():
        raise TextsError(LOCKED, need='unlock')
    ids = {str(i).lower() for i in q['ids']}

    def chosen():
        m = re.fullmatch(r'(?:list|pinned)-[^;\r\n]+;[+-];([^;\r\n]+)', run_quiet(['defaults', 'read', 'com.apple.MobileSMS', 'CKLastSelectedItemIdentifier']).strip())
        return bool(m) and m.group(1).lower() in ids
    # What someone is typing at the Mac must never end up in a conversation.
    if not soon(lambda: hands_off() > 6, 8, 1):
        raise TextsError('Someone is using the Mac right now, and this needs the Messages app in front for a moment. Try again when nobody types there.')
    was, app = front_pid(), None
    try:
        for go in range(4):   # (one it hasn't had open yet is only chosen the second time)
            if subprocess.run(['/usr/bin/open', q['url']], capture_output=True, timeout=20).returncode:
                raise TextsError('The Messages app didn’t open that conversation on the Mac.')
            if not soon(chosen, 3 if go else 8):
                continue
            time.sleep(1.2)   # (its window is made anew)
            app = Seen.app(app_pid('Messages'))
            if soon(lambda: app.get('AXWindows'), 5) and chosen():
                break
        else:
            raise TextsError('The Messages app on the Mac didn’t go to that conversation, so nothing was pressed.')
        app.set('AXFrontmost')
        time.sleep(0.7)
        if q.get('item'):
            bar = app.get('AXMenuBar')
            here = lambda: next((m for top in bar.kids() for menu in top.kids() for m in menu.kids() if m.get('AXIdentifier') == q['item'] or m.label() in q['called']), None)   # noqa: E731
            item = here() if bar is not None else None
            if item is None:
                raise TextsError('The Messages app on this Mac has no “%s” in its Conversation menu.' % q['called'][0])
            if not soon(lambda: item.get('AXEnabled'), 3) or not chosen():
                raise TextsError('“%s” can’t be pressed for that conversation right now.' % q['called'][0])
            if q.get('only') and item.label() != q['only']:
                return {'done': False}
            if not item.do():
                raise TextsError('The Messages app didn’t take “%s”.' % q['called'][0])
            time.sleep(0.5)
        else:
            time.sleep(1.5)   # (being looked at is what marks it as read)
        return {'done': True}
    finally:
        give_back(was, app_pid('Messages'))


def screen_child():
    """--messages-screen: one look at another app, or one press, in a process of its own. A question
    comes in as JSON and an answer goes out. Whatever goes wrong here can't take the texts down."""
    q = json.loads(sys.stdin.read() or '{}')
    try:
        what = q.get('do')
        r = (FindMy().people(bool(q.get('wake'))) if what == 'people' else {'address': FindMy().details(str(q.get('name')))} if what == 'details' else messages_press(q) if what == 'press'
             else {'access': Seen.allowed(ask=bool(q.get('ask')))} if what == 'access' else {})
    except TextsError as e:
        r = {'error': str(e), **e.more}
    print(json.dumps(r))
    return 0


# Finds addresses and draws maps with the Mac's own Maps. It reads one question
# (JSON) and prints one answer. Compiled on the Mac, like the little app.
MAPS_M = r'''#import <AppKit/AppKit.h>
#import <CoreLocation/CoreLocation.h>
#import <Foundation/Foundation.h>
#import <MapKit/MapKit.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static BOOL until(double seconds, BOOL (^done)(void)) {
  NSDate *end = [NSDate dateWithTimeIntervalSinceNow:seconds];
  while (!done() && [end timeIntervalSinceNow] > 0)
    [[NSRunLoop currentRunLoop] runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
  return done();
}
static double num(id x) { return [x isKindOfClass:[NSNumber class]] ? [x doubleValue] : 0; }
int main(void) {
  @autoreleasepool {
    NSData *in = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
    NSDictionary *q = [NSJSONSerialization JSONObjectWithData:in options:0 error:nil];
    if (![q isKindOfClass:[NSDictionary class]]) return 64;
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    [NSApplication sharedApplication];
    if ([q[@"find"] isKindOfClass:[NSArray class]]) {
      NSMutableArray *found = [NSMutableArray array];
      for (NSString *where in q[@"find"]) {
        __block BOOL done = NO;
        __block CLPlacemark *at = nil;
        __block NSError *bad = nil;
        CLGeocoder *g = [CLGeocoder new];
        [g geocodeAddressString:[where description] completionHandler:^(NSArray<CLPlacemark *> *marks, NSError *e) { at = marks.firstObject; bad = e; done = YES; }];
        until(12, ^{ return done; });
        if (at.location) [found addObject:@[@(at.location.coordinate.latitude), @(at.location.coordinate.longitude)]];
        else { [found addObject:[NSNull null]]; if (bad) out[@"why"] = [NSString stringWithFormat:@"%@ %ld", bad.domain, (long)bad.code]; }
      }
      out[@"found"] = found;
    }
    if ([q[@"to"] isKindOfClass:[NSString class]]) {
      CLLocationCoordinate2D mid = CLLocationCoordinate2DMake(num(q[@"lat"]), num(q[@"lon"]));
      double w = num(q[@"w"]), h = num(q[@"h"]), span = num(q[@"span"]);
      MKMapSnapshotOptions *o = [MKMapSnapshotOptions new];
      o.size = NSMakeSize(w, h);
      o.region = MKCoordinateRegionMakeWithDistance(mid, span * h / w, span);
      o.appearance = [NSAppearance appearanceNamed:[q[@"dark"] boolValue] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
      __block BOOL done = NO;
      __block MKMapSnapshot *shot = nil;
      __block NSError *bad = nil;
      MKMapSnapshotter *s = [[MKMapSnapshotter alloc] initWithOptions:o];
      [s startWithQueue:dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0) completionHandler:^(MKMapSnapshot *m, NSError *e) { shot = m; bad = e; done = YES; }];
      until(25, ^{ return done; });
      NSBitmapImageRep *rep = nil;   // (there may be one for plain screens and one for sharp ones: the sharp one)
      for (NSImageRep *r in shot ? [NSBitmapImageRep imageRepsWithData:[shot.image TIFFRepresentation]] : @[])
        if ([r isKindOfClass:[NSBitmapImageRep class]] && r.pixelsWide > rep.pixelsWide) rep = (NSBitmapImageRep *)r;
      NSData *jpg = nil;
      for (NSNumber *fine in @[@0.72, @0.5, @0.3]) {
        jpg = [rep representationUsingType:NSBitmapImageFileTypeJPEG properties:@{NSImageCompressionFactor: fine}];
        if (jpg.length < 440 * 1024) break;
      }
      if ([jpg writeToFile:q[@"to"] atomically:YES]) {
        NSMutableArray *pins = [NSMutableArray array];
        for (NSArray *c in q[@"pins"]) {
          NSPoint a = [shot pointForCoordinate:CLLocationCoordinate2DMake(num(c[0]), num(c[1]))];
          [pins addObject:@[@(a.x), @(a.y)]];
        }
        NSPoint m = [shot pointForCoordinate:mid], n = [shot pointForCoordinate:CLLocationCoordinate2DMake(mid.latitude + 0.0005, mid.longitude + 0.0005)];
        out[@"pins"] = pins;
        out[@"mid"] = @[@(m.x), @(m.y)];
        out[@"per"] = @[@((n.x - m.x) / 0.0005), @((n.y - m.y) / 0.0005)];
        out[@"size"] = @[@(rep.pixelsWide), @(rep.pixelsHigh)];
      } else out[@"why"] = bad ? [NSString stringWithFormat:@"%@ %ld", bad.domain, (long)bad.code] : @"no picture";
    }
    [[NSFileHandle fileHandleWithStandardOutput] writeData:[NSJSONSerialization dataWithJSONObject:out options:0 error:nil]];
  }
  return 0;
}
'''


def typed_text(blob):
    """The text in a message's attributedBody (Apple's typedstream), where newer Macs keep it."""
    b = bytes(blob or b'')
    if not b.startswith((b'\x04\x0bstreamtyped', b'\x04\x0btypedstream')):
        return ''
    order = 'little' if b[2:3] == b's' else 'big'
    i = b.find(b'\x01+', 13)
    if i < 0 or i + 2 >= len(b):
        return ''
    n, i = b[i + 2], i + 3
    if n in (0x81, 0x82):
        w = 2 if n == 0x81 else 4
        n, i = int.from_bytes(b[i:i + w], order), i + w
    elif n >= 0x80:
        return ''
    return b[i:i + n].decode('utf-8', 'replace') if i + n <= len(b) else ''


def apple_ms(t):
    t = int(t or 0)
    return 0 if t <= 0 else int((APPLE_2001 + (t / 1e9 if t > 1e11 else t)) * 1000)


def handle_key(h):
    """One key for a phone number however it's written, or an e-mail address."""
    h = str(h or '').strip()
    if '@' in h:
        return h.lower()
    d = re.sub(r'\D', '', h)
    return d[-10:] if len(d) >= 10 else d or h.lower()


def plain_name(s):
    return ' '.join(unicodedata.normalize('NFKC', str(s or '')).casefold().replace('’', "'").split())


def handle_say(h):
    """+15551234567 as people write it."""
    m = re.fullmatch(r'\+1(\d{3})(\d{3})(\d{4})', str(h or ''))
    return '+1 (%s) %s-%s' % m.groups() if m else str(h or '')


def handle_new(q, american=True):
    """A number or address someone typed, the way Messages wants it; '' when it's neither."""
    q = str(q or '').strip()
    if re.fullmatch(r'[^\s@,;<>"\']+@[^\s@,;<>"\']+\.[A-Za-z]{2,}', q):
        return q.lower()
    if not re.fullmatch(r'\+?[\d\s().\-\u00a0]{3,24}', q):
        return ''
    d = re.sub(r'\D', '', q)
    if q.startswith('+'):
        return '+' + d if 7 <= len(d) <= 15 else ''
    if american and len(d) == 10:
        return '+1' + d
    if american and len(d) == 11 and d[0] == '1':
        return '+' + d
    return d if 3 <= len(d) <= 6 else ''   # (a short number, as banks text from; anything longer needs its country)


class AddressBook:
    """The names in this Mac's Contacts, read from their files."""

    def __init__(self, folder):
        self.folder, self.at, self.people, self.by = os.path.expanduser(folder), 0, [], {}
        self.lock = threading.Lock()

    def load(self):
        with self.lock:
            if self.at and time.time() - self.at < 300:
                return
            people = []
            for d in sorted(glob.glob(os.path.join(glob.escape(self.folder), 'Sources', '*'))) + [self.folder]:
                files = [(int(m.group(1)), f) for f in glob.glob(os.path.join(glob.escape(d), 'AddressBook-v*.abcddb')) for m in [re.search(r'-v(\d+)\.abcddb$', f)] if m]
                if files:
                    try:
                        people += self.read(max(files)[1])
                    except sqlite3.Error:
                        pass   # (then its numbers stay numbers)
            by = {}
            for p in people:
                for h in p['handles']:
                    by.setdefault(handle_key(h), p)
            self.people, self.by, self.at = people, by, time.time()

    @staticmethod
    def read(path):
        con = sqlite3.connect('file:%s?mode=ro' % urllib.parse.quote(path), uri=True, timeout=1)
        try:
            cols = {r[1] for r in con.execute('PRAGMA table_info(ZABCDRECORD)')}
            col = lambda c: c if c in cols else "''"   # noqa: E731
            out = {}
            for pk, nick, first, last, org, mid, pre, post in con.execute('SELECT Z_PK, %s FROM ZABCDRECORD' % ', '.join(col(c) for c in ('ZNICKNAME', 'ZFIRSTNAME', 'ZLASTNAME', 'ZORGANIZATION', 'ZMIDDLENAME', 'ZTITLE', 'ZSUFFIX'))):
                join = lambda *x: ' '.join(str(y).strip() for y in x if y and str(y).strip())   # noqa: E731
                name = join(first, last) or join(nick) or join(org)
                if name:   # (names: every way another app may write this one)
                    out[pk] = {'name': name[:80], 'nick': join(nick)[:80], 'handles': [],
                               'names': {plain_name(n) for n in (name, join(nick), join(last, first), join(first, mid, last), join(pre, first, last), join(first, last, post), join(pre, first, mid, last, post)) if n}}
            for table, what in (('ZABCDPHONENUMBER', 'ZFULLNUMBER'), ('ZABCDEMAILADDRESS', 'ZADDRESS')):
                for pk, h in con.execute('SELECT ZOWNER, %s FROM %s' % (what, table)):
                    if pk in out and h and str(h).strip():
                        out[pk]['handles'].append(str(h).strip())
            return [p for p in out.values() if p['handles']]
        finally:
            con.close()

    def person(self, handle):
        self.load()
        return self.by.get(handle_key(handle))

    def find(self, q):
        self.load()
        w = q.strip().lower()
        return [p for p in self.people if w and (w in p['name'].lower() or w in p['nick'].lower())]


class Texts:
    """This Mac's texts: a list of conversations, what's in one, and sending. The database is only ever read."""

    def __init__(self, db=TEXTS_DB, book=TEXTS_BOOK):
        self.path, self.book = os.path.expanduser(db), AddressBook(book)
        self.lock, self.sending, self.sent = threading.Lock(), threading.Lock(), {}
        self.american = None
        self.screen, self.asking, self.friends, self.points = threading.Lock(), threading.Lock(), {'at': 0, 'people': []}, {}
        self.quiet_at, self.quiet, self.ready = None, None, False

    # -- the database --
    def open(self):
        try:
            with open(self.path, 'rb') as f:
                f.read(16)
        except FileNotFoundError:
            raise TextsError('There are no messages on this Mac. Open the Messages app there and sign in with your Apple Account.', need='messages')
        except OSError:
            raise TextsError(NO_DISK, need='disk')
        try:
            con = sqlite3.connect('file:%s?mode=ro' % urllib.parse.quote(self.path), uri=True, timeout=3)
            con.row_factory = sqlite3.Row
            con.execute('SELECT MAX(ROWID) FROM message').fetchone()
            return con
        except sqlite3.Error as e:
            raise TextsError(NO_DISK if 'authoriz' in str(e) or 'unable to open' in str(e) else 'The Mac’s message database can’t be read: %s' % e, need='disk')

    @staticmethod
    def cols(con, table):
        return {r[1] for r in con.execute('PRAGMA table_info(%s)' % table)}

    def name(self, handle):
        p = self.book.person(handle)
        return p['name'] if p else handle_say(handle)

    def key(self, handle):
        # One conversation per person, as in Messages: iMessage and SMS, number and e-mail address together.
        p = self.book.person(handle)
        return 'p:%s:%s' % (p['name'].lower(), handle_key(p['handles'][0])) if p else 'h:' + handle_key(handle)

    def rooms(self, con):
        """Every chat row, with who's in it. Chats with the same person share a key, and a
        home: the id that conversation has here, whichever of its rows was used last."""
        who, homes = {}, {}
        for cid, h in con.execute('SELECT j.chat_id, h.id FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id ORDER BY h.ROWID'):
            if h not in who.setdefault(cid, []):
                who[cid].append(h)
        rooms, have, quiet = {}, self.cols(con, 'chat'), self.muted_ids()
        junk = 'is_filtered = 2' if 'is_filtered' in have else '0'
        more = ', '.join(c if c in have else 'NULL AS ' + c for c in ('properties', 'group_id', 'original_group_id'))
        for r in con.execute('SELECT ROWID AS id, guid, style, chat_identifier AS ident, service_name AS service, display_name AS title, %s AS junk, %s FROM chat ORDER BY ROWID' % (junk, more)):
            group = r['style'] == 43
            people = who.get(r['id']) or ([] if group else [r['ident'] or ''])
            rooms[r['id']] = {'id': r['id'], 'guid': r['guid'] or '', 'ident': r['ident'] or '', 'service': r['service'] or '', 'title': (r['title'] or '').strip(), 'group': group, 'who': people, 'junk': bool(r['junk']),
                              'key': 'g:%d' % r['id'] if group else self.key(people[0]),
                              'muted': bool({r['ident'], r['group_id'], r['original_group_id']} & quiet) or self.alerts_off(r['properties'])}
            rooms[r['id']]['home'] = homes.setdefault(rooms[r['id']]['key'], r['id'])
        return rooms

    # -- Hide Alerts --
    @staticmethod
    def alerts_off(blob):
        """Up to macOS 26 it's written with the conversation."""
        if not blob or b'ignoreAlertsFlag' not in bytes(blob):
            return False
        try:
            return bool(plistlib.loads(bytes(blob)).get('ignoreAlertsFlag'))
        except Exception:  # noqa: BLE001 (not a list of settings)
            return False

    def muted_ids(self, now=False):
        """On newer macOS (seen on 26.7 and 27) it's a list of its own: number, address or group, and until when."""
        path = os.path.expanduser('~/Library/Preferences/com.apple.MobileSMS.CKDNDList.plist')
        try:
            at = os.stat(path).st_mtime_ns
        except OSError:
            at = 0
        if now or self.quiet is None or at != self.quiet_at:
            try:   # (asked for, not read from the file: that one is some seconds behind)
                r = subprocess.run(['defaults', 'export', 'com.apple.MobileSMS.CKDNDList', '-'], capture_output=True, timeout=5, stdin=subprocess.DEVNULL)
                list_ = plistlib.loads(r.stdout).get('CKDNDListKey')
                self.quiet = {str(k) for k, until in list_.items() if not isinstance(until, (int, float)) or until > time.time() - APPLE_2001} if isinstance(list_, dict) else set()
            except Exception:  # noqa: BLE001 (nobody was ever muted, or an older macOS)
                self.quiet = set()
            self.quiet_at = at
        return self.quiet

    def link(self, room):
        """The address Messages itself uses for a conversation."""
        ident = room['ident']
        if re.fullmatch(r'chat\d{1,40}|[0-9a-fA-F]{32}|[^@\s\x00-\x1f\x7f]+@(?i:rbm\.goog)', ident):
            return 'imessage:open?' + urllib.parse.urlencode({'groupid': ident})
        if not room['group'] and re.fullmatch(r'\+?\d{3,15}|[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+', ident):
            return 'imessage:open?' + urllib.parse.urlencode({'address': ident})
        raise TextsError('That conversation can’t be opened from here: do it in the Messages app on the Mac.')

    def press(self, room, all_, **what):
        return self.look_at({'do': 'press', 'url': self.link(room), 'ids': sorted({r['ident'] for r in all_ if r['ident']}), **what})

    def new_ones(self, con, all_):
        return con.execute('SELECT COUNT(*) FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID WHERE m.is_read = 0 AND m.is_from_me = 0 AND m.item_type = 0 AND j.chat_id IN (%s)' % ','.join('?' * len(all_)), [r['id'] for r in all_]).fetchone()[0]

    def mute(self, chat, on):
        """Hide Alerts, on or off, in the Messages app of this Mac."""
        con = self.open()
        try:
            def now():
                self.muted_ids(now=True)
                return any(r['muted'] for r in self.same(con, chat)[1])
            room, all_ = self.same(con, chat)
            if now() != bool(on):   # (it's one item that turns it over: only pressed when it's needed)
                self.press(room, all_, item='toggleHideAlerts:', called=['Hide Alerts', 'Show Alerts'])
                if not soon(lambda: now() == bool(on), 6, 0.4):
                    raise TextsError('It was pressed, but the Mac doesn’t show it as %s. Look at the conversation in the Messages app there.' % ('muted' if on else 'unmuted'))
            return {'chat': room['home'], 'muted': bool(on)}
        finally:
            con.close()

    def seen(self, chat):
        """Marks a conversation as read: Messages shows it for a moment. Whoever wrote sees “Read”, if this Mac sends that."""
        con = self.open()
        try:
            room, all_ = self.same(con, chat)
            if self.new_ones(con, all_):
                self.press(room, all_)
                if not soon(lambda: not self.new_ones(con, all_), 3, 0.3):
                    self.press(room, all_, item='keyCommandToggleUnreadState:', called=['Mark as Read'], only='Mark as Read')
                    if not soon(lambda: not self.new_ones(con, all_), 4, 0.3):
                        raise TextsError('The Messages app opened it, but still counts it as unread.')
            return {'chat': room['home'], 'unread': 0}
        finally:
            con.close()

    # -- Find My --
    def look_at(self, q, seconds=60):
        """One look at another app, by a process of its own: one at a time."""
        with self.screen:
            try:
                r = subprocess.run([sys.executable, os.path.abspath(sys.argv[0]), '--messages-screen'], input=json.dumps(q), capture_output=True, text=True, errors='replace', timeout=seconds)
                a = json.loads(r.stdout)
            except subprocess.TimeoutExpired:
                raise TextsError('The Mac didn’t get that done in time. Is a question open on its screen?')
            except (OSError, ValueError):
                raise TextsError('Looking at the Mac’s screen stopped halfway.')
        if a.get('error'):
            raise TextsError(a.pop('error'), **a)
        return a

    def people(self, wake=False, old=45):
        """Everyone who shares their location with the owner, and which conversations they're in. Only ever kept in memory."""
        with self.asking:   # (two asked at once: the second one gets what the first one found)
            f = self.friends
            if time.time() - f['at'] > (4 if wake else old):
                got, before = self.look_at({'do': 'people', 'wake': bool(wake)}), {p['name']: p for p in f['people']}
                for p in got['people']:
                    p['id'] = hashlib.sha256(('find my ' + p['name']).encode()).hexdigest()[:12]
                    o = before.get(p['name']) or {}
                    if o.get('address') and o.get('place') == p['place'] and time.time() - o.get('looked', 0) < 900:
                        p.update(address=o['address'], looked=o['looked'])
                self.whose(got['people'])
                self.friends = f = {'at': time.time(), 'people': got['people'], 'busy': bool(got.get('busy'))}
        return {'at': int(f['at'] * 1000), 'people': [{k: v for k, v in p.items() if k != 'looked'} for p in f['people']], **({'busy': True} if f.get('busy') else {})}

    def whose(self, people):
        """Finds each one's contact by the name Find My shows, and their conversations. With two of the same name, neither."""
        self.book.load()
        con = self.open()
        try:
            rooms = self.rooms(con)
        finally:
            con.close()
        for p in people:
            w, to = plain_name(p['name']), handle_new(p['name'], self.us())
            found = [c for c in self.book.people if w in c['names']] if not to else [self.book.person(to) or {'name': p['name'], 'handles': [to]}]
            keys = [{handle_key(h) for h in c['handles']} for c in found]
            if not found or p.get('twice') or any(not (k & keys[0]) for k in keys):
                continue
            mine = set().union(*keys)
            p['to'] = next((x for x in (handle_new(h, self.us()) for c in found for h in c['handles']) if x), '')
            alone = [r for r in rooms.values() if not r['group'] and handle_key(r['who'][0]) in mine]
            p['chat'] = alone[0]['home'] if alone else 0
            p['in'] = sorted({r['home'] for r in rooms.values() if not r['junk'] and any(handle_key(h) in mine for h in r['who'])})[:60]
            p['known'] = True

    def where(self, who):
        """One person's whole address, from their own entry in Find My."""
        self.people(old=600)
        p = next((p for p in self.friends['people'] if p['id'] == who), None)
        if not p:
            raise TextsError('That person doesn’t share a location with you any more.')
        if p['place'] and not p.get('twice') and time.time() - p.get('looked', 0) > 120:
            p['address'] = self.look_at({'do': 'details', 'name': p['name']}).get('address') or ''
            p['looked'] = time.time()
        return {'at': int(self.friends['at'] * 1000), 'person': {k: v for k, v in p.items() if k != 'looked'}}

    # -- Focus --
    def focus_ready(self):
        self.ready = self.ready or FOCUS_SHORTCUT in run_quiet(['/usr/bin/shortcuts', 'list'], 15).splitlines()
        return self.ready

    def focus(self, which='', on=True):
        """The Focuses, after turning one on or off if that's asked."""
        r = focus_read()
        m = next((m for m in r['modes'] if m['id'] == which), None)
        if which and not m:
            raise TextsError('That Focus isn’t on the Mac any more.')
        if m and (r['on'] == which) != bool(on):
            if sum(x['name'] == m['name'] for x in r['modes']) > 1:
                raise TextsError('Two Focuses are called “%s”, and the Mac tells them apart only by name. Rename one of them.' % m['name'])
            self.ready = False
            if not self.focus_ready():
                raise TextsError('The Mac needs the shortcut “%s” for this. Run the set-up there again.' % FOCUS_SHORTCUT, need='shortcut')
            try:
                done = subprocess.run(['/usr/bin/shortcuts', 'run', FOCUS_SHORTCUT], input=json.dumps({'focus': m['name'], 'on': bool(on)}), capture_output=True, text=True, errors='replace', timeout=30)
            except subprocess.TimeoutExpired:
                raise TextsError('The shortcut didn’t finish on the Mac. Is a question open on its screen?')
            if not soon(lambda: (focus_read()['on'] == which) == bool(on), 6, 0.3):
                raise TextsError('The Mac didn’t turn it %s%s' % ('on' if on else 'off', ': ' + done.stderr.strip()[-200:] if done.stderr.strip() else '.'))
            r = focus_read()
        return dict(r, ready=self.focus_ready())

    def focus_make(self):
        """Makes the shortcut and opens it: “Add Shortcut” on the Mac's screen is for its owner to press."""
        if self.focus_ready():
            return {'ready': True}
        folder = os.path.expanduser(TEXTS_DIR)
        plain, signed = os.path.join(folder, 'focus.shortcut'), os.path.join(folder, FOCUS_SHORTCUT + '.shortcut')
        with open(plain, 'wb') as f:
            plistlib.dump(focus_shortcut(), f, fmt=plistlib.FMT_BINARY)
        why = ''
        for _ in range(4):   # (it only signs while the Shortcuts app is running)
            subprocess.run(['/usr/bin/open', '-g', '-b', 'com.apple.shortcuts'], capture_output=True, timeout=20)
            time.sleep(2)
            try:
                r = subprocess.run(['/usr/bin/shortcuts', 'sign', '--mode', 'people-who-know-me', '-i', plain, '-o', signed], capture_output=True, text=True, errors='replace', timeout=60, stdin=subprocess.DEVNULL)
            except subprocess.TimeoutExpired:
                why = 'Apple’s signing didn’t answer'
                continue
            why = (r.stderr or r.stdout or '').strip()[-240:]
            if r.returncode == 0 and os.path.exists(signed):
                subprocess.run(['/usr/bin/open', signed], capture_output=True, timeout=20)
                return {'ready': False, 'asked': True}
            if 'iCloud' in why:
                break
        raise TextsError('The shortcut for Focus couldn’t be made: %s' % (why or 'the Shortcuts app didn’t say why'))

    # -- maps --
    def maps(self, q):
        tool = os.path.join(os.path.expanduser(TEXTS_DIR), 'maps')
        if not os.access(tool, os.X_OK):
            raise TextsError('This Mac can’t draw maps yet. Run the set-up there again.', need='maps')
        try:
            r = subprocess.run([tool], input=json.dumps(q), capture_output=True, text=True, errors='replace', timeout=50)
            return json.loads(r.stdout)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            raise TextsError('The Mac’s maps didn’t answer.')

    def map(self, who, w, h, dark=False, span=0, mid=None):
        """A picture of the map around these people, drawn by the Mac's own Maps, and where on it each one is."""
        self.people(old=600)
        some = [p for p in self.friends['people'] if p['place'] and (not who or p['id'] in who)][:40]
        # (“Home” or “Work” alone isn't a place on a map.)
        spot = {p['id']: p.get('address') or (p['place'] if ',' in p['place'] else '') for p in some}
        new = list(dict.fromkeys(x for x in spot.values() if x and x not in self.points))
        if new:
            if len(self.points) > 200:
                self.points.clear()
            r = self.maps({'find': new})
            for x, at in zip(new, r.get('found') or []):
                if at:
                    self.points[x] = at
        pins = [{'id': p['id'], 'at': self.points[spot[p['id']]], 'exact': bool(p.get('address'))} for p in some if spot[p['id']] in self.points]
        if not pins:
            raise TextsError('The map doesn’t know that place.', need='place')
        lat, lon = [p['at'][0] for p in pins], [p['at'][1] for p in pins]
        w, h = max(80, min(900, int(w or 320))), max(60, min(700, int(h or 180)))
        if not mid:
            mid = [(min(lat) + max(lat)) / 2, (min(lon) + max(lon)) / 2]
        if not span:   # (metres from side to side)
            wide = (max(lon) - min(lon)) * 111320 * max(0.05, math.cos(math.radians(mid[0])))
            span = max(1500 if all(p['exact'] for p in pins) else 16000, wide * 1.8, (max(lat) - min(lat)) * 111320 * 2 * w / h)   # (room at the edges)
        span = max(200, min(12000000, float(span)))
        with tempfile.TemporaryDirectory(prefix='saints-') as tmp:
            to = os.path.join(tmp, 'map.jpg')
            r = self.maps({'to': to, 'lat': mid[0], 'lon': mid[1], 'span': span, 'w': w, 'h': h, 'dark': bool(dark), 'pins': [p['at'] for p in pins]})
            if not os.path.isfile(to) or len(r.get('pins') or []) != len(pins):
                raise TextsError('The Mac couldn’t draw the map%s.' % (' (%s)' % r['why'] if r.get('why') else ''))
            with open(to, 'rb') as f:
                data = base64.b64encode(f.read()).decode()
        return {'type': 'image/jpeg', 'data': data, 'w': w, 'h': h, 'span': span, 'mid': mid, 'pins': [dict(p, x=round(xy[0], 1), y=round(h - xy[1], 1)) for p, xy in zip(pins, r['pins'])]}   # (a Mac counts from the bottom)

    def called(self, room):
        if not room['group']:
            return self.name(room['who'][0])
        if room['title']:
            return room['title'][:80]
        names = [self.name(h).split(' ')[0] if self.book.person(h) else self.name(h) for h in room['who']]
        return (', '.join(names[:4]) + (' and %d more' % (len(names) - 4) if len(names) > 4 else '')) or 'Group'

    def chats(self, con=None, limit=80):
        own = con is None
        con = con or self.open()
        try:
            rooms, limit = self.rooms(con), max(1, min(300, int(limit or 80)))
            quiet = {r['key'] for r in rooms.values() if r['muted']}
            unread = dict(con.execute('SELECT j.chat_id, COUNT(*) FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID WHERE m.is_read = 0 AND m.is_from_me = 0 AND m.item_type = 0 GROUP BY j.chat_id'))
            out, seen = [], {}
            for r in con.execute('SELECT chat_id, MAX(message_date) AS at, message_id AS mid FROM chat_message_join GROUP BY chat_id ORDER BY at DESC LIMIT ?', (limit * 3,)):
                room = rooms.get(r['chat_id'])
                if not room or room['junk']:
                    continue
                if room['key'] in seen:
                    seen[room['key']]['unread'] += unread.get(room['id'], 0)
                    continue
                if len(out) >= limit:
                    continue
                c = {'id': room['home'], 'name': self.called(room), 'group': room['group'], 'who': [handle_say(h) for h in room['who'][:20]], 'service': room['service'], 'titled': bool(room['title']),
                     'at': apple_ms(r['at']), 'unread': unread.get(room['id'], 0), 'muted': room['key'] in quiet, 'last': self.preview(con, r['mid'], room)}
                seen[room['key']] = c
                out.append(c)
            return out
        finally:
            if own:
                con.close()

    def preview(self, con, mid, room):
        gone = ' OR '.join('m.%s > 0' % c for c in ('date_retracted', 'date_edited') if c in self.cols(con, 'message')) or '0'
        m = con.execute('SELECT m.text, m.attributedBody AS body, m.is_from_me AS me, m.cache_has_attachments AS files, h.id AS who, (%s) AS gone FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE m.ROWID = ?' % gone, (mid,)).fetchone()
        if not m:
            return {'text': '', 'me': False}
        text = self.said(m['text'], m['body'])
        return {'text': re.sub(r'\s+', ' ', text)[:140] or ('Attachment' if m['files'] else 'Unsent message' if m['gone'] else 'App message'), 'me': bool(m['me']),
                **({'from': self.name(m['who']).split(' ')[0]} if room['group'] and not m['me'] and m['who'] else {})}

    @staticmethod
    def said(text, body):
        return (text or typed_text(body)).replace('\ufffc', '').replace('\r', '\n').strip('\n')

    def same(self, con, chat):
        """The conversation's row that was used last, and all of its rows."""
        rooms = self.rooms(con)
        room = rooms.get(int(chat or 0))
        if not room:
            raise TextsError('That conversation isn’t on the Mac any more.')
        all_ = [r for r in rooms.values() if r['key'] == room['key']]
        if len(all_) > 1:
            last = con.execute('SELECT chat_id FROM chat_message_join WHERE chat_id IN (%s) ORDER BY message_date DESC LIMIT 1' % ','.join('?' * len(all_)), [r['id'] for r in all_]).fetchone()
            room = rooms[last[0]] if last else room
        return room, all_

    WANT = ('guid', 'text', 'attributedBody', 'service', 'error', 'is_sent', 'is_delivered', 'date_delivered', 'date_read', 'date_edited', 'date_retracted', 'schedule_type', 'thread_originator_guid')

    def rows(self, con, where, args, order, limit):
        have = self.cols(con, 'message')
        pick = ', '.join('m.%s' % c if c in have else 'NULL AS %s' % c for c in self.WANT)
        return con.execute('SELECT m.ROWID AS id, m.date, m.is_from_me AS me, h.id AS who, %s FROM message m %s ORDER BY %s LIMIT ?' % (pick, where, order), (*args, limit)).fetchall()

    def read(self, chat, before='', limit=50, con=None):
        own = con is None
        con = con or self.open()
        try:
            room, all_ = self.same(con, chat)
            limit = max(1, min(200, int(limit or 50)))
            ids, before = [r['id'] for r in all_], str(before or '')
            cut = before if re.fullmatch(r'\d{1,20}', before) else ''
            rows = self.rows(con, 'JOIN chat_message_join j ON j.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE j.chat_id IN (%s) AND m.item_type = 0 '
                             'AND COALESCE(m.associated_message_type, 0) < 1000%s' % (','.join('?' * len(ids)), ' AND j.message_date < ?' if cut else ''),
                             (*ids, *([int(cut)] if cut else [])), 'j.message_date DESC, m.ROWID DESC', limit)
            taps, files = self.taps(con, [r['guid'] for r in rows]), self.files(con, [r['id'] for r in rows])
            quotes = self.quotes(con, [r['thread_originator_guid'] for r in rows if r['thread_originator_guid']])
            out, size, more = [], 0, len(rows) == limit
            for r in rows:   # (the newest first: what doesn't fit is older)
                m = self.message(r, room, files.get(r['id']), taps.get(r['guid']), quotes)
                size += len(json.dumps(m))
                if out and size > TEXTS_ANSWER:
                    more = True
                    break
                out.append(m)
            kept = rows[:len(out)]
            return {'chat': {'id': room['home'], 'name': self.called(room), 'group': room['group'], 'who': [{'name': self.name(h), 'handle': handle_say(h)} for h in room['who'][:40]],
                             'service': self.way(con, room, all_), 'muted': any(r['muted'] for r in all_)}, 'messages': out[::-1], 'before': str(kept[-1]['date']) if kept and more else ''}
        finally:
            if own:
                con.close()

    def message(self, r, room, files=None, taps=None, quotes=None):
        text = self.said(r['text'], r['attributedBody'])
        m = {'id': r['id'], 'at': apple_ms(r['date']), 'me': bool(r['me']), 'text': text[:20000], 'service': r['service'] or ''}
        if room['group'] and not r['me']:
            m['from'] = self.name(r['who']) if r['who'] else ''
        if files:
            m['files'] = files
        if taps:
            m['taps'] = taps
        if r['thread_originator_guid'] and quotes and quotes.get(r['thread_originator_guid']):
            m['reply'] = quotes[r['thread_originator_guid']]
        if r['date_retracted'] or (r['date_edited'] and not text and not files):
            m.update(gone=True, text='')
        elif r['date_edited']:
            m['edited'] = True
        if not text and not files and not m.get('gone'):
            m['odd'] = True   # (an app's own message: a game, Apple Pay …)
        if r['me']:
            m['state'] = 'failed' if r['error'] else 'read' if r['date_read'] else 'delivered' if r['is_delivered'] or r['date_delivered'] else 'sent' if r['is_sent'] else 'later' if r['schedule_type'] == 2 else 'sending'
            if r['error']:
                m['error'] = int(r['error'])
            for k, col in (('read', 'date_read'), ('came', 'date_delivered')):
                if apple_ms(r[col]):
                    m[k] = apple_ms(r[col])
        return m

    def taps(self, con, guids):
        """Tapbacks on these messages: [{e: '❤️', from: 'Mom'}], the ones taken back left out."""
        forms = {f + g: g for g in guids if g for f in ('p:0/', 'p:1/', 'p:2/', 'bp:', '')}
        out, keys = {}, list(forms)
        emoji = 'm.associated_message_emoji' if 'associated_message_emoji' in self.cols(con, 'message') else 'NULL'
        for i in range(0, len(keys), 800):
            part = keys[i:i + 800]
            for on, kind, me, who, e in con.execute('SELECT m.associated_message_guid, m.associated_message_type, m.is_from_me, h.id, %s FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id '
                                                    'WHERE m.associated_message_guid IN (%s) ORDER BY m.date' % (emoji, ','.join('?' * len(part))), part):
                if kind != 1000 and not 2000 <= (kind or 0) <= 3999:   # (1000: a sticker put on it; 4000: a poll's votes)
                    continue
                mine = out.setdefault(forms[on], {})
                by = 'You' if me else self.name(who) if who else ''
                if kind >= 3000:
                    mine.pop(by, None)
                else:
                    mine[by] = TAPBACKS.get(kind) or (e or '')[:16] or '\u2728'
        return {g: [{'e': e, 'from': by} for by, e in t.items()] for g, t in out.items() if t}

    def quotes(self, con, guids):
        out, guids = {}, list(dict.fromkeys(guids))[:200]
        if guids:
            for g, text, body in con.execute('SELECT guid, text, attributedBody FROM message WHERE guid IN (%s)' % ','.join('?' * len(guids)), guids):
                out[g] = re.sub(r'\s+', ' ', self.said(text, body))[:120] or 'Attachment'
        return out

    def files(self, con, ids):
        out = {}
        if ids:
            hide = 'a.hide_attachment' if 'hide_attachment' in self.cols(con, 'attachment') else '0'
            for mid, aid, name, path, mime, size, hidden in con.execute('SELECT j.message_id, a.ROWID, a.transfer_name, a.filename, a.mime_type, a.total_bytes, %s FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id '
                                                                        'WHERE j.message_id IN (%s) ORDER BY a.ROWID' % (hide, ','.join('?' * len(ids))), ids):
                name = name or os.path.basename(path or '') or 'file'
                if hidden or name.endswith('.pluginPayloadAttachment'):
                    continue
                kind = (mime or '').split('/')[0]
                out.setdefault(mid, []).append({'id': aid, 'name': name[:120], 'kind': kind if kind in ('image', 'video', 'audio') else 'file', 'size': int(size or 0)})
        return out

    def photo(self, aid):
        """A picture someone sent, made small enough for the console."""
        con = self.open()
        try:
            r = con.execute('SELECT filename, mime_type FROM attachment WHERE ROWID = ?', (int(aid or 0),)).fetchone()
        finally:
            con.close()
        if not r or not str(r['mime_type'] or '').startswith('image/'):
            raise TextsError('That isn’t a picture.')
        path, home = os.path.realpath(os.path.expanduser(r['filename'] or '')), os.path.realpath(os.path.dirname(self.path))
        if not path.startswith(home + os.sep) or os.path.dirname(path) == home:   # (a folder in there: not the database beside them)
            raise TextsError('That picture isn’t with the Mac’s messages.')
        if not os.path.isfile(path):
            raise TextsError('That picture is only in iCloud: open the conversation on the Mac once, and it comes.')
        with tempfile.TemporaryDirectory(prefix='saints-') as tmp:
            for side, quality in ((1400, 70), (900, 55), (500, 45)):
                small = os.path.join(tmp, '%d.jpg' % side)
                try:
                    subprocess.run(['/usr/bin/sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', str(quality), '-Z', str(side), path, '--out', small], capture_output=True, timeout=25, stdin=subprocess.DEVNULL)
                except (OSError, subprocess.TimeoutExpired):
                    break
                if os.path.isfile(small) and os.path.getsize(small) <= 450 * 1024:
                    with open(small, 'rb') as f:
                        return {'type': 'image/jpeg', 'data': base64.b64encode(f.read()).decode()}
        raise TextsError('The Mac couldn’t make that picture small enough to show.')

    # -- what's new --
    def marks(self, con, ids):
        """Changes when a message comes or goes, or when one in this conversation is delivered, read, edited or gets a tapback."""
        top = con.execute('SELECT MAX(ROWID) FROM message').fetchone()[0] or 0
        sig = [top, sorted(self.muted_ids()), con.execute('SELECT COUNT(*) FROM message WHERE is_read = 0 AND is_from_me = 0 AND item_type = 0').fetchone()[0]]
        if ids:
            for r in self.rows(con, 'JOIN chat_message_join j ON j.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE j.chat_id IN (%s)' % ','.join('?' * len(ids)), ids, 'j.message_date DESC', 25):
                sig.append((r['id'], r['error'], r['is_sent'], r['is_delivered'], bool(r['date_read']), r['date_edited'], r['date_retracted']))
        return hashlib.sha256(repr([tuple(x) if isinstance(x, tuple) else x for x in sig]).encode()).hexdigest()[:24]

    def look(self, chat=0, mark='', wait=0, limit=50):
        """The list and one conversation; with a mark from last time, only once something changed (or nothing, after a while)."""
        until = time.time() + max(0, min(25, float(wait or 0)))
        con = self.open()
        try:
            ids = [r['id'] for r in self.same(con, chat)[1]] if chat else []
            while True:
                now = self.marks(con, ids)
                if now != mark:
                    return {'mark': now, 'chats': self.chats(con), **({'open': self.read(chat, limit=limit, con=con)} if chat else {})}
                if time.time() >= until:
                    return {'mark': now, 'same': True}
                time.sleep(0.7)
        finally:
            con.close()

    # -- who's meant --
    def find(self, q, con=None):
        """Conversations and people whose name, number or address this could be: the best first."""
        q = str(q or '').strip()
        if not q:
            return []
        w, key, out, seen = q.lower(), handle_key(q), [], set()
        for c in self.chats(con, 300):
            keys = {handle_key(h) for h in c['who']}
            nick = '' if c['group'] else (self.book.person(c['who'][0]) or {}).get('nick', '').lower()
            rank = self.rank(w, c['name'].lower(), nick, not c['group'] and key in keys and len(key) > 2)
            if c['group'] and rank and not c['titled']:   # (a group that's only called by who's in it)
                rank = max(rank, 4)
            if rank < 9:
                out.append((rank, {'chat': c['id'], 'name': c['name'], 'group': c['group'], 'who': c['who'], 'at': c['at']}))
                if not c['group']:
                    seen |= keys | {handle_key(h) for h in (self.book.person(c['who'][0]) or {}).get('handles', [])}
        for p in self.book.find(q):
            n = p['name'].lower()
            fresh = [h for h in p['handles'] if handle_key(h) not in seen]
            if len(fresh) == len(p['handles']):
                to = next((x for x in (handle_new(h, self.us()) for h in fresh) if x), '')
                if to:
                    out.append((self.rank(w, n, p['nick'].lower()), {'to': to, 'name': p['name'], 'group': False, 'who': [handle_say(to)], 'at': 0}))
        to = handle_new(q, self.us())
        if to and handle_key(to) not in seen:
            out.append((0, {'to': to, 'name': self.name(to), 'group': False, 'who': [handle_say(to)], 'at': 0}))
        out.sort(key=lambda x: (x[0], -x[1]['at']))
        first = sum(1 for rank, _ in out if rank <= 1) == 1   # (the only one with that first name)
        return [dict(x, sure=rank == 0 or (rank == 1 and first), exact=rank == 0) for rank, x in out[:12]]

    @staticmethod
    def rank(w, name, nick, same=False):
        return (0 if same or w in (name, nick) else 1 if name.split(' ')[0] == w else 2 if name.startswith(w) or nick.startswith(w)
                else 3 if re.search(r'(^|[\s,])' + re.escape(w), name) else 5 if w in name or w in nick else 9)

    def us(self):
        if self.american is None:
            here = run_quiet(['defaults', 'read', '-g', 'AppleLocale']).strip()
            self.american = not here or bool(re.search(r'_(US|CA|PR)', here))
        return self.american

    # -- sending --
    def way(self, con, room, all_):
        """iMessage or SMS: as the last message that got through, and SMS for a number that isn't on iMessage.
        (The conversation's own row isn't enough: newer Macs keep both in one, called iMessage.)"""
        if room['group']:
            return room['service'] or 'iMessage'
        phone = '@' not in room['who'][0]
        for r in con.execute('SELECT m.service, m.error FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID WHERE j.chat_id IN (%s) AND m.item_type = 0 ORDER BY j.message_date DESC, m.ROWID DESC LIMIT 40'
                             % ','.join('?' * len(all_)), [r['id'] for r in all_]):
            if not r['error'] and r['service']:
                return r['service']
            if r['error'] == 22 and phone:
                return 'SMS'
        return room['service'] or 'iMessage'

    def send(self, text, chat=0, to='', service='', ref=''):
        text = str(text or '').replace('\r\n', '\n').replace('\r', '\n').replace('\x00', '').strip('\n')
        if not text.strip():
            raise TextsError('There’s nothing to send.')
        if len(text) > TEXTS_LONGEST:
            raise TextsError('That’s %d characters; one text can have %d.' % (len(text), TEXTS_LONGEST))
        ref = str(ref or '')[:64]
        with self.sending:
            for k in [k for k, v in self.sent.items() if time.time() - v[0] > 6 * 3600]:
                del self.sent[k]
            if ref and ref in self.sent:   # (asked twice, because the first answer got lost: it isn't sent twice)
                if isinstance(self.sent[ref][1], TextsError):
                    raise self.sent[ref][1]
                return self.sent[ref][1]
            try:
                r = self.send_now(text, chat, to, 'SMS' if str(service).upper() == 'SMS' else '')
            except TextsError as e:
                if ref and e.more.get('unsure'):
                    self.sent[ref] = (time.time(), e)
                raise
            if ref:
                self.sent[ref] = (time.time(), r)
            return r

    def send_now(self, text, chat, to, service):
        con = self.open()
        try:
            room, all_, who, asked = None, [], '', service
            if chat:
                room, all_ = self.same(con, chat)
                who, service = '' if room['group'] else room['who'][0], service or self.way(con, room, all_)
            else:
                who = handle_new(to, self.us())
                if not who:
                    raise TextsError('“%s” isn’t a phone number or an e-mail address. A number from another country needs its code, like +44 …' % str(to)[:60])
                service = service or 'iMessage'
            found = self.send_as(con, text, room, all_, who, service)
            if found['error'] == 22 and who and '@' not in who and not asked:
                # The number isn't on iMessage, so nothing went out: as a text message then, as an iPhone does.
                try:
                    found = self.send_as(con, text, room, all_, who, 'SMS')
                except TextsError as e:
                    if e.more.get('unsure'):
                        raise
            at = con.execute('SELECT chat_id FROM chat_message_join WHERE message_id = ?', (found['id'],)).fetchone()
            here = room or (self.rooms(con).get(at[0]) if at else None) or {'group': False, 'home': 0}
            return {'message': self.message(found, here), 'chat': here['home']}
        finally:
            con.close()

    def send_as(self, con, text, room, all_, who, service):
        """Sends it and waits until it's in the Mac's own list of messages; only then it counts as sent."""
        green, ids = service in ('SMS', 'RCS'), []
        # The conversation's rows for that service, the last used first. (macOS 26 keeps "any;-;+1555…", an
        # address its own Messages may not know. What isn't found was surely not sent, so the next may be tried.)
        for r in [room, *all_] if room else []:
            kind = r['guid'].split(';', 1)
            if room['group'] or ((r['service'] in ('SMS', 'RCS')) == green and not (green and kind[0] == 'any')):
                ids += [r['guid'], *(('%s;%s' % (r['service'] or 'iMessage', kind[1]),) if len(kind) == 2 and kind[0] == 'any' else ())]
        before = con.execute('SELECT MAX(ROWID) FROM message').fetchone()[0] or 0
        self.tell(text, who, 'SMS' if green else 'iMessage', [g for g in dict.fromkeys(ids) if g])
        until, found = time.time() + 9, None
        while time.time() < until:
            found = self.landed(con, before, [r['id'] for r in all_], who, text)
            if found and (found['error'] or found['is_sent'] or found['is_delivered']):
                break
            time.sleep(0.4)
        if not found:
            raise TextsError('Messages took it, but it isn’t in the conversation yet. Look on the Mac or your phone before you send it again.', unsure=True)
        return found

    def check(self, chat=0):
        """Why green texts don't go out: what this Mac can tell. Counts only, no names, numbers or texts."""
        out = {'v': VERSION, 'os': platform.mac_ver()[0]}
        try:
            r = subprocess.run([OSASCRIPT, '-e', TEXTS_ACCOUNTS], capture_output=True, text=True, errors='replace', timeout=30, stdin=subprocess.DEVNULL)
            if r.returncode:
                out['why'] = NO_SEND if '-1743' in r.stderr else (r.stderr or '').strip()[-200:]
            else:
                kinds = [x.split('\t') for x in r.stdout.splitlines() if x.count('\t') == 2]
                out['accounts'] = [{'kind': k, 'on': {'on': True, 'off': False}.get(on), 'up': {'up': True, 'down': False}.get(up)} for k, on, up in kinds]
        except subprocess.TimeoutExpired:
            out['why'] = 'The Messages app on the Mac didn’t answer.'
        con = self.open()
        try:
            since = int((time.time() - APPLE_2001 - 30 * 86400) * 1e9)
            got = con.execute("SELECT is_from_me AS me, error, COUNT(*) AS n FROM message WHERE service IN ('SMS', 'RCS') AND item_type = 0 AND date > ? GROUP BY is_from_me, error", (since,)).fetchall()
            out['month'] = {'received': sum(r['n'] for r in got if not r['me']), 'sent': sum(r['n'] for r in got if r['me'] and not r['error']),
                            'failed': {str(r['error']): r['n'] for r in got if r['me'] and r['error']}}
            # Someone's Mac kept their own number without its "+" in some conversations, and each text from those failed with error 4.
            if 'last_addressed_handle' in self.cols(con, 'chat'):
                bare = [r[0] for r in con.execute("SELECT ROWID, last_addressed_handle FROM chat") if re.fullmatch(r'\d{10,15}', r[1] or '')]
                out['noplus'] = len(bare)
                if chat:
                    out['noplusHere'] = any(r['id'] in bare for r in self.same(con, chat)[1])
        finally:
            con.close()
        return out

    def landed(self, con, before, rows, who, text):
        new = self.rows(con, 'LEFT JOIN handle h ON h.ROWID = m.handle_id WHERE m.ROWID > ? AND m.is_from_me = 1 AND m.item_type = 0 AND COALESCE(m.associated_message_type, 0) = 0', (before,), 'm.ROWID', 40)
        plain = lambda s: re.sub(r'\s+', ' ', unicodedata.normalize('NFC', s)).strip()   # noqa: E731
        for r in new:   # (in the right conversation: macOS 26 sometimes writes a row that's in none, and sends nothing)
            if plain(self.said(r['text'], r['attributedBody'])) == plain(text):
                for cid, ident, style in con.execute('SELECT c.ROWID, c.chat_identifier, c.style FROM chat_message_join j JOIN chat c ON c.ROWID = j.chat_id WHERE j.message_id = ?', (r['id'],)):
                    if cid in rows or (who and style != 43 and handle_key(ident) == handle_key(who)):
                        return r
        return None

    def tell(self, text, who, service, ids):
        with tempfile.TemporaryDirectory(prefix='saints-') as tmp:   # (readable by this user only)
            f = os.path.join(tmp, 'text')
            with open(f, 'w', encoding='utf-8', newline='') as out:
                out.write(text)
            try:
                r = subprocess.run([OSASCRIPT, '-e', TEXTS_SEND, f, who, service, *ids], capture_output=True, text=True, errors='replace', timeout=40, stdin=subprocess.DEVNULL)
            except subprocess.TimeoutExpired:
                raise TextsError('The Messages app on the Mac didn’t answer. If the Mac asks on its screen whether Saints Messages may control Messages, press Allow there. Look at the conversation before you send it again.', unsure=True)
        said = (r.stdout or '').strip('\n').split('\t')
        if said[0] == 'ok':
            return
        phase, n = (said[1], said[2]) if said[0] == 'error' and len(said) > 2 else ('before', (re.search(r'\((-?\d+)\)\s*$', r.stderr or '') or [0, ''])[1])
        if n == '-1743':
            raise TextsError(NO_SEND, need='send')
        if n == '20001':
            raise TextsError('This Mac can’t send SMS yet. On your iPhone: Settings → Apps → Messages → Text Message Forwarding, turn this Mac on.' if service == 'SMS'
                             else 'iMessage isn’t signed in on this Mac: open Messages there → Settings → iMessage.', need='account')
        if n == '-1728':
            raise TextsError('The Messages app doesn’t find that conversation. Open it on the Mac once, then try again.')
        raise TextsError('The Messages app didn’t send it%s.%s' % (' (error %s)' % n if n else '', ' Look at the conversation before you send it again.' if phase == 'after' else ''), unsure=phase == 'after')

    def allow(self):
        """Asks macOS for the permission to send: the question comes up on the Mac's screen."""
        try:
            r = subprocess.run([OSASCRIPT, '-e', TEXTS_ALLOW], capture_output=True, text=True, errors='replace', timeout=170, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return {'send': False, 'waiting': True}
        return {'send': r.returncode == 0, **({} if r.returncode == 0 else {'why': NO_SEND if '-1743' in r.stderr else (r.stderr or '').strip()[-200:]})}

    # -- one request --
    def do(self, q):
        what = str(q.get('do') or 'look')
        if what == 'status':
            try:
                self.open().close()
                return {'on': True, 'read': True, 'v': VERSION}
            except TextsError as e:
                return {'on': True, 'read': False, 'why': str(e), 'need': e.more.get('need', ''), 'v': VERSION}
        if what == 'look':
            return self.look(int(q.get('chat') or 0), str(q.get('mark') or ''), q.get('wait'), q.get('limit') or 50)
        if what == 'older':
            return self.read(int(q.get('chat') or 0), q.get('before'), q.get('limit') or 50)
        if what == 'chats':
            return {'chats': self.chats(limit=q.get('limit') or 80)}
        if what == 'find':
            return {'found': self.find(str(q.get('q') or '')[:120])}
        if what == 'check':
            return self.check(int(q.get('chat') or 0))
        if what == 'send':
            return self.send(q.get('text'), int(q.get('chat') or 0), q.get('to') or '', q.get('service') or '', q.get('ref'))
        if what == 'photo':
            return self.photo(q.get('id'))
        if what == 'mute':
            return self.mute(int(q.get('chat') or 0), bool(q.get('on')))
        if what == 'seen':
            return self.seen(int(q.get('chat') or 0))
        if what == 'people':
            return self.people(bool(q.get('wake')))
        if what == 'where':
            return self.where(str(q.get('who') or ''))
        if what == 'map':
            return self.map([str(x) for x in q.get('who') or []], q.get('w'), q.get('h'), q.get('dark'), float(q.get('span') or 0), q.get('mid'))
        if what == 'focus':
            return self.focus(str(q.get('id') or ''), bool(q.get('on')))
        raise TextsError('unknown')


def texts_setup(t, q):
    """What only the set-up at the Mac asks for: never passed on from the console."""
    if q['do'] == 'allow':
        return t.allow()
    if q['do'] == 'access':
        return t.look_at({'do': 'access', 'ask': bool(q.get('ask'))})
    return t.focus_make()


def texts_serve():
    """Runs inside the little app, with its permissions: answers one request per connection."""
    folder = os.path.expanduser(TEXTS_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    mom, texts, srv = os.getppid(), Texts(), socket_mine(os.path.join(folder, 'socket'))

    def one(c):
        blind = False
        try:
            c.settimeout(10)
            raw = b''
            while not raw.endswith(b'\n') and len(raw) < 1 << 20:
                part = c.recv(65536)
                if not part:
                    break
                raw += part
            q = json.loads(raw.decode('utf-8'))
            try:
                a = {'ok': True, 'result': texts_setup(texts, q) if q.get('do') in ('allow', 'access', 'shortcut') else texts.do(q)}
                blind = q.get('do') == 'status' and a['result'].get('need') == 'disk'
            except TextsError as e:
                a = {'ok': False, 'error': str(e), **e.more}
                blind = e.more.get('need') == 'disk'
            except Exception as e:  # noqa: BLE001 (it goes back as text; the log gets nothing of it)
                a = {'ok': False, 'error': 'The Mac couldn’t do that: %s' % (str(e)[:200] or e.__class__.__name__)}
            c.settimeout(20)
            c.sendall(json.dumps(a).encode() + b'\n')
        except (OSError, ValueError):
            pass
        finally:
            c.close()
        if blind:   # macOS looks at that switch when a program starts: this one starts again (launchd does it)
            os._exit(3)

    log('messages: ready')
    try:
        texts.open().close()   # (asking once puts the app in the list in System Settings)
    except TextsError as e:
        log('messages: %s' % e)
    while os.getppid() == mom:
        try:
            c, _ = srv.accept()
        except socket.timeout:
            continue
        threading.Thread(target=one, args=(c,), daemon=True).start()
    return 0


def texts_ask(q, timeout=60):
    """A request to the little app, from the agent or from the command line here."""
    if not MAC:
        raise TextsError('Texts work only through a Mac: it has the Messages app.', need='mac')
    c = little_connect(TEXTS_DIR, TEXTS_APP, 'Texts aren’t set up on this Mac yet.', 'Saints Messages isn’t running on the Mac. Run the set-up there again.')
    try:
        c.sendall(json.dumps(q).encode() + b'\n')
        c.settimeout(timeout)
        raw = b''
        while not raw.endswith(b'\n'):
            part = c.recv(1 << 18)
            if not part:
                break
            raw += part
        a = json.loads(raw.decode('utf-8'))
    except socket.timeout:
        raise TextsError('The Mac didn’t answer in time.', unsure=q.get('do') == 'send')
    except (OSError, ValueError):
        raise TextsError('Saints Messages stopped while it was answering.', unsure=q.get('do') == 'send')
    finally:
        c.close()
    if not a.get('ok'):
        raise TextsError(a.get('error') or 'It didn’t work.', **{k: v for k, v in a.items() if k not in ('ok', 'error')})
    return a['result']


# -- the little apps: what the texts and the screen have in common --
def little_plist(ident):
    return os.path.expanduser('~/Library/LaunchAgents/%s.plist' % ident)


def little_built(app, build, program):
    app = os.path.join(os.path.expanduser(app), 'Contents')
    try:
        with open(os.path.join(app, 'Info.plist'), 'rb') as f:
            return plistlib.load(f).get('CFBundleVersion') == build and os.access(os.path.join(app, 'MacOS', program), os.X_OK)
    except (OSError, ValueError, plistlib.InvalidFileException):
        return False


def little_build(app, folder, ident, build, name, program, code, **more):
    """Compiles and signs a little app. False when Apple's (free) Command Line Tools aren't there."""
    if not run_quiet(['xcode-select', '-p']).strip():
        return False
    app, start = os.path.expanduser(app), os.path.join(os.path.expanduser(folder), 'start')
    shutil.rmtree(app, ignore_errors=True)
    os.makedirs(os.path.join(app, 'Contents', 'MacOS'))
    with open(os.path.join(app, 'Contents', 'Info.plist'), 'wb') as f:
        plistlib.dump({'CFBundleIdentifier': ident, 'CFBundleName': name, 'CFBundleDisplayName': name, 'CFBundleExecutable': program,
                       'CFBundlePackageType': 'APPL', 'CFBundleInfoDictionaryVersion': '6.0', 'CFBundleShortVersionString': '1.0', 'CFBundleVersion': build, 'LSUIElement': True,
                       'LSMinimumSystemVersion': '11.0', **more}, f)
    with tempfile.TemporaryDirectory(prefix='saints-') as tmp:
        src = os.path.join(tmp, program + '.c')
        with open(src, 'w', encoding='utf-8') as f:
            f.write('#define START "%s"\n%s' % (re.sub(r'([\\"])', r'\\\1', start).replace('??', '?\\?'), code))
        r = subprocess.run(['cc', '-O2', '-o', os.path.join(app, 'Contents', 'MacOS', program), src], capture_output=True, text=True, errors='replace')
    if r.returncode:
        raise TextsError('The little app couldn’t be compiled: %s' % (r.stderr or '').strip()[-400:])
    r = subprocess.run(['codesign', '--force', '--sign', '-', '--identifier', ident, app], capture_output=True, text=True, errors='replace')
    if r.returncode:
        raise TextsError('The little app couldn’t be signed: %s' % (r.stderr or '').strip()[-400:])
    return True


def little_start(folder, app, ident, program, arg):
    """The script a little app runs is this version of it, and it starts at login and now."""
    folder = os.path.expanduser(folder)
    copy, me = os.path.join(folder, program + '.py'), os.path.abspath(sys.argv[0])
    if not (os.path.exists(copy) and os.path.samefile(me, copy)):
        shutil.copyfile(me, copy)
    with open(os.path.join(folder, 'start'), 'w', encoding='utf-8') as f:
        f.write('exec %s %s %s\n' % (shlex.quote(sys.executable), shlex.quote(copy), arg))
    plist, out = little_plist(ident), '/tmp/%s.log' % program
    os.makedirs(os.path.dirname(plist), exist_ok=True)
    with open(plist, 'wb') as f:
        plistlib.dump({'Label': ident, 'ProgramArguments': [os.path.join(os.path.expanduser(app), 'Contents', 'MacOS', program)], 'RunAtLoad': True, 'KeepAlive': True,
                       'ThrottleInterval': 3, 'ProcessType': 'Interactive', 'StandardOutPath': out, 'StandardErrorPath': out}, f)
    subprocess.run(['launchctl', 'unload', plist], capture_output=True)
    subprocess.run(['launchctl', 'load', '-w', plist], capture_output=True)


def little_stop(folder, app, ident):
    plist = little_plist(ident)
    subprocess.run(['launchctl', 'unload', plist], capture_output=True)
    if os.path.exists(plist):
        os.remove(plist)
    shutil.rmtree(os.path.expanduser(app), ignore_errors=True)
    shutil.rmtree(os.path.expanduser(folder), ignore_errors=True)


def little_connect(folder, app, missing, dead):
    """A connection to a little app's socket; it may be starting again just now."""
    path, until = os.path.join(os.path.expanduser(folder), 'socket'), time.time() + 8
    while True:
        c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        c.settimeout(5)
        try:
            c.connect(path)
            return c
        except OSError:
            c.close()
        if not os.path.exists(os.path.expanduser(app)):
            raise TextsError(missing, need='setup')
        if time.time() > until:
            raise TextsError(dead, need='setup')
        time.sleep(0.5)


def socket_mine(path):
    """A socket that only this user can open."""
    if os.path.exists(path):
        os.remove(path)
    old = os.umask(0o177)
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        srv.bind(path)
    finally:
        os.umask(old)
    srv.listen(16)
    srv.settimeout(3)
    return srv


def mac_compile(code, folder, name, libs):
    """Compiles a program in Objective-C into the folder when its code is new. What went wrong, or ''."""
    tool, mark, now = os.path.join(folder, name), os.path.join(folder, name + '.txt'), hashlib.sha256(code.encode()).hexdigest()
    try:
        with open(mark, encoding='utf-8') as f:
            if f.read() == now and os.access(tool, os.X_OK):
                return ''
    except OSError:
        pass
    if not run_quiet(['xcode-select', '-p']).strip():
        return 'Apple’s Command Line Tools aren’t installed'
    with tempfile.TemporaryDirectory(prefix='saints-') as tmp:
        src, new = os.path.join(tmp, name + '.m'), os.path.join(tmp, name)
        with open(src, 'w', encoding='utf-8') as f:
            f.write(code)
        r = subprocess.run(['cc', '-fobjc-arc', '-O2', *[x for lib in libs for x in ('-framework', lib)], '-o', new, src], capture_output=True, text=True, errors='replace')
        if r.returncode:
            return (r.stderr or '').strip()[-300:]
        shutil.copyfile(new, tool + '.new')
    os.chmod(tool + '.new', 0o700)
    os.replace(tool + '.new', tool)
    with open(mark, 'w', encoding='utf-8') as f:
        f.write(now)
    return ''


def texts_built():
    return little_built(TEXTS_APP, TEXTS_BUILD, 'saints-messages')


def texts_build():
    return little_build(TEXTS_APP, TEXTS_DIR, TEXTS_ID, TEXTS_BUILD, 'Saints Messages', 'saints-messages', TEXTS_C,
                        NSAppleEventsUsageDescription='It sends the texts you write in your Saints Service console.')


def texts_refresh():
    """What the little app runs: this version of it. The app itself stays as it is."""
    folder = os.path.expanduser(TEXTS_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    bad = mac_compile(MAPS_M, folder, 'maps', ('AppKit', 'MapKit', 'CoreLocation'))
    if bad:
        log('maps can’t be drawn on this Mac (places are shown in words): %s' % bad)
    little_start(TEXTS_DIR, TEXTS_APP, TEXTS_ID, 'saints-messages', '--messages-serve')


# -- setting the texts up on the Mac --
def texts_until(q, good, minutes, say='', ask=None):
    """Asks again until the answer is good; the person is pressing switches meanwhile."""
    until, dots = time.time() + minutes * 60, False
    while time.time() < until:
        try:
            r = (ask or texts_ask)(q, 180)
        except TextsError as e:
            r = {'why': str(e)}
        if good(r):
            return r
        if say and not dots:
            log(say)
            dots = True
        time.sleep(2)
    return None


def texts_on(cfg_path):
    if not MAC:
        log('texts work only through a Mac: it has the Messages app')
        return 1
    if not os.path.isdir(os.path.dirname(os.path.expanduser(TEXTS_DB))):
        log('there are no messages on this Mac yet: open the Messages app, sign in with your Apple Account, then run this again')
        return 1
    new = not texts_built()
    try:
        if new and not texts_build():
            log('this needs Apple’s Command Line Tools (free, no developer account). A window asks to install them: press Install, wait until it’s done, then run this again.')
            subprocess.run(['xcode-select', '--install'], capture_output=True)
            return 1
    except TextsError as e:
        log(str(e))
        return 1
    if new:
        log('made the app “Saints Messages” (%s)' % TEXTS_APP)
    texts_refresh()
    inside = os.environ.get('SAINTS_AGENT') == '1'
    if load_config(cfg_path).get('id') and not inside:
        install(cfg_path, texts=False)   # the agent itself: this version of it, started at login
    if not (texts_until({'do': 'status'}, lambda r: r.get('on'), 0.5) or {}).get('on'):
        log('“Saints Messages” doesn’t start. What it said is in /tmp/saints-messages.log')
        return 1
    r = texts_until({'do': 'status'}, lambda r: r.get('read') or r.get('need') == 'disk', 0.2)
    if not (r and r.get('read')):
        log('1. READING. System Settings opens now, at Full Disk Access: turn on “Saints Messages”.')
        log('   Not in the list? Press + there, or drag the app in from the Finder window that opens too.')
        subprocess.run(['open', '-R', os.path.expanduser(TEXTS_APP)], capture_output=True)
        subprocess.run(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'], capture_output=True)
        if not texts_until({'do': 'status'}, lambda r: r.get('read'), 15, '   waiting for that switch… (Ctrl+C stops; run this again any time)'):
            log('the switch still isn’t on. Is it on in the list? Then turn it off and on once more, and run this again.')
            return 1
    log('reading texts works')
    log('2. SENDING. The Mac asks whether “Saints Messages” may control “Messages”: press Allow (or OK).')
    r = texts_until({'do': 'allow'}, lambda r: r.get('send') or r.get('why'), 5)
    if not (r and r.get('send')):
        subprocess.run(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'], capture_output=True)
        log('   it was turned down before, so the switch is in System Settings (open now) → Automation → Saints Messages → Messages.')
        if not texts_until({'do': 'allow'}, lambda r: r.get('send'), 10, '   waiting for that switch…'):
            log('sending isn’t allowed yet; reading works. Run this again any time.')
            return 1
    log('sending texts works')
    texts_more()
    if inside:
        log('one more step: run this in the Mac’s own Terminal as well, so the agent there is this version')
    log('done. In the console, signed in as the owner, open the shell (>_) and type: texts')
    log('for green (SMS) texts: on your iPhone, Settings → Apps → Messages → Text Message Forwarding, turn this Mac on')
    return 0


def texts_more():
    """The two switches texts work without: for places and muting, and for Focus."""
    ask = lambda q: next(iter([texts_until(q, lambda r: r, 0.05)]), None) or {}   # noqa: E731
    if not ask({'do': 'access'}).get('access'):
        log('3. LOCATIONS AND MUTING. This one is up to you: Ctrl+C leaves it out, and texts work without it.')
        log('   Saints Messages reads who shares their location with you from the Find My app here, and presses Hide Alerts in Messages.')
        log('   macOS calls that Accessibility: a program with it can see and press what’s on this Mac’s screen. System Settings opens there: turn on “Saints Messages”.')
        texts_until({'do': 'access', 'ask': True}, lambda r: True, 0.05)
        subprocess.run(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'], capture_output=True)
        if not texts_until({'do': 'access'}, lambda r: r.get('access'), 10, '   waiting for that switch… (Ctrl+C leaves it out)'):
            log('that switch still isn’t on. Run this again any time.')
    if ask({'do': 'access'}).get('access'):
        r = ask({'do': 'people'})
        log('Find My works: %d %s with you' % (len(r['people']), 'person shares their location' if len(r['people']) == 1 else 'people share their location') if 'people' in r else 'Find My: %s' % (r.get('why') or 'no answer'))
    if ask({'do': 'focus'}).get('ready'):
        log('Focus works')
        return
    r = ask({'do': 'shortcut'})
    if r.get('asked'):
        log('4. FOCUS (Do Not Disturb and your own ones). The Shortcuts app opens with “%s”: press Add Shortcut. (Ctrl+C leaves it out.)' % FOCUS_SHORTCUT)
        log('Focus works' if texts_until({'do': 'focus'}, lambda r: r.get('ready'), 5, '   waiting for it…') else 'the shortcut isn’t there yet. Run this again any time.')
    elif r.get('why'):
        log(r['why'])


def texts_off():
    little_stop(TEXTS_DIR, TEXTS_APP, TEXTS_ID)
    log('texts are off: the app “Saints Messages” is removed. (Your messages are untouched. In System Settings → Privacy & Security you can remove its entries too, and in the Shortcuts app “%s”.)' % FOCUS_SHORTCUT)
    return 0


def texts_say(r):
    """The check for green texts, in words."""
    sms, m = [a for a in r.get('accounts') or [] if a['kind'] == 'sms'], r.get('month') or {}
    bad = ', '.join('%d with error %s' % (n, e) for e, n in sorted((m.get('failed') or {}).items()))
    out = ['macOS %s, Saints Messages %s' % (r.get('os'), r.get('v'))]
    if 'accounts' in r:
        out.append('text messages in the Messages app: ' + ('not there: Text Message Forwarding is off for this Mac' if not sms else 'off' if not any(a['on'] is not False for a in sms)
                   else 'on, but not connected to the iPhone' if not any(a['up'] is not False for a in sms if a['on'] is not False) else 'on'))
    if r.get('why'):
        out.append('the Messages app says: ' + r['why'])
    out.append('green texts in the last 30 days: %d received, %d sent, %s' % (m.get('received', 0), m.get('sent', 0), bad or 'none failed'))
    if r.get('noplus'):
        out.append('conversations with your own number stored without its “+”: %d%s' % (r['noplus'], ' (this one too)' if r.get('noplusHere') else ''))
    out.append('green texts need: iPhone → Settings → Apps → Messages → Text Message Forwarding → this Mac on')
    return out


def texts_cli(words, cfg_path, as_json):
    """--messages [on | off | status | check [WHO] | list | read WHO | find WHO | send WHO TEXT | people | mute WHO | unmute WHO | focus [NAME | off]]"""
    what, rest = (words[0].lower() if words else 'on'), words[1:]
    if what == 'on':
        return texts_on(cfg_path)
    if what == 'off':
        return texts_off()
    day = lambda ms: time.strftime('%b %d %H:%M', time.localtime(ms / 1000))   # noqa: E731
    show = lambda r: print(json.dumps(r, indent=2, ensure_ascii=False))   # noqa: E731

    def who(name):
        found = texts_ask({'do': 'find', 'q': name})['found']
        sure = [f for f in found if f['sure']]
        if len(sure) == 1 or (len(found) == 1 and what == 'read'):
            return (sure or found)[0]
        raise TextsError('No conversation or contact is called “%s”.' % name if not found else 'Which one? ' + '; '.join('%s (%s)' % (f['name'], ', '.join(f['who'][:3])) for f in (sure or found)[:8]))
    try:
        if what == 'status':
            r = texts_ask({'do': 'status'})
            show(r) if as_json else print('reading works' if r['read'] else r['why'])
            return 0 if r['read'] else 1
        if what == 'list':
            r = texts_ask({'do': 'chats', 'limit': int(rest[0]) if rest and rest[0].isdigit() else 30})['chats']
            if as_json:
                show(r)
            for c in [] if as_json else r:
                print('%s  %s%s: %s%s' % (day(c['at']), c['name'], ' (%d new)' % c['unread'] if c['unread'] else '', 'You: ' if c['last']['me'] else '', c['last']['text']))
            return 0
        if what == 'people':
            r = texts_ask({'do': 'people'})['people']
            if as_json:
                show(r)
            for p in [] if as_json else r:
                print('%s: %s' % (p['name'], ', '.join(x for x in (p['place'] or 'no location', p['away'], p['age']) if x)))
            return 0
        if what in ('mute', 'unmute') and rest:
            to = who(' '.join(rest))
            if not to.get('chat'):
                raise TextsError('There’s no conversation with %s yet.' % to['name'])
            texts_ask({'do': 'mute', 'chat': to['chat'], 'on': what == 'mute'})
            print('%s: %sd' % (to['name'], what))
            return 0
        if what == 'focus':
            r, name = texts_ask({'do': 'focus'}), ' '.join(rest).lower()
            if name:
                m = next((m for m in r['modes'] if m['name'].lower() == name or (name == 'off' and m['id'] == r['on'])), None)
                if not m and name != 'off':
                    raise TextsError('There’s no Focus called “%s”. There’s: %s' % (' '.join(rest), ', '.join(m['name'] for m in r['modes'])))
                r = texts_ask({'do': 'focus', 'id': m['id'], 'on': name != 'off'}) if m else r
            if as_json:
                show(r)
            for m in [] if as_json else r['modes']:
                print('%s %s' % ('●' if m['id'] == r['on'] else '○', m['name']))
            return 0
        if what == 'check':
            to = who(' '.join(rest)) if rest else {}
            r = texts_ask({'do': 'check', 'chat': to.get('chat') or 0})
            if as_json:
                show(r)
            for x in [] if as_json else texts_say(r):
                print(x)
            return 0
        if what == 'find' and rest:
            show(texts_ask({'do': 'find', 'q': ' '.join(rest)})['found'])
            return 0
        if what == 'read' and rest:
            to = who(' '.join(rest))
            if not to.get('chat'):
                raise TextsError('There are no messages with %s yet.' % to['name'])
            r = texts_ask({'do': 'older', 'chat': to['chat'], 'limit': 40})
            if as_json:
                show(r)
            for m in [] if as_json else r['messages']:
                print('%s  %s: %s%s' % (day(m['at']), 'You' if m['me'] else m.get('from') or r['chat']['name'], m['text'] or ('(unsent)' if m.get('gone') else '(app message)' if m.get('odd') else ''), ' '.join(' [%s]' % f['name'] for f in m.get('files', []))))
            return 0
        if what == 'send' and len(rest) >= 2:
            to = who(rest[0])
            r = texts_ask({'do': 'send', 'text': ' '.join(rest[1:]), **({'chat': to['chat']} if to.get('chat') else {'to': to['to']})}, 90)
            state = r['message']['state']
            show(r) if as_json else print('%s to %s' % ('NOT DELIVERED' if state == 'failed' else state, to['name']))
            return 1 if state == 'failed' else 0
    except TextsError as e:
        if as_json:
            show({'error': str(e), **e.more})
        else:
            print(str(e), file=sys.stderr)
        return 1
    print('Like: --messages (sets it up), --messages list, --messages read Mom, --messages send Mom "on my way", --messages off', file=sys.stderr)
    return 2


# ---------------------------------------------------------------------------
# Screen: this Mac's own screen, mouse, keyboard and sound, for the owner's console
# ---------------------------------------------------------------------------
# Like the texts, it belongs to a small app of its own, "Saints Screen", compiled
# on the Mac, because macOS gives its two switches to a program:
#   Screen & System Audio Recording   to see the screen (and hear the Mac)
#   Accessibility                     to move the mouse and press keys
# The app runs this file with --screen-serve, which waits at a socket that only
# this user can open. For each visit it starts the program below (SCREEN_M), which
# captures, encodes, seals and presses. The agent passes its bytes to the Worker,
# and the Worker to the viewer: only that program and the viewer can read them.
# They prove who they are with the "screen key", made here and typed into a device
# once. The Worker never gets it, so nobody in between can look or press, not even
# with the owner's password and PIN.
# It's off until someone at the Mac runs --screen, and while it's open a red mark in
# the Mac's menu bar says so, with a way to stop it.
SCREEN_DIR = '~/Library/Application Support/Saints Screen'
SCREEN_APP = '~/Applications/Saints Screen.app'
SCREEN_ID = 'com.saints-service.screen'
SCREEN_BUILD = '1'              # of the little app; a new number means the switches have to be set again
SCREEN_RELOCK_S = 60            # a visit that unlocked the Mac and broke off: it's locked again after this long
SCREEN_LONGEST = 4 * 1024 * 1024
NO_SCREEN = 'macOS doesn’t let Saints Screen see the screen yet. On the Mac: System Settings → Privacy & Security → Screen & System Audio Recording, turn on Saints Screen.'
NO_PRESS = 'macOS doesn’t let Saints Screen use the mouse and the keyboard yet. On the Mac: System Settings → Privacy & Security → Accessibility, turn on Saints Screen.'
SCREEN_C = TEXTS_C.replace('Saints Messages', 'Saints Screen').replace('--messages', '--screen')
SCREEN_LIBS = ('AppKit', 'AudioToolbox', 'CoreGraphics', 'CoreImage', 'CoreMedia', 'CoreVideo', 'ImageIO', 'IOKit', 'QuartzCore', 'ScreenCaptureKit', 'Security', 'VideoToolbox')

# Captures the screen, encodes it with the Mac's video chip, seals it, and presses what the viewer sends.
# From agent/screen/saints-screen.m: change it there, then run scripts/embed-agent.mjs.
SCREEN_M = r'''/* Saints Screen: this Mac's screen, sound, mouse and keyboard, for its owner's console.

   agent/saints-agent.py carries this file, compiles it on the Mac and starts it
   inside the app "Saints Screen", whose permissions it then has. One run is one
   visit. It talks on stdin and stdout:

     [length, 4 bytes][channel, 1 byte][bytes]
       channel 0   what goes through the Worker to the viewer and back
       channel 1   from the agent (JSON): how much may be on its way, and how much a second

   Channel 0 is encrypted here and in the viewer. Neither the agent nor the
   Worker has the keys: they come from a key exchange made for each visit
   (ECDH, P-256), which both ends prove with the Mac's "screen key", a secret
   that is made on the Mac and typed into the viewer's device once.

     viewer   1, version, its public key (65), HMAC(screen key, "viewer" + it)
     Mac      1, version, its public key (65), HMAC(screen key, "mac" + both)
     then     2, counter (8), AES-256-CTR of the message, HMAC-SHA256 of both (16)

   Each direction has its own keys and its own counter, which has to go up by
   one: nothing can be read, changed, left out, repeated or put in by the way.
   Nothing is captured and nothing is pressed before the viewer has proved itself. */
#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CommonCrypto/CommonCryptor.h>
#import <CommonCrypto/CommonDigest.h>
#import <CommonCrypto/CommonHMAC.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <Security/Security.h>
#import <VideoToolbox/VideoToolbox.h>
#include <dlfcn.h>
#include <mach/mach_time.h>
#include <unistd.h>
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

enum { VERSION = 1, PART = 512 * 1024, IN_MAX = 2 * 1024 * 1024, IDLE_S = 30 * 60, TILE = 64, HELLO_S = 20, LEFT = 10, BYE = 11, STOPPED = 12, OFF = 13 };

static double now(void) { return CACurrentMediaTime(); }
static double num(id x) { return [x isKindOfClass:[NSNumber class]] ? [x doubleValue] : 0; }
static NSString *str(id x) { return [x isKindOfClass:[NSString class]] ? x : @""; }
static void say(NSString *s) { fprintf(stderr, "[saints-screen] %s\n", s.UTF8String); }
static BOOL lockNow(void) {   // what the Apple menu's Lock Screen does
  void *l = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_LAZY);
  int (*f)(void) = l ? dlsym(l, "SACLockScreenImmediate") : NULL;
  return f && f() == 0;
}

// ---- Is it allowed, is it locked ----
static BOOL maySee(void) { return CGPreflightScreenCaptureAccess(); }
static BOOL mayPress(void) { return AXIsProcessTrusted(); }
static BOOL isLocked(void) {
  NSDictionary *d = CFBridgingRelease(CGSessionCopyCurrentDictionary());
  return [d[@"CGSSessionScreenIsLocked"] boolValue];
}

// ---- Writing, whole and in turn ----
static dispatch_queue_t outQ;
static BOOL broken = NO;            // the agent is gone
static void (^onBroken)(void) = nil;
static void writeAll(const void *p, size_t n) {
  const uint8_t *b = p;
  while (n && !broken) {
    ssize_t w = write(1, b, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) { broken = YES; if (onBroken) dispatch_async(dispatch_get_main_queue(), onBroken); return; }
    b += w; n -= (size_t)w;
  }
}
static void put(uint8_t channel, NSData *d) {   // on outQ
  uint8_t h[5]; uint32_t n = CFSwapInt32HostToBig((uint32_t)d.length + 1);
  memcpy(h, &n, 4); h[4] = channel;
  writeAll(h, 5); writeAll(d.bytes, d.length);
}

// ---- The seal ----
static uint8_t outEnc[32], outMac[32], inEnc[32], inMac[32];
static uint64_t outCount = 0, inCount = 0;
static _Atomic uint64_t queued = 0;       // messages sealed or about to be
static NSData *screenKey = nil;
static _Atomic BOOL sealed = NO;
static NSData *hmac(NSData *key, NSArray<NSData *> *parts) {
  CCHmacContext c; uint8_t o[32];
  CCHmacInit(&c, kCCHmacAlgSHA256, key.bytes, key.length);
  for (NSData *p in parts) CCHmacUpdate(&c, p.bytes, p.length);
  CCHmacFinal(&c, o);
  return [NSData dataWithBytes:o length:32];
}
static NSData *word(const char *s) { return [NSData dataWithBytes:s length:strlen(s)]; }
static BOOL same(const uint8_t *a, const uint8_t *b, size_t n) { uint8_t d = 0; for (size_t i = 0; i < n; i++) d |= a[i] ^ b[i]; return d == 0; }
static BOOL ctr(const uint8_t key[32], uint64_t count, const void *in, void *out, size_t n) {
  uint8_t iv[16] = {0}; uint64_t be = CFSwapInt64HostToBig(count); size_t done = 0;
  memcpy(iv, &be, 8);
  CCCryptorRef c = NULL;
  if (CCCryptorCreateWithMode(kCCEncrypt, kCCModeCTR, kCCAlgorithmAES, ccNoPadding, iv, key, 32, NULL, 0, 0, kCCModeOptionCTR_BE, &c) != kCCSuccess) return NO;
  CCCryptorStatus s = CCCryptorUpdate(c, in, n, out, n, &done);
  CCCryptorRelease(c);
  return s == kCCSuccess && done == n;
}
static void tagOf(const uint8_t key[32], const uint8_t *p, size_t n, uint8_t out[32]) { CCHmac(kCCHmacAlgSHA256, key, 32, p, n, out); }
// head and body are one message; it's sealed and written in the order of these calls.
static void sendSealed(NSData *head, NSData *body) {
  queued++;
  dispatch_async(outQ, ^{
    if (!sealed) return;
    size_t n = head.length + body.length;
    NSMutableData *plain = [NSMutableData dataWithCapacity:n];
    [plain appendData:head]; if (body) [plain appendData:body];
    NSMutableData *m = [NSMutableData dataWithLength:1 + 8 + n + 16];
    uint8_t *b = m.mutableBytes, tag[32];
    uint64_t count = ++outCount, be = CFSwapInt64HostToBig(count);
    b[0] = 2; memcpy(b + 1, &be, 8);
    if (!ctr(outEnc, count, plain.bytes, b + 9, n)) _exit(1);
    tagOf(outMac, b + 1, 8 + n, tag); memcpy(b + 9 + n, tag, 16);
    put(0, m);
  });
}
static void tell(NSDictionary *d) {
  if (![NSJSONSerialization isValidJSONObject:d]) { say([NSString stringWithFormat:@"this can't be said: %@", d[@"t"]]); return; }
  NSMutableData *j = [NSMutableData dataWithBytes:"J" length:1];
  [j appendData:[NSJSONSerialization dataWithJSONObject:d options:0 error:nil]];
  sendSealed(j, nil);
}
static NSData *unseal(const uint8_t *b, size_t n) {   // what comes after the 2
  uint64_t be; uint8_t tag[32];
  if (n < 24 || n > IN_MAX) return nil;
  memcpy(&be, b, 8);
  tagOf(inMac, b, n - 16, tag);
  if (!same(tag, b + n - 16, 16) || CFSwapInt64BigToHost(be) != inCount + 1) return nil;
  inCount++;
  NSMutableData *p = [NSMutableData dataWithLength:n - 24];
  return p.length && !ctr(inEnc, inCount, b + 8, p.mutableBytes, p.length) ? nil : p;
}
// The viewer's first message, and the answer to it. NO: it doesn't know the screen key.
static BOOL greet(NSData *m, NSData *key) {
  const uint8_t *b = m.bytes;
  if (m.length != 2 + 65 + 32 || b[0] != 1 || b[1] != VERSION) return NO;
  NSData *theirs = [m subdataWithRange:NSMakeRange(2, 65)], *proof = hmac(key, @[word("saints-screen viewer 1"), theirs]);
  if (!same(proof.bytes, b + 67, 32)) return NO;
  NSDictionary *kind = @{(id)kSecAttrKeyType: (id)kSecAttrKeyTypeECSECPrimeRandom, (id)kSecAttrKeySizeInBits: @256};
  NSMutableDictionary *public = [kind mutableCopy]; public[(id)kSecAttrKeyClass] = (id)kSecAttrKeyClassPublic;
  SecKeyRef mine = SecKeyCreateRandomKey((__bridge CFDictionaryRef)kind, NULL), my = mine ? SecKeyCopyPublicKey(mine) : NULL;
  SecKeyRef their = SecKeyCreateWithData((__bridge CFDataRef)theirs, (__bridge CFDictionaryRef)public, NULL);   // (checks that it's a point on the curve)
  NSData *ours = my ? CFBridgingRelease(SecKeyCopyExternalRepresentation(my, NULL)) : nil;
  NSData *shared = mine && their ? CFBridgingRelease(SecKeyCopyKeyExchangeResult(mine, kSecKeyAlgorithmECDHKeyExchangeStandard, their, (__bridge CFDictionaryRef)@{}, NULL)) : nil;
  if (mine) CFRelease(mine);
  if (my) CFRelease(my);
  if (their) CFRelease(their);
  if (shared.length != 32 || ours.length != 65) return NO;
  // HKDF-SHA256: 128 bytes, a key to encrypt and one to check with for each direction
  NSData *prk = hmac(hmac(key, @[word("saints-screen mix 1"), theirs, ours]), @[shared]), *t = [NSData data];
  NSMutableData *all = [NSMutableData data];
  for (uint8_t i = 1; i <= 4; i++) { t = hmac(prk, @[t, word("saints-screen keys 1"), theirs, ours, [NSData dataWithBytes:&i length:1]]); [all appendData:t]; }
  const uint8_t *k = all.bytes;
  memcpy(outEnc, k, 32); memcpy(outMac, k + 32, 32); memcpy(inEnc, k + 64, 32); memcpy(inMac, k + 96, 32);
  uint8_t h[2] = {1, VERSION};
  NSMutableData *r = [NSMutableData dataWithBytes:h length:2];
  [r appendData:ours]; [r appendData:hmac(key, @[word("saints-screen mac 1"), theirs, ours])];
  dispatch_async(outQ, ^{ put(0, r); });
  sealed = YES;
  return YES;
}

// ---- The screen ----
// A piece of the picture, TILE pixels wide and high. What the viewer has of it: the newest as it is (neither),
// an older one (dirty), or the newest as the video gives it, which is a little soft (soft).
typedef struct { BOOL dirty, soft, fresh; float heat; double when, sent; } Tile;   // heat: changes in about the last second
@interface Screen : NSObject <SCStreamDelegate, SCStreamOutput>
@end
@implementation Screen {
  dispatch_queue_t vq, aq;
  // the visit (main queue)
  NSArray<SCDisplay *> *displays;
  CGDirectDisplayID display;
  CGRect bounds;
  SCStream *stream;
  int wantW, wantH, starting, dark;
  BOOL opened, jpeg, sound, opus, locked, wasLocked, unlockedHere, leaving;
  double lastInput, lastKey, lastMove, ticked;
  NSStatusItem *item;
  NSPanel *banner;
  IOPMAssertionID awake, touched;
  // the picture (vq)
  VTCompressionSessionRef enc;
  CVPixelBufferRef latest;
  BOOL dirty, wantKey, lowLatency, hardware, hidden, exact, photos, tired;
  int width, height, inEncoder, fps, polish, cols, rows;
  Tile *tile;                          // cols x rows of them
  NSMutableArray<NSNumber *> *flights; // when what's in the encoder went in
  uint64_t upTo, frames, dropped;
  double rate, lastEncode, lastExact, firstTime, changedAt, encodeMs, captureMs, compareMs, full, laterAt;
  size_t lastSize;
  CIContext *ci;
  dispatch_source_t later;
  // the sound (aq)
  AudioConverterRef conv;
  NSMutableData *fifo, *packets;
  int packetCount; double quietSince;
  // mouse and keys (main queue)
  CGEventSourceRef src;
  CGPoint at;
  int buttons;
  CGEventFlags mods;
  NSMutableSet<NSNumber *> *held;
  // the pointer and the clipboard (main queue)
  CGPoint toldAt; BOOL toldOn; NSString *toldShape; NSMutableSet<NSString *> *shapes;
  NSInteger clip; double clipUntil;
}

- (instancetype)init {
  self = [super init];
  vq = dispatch_queue_create("video", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
  aq = dispatch_queue_create("audio", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
  src = CGEventSourceCreate(kCGEventSourceStateHIDSystemState);
  if (src) CGEventSourceSetLocalEventsSuppressionInterval(src, 0);
  held = [NSMutableSet set]; shapes = [NSMutableSet set]; fifo = [NSMutableData data]; packets = [NSMutableData data]; flights = [NSMutableArray array];
  rate = 6e6; fps = 60; wantW = 1920; wantH = 1200; upTo = 4;
  lastInput = now();
  return self;
}

// -- what the viewer asks --
- (void)ask:(NSDictionary *)m {
  NSString *what = str(m[@"do"]);
  if (![what isEqual:@"ping"] && ![what isEqual:@"open"] && ![what isEqual:@"want"] && ![what isEqual:@"key"] && ![what isEqual:@"share"]) lastInput = now();
  if ([what isEqual:@"ping"]) { tell(@{@"t": @"pong", @"n": @(num(m[@"n"])), @"fps": @(fps), @"rate": @((long)rate), @"enc": @(round(encodeMs * 10) / 10), @"cmp": @(round(compareMs * 10) / 10)}); return; }
  if ([what isEqual:@"open"]) { [self open:m]; return; }
  if ([what isEqual:@"bye"]) { [self end:BYE]; return; }
  if (!opened) return;
  if ([what isEqual:@"share"]) { tell(@{@"t": @"share", @"k": [screenKey base64EncodedStringWithOptions:0]}); return; }   // (for the owner's other devices; who asks has proved that they know it)
  if (m[@"hidden"]) { BOOL h = num(m[@"hidden"]) != 0; dispatch_async(vq, ^{ self->hidden = h; [self pump]; }); return; }   // (nobody sees the page: no pictures)
  if ([what isEqual:@"want"]) { [self want:m]; [self start]; return; }
  if ([what isEqual:@"key"]) { dispatch_async(vq, ^{ self->wantKey = YES; [self pump]; }); return; }
  if ([what isEqual:@"clip"]) { clipUntil = now() + 3; if (num(m[@"now"])) { clip = -1; } return; }
  if (!mayPress()) { tell(@{@"t": @"say", @"need": @"control", @"text": @"macOS doesn’t let Saints Screen use the mouse and the keyboard yet."}); return; }
  if ([what isEqual:@"move"]) [self moveTo:m];
  else if ([what isEqual:@"down"] || [what isEqual:@"up"]) [self button:m down:[what isEqual:@"down"]];
  else if ([what isEqual:@"wheel"]) [self wheel:m];
  else if ([what isEqual:@"k"]) [self key:m];
  else if ([what isEqual:@"m"]) [self modsTo:(int)num(m[@"m"])];
  else if ([what isEqual:@"text"]) [self type:str(m[@"s"])];
  else if ([what isEqual:@"paste"]) [self paste:str(m[@"s"]) press:num(m[@"press"]) != 0];
  else if ([what isEqual:@"media"]) [self media:(int)num(m[@"k"])];
  else if ([what isEqual:@"lock"]) [self lock];
  else if ([what isEqual:@"unlock"]) [self unlock:str(m[@"s"])];
  else if ([what isEqual:@"free"]) [self letGo];
}
- (void)want:(NSDictionary *)m {
  if (m[@"w"]) { wantW = MAX(320, MIN(3840, (int)num(m[@"w"]))); wantH = MAX(240, MIN(2400, (int)num(m[@"h"]))); }
  if (m[@"display"]) display = (CGDirectDisplayID)num(m[@"display"]);
  if (m[@"codec"]) jpeg = ![str(m[@"codec"]) isEqual:@"h264"];
  if (m[@"sound"]) { sound = num(m[@"sound"]) != 0; opus = [str(m[@"audio"]) isEqual:@"opus"]; }
  if (m[@"codec"]) { double x = num(m[@"exact"]); dispatch_async(vq, ^{ self->exact = x > 0; self->photos = x > 1; }); }   // (older viewers can't put pieces together; 2: photos exactly, too)
  if (m[@"fps"]) { int f = MAX(5, MIN(120, (int)num(m[@"fps"]))); dispatch_async(vq, ^{ self->fps = f; }); }
}
- (void)open:(NSDictionary *)m {
  if (opened) return;
  opened = YES;
  [self want:m];
  locked = wasLocked = isLocked();
  // A screen that's off comes on, and stays on for the visit.
  IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &touched);
  IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleDisplaySleep, kIOPMAssertionLevelOn, CFSTR("Saints Screen: someone is looking"), &awake);
  [self notice];
  [NSTimer scheduledTimerWithTimeInterval:1.0 / 30 repeats:YES block:^(NSTimer *t) { [self pointer]; }];
  [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *t) { [self look]; }];
  clip = NSPasteboard.generalPasteboard.changeCount;
  [self start];
}
- (void)look {
  BOOL l = isLocked();
  if (l != locked) {
    locked = l;
    if (!l && wasLocked && now() - lastKey < 20) unlockedHere = YES;
    if (l) { wasLocked = YES; unlockedHere = NO; [self letGo]; }
    tell(@{@"t": @"locked", @"on": @(l)});
    [self start];   // (the capture may have ended with the other screen)
  }
  NSPasteboard *p = NSPasteboard.generalPasteboard;
  if (now() < clipUntil && p.changeCount != clip) {
    clip = p.changeCount; clipUntil = 0;
    NSString *s = [p stringForType:NSPasteboardTypeString];
    tell(s ? @{@"t": @"clip", @"s": s.length > 200000 ? [s substringToIndex:200000] : s} : @{@"t": @"clip", @"none": @YES});
  }
  if (now() - ticked > 10) { ticked = now(); tell(@{@"t": @"tick"}); }   // (a browser slows down a page nobody sees, but not its answers)
  if (now() - lastInput > IDLE_S) { tell(@{@"t": @"end", @"why": @"idle"}); [self end:BYE]; }
}
- (void)end:(int)code {
  if (leaving) return;
  leaving = YES;
  [self letGo];
  if (stream) [stream stopCaptureWithCompletionHandler:^(NSError *e) {}];
  if (code == LEFT || code == BYE) code = unlockedHere && !isLocked() ? code : 0;   // (the agent's side locks it again)
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ _exit(code); });   // (nobody reads what is left)
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ dispatch_sync(outQ, ^{}); _exit(code); });
}
- (void)gone { [self end:LEFT]; }
- (BOOL)isOpen { return opened; }
- (void)relock { unlockedHere = YES; }   // the visit before this one unlocked it

// -- the notice on the Mac --
- (void)notice {
  item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
  item.button.attributedTitle = [[NSAttributedString alloc] initWithString:@"● Screen shared" attributes:@{NSForegroundColorAttributeName: NSColor.systemRedColor, NSFontAttributeName: [NSFont menuBarFontOfSize:0]}];
  NSMenu *menu = [NSMenu new];
  [menu addItemWithTitle:@"Your Saints Service console sees and controls this Mac" action:nil keyEquivalent:@""];
  [menu addItem:NSMenuItem.separatorItem];
  [[menu addItemWithTitle:@"Stop" action:@selector(stopNow:) keyEquivalent:@""] setTarget:self];
  [[menu addItemWithTitle:@"Stop, and keep it off" action:@selector(stopNow:) keyEquivalent:@""] setTag:1];
  menu.itemArray.lastObject.target = self;
  item.menu = menu;
  NSTextField *t = [NSTextField labelWithString:@"●  This Mac’s screen is open in your Saints Service console. Stop it in the menu bar."];
  t.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium]; t.textColor = NSColor.whiteColor;
  NSSize s = t.fittingSize; NSRect f = NSMakeRect(0, 0, s.width + 36, s.height + 18), on = NSScreen.mainScreen.visibleFrame;
  f.origin = NSMakePoint(NSMidX(on) - f.size.width / 2, NSMaxY(on) - f.size.height - 10);
  banner = [[NSPanel alloc] initWithContentRect:f styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
  banner.level = NSStatusWindowLevel; banner.ignoresMouseEvents = YES; banner.opaque = NO; banner.backgroundColor = NSColor.clearColor; banner.hasShadow = YES;
  banner.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
  NSView *v = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, f.size.width, f.size.height)];
  v.wantsLayer = YES; v.layer.backgroundColor = [NSColor colorWithRed:0.72 green:0.11 blue:0.11 alpha:0.96].CGColor; v.layer.cornerRadius = f.size.height / 2;
  t.frame = NSMakeRect(18, 9, s.width, s.height); [v addSubview:t];
  banner.contentView = v; [banner orderFrontRegardless];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 7 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ [self->banner orderOut:nil]; self->banner = nil; });
}
- (void)stopNow:(NSMenuItem *)which {
  tell(@{@"t": @"end", @"why": which.tag == 1 ? @"off" : @"stopped"});
  [self end:which.tag == 1 ? OFF : STOPPED];
}

// -- capturing --
- (void)start {
  if (leaving) return;
  int turn = ++starting;
  if (!maySee()) { tell(@{@"t": @"say", @"need": @"screen", @"text": @"macOS doesn’t let Saints Screen see the screen yet."}); return; }
  [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES completionHandler:^(SCShareableContent *c, NSError *e) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (turn != self->starting || self->leaving) return;
      if (!c.displays.count) {   // it's off (Esc on the lock screen does that): on again
        IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &self->touched);
        [self trouble:e why:++self->dark > 4 ? @"This Mac has no display that’s on. Is its lid closed?" : @"Waking the Mac’s display…" turn:turn]; return;
      }
      self->dark = 0;
      self->displays = [c.displays sortedArrayUsingComparator:^NSComparisonResult(SCDisplay *a, SCDisplay *b) {
        return CGDisplayIsMain(a.displayID) ? NSOrderedAscending : CGDisplayIsMain(b.displayID) ? NSOrderedDescending : [@(a.frame.origin.x) compare:@(b.frame.origin.x)]; }];
      [self begin:turn];
    });
  }];
}
- (void)trouble:(NSError *)e why:(NSString *)why turn:(int)turn {
  say([NSString stringWithFormat:@"no picture: %@ (%@ %ld)", why, e.domain, (long)e.code]);
  tell(@{@"t": @"say", @"text": why, @"code": e ? [NSString stringWithFormat:@"%@ %ld", e.domain, (long)e.code] : @"", @"locked": @(isLocked())});
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1500 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ if (turn == self->starting) [self start]; });
}
- (void)begin:(int)turn {
  SCDisplay *d = nil;
  for (SCDisplay *x in displays) if (x.displayID == display) d = x;
  if (!d) d = displays.firstObject;
  display = d.displayID; bounds = CGDisplayBounds(display);
  CGDisplayModeRef mode = CGDisplayCopyDisplayMode(display);
  double pw = mode ? CGDisplayModeGetPixelWidth(mode) : d.width, ph = mode ? CGDisplayModeGetPixelHeight(mode) : d.height, hz = mode ? CGDisplayModeGetRefreshRate(mode) : 0;
  if (mode) CGDisplayModeRelease(mode);
  for (NSScreen *s in NSScreen.screens) if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == display) hz = MAX(hz, s.maximumFramesPerSecond);
  if (pw < 1 || ph < 1) { pw = d.width; ph = d.height; }
  double k = MIN(1, MIN(wantW / pw, wantH / ph));
  if (!jpeg) k = MIN(k, MIN(4096 / pw, 2304 / ph));   // (the most H.264 has)
  if (tired) k = MIN(k, MIN(2560 / pw, 1600 / ph));
  int w = ((int)lround(pw * k)) & ~1, h = ((int)lround(ph * k)) & ~1;
  SCStreamConfiguration *c = [SCStreamConfiguration new];
  c.width = w; c.height = h; c.scalesToFit = YES; c.showsCursor = NO; c.queueDepth = 6;
  c.pixelFormat = kCVPixelFormatType_32BGRA; c.colorSpaceName = kCGColorSpaceSRGB;   // (every pixel's own colour; the encoder makes of it what it needs)
  if (@available(macOS 14.0, *)) c.captureResolution = SCCaptureResolutionBest;
  int f = fps;
  c.minimumFrameInterval = f >= 120 ? kCMTimeZero : CMTimeMake(1000, (int32_t)(f * 1100));   // (a little less than the gap, so none is missed)
  if (@available(macOS 13.0, *)) { c.capturesAudio = sound; c.sampleRate = 48000; c.channelCount = 2; c.excludesCurrentProcessAudio = YES; }
  SCContentFilter *all = [[SCContentFilter alloc] initWithDisplay:d excludingWindows:@[]];
  NSMutableArray *list = [NSMutableArray array];
  for (SCDisplay *x in displays) {
    NSString *name = @"";
    for (NSScreen *s in NSScreen.screens) if ([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == x.displayID) name = s.localizedName;
    [list addObject:@{@"id": @(x.displayID), @"name": name, @"w": @(x.width), @"h": @(x.height), @"main": @(CGDisplayIsMain(x.displayID) != 0)}];
  }
  tell(@{@"t": @"ready", @"displays": list, @"display": @(display), @"w": @(w), @"h": @(h), @"pw": @(pw), @"ph": @(ph), @"points": @[@(bounds.size.width), @(bounds.size.height)], @"hz": @(hz),
         @"locked": @(locked), @"control": @(mayPress()), @"codec": jpeg ? @"jpeg" : @"h264"});
  toldOn = NO; toldAt = CGPointMake(-9, -9);
  BOOL pics = jpeg;
  dispatch_async(vq, ^{ [self size:w by:h pictures:pics]; });
  SCStream *old = stream; stream = nil;
  void (^go)(void) = ^{
    if (turn != self->starting || self->leaving) return;
    SCStream *s = [[SCStream alloc] initWithFilter:all configuration:c delegate:self]; NSError *bad = nil;
    self->stream = s;
    [s addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:self->vq error:&bad];
    if (@available(macOS 13.0, *)) { if (self->sound) [s addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:self->aq error:&bad]; }
    [s startCaptureWithCompletionHandler:^(NSError *e) {
      if (e) dispatch_async(dispatch_get_main_queue(), ^{ if (turn == self->starting) { self->stream = nil; [self trouble:e why:@"The Mac doesn’t show its screen right now." turn:turn]; } });
    }];
  };
  if (old) [old stopCaptureWithCompletionHandler:^(NSError *e) { dispatch_async(dispatch_get_main_queue(), go); }]; else go();
}
- (void)stream:(SCStream *)s didStopWithError:(NSError *)e {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (s != self->stream || self->leaving) return;
    self->stream = nil;
    [self trouble:e why:@"The Mac stopped showing its screen." turn:++self->starting];
  });
}
- (void)stream:(SCStream *)s didOutputSampleBuffer:(CMSampleBufferRef)b ofType:(SCStreamOutputType)type {
  if (type != SCStreamOutputTypeScreen) { [self hear:b]; return; }
  NSArray *all = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(b, NO);
  NSDictionary *a = all.firstObject;
  if ([a[SCStreamFrameInfoStatus] integerValue] != SCFrameStatusComplete) return;
  CVPixelBufferRef p = CMSampleBufferGetImageBuffer(b);
  if (!p) return;
  double shown = num(a[SCStreamFrameInfoDisplayTime]);
  if (shown) { static mach_timebase_info_data_t tb; if (!tb.denom) mach_timebase_info(&tb); double ms = ((double)mach_absolute_time() - shown) * tb.numer / tb.denom / 1e6; if (ms > 0 && ms < 1000) captureMs = captureMs * 0.9 + ms * 0.1; }
  int changed = [self compare:p];
  CVPixelBufferRetain(p);
  if (latest) CVPixelBufferRelease(latest);
  latest = p;
  if (!changed) return;
  dirty = YES; changedAt = now(); polish = 0;
  [self pump];
}

// Which tiles aren't what they were in the picture before. (macOS has an idea of that too, its "dirty rects", but a piece missed here would stay wrong.)
- (int)compare:(CVPixelBufferRef)p {
  double t = now(); int n = cols * rows, changed = 0;
  Tile *all = tile; int C = cols, W = width, H = height;
  if (!all) return 0;
  if (!latest || CVPixelBufferGetWidth(p) != (size_t)W || CVPixelBufferGetHeight(p) != (size_t)H) { for (int i = 0; i < n; i++) all[i].fresh = YES; }
  else {
    CVPixelBufferRef old = latest;
    CVPixelBufferLockBaseAddress(p, kCVPixelBufferLock_ReadOnly); CVPixelBufferLockBaseAddress(old, kCVPixelBufferLock_ReadOnly);
    const uint8_t *a = CVPixelBufferGetBaseAddress(p), *b = CVPixelBufferGetBaseAddress(old); size_t sa = CVPixelBufferGetBytesPerRow(p), sb = CVPixelBufferGetBytesPerRow(old);
    dispatch_apply((size_t)rows, DISPATCH_APPLY_AUTO, ^(size_t r) {
      for (int y = (int)r * TILE, end = MIN(H, y + TILE); y < end; y++) {
        const uint8_t *u = a + y * sa, *v = b + y * sb;
        if (!memcmp(u, v, W * 4)) continue;
        for (int c = 0; c < C; c++) { Tile *q = &all[r * C + c]; if (!q->fresh && memcmp(u + c * TILE * 4, v + c * TILE * 4, (MIN(W, (c + 1) * TILE) - c * TILE) * 4)) q->fresh = YES; }
      }
    });
    CVPixelBufferUnlockBaseAddress(old, kCVPixelBufferLock_ReadOnly); CVPixelBufferUnlockBaseAddress(p, kCVPixelBufferLock_ReadOnly);
  }
  for (int i = 0; i < n; i++) if (all[i].fresh) { Tile *q = &all[i]; q->fresh = NO; q->dirty = YES; q->heat = q->heat * exp(q->when - t) + 1; q->when = t; changed++; }
  double took = (now() - t) * 1000; compareMs = compareMs ? compareMs * 0.95 + took * 0.05 : took;
  return changed;
}

// -- encoding: only as much as the way to the viewer takes, and always the newest --
- (void)size:(int)w by:(int)h pictures:(BOOL)pics {
  if (enc) { VTCompressionSessionInvalidate(enc); CFRelease(enc); enc = NULL; }
  if (latest) { CVPixelBufferRelease(latest); latest = NULL; }
  width = w; height = h; dirty = NO; wantKey = YES; inEncoder = 0; lastEncode = 0; polish = 0; full = 0;
  cols = (w + TILE - 1) / TILE; rows = (h + TILE - 1) / TILE; free(tile); tile = calloc((size_t)(cols * rows), sizeof(Tile)); [flights removeAllObjects];
  if (pics) return;
  // The video chip's mode for calls and remote screens; where there is none (a virtual Mac), the plain one.
  for (int i = 0; i < 2 && !enc; i++) {
    NSMutableDictionary *s = [@{(id)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: @YES} mutableCopy];
    if (!i) s[(id)kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = @YES;
    lowLatency = !i;
    OSStatus bad = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, (__bridge CFDictionaryRef)s, NULL, NULL, NULL, NULL, &enc);
    if (bad) { say([NSString stringWithFormat:@"no encoder (%d, low latency %d)", (int)bad, !i]); enc = NULL; }
  }
  if (!enc) { tell(@{@"t": @"say", @"need": @"jpeg", @"text": @"This Mac has no video encoder."}); return; }
  void (^set)(CFStringRef, id) = ^(CFStringRef k, id v) { OSStatus bad = VTSessionSetProperty(self->enc, k, (__bridge CFTypeRef)v); if (bad) say([NSString stringWithFormat:@"%@: %d", (__bridge NSString *)k, (int)bad]); };
  set(kVTCompressionPropertyKey_RealTime, @YES);
  set(kVTCompressionPropertyKey_AllowFrameReordering, @NO);
  set(kVTCompressionPropertyKey_ProfileLevel, (__bridge id)(lowLatency ? kVTProfileLevel_H264_ConstrainedHigh_AutoLevel : kVTProfileLevel_H264_High_AutoLevel));
  set(kVTCompressionPropertyKey_ExpectedFrameRate, @(fps));
  set(kVTCompressionPropertyKey_AverageBitRate, @((long)rate));
  set(kVTCompressionPropertyKey_MaxKeyFrameInterval, @100000);
  set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, @3600);
  set(kVTCompressionPropertyKey_ColorPrimaries, (__bridge id)kCVImageBufferColorPrimaries_ITU_R_709_2);
  set(kVTCompressionPropertyKey_TransferFunction, (__bridge id)kCVImageBufferTransferFunction_sRGB);   // (what the pixels are; else a browser makes the video a little lighter than the pieces)
  set(kVTCompressionPropertyKey_YCbCrMatrix, (__bridge id)kCVImageBufferYCbCrMatrix_ITU_R_709_2);
  if (@available(macOS 11.0, *)) if (!lowLatency) set(kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, @YES);
  VTCompressionSessionPrepareToEncodeFrames(enc);
  CFBooleanRef hw = NULL;
  VTSessionCopyProperty(enc, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, NULL, &hw);
  hardware = hw == kCFBooleanTrue; if (hw) CFRelease(hw);
  say([NSString stringWithFormat:@"%dx%d, up to %d fps, %@ encoder%@", w, h, fps, hardware ? @"the chip’s" : @"a software", lowLatency ? @", low latency" : @""]);
}
- (void)allow:(NSDictionary *)m {   // from the agent, which sees what has arrived
  dispatch_async(vq, ^{
    if (m[@"upto"]) self->upTo = (uint64_t)num(m[@"upto"]);
    double r = num(m[@"rate"]);
    if (r) { self->rate = MAX(2e5, MIN(8e7, r)); if (self->enc) VTSessionSetProperty(self->enc, kVTCompressionPropertyKey_AverageBitRate, (__bridge CFTypeRef)@((long)self->rate)); }
    [self pump];
  });
}
- (void)soon:(double)s {
  double due = now() + s;
  if (later) { if (due >= laterAt - 0.001) return; dispatch_source_cancel(later); later = nil; }   // (the earlier of the two; pump looks again at the rest)
  laterAt = due;
  later = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, vq);
  dispatch_source_set_timer(later, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(MAX(s, 0.0005) * NSEC_PER_SEC)), DISPATCH_TIME_FOREVER, 200 * NSEC_PER_USEC);
  dispatch_source_t mine = later;
  dispatch_source_set_event_handler(mine, ^{ if (self->later != mine) return; dispatch_source_cancel(mine); self->later = nil; [self pump]; });
  dispatch_resume(mine);
}
- (uint32_t)ms:(double)t { if (!firstTime) firstTime = t; return (uint32_t)((t - firstTime) * 1000); }
- (void)pump {   // on vq
  if (!latest || hidden || (!jpeg && !enc)) return;
  double t = now();
  BOOL again = NO;
  if (!dirty && !wantKey) {
    // A picture that stays gets sharper. For a viewer that puts pieces together: twice as video, which is quick, and then
    // as it is. For another: the same one again and again, while there's room, until it adds nothing.
    BOOL any = NO; for (int i = 0; exact && i < cols * rows && !any; i++) any = tile[i].soft;
    if (exact && !any) return;
    if (exact && (jpeg || polish >= 2)) { if (queued < upTo && [self rest:t most:16 deep:2]) [self soon:0.0005]; return; }   // (pictures that come in between go first)
    if (polish >= 24 || inEncoder || (jpeg && polish)) return;
    double wait = (jpeg ? 0.35 : polish ? 0.04 : 0.08) - (t - MAX(changedAt, lastEncode));
    if (wait > 0) { [self soon:wait]; return; }
    again = YES;
  }
  int n = 0, all = cols * rows; BOOL hot = NO;
  for (int i = 0; i < all; i++) if (tile[i].dirty) { n++; if (tile[i].heat > 14) hot = YES; }
  if (queued + inEncoder >= upTo) return;
  // A little that changed (a letter, a blinking line) goes as it is. What keeps moving, or is large, is video.
  if (exact && !again && !wantKey && !hot && n <= MAX(8, all / 40)) {
    if (inEncoder) return;   // (that one first: its end comes back here)
    double gap = 1.0 / (fps * 1.1) - (t - lastEncode);
    if (gap > 0) { [self soon:gap]; return; }
    lastEncode = t; dirty = NO; frames++;
    for (int i = 0; i < all; i++) if (tile[i].dirty) { int c = i % cols, r = i / cols, w = 1; while (c + w < cols && w < 16 && tile[i + w].dirty) w++; [self piece:CGRectMake(c, r, w, 1) at:[self ms:t]]; }
    [self soon:0.05];
    return;
  }
  if (inEncoder > 3) {   // the encoder can't keep up: after a while, fewer pixels
    if (!tired && ++full > 150 && width * height > 2560 * 1600) { tired = YES; say(@"fewer pixels: the encoder can't keep up"); dispatch_async(dispatch_get_main_queue(), ^{ [self start]; }); }
    return;
  }
  full = MAX(0, full - 0.5);
  double per = jpeg ? lastSize * 8.0 : width * (double)height * 0.04 * (exact && !wantKey ? MAX(0.1, n / (double)all) : 1), gap = MAX(1.0 / (fps * 1.1), per / rate);
  if (!again && t - lastEncode < gap) { [self soon:gap - (t - lastEncode)]; return; }
  uint32_t ms = [self ms:t];
  BOOL key = wantKey;
  if (again) polish++;
  // Which tiles this is for: those that changed, and when it's the same one again those that are soft.
  NSMutableData *on = [NSMutableData dataWithLength:(size_t)all]; uint8_t *o = on.mutableBytes;
  for (int i = 0; i < all; i++) o[i] = key || (again ? tile[i].soft : tile[i].dirty);
  NSData *where = exact && !key && !jpeg ? [self rects:o] : nil;   // (it may take in a few more)
  CGRect part = [self around:o];
  if (jpeg) for (int i = 0; i < all; i++) if (again || CGRectIntersectsRect(part, CGRectMake(i % cols * TILE, i / cols * TILE, TILE, TILE))) o[i] = 1;   // (one picture of all that's between them, too)
  for (int i = 0; i < all; i++) if (o[i] || (!exact && !jpeg)) { tile[i].dirty = NO; tile[i].soft = YES; tile[i].sent = t; }
  dirty = NO; wantKey = NO; lastEncode = t;
  if (jpeg) { [self picture:ms whole:key || again part:part fine:again]; return; }
  inEncoder++; frames++; [flights addObject:@(t)];
  CMTime pts = CMClockGetTime(CMClockGetHostTimeClock());
  VTCompressionSessionRef mine = enc;
  OSStatus bad = VTCompressionSessionEncodeFrameWithOutputHandler(enc, latest, pts, kCMTimeInvalid, key ? (__bridge CFDictionaryRef)@{(id)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES} : NULL, NULL,
    ^(OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef out) {
      size_t size = 0;
      BOOL good = status == noErr && out && !(flags & kVTEncodeInfo_FrameDropped) && (size = [self video:out at:ms rects:where]) > 0;
      double took = (now() - t) * 1000;
      dispatch_async(self->vq, ^{
        if (mine != self->enc) return;
        self->inEncoder = MAX(0, self->inEncoder - 1);
        [self->flights removeObject:@(t)];
        self->encodeMs = self->encodeMs ? self->encodeMs * 0.9 + took * 0.1 : took;
        if (!good) { self->dropped++; [self missed:on]; if (key) self->wantKey = YES; [self soon:0.008]; return; }
        self->lastSize = size;
        if (again && size < 1500) self->polish = 99;
        [self pump];
        if (!self->dirty && (self->exact || self->polish < 24)) [self soon:0.08];
      });
    });
  if (bad) { inEncoder--; [flights removeObject:@(t)]; [self missed:on]; wantKey = YES; say([NSString stringWithFormat:@"encoding: %d", (int)bad]); [self soon:0.05]; return; }
  // Beside something that moves, what came to rest gets sharp as well, a little at a time.
  if (exact && t - lastExact > 0.03 && queued + inEncoder + 2 < upTo && [self rest:t most:8 deep:1]) lastExact = t;
}
- (void)missed:(NSData *)on { const uint8_t *o = on.bytes; if (on.length != (size_t)(cols * rows)) return; for (int i = 0; i < cols * rows; i++) if (o[i]) tile[i].dirty = YES; dirty = YES; }
// The next piece that is soft and has come to rest, as it is. NO: there is none now.
- (BOOL)rest:(double)t most:(int)most deep:(int)deep {
  double oldest = flights.count ? flights.firstObject.doubleValue : 1e99;   // (a video picture on its way with an older look of it would come after the piece)
  BOOL later_ = NO, (^still)(Tile *) = ^BOOL(Tile *q) { return q->soft && !q->dirty && t - q->when > 0.15 && q->sent < oldest; };
  for (int i = 0; i < cols * rows; i++) {
    if (!still(&tile[i])) { later_ |= tile[i].soft; continue; }
    int c = i % cols, r = i / cols, w = 1, h = 1;
    while (c + w < cols && w < most && still(&tile[i + w])) w++;
    while (r + h < rows && h < deep) { int x = 0; while (x < w && still(&tile[i + h * cols + x])) x++; if (x < w) break; h++; }
    [self piece:CGRectMake(c, r, w, h) at:[self ms:t]];
    return YES;
  }
  if (later_) [self soon:0.05];
  return NO;
}
// These tiles (in tiles) the way they are: PNG, and where that is long, as with a photo, a good JPEG (unless it's to be exact there, too).
- (void)piece:(CGRect)q at:(uint32_t)ms {
  @autoreleasepool {
    for (int r = (int)q.origin.y; r < (int)CGRectGetMaxY(q); r++) for (int c = (int)q.origin.x; c < (int)CGRectGetMaxX(q); c++) { Tile *x = &tile[r * cols + c]; x->dirty = x->soft = NO; }
    CGRect f = CGRectIntersection(CGRectMake(q.origin.x * TILE, q.origin.y * TILE, q.size.width * TILE, q.size.height * TILE), CGRectMake(0, 0, width, height));
    int x = (int)f.origin.x, y = (int)f.origin.y, w = (int)f.size.width, h = (int)f.size.height;
    CVPixelBufferLockBaseAddress(latest, kCVPixelBufferLock_ReadOnly);
    size_t row = CVPixelBufferGetBytesPerRow(latest); const uint8_t *from = (const uint8_t *)CVPixelBufferGetBaseAddress(latest) + y * row + x * 4;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB); CGDataProviderRef d = CGDataProviderCreateWithData(NULL, from, row * (h - 1) + w * 4, NULL);
    CGImageRef i = CGImageCreate(w, h, 8, 32, row, cs, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little, d, NULL, false, kCGRenderingIntentDefault);
    NSData *(^as)(CFStringRef, NSDictionary *) = ^NSData *(CFStringRef kind, NSDictionary *how) {
      NSMutableData *o = [NSMutableData data]; CGImageDestinationRef to = i ? CGImageDestinationCreateWithData((__bridge CFMutableDataRef)o, kind, 1, NULL) : NULL;
      if (!to) return nil;
      CGImageDestinationAddImage(to, i, (__bridge CFDictionaryRef)how); BOOL good = CGImageDestinationFinalize(to); CFRelease(to); return good ? o : nil; };
    NSData *o = as(CFSTR("public.png"), nil);   // (icons and writing stay below 1.6 bytes a pixel, photos don't)
    if (!photos && o.length > w * (size_t)h * 1.6) { NSData *j = as(CFSTR("public.jpeg"), @{(id)kCGImageDestinationLossyCompressionQuality: @0.93}); if (j && j.length < o.length * 0.6) o = j; }
    if (i) CGImageRelease(i);
    CGDataProviderRelease(d); CGColorSpaceRelease(cs);
    CVPixelBufferUnlockBaseAddress(latest, kCVPixelBufferLock_ReadOnly);
    if (o) [self show:o in:f whole:NO at:ms];
  }
}
// The tiles as rectangles, for the viewer: count, and x, y, width, height of each.
- (NSData *)rects:(uint8_t *)o {
  enum { MOST = 48 }; int list[MOST][4], n = 0;
  for (int r = 0; r < rows && n <= MOST; r++) for (int c = 0; c < cols;) {
    if (!o[r * cols + c]) { c++; continue; }
    int w = 1; while (c + w < cols && o[r * cols + c + w]) w++;
    int k = 0; while (k < n && !(list[k][0] == c && list[k][2] == w && list[k][1] + list[k][3] == r)) k++;   // (goes on from the row above)
    if (k < n) list[k][3]++; else if (n == MOST) { n++; break; } else { list[n][0] = c; list[n][1] = r; list[n][2] = w; list[n++][3] = 1; }
    c += w;
  }
  if (n > MOST) {   // many little places: the one rectangle around them
    int a = cols, b = rows, c = 0, d = 0;
    for (int i = 0; i < cols * rows; i++) if (o[i]) { a = MIN(a, i % cols); c = MAX(c, i % cols + 1); b = MIN(b, i / cols); d = MAX(d, i / cols + 1); }
    for (int r = b; r < d; r++) memset(o + r * cols + a, 1, (size_t)(c - a));
    list[0][0] = a; list[0][1] = b; list[0][2] = c - a; list[0][3] = d - b; n = 1;
  }
  uint8_t count = (uint8_t)n; NSMutableData *d = [NSMutableData dataWithBytes:&count length:1];
  for (int k = 0; k < n; k++) { int x = list[k][0] * TILE, y = list[k][1] * TILE; uint16_t v[4] = {(uint16_t)x, (uint16_t)y, (uint16_t)(MIN(width, x + list[k][2] * TILE) - x), (uint16_t)(MIN(height, y + list[k][3] * TILE) - y)}; for (int i = 0; i < 4; i++) v[i] = CFSwapInt16HostToBig(v[i]); [d appendBytes:v length:8]; }
  return d;
}
- (CGRect)around:(const uint8_t *)o {
  CGRect r = CGRectNull;
  for (int i = 0; i < cols * rows; i++) if (o[i]) r = CGRectUnion(r, CGRectMake(i % cols * TILE, i / cols * TILE, TILE, TILE));
  return CGRectIntersection(r, CGRectMake(0, 0, width, height));
}
- (size_t)video:(CMSampleBufferRef)b at:(uint32_t)ms rects:(NSData *)where {
  CMBlockBufferRef data = CMSampleBufferGetDataBuffer(b);
  CMFormatDescriptionRef f = CMSampleBufferGetFormatDescription(b);
  if (!data || !f) return 0;
  NSArray *all = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(b, NO);
  BOOL key = ![[all.firstObject objectForKey:(id)kCMSampleAttachmentKey_NotSync] boolValue];
  CMVideoDimensions d = CMVideoFormatDescriptionGetDimensions(f);
  static const uint8_t start[4] = {0, 0, 0, 1};
  NSMutableData *o = [NSMutableData data];
  if (key) {
    size_t n = 0;
    CMVideoFormatDescriptionGetH264ParameterSetAtIndex(f, 0, NULL, NULL, &n, NULL);
    for (size_t i = 0; i < n; i++) { const uint8_t *p; size_t len; if (CMVideoFormatDescriptionGetH264ParameterSetAtIndex(f, i, &p, &len, NULL, NULL) == noErr) { [o appendBytes:start length:4]; [o appendBytes:p length:len]; } }
  }
  size_t total = CMBlockBufferGetDataLength(data), from = o.length;
  [o increaseLengthBy:total];
  uint8_t *p = (uint8_t *)o.mutableBytes + from;
  if (CMBlockBufferCopyDataBytes(data, 0, total, p) != noErr) return 0;
  for (size_t i = 0; i + 4 <= total;) { uint32_t n; memcpy(&n, p + i, 4); n = CFSwapInt32BigToHost(n); memcpy(p + i, start, 4); i += 4 + (size_t)n; }
  uint16_t w = CFSwapInt16HostToBig((uint16_t)d.width), h = CFSwapInt16HostToBig((uint16_t)d.height);
  [self parts:o kind:'V' flag:key at:ms more:^(NSMutableData *head) { [head appendBytes:&w length:2]; [head appendBytes:&h length:2]; if (where && !(((uint8_t *)head.bytes)[1] & 4)) { ((uint8_t *)head.mutableBytes)[1] |= 8; [head appendData:where]; } }];
  return o.length;
}
- (void)parts:(NSData *)o kind:(uint8_t)kind flag:(BOOL)flag at:(uint32_t)ms more:(void (^)(NSMutableData *))more {
  uint32_t t = CFSwapInt32HostToBig(ms);
  for (size_t i = 0; i < o.length; i += PART) {
    size_t n = MIN((size_t)PART, o.length - i);
    uint8_t flags = (flag ? 1 : 0) | (i + n < o.length ? 2 : 0) | (i ? 4 : 0);
    NSMutableData *head = [NSMutableData dataWithBytes:&kind length:1];
    [head appendBytes:&flags length:1]; [head appendBytes:&t length:4]; more(head);
    sendSealed(head, [o subdataWithRange:NSMakeRange(i, n)]);
  }
}
- (void)picture:(uint32_t)ms whole:(BOOL)whole part:(CGRect)r fine:(BOOL)fine {
  @autoreleasepool {
    if (!ci) ci = [CIContext contextWithOptions:@{kCIContextCacheIntermediates: @NO}];
    CGRect all = CGRectMake(0, 0, width, height);
    if (whole || CGRectIsEmpty(r)) r = all;
    CIImage *i = [CIImage imageWithCVPixelBuffer:latest];
    CGRect up = CGRectMake(r.origin.x, height - CGRectGetMaxY(r), r.size.width, r.size.height);
    i = [[i imageByCroppingToRect:up] imageByApplyingTransform:CGAffineTransformMakeTranslation(-up.origin.x, -up.origin.y)];
    double q = fine ? 0.82 : rate > 1.2e7 ? 0.7 : rate > 5e6 ? 0.55 : 0.38;
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    NSData *j = [ci JPEGRepresentationOfImage:i colorSpace:cs options:@{(id)kCGImageDestinationLossyCompressionQuality: @(q)}];
    CGColorSpaceRelease(cs);
    frames++; lastSize = j.length;
    if (!j) { wantKey = YES; [self soon:0.05]; return; }
    [self show:j in:r whole:whole at:ms];
    if (!fine) [self soon:exact ? 0.15 : 0.35];
  }
}
- (void)show:(NSData *)j in:(CGRect)r whole:(BOOL)whole at:(uint32_t)ms {
  uint16_t v[6] = {(uint16_t)width, (uint16_t)height, (uint16_t)r.origin.x, (uint16_t)r.origin.y, (uint16_t)r.size.width, (uint16_t)r.size.height};
  for (int n = 0; n < 6; n++) v[n] = CFSwapInt16HostToBig(v[n]);
  NSData *where = [NSData dataWithBytes:v length:12];
  [self parts:j kind:'P' flag:whole at:ms more:^(NSMutableData *head) { [head appendData:where]; }];
}

// -- sound --
static OSStatus feed(AudioConverterRef c, UInt32 *n, AudioBufferList *io, AudioStreamPacketDescription **d, void *me) {
  NSMutableData *f = (__bridge NSMutableData *)me;
  UInt32 have = (UInt32)(f.length / 8);
  if (*n > have) *n = have;
  io->mNumberBuffers = 1; io->mBuffers[0].mNumberChannels = 2; io->mBuffers[0].mDataByteSize = *n * 8; io->mBuffers[0].mData = f.mutableBytes;
  return *n ? noErr : -1;
}
- (void)hear:(CMSampleBufferRef)b {   // on aq
  CMItemCount n = CMSampleBufferGetNumSamples(b);
  const AudioStreamBasicDescription *d = CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(b));
  if (!n || !d || d->mFormatID != kAudioFormatLinearPCM || !(d->mFormatFlags & kAudioFormatFlagIsFloat) || d->mBitsPerChannel != 32) return;
  struct { AudioBufferList l; AudioBuffer more; } bufs; CMBlockBufferRef hold = NULL;
  if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(b, NULL, &bufs.l, sizeof bufs, NULL, NULL, kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &hold) != noErr) return;
  NSMutableData *mix = [NSMutableData dataWithLength:(size_t)n * 8];
  float *o = mix.mutableBytes, top = 0;
  const float *l = bufs.l.mBuffers[0].mData, *r = bufs.l.mNumberBuffers > 1 ? bufs.l.mBuffers[1].mData : NULL;
  UInt32 ch = bufs.l.mBuffers[0].mNumberChannels;
  for (CMItemCount i = 0; i < n; i++) { float a = r ? l[i] : l[i * ch], z = r ? r[i] : ch > 1 ? l[i * ch + 1] : a; o[2 * i] = a; o[2 * i + 1] = z; top = MAX(top, MAX(fabsf(a), fabsf(z))); }
  if (hold) CFRelease(hold);
  double t = now();
  if (top > 0.00002f) quietSince = 0; else if (!quietSince) quietSince = t;
  if (quietSince && t - quietSince > 0.6) { fifo.length = 0; packets.length = 0; packetCount = 0; return; }   // silence isn't sent
  if (queued > upTo + 40) return;   // (the way is full)
  [fifo appendData:mix];
  while (fifo.length >= 960 * 8) {
    if (opus) {
      if (!conv) {
        AudioStreamBasicDescription in = {48000, kAudioFormatLinearPCM, kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, 8, 1, 8, 2, 32, 0}, out = {48000, kAudioFormatOpus, 0, 0, 960, 0, 2, 0, 0};
        OSStatus bad = AudioConverterNew(&in, &out, &conv); UInt32 bits = 96000;
        if (bad) { say([NSString stringWithFormat:@"no Opus: %d", (int)bad]); conv = NULL; opus = NO; continue; }
        AudioConverterSetProperty(conv, kAudioConverterEncodeBitRate, sizeof bits, &bits);
      }
      NSMutableData *one = [fifo subdataWithRange:NSMakeRange(0, 960 * 8)].mutableCopy;
      uint8_t pkt[4000]; AudioStreamPacketDescription desc; UInt32 count = 1;
      AudioBufferList ol = {1, {{2, sizeof pkt, pkt}}};
      OSStatus bad = AudioConverterFillComplexBuffer(conv, feed, (__bridge void *)one, &count, &ol, &desc);
      [fifo replaceBytesInRange:NSMakeRange(0, 960 * 8) withBytes:NULL length:0];
      if (bad && bad != -1) { say([NSString stringWithFormat:@"Opus: %d", (int)bad]); continue; }
      if (!count) continue;
      uint16_t len = CFSwapInt16HostToBig((uint16_t)desc.mDataByteSize);
      [packets appendBytes:&len length:2]; [packets appendBytes:pkt + desc.mStartOffset length:desc.mDataByteSize];
    } else {   // plain: one channel, half the rate
      int16_t s[480]; const float *x = fifo.bytes;
      for (int i = 0; i < 480; i++) { float v = (x[4 * i] + x[4 * i + 1] + x[4 * i + 2] + x[4 * i + 3]) / 4; s[i] = (int16_t)CFSwapInt16HostToLittle((uint16_t)(int16_t)(MAX(-1, MIN(1, v)) * 32767)); }
      [fifo replaceBytesInRange:NSMakeRange(0, 960 * 8) withBytes:NULL length:0];
      uint16_t len = CFSwapInt16HostToBig(960);
      [packets appendBytes:&len length:2]; [packets appendBytes:s length:960];
    }
    if (++packetCount >= 2) { uint8_t h[2] = {'A', opus ? 1 : 2}; sendSealed([NSData dataWithBytes:h length:2], [packets copy]); packets.length = 0; packetCount = 0; }
  }
}

// -- the pointer: its place when someone else moves it, and its shape --
- (void)pointer {
  if (CGRectIsEmpty(bounds)) return;   // (not known yet: a place in nothing isn't a number, and a timer that fails once is never called again)
  CGEventRef e = CGEventCreate(NULL); if (!e) return;
  CGPoint p = CGEventGetLocation(e); CFRelease(e);
  BOOL on = CGRectContainsPoint(bounds, p);
  if ((fabs(p.x - toldAt.x) + fabs(p.y - toldAt.y) > 0.4 || on != toldOn) && now() - lastMove > 0.25) {
    toldAt = p; toldOn = on;
    tell(@{@"t": @"at", @"x": @(round((p.x - bounds.origin.x) / bounds.size.width * 1e5) / 1e5), @"y": @(round((p.y - bounds.origin.y) / bounds.size.height * 1e5) / 1e5), @"on": @(on)});
  }
  static int turn = 0; if (++turn % 2) return;
  @autoreleasepool {
    NSCursor *c = NSCursor.currentSystemCursor; NSImage *i = c.image; if (!i) return;
    NSSize s = i.size; NSRect r = NSMakeRect(0, 0, s.width, s.height);
    CGImageRef g = [i CGImageForProposedRect:&r context:nil hints:@{NSImageHintCTM: [NSAffineTransform transform]}];
    if (!g || s.width < 1 || s.width > 256) return;
    NSData *raw = CFBridgingRelease(CGDataProviderCopyData(CGImageGetDataProvider(g)));
    uint8_t h[32]; CC_SHA256(raw.bytes, (CC_LONG)raw.length, h);
    NSString *name = [NSString stringWithFormat:@"%02x%02x%02x%02x%02x%02x-%d-%d", h[0], h[1], h[2], h[3], h[4], h[5], (int)c.hotSpot.x, (int)c.hotSpot.y];
    if ([name isEqual:toldShape]) return;
    NSMutableDictionary *m = [@{@"t": @"shape", @"id": name} mutableCopy];
    if (![shapes containsObject:name]) {
      // The sharpest one there is, up to twice its size.
      NSImageRep *best = nil;
      for (NSImageRep *x in i.representations) if ([x isKindOfClass:[NSBitmapImageRep class]] && x.pixelsWide <= s.width * 2.1 && x.pixelsWide > best.pixelsWide) best = x;
      NSBitmapImageRep *rep = best ? (NSBitmapImageRep *)best : [[NSBitmapImageRep alloc] initWithCGImage:g];
      NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      if (!png || png.length > 120000) png = [[[NSBitmapImageRep alloc] initWithCGImage:g] representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
      if (!png || png.length > 120000) return;
      [shapes addObject:name];
      m[@"png"] = [png base64EncodedStringWithOptions:0]; m[@"w"] = @(s.width); m[@"h"] = @(s.height); m[@"x"] = @(c.hotSpot.x); m[@"y"] = @(c.hotSpot.y);
    }
    toldShape = name; tell(m);
  }
}

// -- pressing --
- (CGPoint)place:(NSDictionary *)m {
  double x = MAX(0, MIN(1, num(m[@"x"]))), y = MAX(0, MIN(1, num(m[@"y"])));
  return CGPointMake(bounds.origin.x + MIN(x * bounds.size.width, bounds.size.width - 0.5), bounds.origin.y + MIN(y * bounds.size.height, bounds.size.height - 0.5));
}
- (void)mouse:(CGEventType)type button:(int)b clicks:(int)n {
  CGEventRef e = CGEventCreateMouseEvent(src, type, at, (CGMouseButton)b); if (!e) return;
  CGEventSetFlags(e, mods);
  if (n) CGEventSetIntegerValueField(e, kCGMouseEventClickState, n);
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)moveTo:(NSDictionary *)m {
  CGPoint p = [self place:m]; CGPoint was = at; at = p; lastMove = now();
  CGEventType type = buttons & 1 ? kCGEventLeftMouseDragged : buttons & 2 ? kCGEventRightMouseDragged : buttons ? kCGEventOtherMouseDragged : kCGEventMouseMoved;
  CGEventRef e = CGEventCreateMouseEvent(src, type, p, buttons & 1 ? kCGMouseButtonLeft : buttons & 2 ? kCGMouseButtonRight : buttons & 4 ? kCGMouseButtonCenter : kCGMouseButtonLeft); if (!e) return;
  CGEventSetFlags(e, mods);
  CGEventSetIntegerValueField(e, kCGMouseEventDeltaX, (int64_t)lround(p.x - was.x)); CGEventSetIntegerValueField(e, kCGMouseEventDeltaY, (int64_t)lround(p.y - was.y));
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)button:(NSDictionary *)m down:(BOOL)down {
  int b = MAX(0, MIN(4, (int)num(m[@"b"])));
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  if (!down && !(buttons & (1 << b))) return;
  if (m[@"x"]) { CGPoint p = [self place:m]; if (fabs(p.x - at.x) + fabs(p.y - at.y) > 0.2) [self moveTo:m]; }
  lastMove = now();
  if (down) buttons |= 1 << b; else buttons &= ~(1 << b);
  [self mouse:b == 0 ? (down ? kCGEventLeftMouseDown : kCGEventLeftMouseUp) : b == 1 ? (down ? kCGEventRightMouseDown : kCGEventRightMouseUp) : (down ? kCGEventOtherMouseDown : kCGEventOtherMouseUp) button:b clicks:MAX(1, MIN(4, (int)num(m[@"n"])))];
}
- (void)wheel:(NSDictionary *)m {
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  double dx = MAX(-4000, MIN(4000, num(m[@"dx"]))), dy = MAX(-4000, MIN(4000, num(m[@"dy"])));
  CGEventRef e = CGEventCreateScrollWheelEvent2(src, kCGScrollEventUnitPixel, 2, (int32_t)lround(-dy), (int32_t)lround(-dx), 0); if (!e) return;
  CGEventSetIntegerValueField(e, kCGScrollWheelEventIsContinuous, 1);
  CGEventSetLocation(e, at); CGEventSetFlags(e, mods);
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
// The modifier keys: 1 ⇧, 2 ⌃, 4 ⌥, 8 ⌘, 16 fn. What's held is set to this, so none stays stuck.
- (void)modsTo:(int)want {
  static const struct { int bit; CGKeyCode key; CGEventFlags flag; } all[] = {{1, 56, kCGEventFlagMaskShift | 0x2}, {2, 59, kCGEventFlagMaskControl | 0x1}, {4, 58, kCGEventFlagMaskAlternate | 0x20}, {8, 55, kCGEventFlagMaskCommand | 0x8}, {16, 63, kCGEventFlagMaskSecondaryFn}};
  for (int i = 0; i < 5; i++) {
    BOOL is = (mods & all[i].flag) == all[i].flag, should = (want & all[i].bit) != 0;
    if (is == should) continue;
    mods = should ? mods | all[i].flag : mods & ~all[i].flag;
    CGEventRef e = CGEventCreateKeyboardEvent(src, all[i].key, should); if (!e) continue;
    CGEventSetType(e, kCGEventFlagsChanged); CGEventSetFlags(e, mods);
    CGEventPost(kCGHIDEventTap, e); CFRelease(e);
  }
}
- (void)tap:(CGKeyCode)c down:(BOOL)down again:(BOOL)again text:(NSString *)s {
  CGEventRef e = CGEventCreateKeyboardEvent(src, c, down); if (!e) return;
  CGEventSetFlags(e, (CGEventGetFlags(e) & (kCGEventFlagMaskNumericPad | kCGEventFlagMaskSecondaryFn)) | mods);
  if (again) CGEventSetIntegerValueField(e, kCGKeyboardEventAutorepeat, 1);
  if (s.length && !(mods & (kCGEventFlagMaskCommand | kCGEventFlagMaskControl))) { UniChar u[8]; NSUInteger n = MIN(s.length, 8u); [s getCharacters:u range:NSMakeRange(0, n)]; CGEventKeyboardSetUnicodeString(e, n, u); }
  CGEventPost(kCGHIDEventTap, e); CFRelease(e);
}
- (void)key:(NSDictionary *)m {
  int c = (int)num(m[@"c"]); BOOL down = num(m[@"on"]) != 0;
  if (c < 0 || c > 255) return;
  if (m[@"m"]) [self modsTo:(int)num(m[@"m"])];
  lastKey = now();
  if (!down && ![held containsObject:@(c)]) return;
  if (down) [held addObject:@(c)]; else [held removeObject:@(c)];
  [self tap:(CGKeyCode)c down:down again:num(m[@"r"]) != 0 text:str(m[@"u"])];
}
- (void)type:(NSString *)s {
  lastKey = now();
  if (s.length > 20000) s = [s substringToIndex:20000];
  CGEventFlags was = mods; mods = 0;
  for (NSUInteger i = 0; i < s.length;) {
    NSRange r = [s rangeOfComposedCharacterSequencesForRange:NSMakeRange(i, MIN(16u, s.length - i))];
    if ([s characterAtIndex:i] == '\n') { [self tap:36 down:YES again:NO text:nil]; [self tap:36 down:NO again:NO text:nil]; i++; usleep(4000); continue; }
    NSUInteger nl = [s rangeOfString:@"\n" options:0 range:r].location; if (nl != NSNotFound) r.length = nl - r.location;
    UniChar u[64]; NSUInteger n = MIN(r.length, 64u); [s getCharacters:u range:NSMakeRange(r.location, n)];
    for (int d = 1; d >= 0; d--) { CGEventRef e = CGEventCreateKeyboardEvent(src, 49, d); if (!e) break; CGEventSetFlags(e, 0); CGEventKeyboardSetUnicodeString(e, n, u); CGEventPost(kCGHIDEventTap, e); CFRelease(e); }
    i = r.location + n; usleep(4000);
  }
  mods = was;
}
- (void)paste:(NSString *)s press:(BOOL)press {
  NSPasteboard *p = NSPasteboard.generalPasteboard;
  [p clearContents]; [p setString:s forType:NSPasteboardTypeString]; clip = p.changeCount;
  if (!press) return;
  int was = (mods & kCGEventFlagMaskShift ? 1 : 0) | (mods & kCGEventFlagMaskControl ? 2 : 0) | (mods & kCGEventFlagMaskAlternate ? 4 : 0) | (mods & kCGEventFlagMaskCommand ? 8 : 0);
  [self modsTo:8]; [self tap:9 down:YES again:NO text:nil]; [self tap:9 down:NO again:NO text:nil]; [self modsTo:was];
}
- (void)media:(int)k {   // the keys with pictures: 0 louder, 1 quieter, 7 mute, 16 play, 17 next, 18 back, 2/3 brighter/darker
  if (k < 0 || k > 23) return;
  for (int up = 0; up < 2; up++) {
    NSEvent *e = [NSEvent otherEventWithType:NSEventTypeSystemDefined location:NSZeroPoint modifierFlags:(up ? 0xb00 : 0xa00) timestamp:0 windowNumber:0 context:nil subtype:8 data1:(k << 16) | ((up ? 0xb : 0xa) << 8) data2:-1];
    if (e.CGEvent) CGEventPost(kCGHIDEventTap, e.CGEvent);
  }
}
- (void)letGo {
  for (NSNumber *c in held.allObjects) [self tap:(CGKeyCode)c.intValue down:NO again:NO text:nil];
  [held removeAllObjects]; [self modsTo:0];
  for (int b = 0; b < 5; b++) if (buttons & (1 << b)) [self button:@{@"b": @(b), @"n": @1} down:NO];
}
- (void)lock {
  [self letGo]; unlockedHere = NO;
  if (lockNow()) return;
  [self modsTo:10]; [self tap:12 down:YES again:NO text:nil]; [self tap:12 down:NO again:NO text:nil]; [self modsTo:0];   // ⌃⌘Q
}
- (void)unlock:(NSString *)s {
  if (!isLocked()) { tell(@{@"t": @"unlock", @"ok": @YES}); return; }
  lastKey = now();
  IOPMAssertionDeclareUserActivity(CFSTR("Saints Screen"), kIOPMUserActiveLocal, &touched);
  [self letGo];
  // What was half typed goes, and a display that's off comes on. (Not with Esc: on the lock screen that turns the display off.)
  [self modsTo:1]; [self modsTo:0];
  [self tap:51 down:YES again:NO text:nil]; [self tap:51 down:NO again:NO text:nil];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (CGDisplayIsAsleep(CGMainDisplayID()) ? 2500 : 700) * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
    [self modsTo:8]; [self tap:0 down:YES again:NO text:nil]; [self tap:0 down:NO again:NO text:nil]; [self modsTo:0];   // all of it
    [self tap:51 down:YES again:NO text:nil]; [self tap:51 down:NO again:NO text:nil]; usleep(60000);
    [self type:s]; [self tap:36 down:YES again:NO text:nil]; [self tap:36 down:NO again:NO text:nil];
    __block int left = 24;
    [NSTimer scheduledTimerWithTimeInterval:0.25 repeats:YES block:^(NSTimer *t) { BOOL ok = !isLocked(); if (ok || --left <= 0) { [t invalidate]; tell(@{@"t": @"unlock", @"ok": @(ok)}); } }];
  });
}
@end

// ---- Reading ----
static BOOL readAll(void *p, size_t n) { uint8_t *b = p; while (n) { ssize_t r = read(0, b, n); if (r < 0 && errno == EINTR) continue; if (r <= 0) return NO; b += r; n -= (size_t)r; } return YES; }
static void listen_(Screen *s, NSData *key) {
  BOOL met = NO;
  while (1) { @autoreleasepool {
    uint8_t h[5]; uint32_t n;
    if (!readAll(h, 5)) break;
    memcpy(&n, h, 4); n = CFSwapInt32BigToHost(n);
    if (n < 1 || n > IN_MAX) break;
    NSMutableData *d = [NSMutableData dataWithLength:n - 1];
    if (!readAll(d.mutableBytes, d.length)) break;
    if (h[4] == 1) { NSDictionary *m = [NSJSONSerialization JSONObjectWithData:d options:0 error:nil]; if ([m isKindOfClass:[NSDictionary class]]) [s allow:m]; continue; }
    const uint8_t *b = d.bytes;
    if (!met) {
      if (!greet(d, key)) { uint8_t no[2] = {1, 0}; NSData *r = [NSData dataWithBytes:no length:2]; sleep(1); dispatch_sync(outQ, ^{ put(0, r); }); say(@"someone without the screen key was turned away"); _exit(0); }
      met = YES; continue;
    }
    NSData *p = d.length > 1 && b[0] == 2 ? unseal(b + 1, d.length - 1) : nil;
    if (!p) { say(@"a message was changed on its way: the visit ends"); break; }
    if (p.length < 2 || ((const uint8_t *)p.bytes)[0] != 'J') continue;
    NSDictionary *m = [NSJSONSerialization JSONObjectWithData:[p subdataWithRange:NSMakeRange(1, p.length - 1)] options:0 error:nil];
    if ([m isKindOfClass:[NSDictionary class]]) dispatch_async(dispatch_get_main_queue(), ^{ [s ask:m]; });
  } }
  dispatch_async(dispatch_get_main_queue(), ^{ [s gone]; });
}

@interface First : NSObject <SCStreamOutput>
@property (copy) void (^done)(void);
@end
@implementation First
- (void)stream:(SCStream *)s didOutputSampleBuffer:(CMSampleBufferRef)b ofType:(SCStreamOutputType)type { if (self.done) { self.done(); self.done = nil; } }
@end

int main(int argc, const char **argv) {
  @autoreleasepool {
    NSString *what = argc > 1 ? @(argv[1]) : @"";
    if ([what isEqual:@"--check"] || [what isEqual:@"--ask"]) {
      BOOL ask = [what isEqual:@"--ask"], see = maySee(), press = mayPress();
      if (ask && !see && !(argc > 2 && !strcmp(argv[2], "control"))) CGRequestScreenCaptureAccess();
      if (ask && !press && argc > 2 && !strcmp(argv[2], "control")) AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{(__bridge id)kAXTrustedCheckOptionPrompt: @YES});
      printf("{\"screen\":%s,\"control\":%s,\"locked\":%s}\n", see ? "true" : "false", press ? "true" : "false", isLocked() ? "true" : "false");
      return 0;
    }
    if ([what isEqual:@"--try"]) {   // one picture: macOS asks its own question about that (Allow) while someone is at the Mac
      __block int got = 2;
      dispatch_semaphore_t done = dispatch_semaphore_create(0);
      [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *c, NSError *e) {
        if (!c.displays.count) { got = 1; dispatch_semaphore_signal(done); return; }
        static First *f; f = [First new]; f.done = ^{ got = 0; dispatch_semaphore_signal(done); };
        SCStreamConfiguration *o = [SCStreamConfiguration new]; o.width = 320; o.height = 200;
        static SCStream *s; s = [[SCStream alloc] initWithFilter:[[SCContentFilter alloc] initWithDisplay:c.displays.firstObject excludingWindows:@[]] configuration:o delegate:nil];
        [s addStreamOutput:f type:SCStreamOutputTypeScreen sampleHandlerQueue:dispatch_queue_create("try", NULL) error:nil];
        [s startCaptureWithCompletionHandler:^(NSError *bad) { if (bad) { say([NSString stringWithFormat:@"no picture yet: %@ %ld", bad.domain, (long)bad.code]); got = 1; dispatch_semaphore_signal(done); } }];
      }];
      dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC));
      return got;
    }
    if ([what isEqual:@"--lock"]) { Screen *s = [Screen new]; [s lock]; usleep(300000); return 0; }
    if (![what isEqual:@"--view"] || argc < 3) return 64;
    NSData *key = [NSData dataWithContentsOfFile:@(argv[2])];
    if (key.length < 32) return 65;
    screenKey = key;
    outQ = dispatch_queue_create("out", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    signal(SIGPIPE, SIG_IGN);
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSProcessInfo *pi = NSProcessInfo.processInfo;
    id busy = [pi beginActivityWithOptions:NSActivityUserInitiated | NSActivityLatencyCritical reason:@"Saints Screen"]; (void)busy;
    Screen *s = [Screen new];
    if (argc > 3 && !strcmp(argv[3], "relock")) [s relock];
    onBroken = ^{ [s gone]; };
    signal(SIGTERM, SIG_IGN);
    dispatch_source_t term = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(term, ^{ tell(@{@"t": @"end", @"why": @"elsewhere"}); [s end:LEFT]; });
    dispatch_resume(term);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, HELLO_S * NSEC_PER_SEC), dispatch_get_main_queue(), ^{ if (![s isOpen]) _exit(0); });
    dispatch_queue_attr_t top = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
    dispatch_async(dispatch_queue_create("in", top), ^{ listen_(s, key); });
    [NSApp run];
  }
  return 0;
}
'''


class Pace:
    """How much of the screen may be on its way to the viewer, and how many bits a second. What was
    sent can't be taken back, and too much of it is delay: this keeps the line busy and the queue short."""
    LEAST, MOST = 3e5, 8e7

    def __init__(self):
        self.out = collections.deque()    # (number, when, bytes) of what hasn't arrived yet
        self.got = collections.deque()    # (when, bytes) that arrived in the last second
        self.put = collections.deque()    # (when, bytes) that left in the last second
        self.sent = self.acked = self.flying = 0
        self.best = []                    # the shortest ways there and back lately
        self.rtt = 0.0
        self.rate, self.top, self.fps, self.tuned = 8e6, 3e7, 60, 0.0
        self.full, self.calm = 0.0, 0     # the rate at which the line was full, and how many looks ago that was

    def send(self, n, now):
        self.sent += 1
        self.flying += n
        self.out.append((self.sent, now, n))
        self.put.append((now, n))

    def ack(self, count, now):
        at = None
        while self.out and self.out[0][0] <= count:
            self.acked, at, n = self.out.popleft()
            self.flying -= n
            self.got.append((now, n))
        if at is not None:
            self.rtt = now - at
            self.best = [b for b in self.best if now - b[0] < 20 and b[1] < self.rtt] + [(now, self.rtt)]

    def line(self, now):
        """Bytes that arrived in the last second."""
        for q in (self.got, self.put):
            while q and now - q[0][0] > 1:
                q.popleft()
        return sum(n for _, n in self.got)

    def low(self):
        return self.best[0][1] if self.best else 0.05

    def upto(self, now):
        """The number of the last message that may leave now."""
        low = self.low()
        if self.flying > max(24e3, max(self.rate / 8, self.line(now)) * (low + 0.07)):
            return self.sent
        return self.acked + min(64, max(4, math.ceil((low + 0.05) * self.fps) + 2))

    def tune(self, now):
        """A new number of bits a second, or None when it stays."""
        if now - self.tuned < 0.25:
            return None
        line = 8 * self.line(now)
        late = max(now - self.out[0][1] if self.out else 0.0, self.rtt) - self.low()
        new = self.rate
        if late > 0.05:          # a queue: a little less than what the line took
            self.full, self.calm = min(self.rate, line) if line else self.rate / 2, 0
            new = max(self.full * 0.85, self.rate * 0.5) if late < 0.2 else self.full * 0.6
        elif late < 0.03 and 8 * sum(n for _, n in self.put) > self.rate * 0.45:   # room: quickly up to where it was full before, slowly past it, then faster the longer nothing waits
            self.calm += 1
            new = self.rate * (1.25 if self.rate * 1.25 < self.full * 0.9 or not self.full else min(1.25, 1.02 + 0.01 * self.calm))
        new = max(self.LEAST, min(new, self.top, self.MOST))
        if abs(new - self.rate) < self.rate * 0.02:
            return None
        self.rate, self.tuned = new, now
        return new


def screen_frame(channel, data):
    return struct.pack('!IB', len(data) + 1, channel) + data


def screen_read(sock, n):
    b = bytearray()
    while len(b) < n:
        part = sock.recv(min(1 << 18, n - len(b)))
        if not part:
            raise OSError('closed')
        b += part
    return bytes(b)


class ScreenLink:
    """One visit: passes on what the program in Saints Screen and the viewer say to each other. It can't read it."""

    def __init__(self, agent):
        self.agent, self.local, self.remote, self.closed = agent, None, None, False
        self.pace, self.lock, self.heard, self.told = Pace(), threading.Lock(), time.time(), -1

    def run(self, cid):
        a = self.agent
        with a.wlock:
            old, a.screen = a.screen, self
        if old:
            old.close(4000)
        try:
            self.remote = WebSocket.connect(a.ws_url + '/term/screen-link?c=' + cid, a.auth)
            try:
                self.local = screen_ask({'do': 'view'}, keep=True)
            except TextsError as e:
                self.no({'error': str(e), **e.more})
                return
            if self.closed:   # (another visit began meanwhile)
                self.local.close()
                return
            log('the console opened this Mac’s screen')
            threading.Thread(target=self.back, daemon=True).start()
            threading.Thread(target=self.watch, daemon=True).start()
            while True:
                m = self.remote.message()
                if m is None:
                    break
                self.heard = a.last_active = time.time()
                if m[0] != 2 or not m[1] or len(m[1]) > SCREEN_LONGEST:
                    continue
                if m[1][0] == 3:
                    self.arrived(m[1][1:])
                else:
                    with self.lock:
                        self.local.sendall(screen_frame(0, m[1]))
        except (OSError, WSError, ValueError, struct.error) as e:
            if not self.closed:
                log('the screen’s connection ended: %s' % why(e))
        finally:
            if self.local:
                log('the screen is closed')
            self.close()
            with a.wlock:
                if a.screen is self:
                    a.screen = None

    def no(self, d):
        self.remote._send(2, b'\x04' + json.dumps(d).encode())

    def arrived(self, d):
        """What the viewer has got so far, and the most it wants (in 100 kbit/s, and pictures a second)."""
        count, top, fps = struct.unpack('!QHB', d)
        with self.lock:
            self.pace.top, self.pace.fps = top * 1e5, min(120, max(5, fps))
            self.pace.ack(count, time.time())
        self.allow()

    def allow(self):
        with self.lock:
            now = time.time()
            upto, rate = self.pace.upto(now), self.pace.tune(now)
            if upto != self.told or rate:
                self.told = upto
                self.local.sendall(screen_frame(1, json.dumps({'upto': upto, **({'rate': int(rate)} if rate else {})}).encode()))

    def back(self):
        try:
            while True:
                n, channel = struct.unpack('!IB', screen_read(self.local, 5))
                if not 0 < n <= SCREEN_LONGEST:
                    raise OSError('too long')
                d = screen_read(self.local, n - 1)
                if channel == 1:
                    self.no(json.loads(d.decode('utf-8')))
                    continue
                if d[:1] == b'\x02':
                    with self.lock:
                        self.pace.send(len(d), time.time())
                self.remote._send(2, d)
        except (OSError, WSError, ValueError, struct.error):
            pass
        finally:
            self.close()

    def watch(self):
        while not self.closed:
            time.sleep(0.2)
            try:
                self.allow()
            except OSError:
                return
            if time.time() - self.heard > 45:   # (the viewer says something every few seconds)
                self.close(4008)

    def close(self, code=1000):
        with self.agent.wlock:
            if self.closed:
                return
            self.closed = True
        if self.local:   # the program sees this, lets go of every key and ends
            try:
                self.local.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self.local.close()
        if self.remote:
            self.remote.close(code)


# -- inside the little app --
def screen_tool(*args):
    return [os.path.join(os.path.expanduser(SCREEN_DIR), 'screen'), *args]


class Screens:
    """Starts the program for a visit, one at a time, and locks the Mac again after a visit that unlocked it."""
    LEFT, BYE, STOPPED, OFF = 10, 11, 12, 13   # how a visit ended: broken off or closed after unlocking the Mac here, stopped at the Mac

    def __init__(self, folder):
        self.folder, self.lock, self.now, self.relock = folder, threading.Lock(), None, 0

    def path(self, name):
        return os.path.join(self.folder, name)

    def open(self):
        return bool(self.now and self.now.poll() is None)

    def status(self):
        try:
            r = json.loads(subprocess.run(screen_tool('--check'), capture_output=True, text=True, timeout=15).stdout)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            r = {'screen': False, 'control': False, 'locked': False, 'broken': True}
        return {'on': True, 'v': VERSION, **r, 'off': os.path.exists(self.path('off')), 'key': os.path.exists(self.path('key.bin')), 'open': self.open()}

    def view(self, c):
        """Runs as long as the visit. c becomes the program's input and output."""
        why_ = {'error': 'Someone at the Mac turned this off. On the Mac: python3 saints-agent.py --screen', 'need': 'off'} if os.path.exists(self.path('off')) else \
            {'error': 'The set-up on the Mac isn’t finished.', 'need': 'setup'} if not os.path.exists(self.path('key.bin')) else None
        if why_:
            c.sendall(screen_frame(1, json.dumps(why_).encode()))
            return
        with self.lock:
            old, was = self.now, screen_locked()
            if old and old.poll() is None:
                old.terminate()
                try:
                    old.wait(4)
                except subprocess.TimeoutExpired:
                    old.kill()
                    old.wait()
            again = bool(self.relock) or bool(old and old.returncode in (self.LEFT, self.BYE))
            self.relock = 0
            p = self.now = subprocess.Popen(screen_tool('--view', self.path('key.bin'), *(['relock'] if again else [])), stdin=c.fileno(), stdout=c.fileno())
        c.close()
        code = p.wait()
        with self.lock:
            if self.now is not p:   # (the next visit took over)
                return
            if code == self.OFF:
                with open(self.path('off'), 'w', encoding='utf-8') as f:
                    f.write('turned off in the menu bar\n')
            if code == self.BYE:
                self.relock = time.time()
            elif code == self.LEFT or (was and code not in (0, self.STOPPED, self.OFF)):   # (it broke down)
                self.relock = time.time() + SCREEN_RELOCK_S
        self.tick()

    def tick(self):
        with self.lock:
            due = self.relock and time.time() >= self.relock and not self.open()
            if due:
                self.relock = 0
        if due and not screen_locked():
            log('screen: the visit that unlocked this Mac is over: locking it again')
            subprocess.run(screen_tool('--lock'), capture_output=True, timeout=10)


def screen_serve():
    """Runs inside the little app, with its permissions."""
    folder = os.path.expanduser(SCREEN_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    mom, all_, srv = os.getppid(), Screens(folder), socket_mine(os.path.join(folder, 'socket'))

    def one(c):
        try:
            c.settimeout(10)
            raw = b''
            while not raw.endswith(b'\n') and len(raw) < 4096:   # (byte by byte: what follows belongs to the visit)
                part = c.recv(1)
                if not part:
                    return
                raw += part
            q = json.loads(raw.decode('utf-8'))
            if q.get('do') == 'view':
                c.settimeout(None)
                all_.view(c)
                return
            if q.get('do') == 'ask':   # macOS asks the person at the Mac, and the app is in its list from then on
                subprocess.run(screen_tool('--ask', *(['control'] if q.get('control') else [])), capture_output=True, timeout=15)
            if q.get('do') == 'try':
                subprocess.run(screen_tool('--try'), capture_output=True, timeout=25)
            r = all_.status()
            c.sendall(json.dumps(r).encode() + b'\n')
            if q.get('fresh') and not (r['screen'] and r['control']):   # macOS looks at a switch when a program starts: this one starts again (launchd does it)
                os._exit(3)
        except (OSError, ValueError, subprocess.SubprocessError) as e:
            log('screen: %s' % e)
        finally:
            c.close()

    log('screen: ready')
    if os.path.exists('/usr/bin/caffeinate'):   # A Mac that sleeps can't be reached. Plugged in, this one stays awake; its screen may still go off and lock.
        subprocess.Popen(['/usr/bin/caffeinate', '-s', '-w', str(os.getpid())])
    while os.getppid() == mom:
        try:
            c, _ = srv.accept()
        except socket.timeout:
            all_.tick()
            continue
        threading.Thread(target=one, args=(c,), daemon=True).start()
    return 0


def screen_ask(q, timeout=30, keep=False):
    """A request to the little app. keep: gives the connection back, for a visit."""
    if not MAC:
        raise TextsError('Only a Mac’s screen can be shown.', need='mac')
    c = little_connect(SCREEN_DIR, SCREEN_APP, 'The screen isn’t set up on this Mac yet.', 'Saints Screen isn’t running on the Mac. Run the set-up there again.')
    try:
        c.sendall(json.dumps(q).encode() + b'\n')
        if keep:
            c.settimeout(None)
            return c
        c.settimeout(timeout)
        raw = b''
        while not raw.endswith(b'\n'):
            part = c.recv(65536)
            if not part:
                break
            raw += part
        return json.loads(raw.decode('utf-8'))
    except (OSError, ValueError) as e:
        raise TextsError('Saints Screen didn’t answer: %s' % (e or e.__class__.__name__))
    finally:
        if not keep:
            c.close()


# -- setting it up on the Mac --
def screen_key(new=False):
    """The key a device has to know: 100 random bits, made here. (The owner's console may keep a copy for their other devices, locked with their PIN.)"""
    folder = os.path.expanduser(SCREEN_DIR)
    if not new:
        try:
            with open(os.path.join(folder, 'key.txt'), encoding='utf-8') as f:
                return f.read().strip()
        except OSError:
            pass
    key = ''.join('ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b & 31] for b in os.urandom(20))
    shown = '-'.join(key[i:i + 4] for i in range(0, 20, 4))
    for name, data in (('key.txt', shown.encode() + b'\n'), ('key.bin', hashlib.pbkdf2_hmac('sha256', key.encode(), b'saints-screen key 1', 210000))):
        path = os.path.join(folder, name)
        with os.fdopen(os.open(path + '.new', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'wb') as f:
            f.write(data)
        os.replace(path + '.new', path)
    return shown


def screen_refresh():
    """The program and the script the little app runs: this version of them. The app itself stays as it is."""
    folder = os.path.expanduser(SCREEN_DIR)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    os.chmod(folder, 0o700)
    bad = mac_compile(SCREEN_M, folder, 'screen', SCREEN_LIBS)
    if bad:
        raise TextsError('The part that shows the screen couldn’t be compiled: %s' % bad)
    little_start(SCREEN_DIR, SCREEN_APP, SCREEN_ID, 'saints-screen', '--screen-serve')


def screen_on(cfg_path):
    if not MAC:
        log('this shows a Mac’s screen, and this computer isn’t one')
        return 1
    if int((platform.mac_ver()[0] or '0').split('.')[0]) < 13:
        log('this needs macOS 13 or newer')
        return 1
    try:
        if not little_built(SCREEN_APP, SCREEN_BUILD, 'saints-screen'):
            if not little_build(SCREEN_APP, SCREEN_DIR, SCREEN_ID, SCREEN_BUILD, 'Saints Screen', 'saints-screen', SCREEN_C):
                log('this needs Apple’s Command Line Tools (free, no developer account). A window asks to install them: press Install, wait until it’s done, then run this again.')
                subprocess.run(['xcode-select', '--install'], capture_output=True)
                return 1
            log('made the app “Saints Screen” (%s)' % SCREEN_APP)
        log('compiling the part that shows the screen (a moment)')
        screen_refresh()
    except TextsError as e:
        log(str(e))
        return 1
    off = os.path.join(os.path.expanduser(SCREEN_DIR), 'off')
    if os.path.exists(off):
        os.remove(off)
    key = screen_key()
    inside = os.environ.get('SAINTS_AGENT') == '1'
    if load_config(cfg_path).get('id') and not inside:
        install(cfg_path, screen=False)   # the agent itself: this version of it, started at login
    until = lambda q, good, minutes, say='': texts_until(q, good, minutes, say, screen_ask)   # noqa: E731
    r = until({'do': 'status'}, lambda r: r.get('on'), 0.5) or {}
    if not r.get('on') or r.get('broken'):
        log('“Saints Screen” doesn’t start. What it said is in /tmp/saints-screen.log')
        return 1
    for n, has, name, pane, what, works in ((1, 'screen', 'SEEING', 'ScreenCapture', 'Screen & System Audio Recording', 'seeing the screen works'),
                                            (2, 'control', 'MOUSE AND KEYBOARD', 'Accessibility', 'Accessibility', 'the mouse and the keyboard work')):
        if not r.get(has):
            until({'do': 'ask', 'control': has == 'control'}, lambda r: r.get('on'), 0.1)
            log('%d. %s. System Settings opens now, at %s: turn on “Saints Screen”.' % (n, name, what))
            log('   Not in the list? Press + there, or drag the app in from the Finder window that opens too.')
            subprocess.run(['open', '-R', os.path.expanduser(SCREEN_APP)], capture_output=True)
            subprocess.run(['open', 'x-apple.systempreferences:com.apple.preference.security?Privacy_' + pane], capture_output=True)
            r = until({'do': 'status', 'fresh': True}, lambda r, has=has: r.get(has), 15, '   waiting for that switch… (Ctrl+C stops; run this again any time)')
            if not r:
                log('the switch still isn’t on. Is it on in the list? Then turn it off and on once more, and run this again.')
                return 1
        log(works)
    log('macOS may ask one more thing now, whether Saints Screen may “bypass the system private window picker”: press Allow. (It asks that again about once a month. You can press it from the console as well.)')
    until({'do': 'try'}, lambda r: r.get('on'), 0.1)
    if inside:
        log('one more step: run this in the Mac’s own Terminal as well, so the agent there is this version')
    log('done. In the console, signed in as the owner, open the shell (>_) and type: screen')
    log('')
    log('   YOUR SCREEN KEY:   %s' % key)
    log('')
    log('the first device you use asks for it once. Your other devices, signed in to the same account, then need only your PIN (screen share off in the console stops that). Type it nowhere else, and send it to nobody.')
    log('(--screen key shows it again. --screen new-key makes another one: no device gets in until one of them was given that.)')
    log('from now on this Mac stays awake while it’s plugged in, so you can reach it; its screen may still go off and lock')
    return 0


def screen_off():
    little_stop(SCREEN_DIR, SCREEN_APP, SCREEN_ID)
    log('the screen is off: the app “Saints Screen” and its key are removed. (In System Settings → Privacy & Security you can remove its entries too.)')
    return 0


def screen_cli(words, cfg_path, as_json):
    """--screen [on | off | status | key | new-key]"""
    what = words[0].lower() if words else 'on'
    if what == 'on':
        return screen_on(cfg_path)
    if what == 'off':
        return screen_off()
    if what in ('key', 'new-key') and os.path.isdir(os.path.expanduser(SCREEN_DIR)):
        print(screen_key(what == 'new-key'))
        return 0
    if what == 'status':
        try:
            r = screen_ask({'do': 'status'})
        except TextsError as e:
            r = {'on': False, 'error': str(e), **e.more}
        good = bool(r.get('screen') and r.get('control') and not r.get('off'))
        print(json.dumps(r, indent=2, ensure_ascii=False) if as_json else r.get('error') or ('ready' if good else NO_SCREEN if not r['screen'] else NO_PRESS if not r['control'] else 'turned off in the menu bar (--screen turns it on)'))
        return 0 if good else 1
    print('Like: --screen (sets it up), --screen status, --screen key, --screen new-key, --screen off', file=sys.stderr)
    return 2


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
        self.texted = 0          # when the console last asked about this Mac's texts
        self.screen = None       # the visit to this Mac's screen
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
        if t == 'screen-open':   # (the Worker sends it for the owner only, after the PIN)
            cid = str(m.get('id') or '')
            if MAC and not self.cloud and re.fullmatch(r'[a-f0-9]{32}', cid):
                threading.Thread(target=ScreenLink(self).run, args=(cid,), daemon=True).start()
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
            elif op == 'messages':
                result = self.texts(args)
            elif op == 'screen':
                result = self.screen_state()
            elif op == 'save':
                if not self.cloud:
                    raise ValueError('Only the cloud computer saves itself: your own computer keeps its files anyway.')
                result = self.cloud_save()
            else:
                raise ValueError('unknown')
            self.send({'t': 'answer', 'id': m.get('id'), 'ok': True, 'result': result})
        except Exception as e:  # noqa: BLE001 (any failure goes back as text)
            self.send({'t': 'answer', 'id': m.get('id'), 'ok': False, 'error': str(e)[:500] or e.__class__.__name__})

    # -- Texts --
    def texts(self, args):
        # For the owner only: the Worker lets nobody else's requests come this far.
        if self.cloud or not MAC:
            return {'fail': 'Texts work only through a Mac: it has the Messages app.', 'need': 'mac'}
        if time.time() - self.texted > 1800:
            log('the console is looking at this Mac’s texts')
        self.texted = time.time()
        try:
            return texts_ask(args, 80 if args.get('do') == 'send' else 45)
        except TextsError as e:
            return {'fail': str(e), **e.more}

    def screen_state(self):
        try:
            if self.cloud:
                raise TextsError('Only a Mac’s screen can be shown.', need='mac')
            return screen_ask({'do': 'status'}, 15)
        except TextsError as e:
            return {'fail': str(e), **e.more}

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
def install(cfg_path, texts=True, screen=True):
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
        if texts and texts_built():
            texts_refresh()
        if screen and little_built(SCREEN_APP, SCREEN_BUILD, 'saints-screen'):
            try:
                screen_refresh()
            except TextsError as e:
                log(str(e))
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
    ap.add_argument('--messages', metavar='…', nargs='*', help='on a Mac: read and send its texts from the owner’s console. Alone: sets it up. Then: list, read WHO, send WHO TEXT, people, mute WHO, unmute WHO, focus [NAME | off], status, off (with --json: as JSON)')
    ap.add_argument('--messages-serve', action='store_true', help=argparse.SUPPRESS)   # started by the app “Saints Messages”
    ap.add_argument('--messages-screen', action='store_true', help=argparse.SUPPRESS)  # and by that one, for one look at another app
    ap.add_argument('--screen', metavar='…', nargs='*', help='on a Mac: see and use its screen from the owner’s console. Alone: sets it up. Then: status, key (shows the screen key), new-key, off')
    ap.add_argument('--screen-serve', action='store_true', help=argparse.SUPPRESS)   # started by the app “Saints Screen”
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
    if a.messages_screen:
        return screen_child()
    if a.messages_serve:
        return texts_serve()
    if a.screen_serve:
        return screen_serve()
    if a.messages is not None and not a.pair:
        return texts_cli(a.messages, a.config, a.json)
    if a.screen is not None and not a.pair:
        return screen_cli(a.screen, a.config, a.json)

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
    if a.messages is not None:
        return texts_cli(a.messages, a.config, a.json)
    if a.screen is not None:
        return screen_cli(a.screen, a.config, a.json)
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
