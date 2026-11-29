"""Real Bun/Node/PM2 startup and isolation regressions in a disposable container.
Mount a Bun binary at /usr/local/bin/bun; no network, host sockets or VPS access.
"""
import importlib.util
import json
import os
import pathlib
import socket
import subprocess
import sys
import time
from unittest.mock import patch

assert pathlib.Path('/run/.containerenv').exists() and os.geteuid() != 0
spec = importlib.util.spec_from_file_location('deploy', '/source/src-tauri/src/ssh/app_deploy.py')
a = importlib.util.module_from_spec(spec); spec.loader.exec_module(a)
home, env, namespace = a.context()
source = home/'source'; source.mkdir()
(source/'server.ts').write_text("Bun.serve({port:Number(process.env.PORT),fetch:()=>new Response('ok')});")
(source/'package.json').write_text(json.dumps({'name':'fixture','scripts':{'start':'bun server.ts','build':'bun -e "console.log(\'fixture-secret\')"'}}))
for args in [['init','-q',str(source)],['-C',str(source),'add','.'],['-C',str(source),'-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','fixture']]:
    subprocess.run(['git',*args],check=True)
original_checked, original_verify = a.checked, a.verify_startup
emitted = []

def checked(args, **kwargs):
    if 'clone' in args: args=[str(source) if value=='https://github.com/fixture/app.git' else value for value in args]
    if args[:4]==['git','config','--local','--get']:return b'https://github.com/fixture/app.git'
    return original_checked(args,**kwargs)

def config(name, port):
    return dict(id=name,repository='https://github.com/fixture/app.git',folder=str(home/name),branch='',workdir='',deployKey=False,name=name,port=port,envFile='',commands=['bun run build'],launch='bun run start')

def current(cfg):return next(p for p in a.pm2_processes('pm2',env) if p.get('name')==cfg['name'])

def deploy(cfg):a.deploy(cfg,pathlib.Path(cfg['folder']),'fixture/app',env)

def assert_failed(cfg, expected, seconds=6):
    with patch.object(a,'verify_startup',lambda *args:original_verify(*args,seconds=seconds)):
        try:deploy(cfg);raise AssertionError('Failed startup accepted')
        except a.Refused as error:
            assert expected in str(error),str(error)
            assert 'fixture-secret' not in str(error)
            assert 'was stopped' in str(error),str(error)
    assert current(cfg)['pm2_env']['status']=='stopped'

try:
    with patch.object(a,'checked',checked),patch.object(a,'emit',lambda **value:emitted.append(value)):
        one,two=config('bun-one',31861),config('bun-two',31862)
        deploy(one);one_pid=current(one)['pid']
        assert current(one)['pm2_env']['exec_interpreter']=='none' and a.owns_port(current(one),one['port'])
        deploy(two)
        assert current(one)['pid']==one_pid and a.owns_port(current(two),two['port'])
        print('PASS two independent real Bun/TypeScript applications with direct executable launch',flush=True)
        deploy(one)
        assert current(two)['pm2_env']['status']=='online' and a.owns_port(current(one),one['port'])
        print('PASS explicit retry/redeploy reuses only the owned numeric PM2 ID',flush=True)
        two_pid=current(two)['pid']
        delayed=config('delayed',31863)
        a.clone(delayed,pathlib.Path(delayed['folder']),'fixture/app',env)
        (pathlib.Path(delayed['folder'])/'server.ts').write_text("setTimeout(()=>Bun.serve({port:Number(process.env.PORT),fetch:()=>new Response('ok')}),18000);")
        deploy(delayed)
        assert a.owns_port(current(delayed),delayed['port'])
        print('PASS startup taking longer than the former 15-second limit',flush=True)
        crash=config('crash',31864)
        a.clone(crash,pathlib.Path(crash['folder']),'fixture/app',env)
        (pathlib.Path(crash['folder'])/'server.ts').write_text("console.error('fixture-secret');process.exit(42);")
        assert_failed(crash,'exited or restarted')
        (pathlib.Path(crash['folder'])/'server.ts').write_text((source/'server.ts').read_text())
        deploy(crash)
        assert a.owns_port(current(crash),crash['port'])
        print('PASS failed launch is stopped without deleting ownership; explicit retry succeeds',flush=True)
        wrong=config('wrong-port',31865)
        a.clone(wrong,pathlib.Path(wrong['folder']),'fixture/app',env)
        (pathlib.Path(wrong['folder'])/'server.ts').write_text("Bun.serve({port:31866,fetch:()=>new Response('ok')});")
        assert_failed(wrong,'listening on 31866')
        assert current(two)['pid']==two_pid and a.owns_port(current(two),two['port'])
        print('PASS wrong-port diagnostic and failed-process stop preserve the unrelated app',flush=True)
        collision=config('collision',two['port'])
        try:deploy(collision);raise AssertionError('Port collision accepted')
        except a.Refused as error:assert 'occupied' in str(error)
        assert not pathlib.Path(collision['folder']).exists() and current(two)['pid']==two_pid
        print('PASS occupied port rejected before clone or runtime commands',flush=True)
        # Linux attaches children to the thread that spawned them, not necessarily
        # the main thread. The old /task/PID/children traversal misses this child.
        thread_app=home/'thread-app.py'
        thread_app.write_text("import subprocess,threading,time\ndef worker():\n p=subprocess.Popen(['node','-e',\"require('http').createServer((q,s)=>s.end('ok')).listen(31867)\"]);p.wait()\nthreading.Thread(target=worker).start()\nwhile True:time.sleep(1)\n")
        parent=subprocess.Popen([sys.executable,str(thread_app)],start_new_session=True)
        try:
            for _ in range(50):
                if 31867 in a.listeners():break
                time.sleep(.1)
            assert a.owns_port({'pid':parent.pid},31867)
            assert not a.owns_port({'pid':parent.pid},two['port'])
            assert (pathlib.Path('/proc')/str(parent.pid)/'task'/str(parent.pid)/'children').read_text().strip()==''
            print('PASS real worker-thread-spawned listener is owned; unrelated listeners remain excluded',flush=True)
        finally:
            import signal
            os.killpg(parent.pid,signal.SIGTERM);parent.wait()
        assert 'fixture-secret' not in str(emitted)
        print('PASS startup failures never expose package output or app secrets',flush=True)
finally:
    subprocess.run(['pm2','kill'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
