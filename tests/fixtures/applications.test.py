"""Offline application policy tests. No host package operations or external downloads."""
import json, pathlib, tempfile, unittest, os, types
from unittest.mock import patch
SOURCES=pathlib.Path(__file__).parents[2]/'src-tauri/src/ssh'
SCOPE={'USER_CODE':(SOURCES/'setup_user_tools.py').read_text(),'APP_USER_CODE':(SOURCES/'applications_user.py').read_text(),'APP_DNF_CODE':(SOURCES/'applications_dnf.py').read_text()}
exec((SOURCES/'applications_core.py').read_text(),SCOPE)

class PolicyTests(unittest.TestCase):
    def test_request_catalog_is_closed_and_root_guard_remains_default(self):
        for item in ['sudo','../../neovim','neovim; reboot']:
            with self.assertRaises(ValueError):SCOPE['validate']({'action':'prepare','items':['application'],'operation':'install','item':item,'user':'root'})
        with patch.object(os,'getuid',return_value=0):
            with self.assertRaisesRegex(ValueError,'non-root'):SCOPE['user_install']('neovim',{})
    def test_apt_dependency_removal_and_upgrade_are_refused(self):
        fake='Remv fzf [1]\nRemv other-app [1]\n'
        with patch.dict(SCOPE,app_command=lambda *args,**kw:fake.encode()):
            with self.assertRaisesRegex(ValueError,'dependent'):SCOPE['apt_plan'](['fzf'],'remove')
        with patch.dict(SCOPE,app_command=lambda *args,**kw:b'Inst library [1] (2 distribution [amd64])\n'):
            with self.assertRaisesRegex(ValueError,'upgrade'):SCOPE['apt_plan'](['jq'],'install')
    def test_dnf_transaction_cannot_erase_dependencies(self):
        class P:
            def __init__(self,name):self.name=name;self.evr='1';self.arch='x86_64';self.reponame='baseos'
        class Base:
            transaction=types.SimpleNamespace(install_set=[],remove_set=[P('tmux'),P('dependent')])
            sack=types.SimpleNamespace(query=lambda:types.SimpleNamespace(installed=lambda:[]))
            def remove(self,name):pass
            def resolve(self,**kwargs):pass
        with self.assertRaisesRegex(ValueError,'dependent'):SCOPE['dnf_goal'](Base(),['tmux'],'remove')

class ManagedRemovalTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.home=pathlib.Path(self.temp.name)
        for name in ['.local','.local/bin','.local/share','.local/share/vps-pilot-tools','.local/share/vps-pilot-tools/applications']:(self.home/name).mkdir(mode=0o700)
        self.store=self.home/'.local/share/vps-pilot-tools';self.root=self.store/'neovim-fixture';(self.root/'bin').mkdir(parents=True)
        self.binary=self.root/'bin/nvim';self.binary.write_text('fixture executable');self.binary.chmod(0o700)
        self.link=self.home/'.local/bin/nvim';self.link.symlink_to(self.binary)
        self.mock=patch.object(pathlib.Path,'home',return_value=self.home);self.mock.start()
        self.record={'schema':1,'uid':os.geteuid(),'id':'neovim','version':'0.11.5','links':{'nvim':str(self.binary)}}
        self.record['identity']=SCOPE['user_identity']('neovim',self.record)
        self.receipt=self.store/'applications/neovim.json';self.receipt.write_text(json.dumps(self.record));self.receipt.chmod(0o600)
    def tearDown(self):self.mock.stop();self.temp.cleanup()
    def test_managed_uninstall_preserves_configuration_and_recovery(self):
        config=self.home/'.config/nvim';config.mkdir(parents=True);(config/'user.txt').write_text('private fixture configuration')
        plan=SCOPE['user_action']({'action':'prepare-remove','item':'neovim'})
        result=SCOPE['user_action']({'action':'remove','item':'neovim','plan':plan})
        self.assertFalse(self.link.exists());self.assertFalse(self.receipt.exists());self.assertEqual((config/'user.txt').read_text(),'private fixture configuration')
        self.assertTrue(pathlib.Path(result['recovery']).is_dir())
    def test_modified_binary_or_replaced_link_cannot_be_adopted_for_removal(self):
        self.binary.write_text('changed outside app')
        with self.assertRaisesRegex(ValueError,'changed'):SCOPE['user_action']({'action':'prepare-remove','item':'neovim'})
        self.assertTrue(self.binary.exists())
        self.link.unlink();self.link.symlink_to(self.home/'outside')
        with self.assertRaises(ValueError):SCOPE['user_action']({'action':'prepare-remove','item':'neovim'})
    def test_stale_confirmation_refuses_removal(self):
        plan=SCOPE['user_action']({'action':'prepare-remove','item':'neovim'})
        self.binary.write_text('changed after confirmation')
        with self.assertRaisesRegex(ValueError,'changed'):SCOPE['user_action']({'action':'remove','item':'neovim','plan':plan})
        self.assertTrue(self.link.is_symlink())

if __name__=='__main__':unittest.main()
