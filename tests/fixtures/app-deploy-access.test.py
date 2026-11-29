"""Offline regression coverage for GitHub trust lookup and access diagnostics."""
import importlib.util
import io
import json
import os
import pathlib
import ssl
import tempfile
import unittest
import urllib.error
from unittest.mock import Mock, patch

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('app_deploy_access', ROOT/'src-tauri/src/ssh/app_deploy.py')
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)


class Response(io.BytesIO):
    def __init__(self, data): super().__init__(data); self.requested = []
    def geturl(self): return a.GITHUB_META_URL
    def getcode(self): return 200
    def read(self, size=-1): self.requested.append(size); return super().read(size)


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='vps-pilot-github-test-')
        self.home = pathlib.Path(self.temp.name)
        self.namespace = a.private_dir(self.home/'.vps-pilot-deploy')
        self.env = {**os.environ, 'HOME':str(self.home), 'GIT_TERMINAL_PROMPT':'0'}
        self.keydir, self.key, public = a.key_info('example/repo', self.namespace, self.env, create=True)
        self.public = ' '.join(public.split()[:2])
        self.config = {'repository':'https://github.com/example/repo.git', 'deployKey':True}

    def tearDown(self): self.temp.cleanup()

    def metadata(self, body=None, keys=None):
        if body is None:body=json.dumps({'ssh_keys':keys if keys is not None else [self.public], 'actions':['192.0.2.0/24']*12000}).encode()
        response=Response(body);opener=Mock();opener.open.return_value=response
        return patch.object(a.urllib.request,'build_opener',return_value=opener),response,opener

    def test_large_realistic_metadata_does_not_require_account_login(self):
        mocked,response,opener=self.metadata()
        self.assertGreater(response.getbuffer().nbytes,65536)
        with mocked:env=a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertIn('StrictHostKeyChecking=yes',env['GIT_SSH_COMMAND'])
        self.assertIn('IdentitiesOnly=yes',env['GIT_SSH_COMMAND'])
        self.assertIn('IdentityAgent=none',env['GIT_SSH_COMMAND'])
        self.assertNotIn('accept-new',env['GIT_SSH_COMMAND'])
        self.assertEqual(response.requested,[a.GITHUB_META_LIMIT+1])
        request=opener.open.call_args.args[0]
        self.assertNotIn('Authorization',request.headers)
        hosts=self.keydir/'known_hosts'
        self.assertEqual(hosts.read_text(),'github.com '+self.public+'\n')
        self.assertEqual(hosts.stat().st_mode&0o777,0o600)
        self.assertEqual(hosts.stat().st_nlink,1)

    def test_response_limit_stays_bounded_and_never_creates_partial_cache(self):
        mocked,_,_=self.metadata(b'x'*(a.GITHUB_META_LIMIT+100))
        with mocked,self.assertRaisesRegex(a.Refused,'2 MiB'):a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertFalse((self.keydir/'known_hosts').exists())
        self.assertFalse(list(self.keydir.glob('known-hosts-*.tmp')))

    def test_invalid_schema_key_data_and_unexpected_hostnames_are_rejected(self):
        for body in [b'[]',b'{broken',json.dumps({'ssh_keys':[]}).encode(),json.dumps({'ssh_keys':['ssh-ed25519 invalid-base64']}).encode(),json.dumps({'ssh_keys':['github.com '+self.public]}).encode(),json.dumps({'ssh_keys':[self.public+'\nevil.example key']}).encode()]:
            mocked,_,_=self.metadata(body)
            with mocked,self.assertRaises(a.Refused):a.git_env(self.config,'example/repo',self.namespace,self.env)
            self.assertFalse((self.keydir/'known_hosts').exists())

    def test_valid_cache_does_not_refetch_metadata(self):
        a.write_private(self.keydir/'known_hosts','github.com '+self.public+'\n')
        with patch.object(a,'fetch_github_host_keys',side_effect=AssertionError('network used')):
            a.git_env(self.config,'example/repo',self.namespace,self.env)

    def test_interrupted_old_cache_is_repaired_only_from_validated_metadata(self):
        hosts=self.keydir/'known_hosts';a.write_private(hosts,'')
        mocked,_,_=self.metadata()
        with mocked:a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertEqual(hosts.read_text(),'github.com '+self.public+'\n')
        self.assertFalse(list(self.keydir.glob('known-hosts-*.tmp')))

    def test_failed_refresh_preserves_old_cache(self):
        hosts=self.keydir/'known_hosts';a.write_private(hosts,'invalid old cache')
        with patch.object(a,'fetch_github_host_keys',side_effect=a.Refused('network unavailable')),self.assertRaises(a.Refused):a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertEqual(hosts.read_text(),'invalid old cache')

    def test_rate_limit_tls_and_connection_failures_do_not_echo_server_output(self):
        cases=[(urllib.error.HTTPError(a.GITHUB_META_URL,403,'fixture-secret',{},io.BytesIO(b'fixture-secret')),'rate-limited'),(urllib.error.HTTPError(a.GITHUB_META_URL,429,'fixture-secret',{},None),'rate-limited'),(urllib.error.URLError(ssl.SSLCertVerificationError('fixture-secret')),'certificate'),(urllib.error.URLError('fixture-secret'),'outbound HTTPS')]
        for error,expected in cases:
            opener=Mock();opener.open.side_effect=error
            with patch.object(a.urllib.request,'build_opener',return_value=opener),self.assertRaises(a.Refused) as raised:a.fetch_github_host_keys()
            self.assertIn(expected,str(raised.exception));self.assertNotIn('fixture-secret',str(raised.exception))

    def test_redirects_are_refused_before_following_another_host(self):
        with self.assertRaisesRegex(a.Refused,'redirected'):
            a.NoGithubRedirect().redirect_request(None,None,302,'Found',{},'https://evil.example/')

    def test_missing_key_and_unsafe_key_directory_are_distinct(self):
        with self.assertRaisesRegex(a.Refused,'Create/show the deploy key first'):a.key_info('example/missing',self.namespace,self.env)
        self.keydir.chmod(0o755)
        with self.assertRaisesRegex(a.Refused,'Unsafe deployment metadata directory'):a.key_info('example/repo',self.namespace,self.env)

    def test_symlink_and_world_readable_host_cache_are_not_replaced(self):
        hosts=self.keydir/'known_hosts';hosts.symlink_to(self.home/'missing')
        with self.assertRaisesRegex(a.Refused,"safely read"):a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertTrue(hosts.is_symlink());hosts.unlink()
        hosts.write_text('keep');hosts.chmod(0o644)
        with self.assertRaisesRegex(a.Refused,'Unsafe GitHub host-key cache'):a.git_env(self.config,'example/repo',self.namespace,self.env)
        self.assertEqual(hosts.read_text(),'keep')

    def test_empty_repository_is_an_access_success_and_ssh_diagnostics_are_safe(self):
        with patch.object(a,'command',return_value=(0,b'')) as command:
            a.test_repository_access(self.config,'example/repo',self.env)
        self.assertNotIn('--exit-code',command.call_args.args[0])
        self.assertNotIn('HEAD',command.call_args.args[0])
        for diagnostic,expected in [(b'git@github.com: Permission denied (publickey). fixture-secret','rejected this deploy key'),(b'ERROR: Repository not found. fixture-secret','exact repository'),(b'Host key verification failed. fixture-secret','host verification'),(b'ssh: Could not resolve hostname github.com fixture-secret','DNS'),(b'ssh: connect to host github.com port 22: Connection refused fixture-secret','SSH port 22'),(b'unrecognized fixture-secret','withheld')]:
            with patch.object(a,'command',return_value=(128,diagnostic)),self.assertRaises(a.Refused) as raised:a.test_repository_access(self.config,'example/repo',self.env)
            self.assertIn(expected,str(raised.exception));self.assertNotIn('fixture-secret',str(raised.exception))

    def test_https_private_credentials_and_timeouts_get_accurate_guidance(self):
        config={**self.config,'deployKey':False}
        with patch.object(a,'command',return_value=(128,b'fatal: could not read Username for https://github.com: terminal prompts disabled fixture-secret')),self.assertRaisesRegex(a.Refused,'browser login on your computer does not authenticate the VPS'):
            a.test_repository_access(config,'example/repo',self.env)
        with patch.object(a,'command',side_effect=a.CommandTimedOut('secret')),self.assertRaisesRegex(a.Refused,'HTTPS port 443'):
            a.test_repository_access(config,'example/repo',self.env)

    def test_command_timeout_is_bounded_and_kills_child_group(self):
        with self.assertRaises(a.CommandTimedOut):a.command(['/bin/sh','-c','sleep 20'],seconds=.05)


if __name__=='__main__':unittest.main()
