"""Podman adapter transport/ownership tests. No real engine is contacted here."""
import json
import pathlib
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[2] / 'src-tauri/src/ssh'
scope = {'__name__':'proxy_workspace'}
exec((ROOT/'proxy_workspace.py').read_text() + (ROOT/'proxy_podman.py').read_text(), scope)


class PodmanTests(unittest.TestCase):
    def test_local_engine_identity_and_container_projection(self):
        ident = 'a'*64
        container = {'Id':ident, 'Name':'file-proxy', 'Path':'caddy', 'Args':['run','--config','/etc/caddy/Caddyfile'], 'Image':'sha256:fixture', 'Config':{'Image':'caddy:2','Labels':{}}, 'State':{'Status':'running','Running':True,'StartedAt':'fixture'}, 'HostConfig':{}, 'Mounts':[{'Type':'bind','Source':'/srv/caddy','Destination':'/etc/caddy'}]}
        def command(args, *unused, **kwargs):
            if args[0]=='info': return json.dumps({'host':{'hostname':scope['os'].uname().nodename},'store':{'graphRoot':'/fixture/local/store'}})
            if args[:2]==['ps','-aq']:return ident
            if args[0]=='inspect':return json.dumps([container])
            raise AssertionError(args)
        with patch.dict(scope, {'_podman_command':command}), patch.object(scope['os'].path,'isdir',return_value=True):
            items=scope['podman_instances']()
        self.assertEqual(len(items),1)
        self.assertEqual(items[0]['kind'],'podman')
        self.assertEqual(items[0]['engine'],'podman')
        self.assertTrue(items[0]['id'].startswith(('podman:','podman-user:')))
        self.assertNotIn('_identity',items[0])
        self.assertTrue(items[0]['editable'])

    def test_existing_docker_commands_route_to_local_podman_only_while_selected(self):
        seen=[]
        def podman(args,*unused,**kwargs):seen.append(args);return ''
        with patch.dict(scope, {'_podman_active':True,'_podman_command':podman}):
            scope['run'](['docker','exec','a'*64,'nginx','-t'])
        self.assertEqual(seen,[['exec','a'*64,'nginx','-t']])
        self.assertFalse(scope['_podman_active'])

    def test_rootless_target_never_elevates_into_root_engine(self):
        with patch.object(scope['os'],'geteuid',return_value=0):
            with self.assertRaisesRegex(ValueError,'without elevation'):
                scope['main']({'instanceId':'podman-user:'+'a'*64,'operation':'open'})
        with patch.object(scope['os'],'geteuid',return_value=1000):
            with self.assertRaisesRegex(ValueError,'administrator'):
                scope['main']({'instanceId':'podman:'+'a'*64,'operation':'open'})

    def test_manager_generated_nginx_is_view_only(self):
        ident='b'*64
        container={'Id':ident,'Name':'manager','Path':'/init','Args':[],'Image':'sha256:fixture','Config':{'Image':'jc21/nginx-proxy-manager:latest','Labels':{}},'State':{'Running':True,'Status':'running'},'HostConfig':{},'Mounts':[]}
        def command(args,*unused,**kwargs):
            if args[0]=='info':return json.dumps({'host':{'hostname':scope['os'].uname().nodename},'store':{'graphRoot':'/fixture'}})
            if args[0]=='ps':return ident
            if args[0]=='inspect':return json.dumps([container])
            raise AssertionError(args)
        with patch.dict(scope, {'_podman_command':command}):items=scope['podman_instances']()
        self.assertEqual(len(items),1)
        self.assertFalse(items[0]['editable'])
        self.assertFalse(items[0]['actions'])
        self.assertIn('owned by nginx-proxy-manager',items[0]['message'])


if __name__=='__main__':unittest.main()
