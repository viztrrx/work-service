"""Runs a Python program as if on a Mac:  python3 as-mac.py saints-agent.py args…

The system calls itself darwin, and the commands the agent asks (ifconfig, arp,
route, security, xcode-select, java_home, launchctl) answer the way macOS
writes it, about the network this really is on. AS_MAC_BARE=1: a Mac without
Apple's Command Line Tools and without Java. For tests on Linux.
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


COMMANDS = {'ifconfig': ifconfig, 'arp': arp, 'route': route, 'security': lambda argv: '', 'launchctl': lambda argv: '',
            'xcode-select': lambda argv: '' if BARE else '/usr\n', 'java_home': lambda argv: '' if BARE else '/usr\n'}


def as_mac(argv, *a, **k):
    answer = COMMANDS.get(os.path.basename(argv[0])) if isinstance(argv, (list, tuple)) else None
    return subprocess.CompletedProcess(argv, 0, answer(argv), '') if answer else run(argv, *a, **k)


subprocess.run = as_mac
sys.platform = 'darwin'
platform.system = lambda: 'Darwin'
platform.mac_ver = lambda *a, **k: ('15.6', ('', '', ''), 'arm64')
sys.argv = sys.argv[1:]
if sys.argv:
    runpy.run_path(sys.argv[0], run_name='__main__')
