"""Explicit disposable rootless Podman proxies, never the default Docker daemon.
Usage: python3 tests/fixtures/proxy-podman-integration.py --disposable
"""
import contextlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import uuid
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class QuietHandler(BaseHTTPRequestHandler):
    def do_HEAD(self): self.send_response(200); self.end_headers()
    def do_GET(self): self.send_response(200); self.end_headers()
    def log_message(self, *unused): pass

assert sys.argv[1:] in (['--disposable'], ['--disposable', '--custom-only']) and os.geteuid()!=0
ROOT=pathlib.Path(__file__).resolve().parents[2]/'src-tauri/src/ssh'
scope={'__name__':'proxy_workspace'}
exec((ROOT/'proxy_workspace.py').read_text()+(ROOT/'proxy_discovery.py').read_text()+(ROOT/'proxy_podman.py').read_text(),scope)
# Keep fixture backups out of the developer's real home and proxy configuration.
backup_temp=tempfile.TemporaryDirectory(prefix='vps-pilot-private-proxy-test-')
scope['_user_backup_base']=lambda:pathlib.Path(backup_temp.name)

def podman(*args):return subprocess.run(['podman','--remote=false',*args],capture_output=True,text=True,timeout=180,check=True).stdout
assert podman('info','--format','{{.Host.Security.Rootless}}').strip()=='true'

for manager,image,name,old,new,invalid in [
 ('caddy','docker.io/library/caddy:2','Caddyfile',':8080 {\n respond old\n}\n',':8080 {\n respond new\n}\n','{ invalid'),
 ('nginx','docker.io/library/nginx:stable-alpine','nginx.conf','events {}\nhttp { server { listen 8080; location / { return 200 "old"; } } }\n','events {}\nhttp { server { listen 8080; location / { return 200 "new"; } } }\n','invalid config'),
 ('traefik','docker.io/library/traefik:v3','traefik.yml','entryPoints:\n  web:\n    address: ":8080"\nproviders:\n  file:\n    directory: /etc/traefik/dynamic\n','entryPoints:\n  web:\n    address: ":8081"\nproviders:\n  file:\n    directory: /etc/traefik/dynamic\n',None),
]:
    if '--custom-only' in sys.argv:continue
    with tempfile.TemporaryDirectory(prefix='vps-pilot-proxy-test-') as temporary:
        root=pathlib.Path(temporary).resolve();root.chmod(0o755);path=root/name;path.write_text(old);path.chmod(0o644)
        if manager=='traefik':(root/'dynamic').mkdir()
        probe_server=ThreadingHTTPServer(('127.0.0.1',0),QuietHandler)
        threading.Thread(target=probe_server.serve_forever,daemon=True).start()
        container='vps-pilot-proxy-test-'+uuid.uuid4().hex[:10]
        podman('pull',image)
        args=['run','-d','--name',container,'--label','vps-pilot.fixture=proxy-podman','--network','slirp4netns:allow_host_loopback=true','--add-host','host.containers.internal:10.0.2.2','--mount',f'type=bind,src={root},dst=/etc/{manager},ro',image]
        if manager=='caddy':args+=['caddy','run','--config','/etc/caddy/Caddyfile','--adapter','caddyfile']
        if manager=='traefik':args+=['--configFile=/etc/traefik/traefik.yml']
        try:
            ident=podman(*args).strip()
            time.sleep(1)
            instance=next(v for v in scope['podman_instances']() if v['container']==ident)
            assert instance['kind']=='podman' and instance['rootless'] and instance['editable'],instance
            request={'instanceId':instance['id'],'identity':instance['identity'],'operation':'open'}
            opened=scope['main'](request)
            file=next(v for v in opened['files'] if v['path']==str(path))
            assert file['editable'] and file['content']==old
            print('PASS',manager,'rootless local detection, identity and config-file projection',flush=True)
            if invalid:
                try:
                    scope['main']({**request,'operation':'save','path':str(path),'revision':file['revision'],'treeRevision':opened['treeRevision'],'content':invalid})
                    raise AssertionError('invalid candidate accepted')
                except ValueError:pass
                assert path.read_text()==old
                print('PASS',manager,'isolated candidate validation rejects invalid syntax without replacing source',flush=True)
            saved=scope['main']({**request,'operation':'save','path':str(path),'revision':file['revision'],'treeRevision':opened['treeRevision'],'content':new,'acknowledgeTraefik':True})
            assert path.read_text()==new and saved.get('backupId')
            fresh=saved['instance'];assert fresh['kind']=='podman'
            try:
                probe=scope['main']({**request,'identity':fresh['identity'],'operation':'upstream','host':'host.containers.internal','port':probe_server.server_port})
            except ValueError:
                print(podman('exec',ident,'/bin/sh','-c','cat /etc/hosts; wget -S --spider -T 5 "$1"; exit 0','fixture', 'http://host.containers.internal:'+str(probe_server.server_port)+'/'),flush=True)
                raise
            assert probe['upstream']['status']==200
            print('PASS',manager,'HTTP upstream verification from the exact proxy network to a host fixture',flush=True)
            if manager!='traefik':
                assert podman('exec',ident,'wget','-qO-','http://127.0.0.1:8080').strip()=='new'
            print('PASS',manager,'rootless reviewed atomic save, protected backup and reload/restart',flush=True)
            path.write_text(new+'\n# external\n')
            try:
                scope['main']({**request,'identity':fresh['identity'],'operation':'restore','path':str(path),'backupId':saved['backupId']})
                raise AssertionError('stale restore accepted')
            except ValueError as error:assert 'changed after' in str(error),str(error)
            path.write_text(new)
            scope['main']({**request,'identity':fresh['identity'],'operation':'restore','path':str(path),'backupId':saved['backupId']})
            assert path.read_text()==old
            print('PASS',manager,'stale restore refusal and explicit owned restore',flush=True)
        finally:
            probe_server.shutdown();probe_server.server_close()
            with contextlib.suppress(Exception):podman('rm','-f',container)
            # Remove only this fixture’s exact private backup directory.
            if 'instance' in locals():
                scope['_podman_active']=True
                try:
                    backup=scope['backup_root'](instance)
                    import shutil
                    shutil.rmtree(backup)
                finally:scope['_podman_active']=False

