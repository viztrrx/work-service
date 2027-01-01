"""Runs a Python program as if on a Mac:  python3 as-mac.py saints-agent.py args…

The system calls itself darwin, and the commands the agent asks (ifconfig, arp,
route, security, xcode-select, java_home, launchctl) answer the way macOS
writes it, about the network this really is on. AS_MAC_BARE=1: a Mac without
Apple's Command Line Tools and without Java. For tests on Linux.

Its Messages (AS_MAC_TEXTS=1, with HOME a folder of its own, tests/fixtures/
mac-messages.py): launchctl starts what the agent installs, and starts it again
when it ends; the message database can only be read when HOME/.allow-disk was
there as the program started (Full Disk Access), and the Messages app sends only
with HOME/.allow-send (Automation). What is opened on the screen (System
Settings, Finder) goes to HOME/.opened. What its apps show (Find My, Messages' menu),
the Focuses and the maps: tests/fixtures/mac-screen.py.
SAINTS_FAKE_SCREEN=folder: the program that shows the screen is tests/fixtures/screen-mac.mjs.
"""
import argparse, glob, http.client, ipaddress, os, platform, pty, runpy, selectors, shutil, signal, socket, ssl, struct, subprocess, sys, urllib.request  # noqa: E401,F401 (they look at sys.platform when imported)

run = subprocess.run
BARE = bool(os.environ.pop('AS_MAC_BARE', ''))


def ifconfig(argv):
    import fcntl
    out = 'lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384\n\tinet 127.0.0.1 netmask 0xff000000\n'
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    for i, name in socket.if_nameindex():
        try:   # SIOCGIFADDR, SIOCGIFNETMASK
            ip, mask = (socket.inet_ntoa(fcntl.ioctl(s, what, struct.pack('256s', name.encode()))[20:24]) for what in (0x8915, 0x891b))
        except OSError:
            continue
        if not ip.startswith('127.'):
            net = ipaddress.ip_network('%s/%s' % (ip, mask), strict=False)
            out += ('en%d: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500\n\tether 3c:22:fb:00:00:%02x\n\tinet %s netmask 0x%08x broadcast %s\n\tstatus: active\n'
                    % (i, i, ip, int(net.netmask), net.broadcast_address))
    s.close()
    return out


def arp(argv):
    short = lambda mac: ':'.join('%x' % int(b, 16) for b in mac.split(':'))   # noqa: E731 (macOS drops leading zeros)
    with open('/proc/net/arp') as f:
        rows = [r.split() for r in f.read().splitlines()[1:]]
    return ''.join('? (%s) at %s on en0 ifscope [ethernet]\n' % (r[0], '(incomplete)' if r[3] == '00:00:00:00:00:00' else short(r[3])) for r in rows)


def route(argv):
    with open('/proc/net/route') as f:
        for r in (line.split() for line in f.read().splitlines()[1:]):
            if r[1] == '00000000' and r[2] != '00000000':
                gw = socket.inet_ntoa(struct.pack('<I', int(r[2], 16)))
                return '   route to: default\ndestination: default\n       mask: default\n    gateway: %s\n  interface: en0\n' % gw
    return ''


PHOTO = ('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')


def texts():
    import builtins, importlib.util, json, plistlib  # noqa: E401
    here, home = os.path.dirname(os.path.abspath(__file__)), os.path.expanduser('~')

    def load(name):
        spec = importlib.util.spec_from_file_location(name.replace('-', '_'), os.path.join(here, name + '.py'))
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        return m
    mac, screen = load('mac-messages'), load('mac-screen')
    build = builtins.__build_class__   # (the agent's class Seen talks to macOS: here it gets the made-up one)
    builtins.__build_class__ = lambda f, name, *bases, **k: screen.seen(home)(build(f, name, *bases, **k)) if name == 'Seen' and f.__module__ in ('__main__', 'agent') else build(f, name, *bases, **k)
    sys.executable = os.path.join(here, 'as-mac-python')   # what the agent starts runs as if on a Mac too
    if not os.path.exists(os.path.join(home, '.allow-disk')):
        real = builtins.open

        def open_(f, *a, **k):
            if str(f).endswith('/chat.db'):
                raise PermissionError(1, 'Operation not permitted', f)
            return real(f, *a, **k)
        builtins.open = open_

    def note(argv):
        with open(os.path.join(home, '.opened'), 'a') as f:
            f.write(json.dumps(argv[1:]) + '\n')
        screen.open_(home, argv[-1])
        return ''

    def launchctl(argv):
        plist = argv[-1]
        if argv[1] not in ('load', 'unload') or not os.path.exists(plist):
            return ''
        pid = plist + '.pid'
        if os.path.exists(pid):
            with open(pid) as f:
                try:
                    os.killpg(int(f.read()), signal.SIGTERM)
                except OSError:
                    pass
            os.remove(pid)
        with open(plist, 'rb') as f:
            job = plistlib.load(f)
        if argv[1] == 'load' and job['Label'].endswith(('.messages', '.screen')):
            loop = 'while :; do "$0"; sleep 1; done >>"%s" 2>&1' % os.path.join(home, '.%s.log' % job['Label'].split('.')[-1])
            p = subprocess.Popen(['/bin/sh', '-c', loop, *job['ProgramArguments']], start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with open(pid, 'w') as f:
                f.write(str(p.pid))
        return ''

    def sips(argv):   # (whatever the photo is, this small one of a garden)
        import base64
        with open(argv[argv.index('--out') + 1], 'wb') as f:
            f.write(base64.b64decode(PHOTO))
        return ''
    COMMANDS.update({'launchctl': launchctl, 'open': note, 'sips': sips, 'codesign': lambda argv: '', 'cc': screen.cc, 'osascript': lambda argv: mac.osascript(home, argv)})
    GIVEN.update(screen.commands(home))


COMMANDS = {'ifconfig': ifconfig, 'arp': arp, 'route': route, 'security': lambda argv: '', 'launchctl': lambda argv: '',
            'xcode-select': lambda argv: '' if BARE else '/usr\n', 'java_home': lambda argv: '' if BARE else '/usr\n'}


GIVEN = {}   # (the same, for those that are also given something to read)


def as_mac(argv, *a, **k):
    name = os.path.basename(argv[0]) if isinstance(argv, (list, tuple)) else ''
    said = GIVEN[name](argv, k.get('input')) if name in GIVEN else COMMANDS[name](argv) if name in COMMANDS else None
    if said is None:
        return run(argv, *a, **k)
    return subprocess.CompletedProcess(argv, *(said if isinstance(said, tuple) else (0, said or '', '')))


if os.environ.get('AS_MAC_TEXTS'):
    texts()
subprocess.run = as_mac
sys.platform = 'darwin'
platform.system = lambda: 'Darwin'
platform.mac_ver = lambda *a, **k: ('15.6', ('', '', ''), 'arm64')
sys.argv = sys.argv[1:]
if sys.argv:
    runpy.run_path(sys.argv[0], run_name='__main__')
