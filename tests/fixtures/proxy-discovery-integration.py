"""Exact nonstandard Caddy cwd detection in an isolated, network-none container."""
import importlib.util
import os
import pathlib
import subprocess
import tempfile
import time
import urllib.request

assert pathlib.Path('/run/.containerenv').exists() and os.geteuid()==0
root=pathlib.Path('/source/src-tauri/src/ssh')
spec=importlib.util.spec_from_file_location('discovery',root/'proxy_workspace.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
exec((root/'proxy_discovery.py').read_text(),m.__dict__)
folder=pathlib.Path('/var/www/caddy');folder.mkdir(parents=True)
file=folder/'Caddyfile';file.write_text('http://:80 {\n respond "fixture-location"\n}\n')
before=file.read_bytes()
with tempfile.TemporaryFile() as output:
    child=subprocess.Popen(['caddy','run'],cwd=folder,stdout=output,stderr=subprocess.STDOUT)
    try:
        for _ in range(50):
            try:
                if urllib.request.urlopen('http://127.0.0.1:80',timeout=1).read()==b'fixture-location':break
            except OSError:time.sleep(.1)
        else:raise AssertionError('Fixture Caddy did not start')
        locations,warnings=m.discover_locations([],str(folder))
        caddy=next(value for value in locations if value.get('pid')==child.pid)
        assert caddy['manager']=='caddy' and caddy['ports']==[80]
        assert caddy['config']==str(file),caddy
        assert file.read_bytes()==before and child.poll() is None
        assert not any(value.get('editable') or value.get('actions') for value in locations)
        print('PASS real port-80 socket owner, executable and /var/www/caddy working-directory Caddyfile discovery')
        print('PASS explicit location inspection leaves live proxy/file unchanged and grants no mutation permissions')
    finally:
        child.terminate();child.wait(timeout=10)
