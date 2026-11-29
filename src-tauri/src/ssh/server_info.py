"""Bounded on-demand server identity, interface addresses and DNS resolution."""
import ipaddress
import json
import os
import platform
import socket
import subprocess
import sys
import time


def snapshot(domain=''):
    addresses, warnings = [], []
    try:
        process = subprocess.run(['ip','-j','address','show'], capture_output=True, timeout=5)
        if process.returncode or len(process.stdout) > 262144:
            raise ValueError()
        for interface in json.loads(process.stdout):
            for info in interface.get('addr_info', []):
                address = ipaddress.ip_address(info['local'])
                if address.is_loopback or address.is_link_local:
                    continue
                addresses.append(dict(address=str(address), family='IPv4' if address.version == 4 else 'IPv6', interface=interface['ifname'], public=address.is_global))
    except Exception:
        warnings.append('Interface address discovery unavailable. Enter the public address supplied by your VPS provider.')
    os_name = platform.system()
    try:
        with open('/etc/os-release') as file:
            for line in file.read(8192).splitlines():
                if line.startswith('PRETTY_NAME='):
                    os_name = line.split('=',1)[1].strip('"\'')[:256]
    except OSError:
        pass
    result = dict(hostname=socket.gethostname(), operatingSystem=os_name, architecture=platform.machine(), addresses=addresses[:100], warnings=warnings, observedAt=int(time.time()))
    if domain:
        # Subprocess bounds a stalled libc resolver without leaving worker threads.
        code = 'import socket,json,sys;print(json.dumps(sorted(set(v[4][0] for v in socket.getaddrinfo(sys.argv[1],None,0,socket.SOCK_STREAM)))))'
        try:
            process = subprocess.run([sys.executable, '-I', '-S', '-c', code, domain], capture_output=True, timeout=8)
            if process.returncode or len(process.stdout) > 8192:
                raise ValueError()
            result['resolved'] = [str(ipaddress.ip_address(v)) for v in json.loads(process.stdout)][:100]
        except Exception:
            result['resolved'] = []
            result['dnsError'] = 'The VPS resolver could not resolve this domain. Records may be missing, cached or unreachable.'
    return result


if __name__ == '__main__':
    try:
        print(json.dumps(snapshot(json.loads(sys.argv[1]).get('domain', ''))))
    except Exception:
        print(json.dumps({'error':'Server information unavailable'}))
        sys.exit(1)
