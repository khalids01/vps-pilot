"""Real disposable repositories; no VPS, network credentials or production repositories."""
import importlib.util, os, pathlib, subprocess, tempfile, unittest, http.server, ssl, threading, time

spec=importlib.util.spec_from_file_location('pm2_git',pathlib.Path(__file__).parents[2]/'src-tauri/src/ssh/pm2_git.py')
git=importlib.util.module_from_spec(spec);spec.loader.exec_module(git)

class GitStatusTests(unittest.TestCase):
    def setUp(self):
        git.GIT_DEADLINE=None
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name);self.repo=self.root/'app'
        self.repo.mkdir();self.env={**os.environ,'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0','GIT_OPTIONAL_LOCKS':'0'}
        self.run_git('init','-b','main');self.run_git('config','user.name','Fixture');self.run_git('config','user.email','fixture@example.invalid')
        (self.repo/'bun.lock').write_text('initial\n');self.run_git('add','.');self.run_git('commit','-qm','initial')
    def tearDown(self):self.temp.cleanup()
    def run_git(self,*args):return subprocess.check_output(['git','-C',str(self.repo),*args],env=self.env,stderr=subprocess.DEVNULL).decode().strip()
    def status(self):
        data=git.git_status([{'pm_id':0,'pm2_env':{'pm_cwd':str(self.repo)}}],self.env)
        return data['repositories'][data['processes'][0]['repository']]
    def test_dirty_files_branch_count_and_cached_divergence(self):
        self.run_git('branch','feature');self.run_git('remote','add','origin',str(self.root/'never-connect'))
        self.run_git('update-ref','refs/remotes/origin/main','HEAD');self.run_git('config','branch.main.remote','origin');self.run_git('config','branch.main.merge','refs/heads/main')
        (self.repo/'local.txt').write_text('local');self.run_git('add','.');self.run_git('commit','-qm','local')
        (self.repo/'bun.lock').write_text('install changed lock\n');(self.repo/'install.log').write_text('private output must never be returned')
        value=self.status();self.assertEqual((value['ahead'],value['behind']),(1,0));self.assertEqual(value['branches'],2);self.assertEqual(value['modified'],1);self.assertEqual(value['untracked'],1)
        self.assertFalse(value['remoteFresh']);self.assertNotIn('private output',str(value));self.assertEqual({f['name'] for f in value['files']},{'bun.lock','install.log'})
        self.run_git('update-ref','refs/remotes/origin/main','HEAD');self.run_git('reset','--hard','feature')
        self.assertEqual((self.status()['ahead'],self.status()['behind']),(0,1))
    def test_deduplicates_shared_repository_and_does_not_execute_filters(self):
        sub=self.repo/'packages';sub.mkdir();marker=self.root/'executed'
        self.run_git('config','filter.fixture.clean',f'touch {marker}');self.run_git('config','filter.fixture.required','true')
        (self.repo/'.gitattributes').write_text('bun.lock filter=fixture\n');(self.repo/'bun.lock').write_text('changed')
        original=git.repository_status;calls=[]
        def tracked(*args):calls.append(args[0]);return original(*args)
        git.repository_status=tracked
        try:
            data=git.git_status([{'pm_id':i,'pm2_env':{'pm_cwd':str(p)}} for i,p in enumerate([self.repo,self.repo,sub])],self.env);rows=data['processes']
            self.assertEqual(len(calls),1);self.assertEqual(rows[0]['repository'],rows[2]['repository']);self.assertFalse(marker.exists())
        finally:git.repository_status=original
    def test_custom_ssh_and_executable_transports_are_not_run(self):
        marker=self.root/'executed';self.run_git('remote','add','origin','ext::touch '+str(marker));self.run_git('update-ref','refs/remotes/origin/main','HEAD');self.run_git('config','branch.main.remote','origin');self.run_git('config','branch.main.merge','refs/heads/main');self.run_git('config','core.sshCommand','touch '+str(marker))
        self.assertFalse(self.status()['remoteFresh']);self.assertFalse(marker.exists())
        self.run_git('remote','set-url','origin','git@github.com:fixture/app.git')
        self.assertFalse(self.status()['remoteFresh']);self.assertFalse(marker.exists())
    def test_fetch_updates_only_tracking_refs_over_local_https(self):
        remote=self.root/'remote.git'
        subprocess.run(['git','clone','--bare',str(self.repo),str(remote)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        (self.repo/'remote.txt').write_text('new commit');self.run_git('add','.');self.run_git('commit','-qm','remote update')
        subprocess.run(['git','-C',str(remote),'fetch',str(self.repo),'main:main'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        subprocess.run(['git','-C',str(remote),'update-server-info'],check=True)
        self.run_git('reset','--hard','HEAD~1');self.run_git('update-ref','refs/remotes/origin/main','HEAD')
        cert=self.root/'cert.pem';key=self.root/'key.pem'
        subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-keyout',str(key),'-out',str(cert),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        root=self.root
        class Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(root),**kwargs)
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key)
        server.socket=context.wrap_socket(server.socket,server_side=True)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        try:
            self.run_git('remote','add','origin',f'https://localhost:{server.server_port}/remote.git')
            self.run_git('config','branch.main.remote','origin');self.run_git('config','branch.main.merge','refs/heads/main')
            head=self.run_git('rev-parse','HEAD');before=(self.repo/'bun.lock').read_bytes()
            status=git.repository_status(str(self.repo),{**self.env,'GIT_SSL_CAINFO':str(cert)},time.monotonic()+20)
            self.assertTrue(status['remoteFresh']);self.assertEqual((status['ahead'],status['behind']),(0,1))
            self.assertEqual(self.run_git('rev-parse','HEAD'),head);self.assertEqual((self.repo/'bun.lock').read_bytes(),before)
            self.assertFalse((self.repo/'.git/FETCH_HEAD').exists())
        finally:server.shutdown();server.server_close();thread.join()

    def test_existing_app_deploy_key_command_is_supported_without_reading_key_contents(self):
        import shlex
        from unittest.mock import patch
        home=self.root/'account';home.mkdir(mode=0o700)
        namespace=home/'.vps-pilot-deploy';namespace.mkdir(mode=0o700)
        folder=namespace/('a'*64);folder.mkdir(mode=0o700)
        key=folder/'id_ed25519';key.write_text('not read by status');key.chmod(0o600)
        hosts=folder/'known_hosts';hosts.touch(mode=0o600)
        options=['IdentitiesOnly=yes','IdentityAgent=none','BatchMode=yes','StrictHostKeyChecking=yes','UserKnownHostsFile='+str(hosts),'GlobalKnownHostsFile=/dev/null','ConnectTimeout=15']
        command=['ssh','-F','/dev/null','-i',str(key),*[part for option in options for part in ['-o',option]]]
        self.run_git('config','core.sshCommand',shlex.join(command))
        with patch.object(pathlib.Path,'home',return_value=home):
            value=shlex.split(git.safe_ssh(str(self.repo),self.env));self.assertEqual(value,[*command[:-1],'ConnectTimeout=3'])
            key.chmod(0o644)
            with self.assertRaises(ValueError):git.safe_ssh(str(self.repo),self.env)

    def test_combined_pm2_adapter_bounds_and_shares_500_process_results(self):
        import json,sys
        home=self.root/'account';binary=home/'.local/bin/pm2';binary.parent.mkdir(parents=True)
        daemon=home/'.pm2';daemon.mkdir();(daemon/'rpc.sock').touch()
        values=[{'pm_id':i,'pm2_env':{'pm_cwd':str(self.repo),'DO_NOT_RETURN':'fixture-secret-value'},'name':str(i)} for i in range(500)]
        binary.write_text('#!'+sys.executable+'\nimport json\nprint('+repr(json.dumps(values))+')\n');binary.chmod(0o755)
        sources=pathlib.Path(__file__).parents[2]/'src-tauri/src/ssh'
        program=(sources/'pm2_git.py').read_text()+'\n'+(sources/'pm2_probe.py').read_text()
        response=subprocess.check_output([sys.executable,'-I','-S','-c',program,'--git'],env={**self.env,'HOME':str(home),'PM2_HOME':str(daemon)},timeout=30)
        value=json.loads(response)
        self.assertEqual(len(value['processes']),500);self.assertEqual(len(value['repositories']),1)
        self.assertLess(len(response),262144);self.assertNotIn(b'fixture-secret-value',response)

    def test_missing_repository_and_detached_head(self):
        plain=self.root/'plain';plain.mkdir()
        self.assertEqual(git.git_status([{'pm_id':9,'pm2_env':{'pm_cwd':str(plain)}}],self.env)['repositories'][0]['state'],'notRepository')
        self.run_git('checkout','--detach','-q');self.assertIsNone(self.status()['branch']);self.assertFalse(self.status()['upstream'])

if __name__=='__main__':unittest.main()