# A custom configuration mount is discoverable and viewable, but never mutated.
with tempfile.TemporaryDirectory(prefix='vps-pilot-custom-caddy-') as temporary:
    root=pathlib.Path(temporary).resolve();root.chmod(0o755)
    path=root/'Caddyfile';path.write_text(':8080 {\n respond custom\n}\n');path.chmod(0o644)
    container='vps-pilot-custom-caddy-'+uuid.uuid4().hex[:10]
    try:
        ident=podman('run','-d','--name',container,'--label','vps-pilot.fixture=proxy-podman','--network','none','--mount',f'type=bind,src={root},dst=/srv/custom-proxy,ro','docker.io/library/caddy:2','caddy','run','--config','/srv/custom-proxy/Caddyfile').strip()
        time.sleep(1)
        item=next(value for value in scope['podman_instances']() if value['container']==ident)
        assert item['config']=='/srv/custom-proxy/Caddyfile' and not item['editable'] and not item['actions']
        opened=scope['main']({'operation':'open','instanceId':item['id'],'identity':item['identity']})
        assert opened['files'][0]['content']==path.read_text() and not opened['files'][0]['editable']
        for operation in ('validate','reload','restart','save','restore'):
            try:
                scope['main']({'operation':operation,'instanceId':item['id'],'identity':item['identity']})
                raise AssertionError('Custom deployment mutation accepted')
            except ValueError:pass
        assert path.read_text()==':8080 {\n respond custom\n}\n'
        assert podman('inspect','--format','{{.State.Running}}',ident).strip()=='true'
        print('PASS custom Caddy mount discovery/read-only view; validation and all mutations blocked; process/file preserved',flush=True)
    finally:
        with contextlib.suppress(Exception):podman('rm','-f',container)
