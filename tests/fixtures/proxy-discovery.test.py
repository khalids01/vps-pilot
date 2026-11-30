"""Read-only proxy discovery, nonstandard paths and mutation-boundary regressions."""
import importlib.util
import pathlib
import tempfile
import types
import unittest
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[2]/'src-tauri/src/ssh'
spec=importlib.util.spec_from_file_location('discovery',ROOT/'proxy_workspace.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
exec((ROOT/'proxy_discovery.py').read_text(),m.__dict__)

class DiscoveryTests(unittest.TestCase):
    def test_relative_and_working_directory_caddy_configs(self):
        with tempfile.TemporaryDirectory() as folder:
            (pathlib.Path(folder)/'Caddyfile').write_text(':80 { respond ok }')
            self.assertEqual(m.argv_config('caddy',['caddy','run','--config','Caddyfile'],folder),folder+'/Caddyfile')
            self.assertEqual(m.argv_config('caddy',['caddy','run'],folder),folder+'/Caddyfile')
            self.assertNotEqual(m.argv_config('caddy',['caddy','run','--resume'],folder),folder+'/Caddyfile')

    def test_nonstandard_service_is_located_and_read_only(self):
        with tempfile.TemporaryDirectory() as folder:
            root=pathlib.Path(folder);(root/'Caddyfile').write_text(':80 { respond ok }');(root/'caddy.service').write_text('fixture')
            props='Id=caddy.service\nLoadState=loaded\nActiveState=active\nMainPID=123\nNeedDaemonReload=no\nFragmentPath='+str(root/'caddy.service')
            original_stat=pathlib.Path.stat;original_bytes=pathlib.Path.read_bytes
            def readlink(path):return '/usr/bin/caddy' if str(path).endswith('/exe') else folder
            def metadata(path,*args,**kwargs):return types.SimpleNamespace(st_uid=0,st_mode=0o100755) if str(path)=='/usr/bin/caddy' else original_stat(path,*args,**kwargs)
            def read(path):return b'caddy\0run\0--config\0Caddyfile\0' if str(path)=='/proc/123/cmdline' else original_bytes(path)
            with patch.object(m,'run',return_value=props),patch.object(m.os,'readlink',side_effect=readlink),patch.object(pathlib.Path,'read_bytes',read),patch.object(pathlib.Path,'stat',metadata):
                instance=m.service('caddy')
            self.assertEqual(instance['config'],folder+'/Caddyfile');self.assertFalse(instance['editable']);self.assertFalse(instance['actions'])
            self.assertEqual(m.files(instance)[0]['content'],':80 { respond ok }')
            with self.assertRaises(ValueError):m.lifecycle(instance,'reload')
            with self.assertRaises(ValueError):m.save(instance,{})

    def test_web_ports_are_evidence_not_automatic_proxy_ownership(self):
        output='tcp LISTEN 0 128 0.0.0.0:80 0.0.0.0:* users:(("unknown",pid=321,fd=3))\n'
        unknown={'pid':321,'ports':[80],'manager':None,'config':'','evidence':'listener','message':'unrecognized','instances':[]}
        with patch.object(m.shutil,'which',return_value='/usr/bin/ss'),patch.object(m,'run',return_value=output) as execute,patch.object(m,'discovery_process',return_value=unknown):
            locations,warnings=m.discover_locations([])
        self.assertIsNone(locations[0]['manager']);self.assertEqual(locations[0]['instances'],[])
        execute.assert_called_once_with(['ss','-H','-lntup','( sport = :80 or sport = :443 )'],seconds=5,allow=True)

    def test_manual_location_is_bounded_without_traversal_or_new_permissions(self):
        with tempfile.TemporaryDirectory() as folder:
            path=pathlib.Path(folder)/'Caddyfile';path.write_text('fixture-secret')
            instance={'id':'system:caddy','kind':'system','config':str(path),'roots':[],'editable':False}
            with patch.object(m.shutil,'which',return_value=None),patch.object(m.os,'walk',side_effect=AssertionError('filesystem scan')):
                locations,_=m.discover_locations([instance],folder)
            self.assertEqual(locations[-1]['instances'],['system:caddy']);self.assertNotIn('fixture-secret',str(locations))
            self.assertFalse(instance['editable'])
            with patch.object(m.shutil,'which',return_value=None):
                locations,_=m.discover_locations([],str(path))
            self.assertIn('unverified',locations[-1]['message'])

    def test_symlink_and_protected_locations_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            path=pathlib.Path(folder)/'link';path.symlink_to('/etc')
            for hint in [str(path),'/proc','/var/www','relative']:
                with patch.object(m.shutil,'which',return_value=None):locations,warnings=m.discover_locations([],hint)
                self.assertEqual(locations,[]);self.assertTrue(warnings)

    def test_socket_owner_is_verified_in_proc_before_identifying_a_proxy(self):
        with patch.object(pathlib.Path,'read_text',return_value=') S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 123'),patch.object(pathlib.Path,'iterdir',return_value=iter([])):
            with self.assertRaisesRegex(ValueError,'socket ownership'):m.discovery_process(321,{80},{'123':'80'})

    def test_nonstandard_container_config_mount_is_read_only(self):
        # Actual argument paths, not only /etc paths, select the bind mount.
        container={'Id':'a'*64,'Name':'/proxy','Path':'caddy','Args':['run','--config','/srv/proxy/Caddyfile'],'Config':{'Image':'caddy:2','Labels':{}},'Mounts':[{'Type':'bind','Source':'/var/www/caddy','Destination':'/srv/proxy'}],'State':{'Running':True,'Status':'running','Pid':123},'HostConfig':{}}
        import json
        answers=[json.dumps({'id':'fixture','name':m.os.uname().nodename}),'a'*64,json.dumps([container])]
        with patch.object(m,'run',side_effect=answers),patch.object(m.os.path,'isdir',return_value=True):instance=m.docker_instances()[0]
        self.assertEqual(instance['roots'][0]['host'],'/var/www/caddy');self.assertFalse(instance['editable']);self.assertFalse(instance['actions'])

if __name__=='__main__':unittest.main()
