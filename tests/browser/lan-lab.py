"""Two homes that can't see each other, for tests/browser/own-computer.mjs (part "wifi").

Linux network namespaces: each home is a switch with its own machines and a
router (NAT) to a shared "internet", where this machine is 203.0.113.1. Both
homes use 192.168.1.x, as real ones do. Needs root and pyroute2.
    lan-lab.py up home:me=23,pc=10,esp=50 school:me=23,esp=50 …  |  lan-lab.py down
A machine is the namespace saints-<home>-<machine>.
"""
import subprocess
import sys

from pyroute2 import IPRoute, NetNS, netns

WAN = 'saintswan'


def index(ns, name):
    found = ns.link_lookup(ifname=name)
    return found[0] if found else None


def space(name):
    netns.create(name)
    ns = NetNS(name)
    ns.link('set', index=index(ns, 'lo'), state='up')
    return ns


def bridge(ns, name):
    ns.link('add', ifname=name, kind='bridge')
    ns.link('set', index=index(ns, name), state='up')


def plug(sw, br, port, machine, ns, iface, ip):
    """A cable from a port of the switch to the machine's network card."""
    sw.link('add', ifname=port, kind='veth', peer={'ifname': iface, 'net_ns_fd': machine})
    i = index(sw, port)
    sw.link('set', index=i, master=index(sw, br))
    sw.link('set', index=i, state='up')
    j = index(ns, iface)
    ns.addr('add', index=j, address=ip, prefixlen=24, broadcast=ip.rsplit('.', 1)[0] + '.255')
    ns.link('set', index=j, state='up')


def room(limits):
    """Every namespace shares one table of neighbours; scans from several at once need a bigger one."""
    for n, v in zip((1, 2, 3), limits):
        with open('/proc/sys/net/ipv4/neigh/default/gc_thresh%d' % n, 'w') as f:
            f.write(str(v))


def down():
    room((128, 512, 1024))
    for n in netns.listnetns():
        if n.startswith('saints-'):
            netns.remove(n)
    with IPRoute() as ip:
        for name in [WAN] + ['saintsw%d' % n for n in range(9)]:   # (cables too: a cut-off run's namespaces live on in its programs)
            i = index(ip, name)
            if i:
                ip.link('del', index=i)


def up(homes):
    down()
    room((2048, 4096, 8192))
    ip = IPRoute()
    bridge(ip, WAN)
    ip.addr('add', index=index(ip, WAN), address='203.0.113.1', prefixlen=24)
    for n, h in enumerate(homes):
        home, machines = h.split(':')
        sw = space('saints-' + home)
        bridge(sw, 'br0')
        for m in ['router=1'] + machines.split(','):
            name, last = m.split('=')
            ns = space('saints-%s-%s' % (home, name))
            plug(sw, 'br0', 'p-' + name[:12], 'saints-%s-%s' % (home, name), ns, 'eth0', '192.168.1.' + last)
            if name == 'router':
                plug(ip, WAN, 'saintsw%d' % n, 'saints-%s-router' % home, ns, 'wan', '203.0.113.%d' % (n + 2))
                run = ['nsenter', '--net=/var/run/netns/saints-%s-router' % home]
                subprocess.run(run + ['iptables', '-t', 'nat', '-A', 'POSTROUTING', '-o', 'wan', '-j', 'MASQUERADE'], check=True)
                subprocess.run(run + ['sh', '-c', 'echo 1 > /proc/sys/net/ipv4/ip_forward'], check=True)
                # The provider's box beyond the router: 192.168.0.1 answers, the rest of 192.168.0.x is empty.
                ns.link('add', ifname='box0', kind='veth', peer={'ifname': 'box1'})
                for i in ('box0', 'box1'):
                    ns.link('set', index=index(ns, i), state='up')
                ns.addr('add', index=index(ns, 'box0'), address='192.168.0.1', prefixlen=24)
            else:
                ns.route('add', dst='0.0.0.0/0', gateway='192.168.1.1')
            ns.close()
        sw.close()
    ip.close()


if sys.argv[1] == 'up':
    up(sys.argv[2:])
else:
    down()
