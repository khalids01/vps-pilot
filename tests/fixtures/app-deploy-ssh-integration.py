"""Real Git-over-SSH auth in a disposable, network-isolated rootless container.
No GitHub account, API token, production VPS or real user keys are accessed.
"""
import contextlib
import importlib.util
import io
import json
import os
import pathlib
import shlex
import socket
import subprocess
import tempfile
import time
from unittest.mock import Mock, patch

assert pathlib.Path('/run/.containerenv').exists() and os.geteuid()!=0
spec=importlib.util.spec_from_file_location('deploy','/source/src-tauri/src/ssh/app_deploy.py')
a=importlib.util.module_from_spec(spec);spec.loader.exec_module(a)
home,env,namespace=a.context()
fixture=home/'ssh-fixture';fixture.mkdir(mode=0o700)
server_key=fixture/'host_ed25519'
subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',str(server_key)],check=True)
host_public=' '.join((fixture/'host_ed25519.pub').read_text().split()[:2])
owner='fixture/repository'
keydir,key,public=a.key_info(owner,namespace,env,create=True)
authorized=fixture/'authorized_keys';a.write_private(authorized,public+'\n')
config_file=fixture/'sshd_config'
config_file.write_text('\n'.join([
 'Port 32222','ListenAddress 127.0.0.1','HostKey '+str(server_key),
 'PidFile '+str(fixture/'sshd.pid'),'AuthorizedKeysFile '+str(authorized),
 'UsePAM no','PasswordAuthentication no','KbdInteractiveAuthentication no',
 'PermitEmptyPasswords no','PubkeyAuthentication yes','StrictModes yes',
 'AllowUsers git','AllowAgentForwarding no','AllowTcpForwarding no','X11Forwarding no','PermitTTY no',
]))
repo=home/'fixture/repository.git';repo.parent.mkdir()
subprocess.run(['git','init','--bare','-q',str(repo)],check=True)
(home/'projects').mkdir()
config=dict(id='fixture-app',profileId='fixture-profile',repository='https://github.com/fixture/repository.git',branch='',folder=str(home/'projects/application'),workdir='',deployKey=True,envFile='',name='fixture',port=32000,commands=[],launch='node server.js',domain='')
body=json.dumps({'ssh_keys':[host_public],'actions':['192.0.2.0/24']*12000}).encode()
assert len(body)>65536
class Response(io.BytesIO):
 def geturl(self):return a.GITHUB_META_URL
 def getcode(self):return 200
opener=Mock();opener.open.side_effect=lambda *args,**kwargs:Response(body)
original_git_env=a.git_env

def local_git_env(*args,**kwargs):
 result=original_git_env(*args,**kwargs)
 # Only the fixture transport endpoint is overridden. The application-selected
 # identity, strict host verification, known_hosts and disabled agent stay intact.
 return {**result,'GIT_SSH_COMMAND':result['GIT_SSH_COMMAND']+' '+shlex.join(['-o','Hostname=127.0.0.1','-o','HostKeyAlias=github.com','-p','32222'])}

log_path=fixture/'sshd.log'
with log_path.open('wb') as log:
 server=subprocess.Popen(['/usr/sbin/sshd','-D','-e','-f',str(config_file)],stdout=subprocess.DEVNULL,stderr=log)
 try:
  deadline=time.monotonic()+5
  while True:
   if server.poll() is not None:raise AssertionError('Disposable SSH fixture did not start: '+log_path.read_text()[-1500:])
   try:
    with socket.create_connection(('127.0.0.1',32222),timeout=.5):break
   except OSError:
    assert time.monotonic()<deadline
    time.sleep(.1)
  events=[]
  with patch.object(a.urllib.request,'build_opener',return_value=opener),patch.object(a,'git_env',local_git_env),patch.object(a,'emit',lambda **event:events.append(event)):
   a.main({'operation':'test','app':config})
   assert events[-1]['message']=='Repository access verified.'
   print('PASS oversized metadata → strict host trust → actual SSH deploy-key authentication → accessible empty Git repository',flush=True)
   a.main({'operation':'prepare','app':config})
   cloned=pathlib.Path(config['folder'])
   assert (cloned/'.git').is_dir()
   local_command=subprocess.check_output(['git','-C',str(cloned),'config','--local','--get','core.sshCommand'],text=True).strip()
   assert str(key) in local_command and 'StrictHostKeyChecking=yes' in local_command and 'IdentityAgent=none' in local_command
   subprocess.run(['git','-C',str(cloned),'ls-remote','origin'],env=env,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
   print('PASS actual clone and later Git access use the repository-local deploy key without a global SSH config or account login',flush=True)
   fetches=opener.open.call_count
   a.main({'operation':'test','app':config})
   assert opener.open.call_count==fetches
   print('PASS validated host-key cache is reused without another API request',flush=True)
   wrong_owner='fixture/wrong';a.key_info(wrong_owner,namespace,env,create=True)
   wrong={**config,'repository':'https://github.com/fixture/wrong.git'}
   try:a.main({'operation':'test','app':wrong});raise AssertionError('unauthorized key accepted')
   except a.Refused as error:assert 'rejected this deploy key' in str(error),str(error)
   print('PASS real rejected-key authentication reports deploy-key setup, not an account-login prompt',flush=True)
   other_host=fixture/'other_host';subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',str(other_host)],check=True)
   wrong_public=' '.join(other_host.with_name('other_host.pub').read_text().split()[:2])
   hosts=keydir/'known_hosts';hosts.write_text('github.com '+wrong_public+'\n')
   try:a.main({'operation':'test','app':config});raise AssertionError('host mismatch accepted')
   except a.Refused as error:assert 'host verification failed' in str(error),str(error)
   assert hosts.read_text()=='github.com '+wrong_public+'\n'
   print('PASS real SSH host-key mismatch fails closed and never silently replaces trusted keys',flush=True)
   assert 'PRIVATE KEY' not in str(events)
 finally:
  server.terminate()
  with contextlib.suppress(subprocess.TimeoutExpired):server.wait(timeout=5)
