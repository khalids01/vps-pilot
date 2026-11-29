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
