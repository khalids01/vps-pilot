"""Real Git, PM2 and listening-process tests inside an explicit disposable container.
Run with rootless Podman, no host sockets/network mounts and a read-only source mount.
"""
import contextlib
import importlib.util
import json
import os
import pathlib
import signal
import socket
import subprocess
import time
from unittest.mock import patch

assert pathlib.Path('/run/.containerenv').exists() and os.geteuid() != 0
spec = importlib.util.spec_from_file_location('deploy', '/source/src-tauri/src/ssh/app_deploy.py')
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)
home = pathlib.Path.home()
source = home / 'fixture-source'; source.mkdir()
(source/'server.js').write_text("require('http').createServer((q,s)=>s.end('fixture')).listen(Number(process.env.PORT),'0.0.0.0')")
(source/'package.json').write_text(json.dumps({'name':'fixture','version':'1.0.0','scripts':{'start':'node server.js','build':'node -e "console.log(\'do-not-project-secret\')"'}}))
(source/'.env.example').write_text('FIXTURE_TOKEN=example\n')
subprocess.run(['git','init','-q',str(source)],check=True)
subprocess.run(['git','-C',str(source),'add','.'],check=True)
subprocess.run(['git','-C',str(source),'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','fixture'],check=True)
home_, env, namespace = a.context()
config = dict(id='fixture-one', profileId='fixture', repository='https://github.com/fixture/app.git', folder=str(home/'app'), branch='', workdir='', deployKey=False, name='fixture-one', port=31841, envFile='', commands=['npm run build'], launch='npm run start', domain='')
original = a.checked

def checked(args, **kwargs):
    if 'clone' in args:
        args = [str(source) if v == config['repository'] else v for v in args]
    if args[:4] == ['git','config','--local','--get']:
        return config['repository'].encode()
    return original(args, **kwargs)

emitted=[]
with patch.object(a,'checked',checked), patch.object(a,'emit',lambda **v: emitted.append(v)):
    folder = a.destination(config, home)
    a.deploy(config, folder, 'fixture/app', env)
    assert emitted[-1]['status']=='succeeded'
    assert not any('do-not-project-secret' in str(v) for v in emitted)
    processes = a.pm2_processes('pm2',env)
    one = next(p for p in processes if p.get('name')=='fixture-one')
    assert a.owns_port(one,config['port'])
    print('PASS new clone, ordered build, real PM2/npm child start, own port verification and secret output suppression')
    before=one['pm2_env']['restart_time']
    a.deploy(config, folder, 'fixture/app', env)
    one=next(p for p in a.pm2_processes('pm2',env) if p.get('name')=='fixture-one')
    assert one['pm2_env']['restart_time']==before+1 and a.owns_port(one,config['port'])
    print('PASS deliberate redeploy restarts only the owned process with its own port exemption')
    other=dict(config,id='fixture-two',name='fixture-two',folder=str(home/'two'))
    try: a.deploy(other,pathlib.Path(other['folder']),'fixture/app',env);raise AssertionError('conflict accepted')
    except a.Refused as error: assert 'occupied' in str(error)
    assert not pathlib.Path(other['folder']).exists()
    print('PASS port conflict blocks before clone/build and preserves existing app')
    other=dict(config,id='fixture-three',name='fixture-one',port=31842,folder=str(home/'three'))
    try:a.deploy(other,pathlib.Path(other['folder']),'fixture/app',env);raise AssertionError('name conflict accepted')
    except a.Refused as error: assert 'name' in str(error)
    assert not pathlib.Path(other['folder']).exists()
    print('PASS PM2 name conflict blocks before clone/build')
    for cfg, expected in [(dict(config,commands=['exit 17','touch must-not-run']), 'Command failed'), (dict(config,envFile='.env'), 'Environment file is missing')]:
        before=next(p for p in a.pm2_processes('pm2',env) if p.get('name')=='fixture-one')['pm2_env']['restart_time']
        try:a.deploy(cfg,folder,'fixture/app',env);raise AssertionError('failure accepted')
        except a.Refused as error:assert expected in str(error),str(error)
        after=next(p for p in a.pm2_processes('pm2',env) if p.get('name')=='fixture-one')['pm2_env']['restart_time']
        assert after==before and not(folder/'must-not-run').exists()
    print('PASS failed commands and missing environment stop later steps without restarting existing process')
    (folder/'.env').write_text('FIXTURE_TOKEN=private-value\n');(folder/'.env').chmod(0o600)
    a.deploy(dict(config,envFile='.env'),folder,'fixture/app',env)
    assert 'private-value' not in str(emitted)
    print('PASS owner-only remote environment requirement and no env output')
    (folder/'.git/vps-pilot-deployment.json').unlink()
    try:a.deploy(config,folder,'fixture/app',env);raise AssertionError('lost ownership accepted')
    except (a.Refused,FileNotFoundError):pass
    print('PASS lost ownership fails closed')
subprocess.run(['pm2','kill'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
