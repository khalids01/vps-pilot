"""Offline PM2 launch, diagnostics and identity safety regressions."""
import copy
import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

ROOT=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('deploy',ROOT/'src-tauri/src/ssh/app_deploy.py')
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)

class StartupTests(unittest.TestCase):
    def setUp(self):
        self.process={'pm_id':7,'name':'fixture','pid':123,'pm2_env':{'pm_cwd':'/srv/fixture','pm_exec_path':'/usr/bin/bun','args':['run','start'],'exec_interpreter':'none','created_at':100,'status':'online','restart_time':0}}
        self.config={'port':4001}

    def test_runtime_is_started_directly_with_unmodified_arguments(self):
        with patch.object(a.shutil,'which',return_value='/usr/bin/bun'):
            self.assertEqual(a.launch_spec({'launch':'bun run start -- --flag "two words"'},pathlib.Path('/srv/fixture'),{'PATH':'/usr/bin'}),('/usr/bin/bun',['run','start','--','--flag','two words'],'none'))

    def test_entry_file_requires_explicit_installed_runtime(self):
        with tempfile.TemporaryDirectory() as folder:
            path=pathlib.Path(folder);(path/'server.ts').write_text('fixture')
            with patch.object(a.shutil,'which',side_effect=[None,'/usr/bin/bun']):
                self.assertEqual(a.launch_spec({'launch':'./server.ts'},path,{'PATH':'/usr/bin'}),('/usr/bin/bun',[str(path/'server.ts')],'none'))
            with patch.object(a.shutil,'which',return_value=None),self.assertRaisesRegex(a.Refused,'needs bun'):
                a.launch_spec({'launch':'./server.ts'},path,{'PATH':'/usr/bin'})

    def test_unmatched_quotes_are_a_clear_safe_error(self):
        with self.assertRaisesRegex(a.Refused,'unmatched quotes'):a.launch_spec({'launch':'bun "secret'},pathlib.Path('/srv/fixture'),{'PATH':'/usr/bin'})

    def test_registration_interpreter_and_arguments_are_identity(self):
        for key,value in [('pm_cwd','/other'),('pm_exec_path','/usr/bin/node'),('args',['other']),('exec_interpreter','node'),('created_at',101)]:
            other=copy.deepcopy(self.process);other['pm2_env'][key]=value
            self.assertFalse(a.same_launch(other,self.process))

    def test_three_consecutive_healthy_checks_are_required(self):
        with patch.object(a,'pm2_processes',return_value=[self.process]),patch.object(a,'owns_port',side_effect=[True,False,True,True,True]) as ownership,patch.object(a.time,'sleep'),patch.object(a,'checked') as execute:
            a.verify_startup(self.config,None,'pm2',{},self.process)
            self.assertEqual(ownership.call_count,5);execute.assert_not_called()

    def test_replaced_identity_is_never_stopped(self):
        changed=copy.deepcopy(self.process);changed['pm2_env']['created_at']=101
        with patch.object(a,'pm2_processes',return_value=[changed]),patch.object(a,'checked') as execute,self.assertRaisesRegex(a.Refused,'identity changed'):
            a.verify_startup(self.config,None,'pm2',{},self.process)
        execute.assert_not_called()

    def test_failed_owned_process_is_stopped_only_by_numeric_id(self):
        failed=copy.deepcopy(self.process);failed['pid']=0;failed['pm2_env'].update(status='errored',exit_code=42)
        with patch.object(a,'pm2_processes',return_value=[failed]),patch.object(a,'check_process',return_value=failed),patch.object(a,'checked') as execute,self.assertRaises(a.Refused) as raised:
            a.verify_startup(self.config,None,'pm2',{},self.process)
        execute.assert_called_once_with(['pm2','stop','7'],env={})
        self.assertIn('exit 42',str(raised.exception));self.assertIn('registration was kept',str(raised.exception))

    def test_changed_process_before_cleanup_is_never_stopped(self):
        failed=copy.deepcopy(self.process);failed['pm2_env']['status']='errored'
        replaced=copy.deepcopy(failed);replaced['pid']=456
        with patch.object(a,'pm2_processes',return_value=[failed]),patch.object(a,'check_process',return_value=replaced),patch.object(a,'checked') as execute,self.assertRaisesRegex(a.Refused,'nothing was stopped'):
            a.verify_startup(self.config,None,'pm2',{},self.process)
        execute.assert_not_called()

    def test_lost_marker_before_cleanup_is_never_stopped(self):
        failed=copy.deepcopy(self.process);failed['pm2_env']['status']='errored'
        with patch.object(a,'pm2_processes',return_value=[failed]),patch.object(a,'check_process',side_effect=a.Refused('changed')),patch.object(a,'checked') as execute,self.assertRaisesRegex(a.Refused,'nothing was stopped'):
            a.verify_startup(self.config,None,'pm2',{},self.process)
        execute.assert_not_called()

    def test_wrong_port_diagnostic_only_projects_owned_numeric_ports(self):
        self.process['pm2_env']['environment_secret']='fixture-secret'
        with patch.object(a,'process_sockets',return_value={'ours'}),patch.object(a,'tcp_listeners',return_value=[(3000,'ours'),(9999,'other')]):
            message=a.startup_problem(self.process,4001)
        self.assertIn('listening on 3000',message);self.assertIn('PORT=4001',message)
        self.assertNotIn('9999',message);self.assertNotIn('fixture-secret',message)

    def test_log_hint_returns_fixed_diagnostic_without_log_text(self):
        with tempfile.TemporaryDirectory() as folder:
            logs=pathlib.Path(folder)/'logs';logs.mkdir();path=logs/'app-error.log'
            path.write_text('fixture-secret Error: Cannot find module /private/path\n')
            process=copy.deepcopy(self.process);process['pm2_env']['pm_err_log_path']=str(path)
            message=a.startup_log_hint(process,{'PM2_HOME':folder})
            self.assertIn('missing module',message);self.assertNotIn('fixture-secret',message);self.assertNotIn('/private/path',message)
            path.unlink();path.symlink_to('/etc/passwd')
            self.assertEqual(a.startup_log_hint(process,{'PM2_HOME':folder}),'')

    def test_online_without_owned_port_is_never_success(self):
        with patch.object(a,'pm2_processes',return_value=[self.process]),patch.object(a,'owns_port',return_value=False),patch.object(a.time,'sleep'),patch.object(a.time,'monotonic',side_effect=[0,0,61]),patch.object(a,'check_process',return_value=self.process),patch.object(a,'process_sockets',return_value=set()),patch.object(a,'checked') as execute,self.assertRaisesRegex(a.Refused,'online alone does not confirm readiness'):
            a.verify_startup(self.config,None,'pm2',{},self.process)
        execute.assert_called_once_with(['pm2','stop','7'],env={})

if __name__=='__main__':unittest.main()
