"""Offline policy/real Git and SSH-key tests. No VPS or default container daemon."""
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('app_deploy', ROOT / 'src-tauri/src/ssh/app_deploy.py')
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='vps-pilot-app-test-')
        self.home = pathlib.Path(self.temp.name)
        self.namespace = a.private_dir(self.home / '.vps-pilot-deploy')
        self.config = dict(id='fixture-app', repository='https://github.com/example/repository.git', folder=str(self.home / 'app'), branch='', workdir='', deployKey=False, name='fixture', port=31999, envFile='', commands=[], launch='node server.js')
        self.env = {**os.environ, 'HOME':str(self.home), 'GIT_CONFIG_NOSYSTEM':'1'}

    def tearDown(self):
        self.temp.cleanup()

    def test_repositories(self):
        for value in ['https://github.com/example/repository.git', 'git@github.com:example/repository.git', 'ssh://git@github.com/example/repository']:
            self.assertEqual(a.repo(value), 'example/repository')
        for value in ['https://token@github.com/a/b', 'https://github.com/a/b?x=y', 'git@github.com:../x', 'https://evil.test/a/b']:
            with self.assertRaises(a.Refused): a.repo(value)

    def test_staging_uses_existing_git_remote_without_projecting_credentials(self):
        self.assertEqual(a.staging_remote('github-work:team/repo.git'), 'github-work:team/repo.git')
        self.assertEqual(a.staging_remote('git@gitlab.example:group/subgroup/repo.git'), 'git@gitlab.example:group/subgroup/repo.git')
        for origin in ('ext::echo bad', 'file:///tmp/repo', 'github-work:../repo', 'https://github.com/a/b?token=private'):
            with self.assertRaises(a.Refused):
                a.staging_remote(origin)
        source = self.home / 'production'
        subprocess.run(['git', 'init', '-q', str(source)], check=True)
        subprocess.run(['git', '-C', str(source), 'remote', 'add', 'origin',
                        'https://user:fixture-token@github.com/team/repo.git'], check=True)
        config = {**self.config, 'repository': 'https://github.com/team/repo.git',
                  'stagingSource': json.dumps(['production', str(source)])}
        out = a.staging_git_env(config, self.env)
        index = int(self.env.get('GIT_CONFIG_COUNT', '0'))
        self.assertEqual(out[f'GIT_CONFIG_KEY_{index}'], 'http.https://github.com/team/repo.git.extraHeader')
        self.assertTrue(out[f'GIT_CONFIG_VALUE_{index}'].startswith('Authorization: Basic '))
        self.assertEqual(a.staging_remote('https://user:fixture-token@github.com/team/repo.git'), config['repository'])
        self.assertNotIn('fixture-token', json.dumps(config))

    def test_key_generation_reuse_permissions_and_no_private_projection(self):
        directory, key, public = a.key_info('example/repository', self.namespace, self.env, create=True)
        self.assertTrue(public.startswith('ssh-ed25519 '))
        self.assertNotIn('PRIVATE', public)
        before = key.read_bytes()
        self.assertEqual(a.key_info('example/repository', self.namespace, self.env, create=True)[2], public)
        self.assertEqual(before, key.read_bytes())
        self.assertEqual(key.stat().st_mode & 0o777, 0o600)
        _, other, _ = a.key_info('example/other', self.namespace, self.env, create=True)
        self.assertNotEqual(before, other.read_bytes())
        key.chmod(0o644)
        with self.assertRaises(a.Refused): a.key_info('example/repository', self.namespace, self.env)

    def test_symlink_directory_is_rejected(self):
        target = self.home / 'target'; target.mkdir()
        link = self.home / 'link'; link.symlink_to(target)
        with self.assertRaises(a.Refused): a.no_links(link / 'app', missing=True)

    def test_actual_clone_no_overwrite_and_owned_retry(self):
        source = self.home / 'source'; source.mkdir()
        subprocess.run(['git', 'init', '-q', str(source)], check=True)
        (source / 'server.js').write_text('console.log("fixture")')
        (source / '.env.example').write_text('PORT=31999\n')
        for args in [['add', '.'], ['-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','fixture']]:
            subprocess.run(['git', '-C', str(source), *args], check=True)
        original = a.checked
        def local_git(args, **kwargs):
            if 'clone' in args: args = [str(source) if arg == self.config['repository'] else arg for arg in args]
            if args[:4] == ['git','config','--local','--get']: return self.config['repository'].encode()
            return original(args, **kwargs)
        folder = pathlib.Path(self.config['folder'])
        with patch.object(a, 'checked', local_git):
            a.clone(self.config, folder, 'example/repository', self.env)
            self.assertEqual(a.examples(folder), ['.env.example'])
            (folder / 'retained').write_text('keep')
            a.clone(self.config, folder, 'example/repository', self.env)
            self.assertEqual((folder / 'retained').read_text(), 'keep')
            other = dict(self.config, id='another-workflow')
            with self.assertRaises(a.Refused): a.clone(other, folder, 'example/repository', self.env)
        existing = self.home / 'existing'; existing.mkdir(); (existing/'data').write_text('keep')
        with self.assertRaises((a.Refused, FileNotFoundError)): a.clone(self.config, existing, 'example/repository', self.env)
        self.assertEqual((existing/'data').read_text(), 'keep')

    def test_missing_parent_is_created_only_when_cloning(self):
        source=self.home/'source';source.mkdir()
        subprocess.run(['git','init','-q',str(source)],check=True)
        (source/'index.js').write_text('fixture')
        subprocess.run(['git','-C',str(source),'add','.'],check=True)
        subprocess.run(['git','-C',str(source),'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','fixture'],check=True)
        config={**self.config,'folder':str(self.home/'apps'/'nested'/'app')}
        folder=a.destination(config,self.home)
        self.assertFalse(folder.parent.exists())
        original=a.checked
        def local_git(args,**kwargs):
            if 'clone' in args:args=[str(source) if arg==config['repository'] else arg for arg in args]
            return original(args,**kwargs)
        mode=self.home.stat().st_mode
        with patch.object(a,'checked',local_git),patch.object(a,'emit'):
            a.clone(config,folder,'example/repository',self.env)
        self.assertTrue((folder/'index.js').is_file())
        self.assertEqual(self.home.stat().st_mode,mode)
        self.assertEqual((self.home/'apps').stat().st_mode&0o007,0)
        (folder/'keep').write_text('existing')
        self.assertEqual((folder/'keep').read_text(),'existing')

    def test_parent_creation_rejects_symlinks_protected_paths_and_deep_trees(self):
        outside=self.home/'outside';outside.mkdir()
        (self.home/'link').symlink_to(outside)
        for target in [self.home/'link'/'new'/'app',pathlib.Path('/etc/vps-pilot-must-not-create/app'),self.home.joinpath(*(['new']*13),'app')]:
            config={**self.config,'folder':str(target)}
            with patch.object(a.os,'mkdir') as mkdir,self.assertRaises(a.Refused):a.create_clone_parent(config,target,self.env)
            mkdir.assert_not_called()
        self.assertFalse((outside/'new').exists())

    def test_example_discovery_excludes_links_and_vendor(self):
        (self.home/'node_modules').mkdir(); (self.home/'node_modules/.env.example').write_text('secret')
        (self.home/'.env.example').write_text('example')
        (self.home/'nested').mkdir(); (self.home/'nested/.env.template').write_text('example')
        (self.home/'link').symlink_to(self.home/'nested')
        self.assertEqual(a.examples(self.home), ['.env.example', 'nested/.env.template'])

    def test_commands_are_bounded_and_errors_do_not_echo_output(self):
        code, output = a.command(['/bin/sh','-c','printf do-not-project; exit 17'])
        self.assertEqual(code, 17)
        with self.assertRaises(a.Refused) as error: a.checked(['/bin/sh','-c','printf credential; exit 1'])
        self.assertNotIn('credential', str(error.exception))


if __name__ == '__main__': unittest.main()
