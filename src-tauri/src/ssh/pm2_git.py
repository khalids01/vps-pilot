"""Bounded Git metadata only. Never returns remotes, credentials, diffs or file contents."""
import json, os, pathlib, re, selectors, shlex, signal, subprocess, time, urllib.parse

GIT_DEADLINE = None
GIT_OPTIONS = ['-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null','-c','credential.helper=','-c','maintenance.auto=false','-c','gc.auto=0']

def git_read(folder, args, env, seconds=2, limit=65536):
    if GIT_DEADLINE is not None:
        seconds=min(seconds,max(0,GIT_DEADLINE-time.monotonic()))
        if not seconds: return b'',False
    if args and args[0]=='config': args=['config','--includes',*args[1:]]
    p = subprocess.Popen(['git',*GIT_OPTIONS,'-C',str(folder),*args], env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    data=bytearray(); complete=False; end=time.monotonic()+seconds
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(p.stdout,selectors.EVENT_READ)
            while time.monotonic()<end:
                if not selector.select(min(.1,max(0,end-time.monotonic()))): continue
                chunk=os.read(p.stdout.fileno(),8192)
                if not chunk:
                    complete=p.wait(timeout=max(.01,end-time.monotonic()))==0; break
                if len(data)+len(chunk)>limit: break
                data.extend(chunk)
        return bytes(data),complete
    finally:
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGKILL)
            p.wait()
        p.stdout.close()

def git_text(folder,args,env):
    raw,ok=git_read(folder,args,env)
    if not ok: raise ValueError('Git metadata unavailable')
    return raw.decode('utf-8',errors='replace').strip()

def safe_ssh(folder,env):
    default=['ssh','-F','/dev/null','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=3']
    # Preserve only our exact deploy-key command shape; never execute arbitrary repo commands.
    raw,_=git_read(folder,['config','--local','--get','core.sshCommand'],env)
    if not raw.strip(): return shlex.join(default)
    command=shlex.split(raw.decode())
    if len(command)!=19 or command[:4]!=['ssh','-F','/dev/null','-i']: raise ValueError('Custom SSH configuration')
    key=pathlib.Path(command[4]); expected=pathlib.Path.home()/'.vps-pilot-deploy'
    if key.parent.parent!=expected or not re.fullmatch('[a-f0-9]{64}',key.parent.name) or key.name!='id_ed25519': raise ValueError('Custom key')
    options=['IdentitiesOnly=yes','IdentityAgent=none','BatchMode=yes','StrictHostKeyChecking=yes','UserKnownHostsFile='+str(key.parent/'known_hosts'),'GlobalKnownHostsFile=/dev/null','ConnectTimeout=15']
    # shlex token count is checked against the complete expected list below.
    expected_command=['ssh','-F','/dev/null','-i',str(key),*[part for option in options for part in ['-o',option]]]
    if command!=expected_command: raise ValueError('Custom SSH configuration')
    for path in [expected,key.parent,key,key.parent/'known_hosts']:
        info=path.lstat()
        if path.is_symlink() or info.st_uid!=os.geteuid() or info.st_mode&0o077: raise ValueError('Unsafe key metadata')
    return shlex.join([*command[:-1],'ConnectTimeout=3'])

def refresh_upstream(root,branch,upstream,env):
    remote=git_text(root,['config','--get','branch.'+branch+'.remote'],env)
    merge=git_text(root,['config','--get','branch.'+branch+'.merge'],env)
    if not re.fullmatch('[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}',remote) or not merge.startswith('refs/heads/'): return False
    if upstream!='refs/remotes/'+remote+'/'+merge[len('refs/heads/'):]: return False
    url=git_text(root,['config','--get','remote.'+remote+'.url'],env)
    # Disable executable transports, URL rewrites, credential helpers and custom SSH hooks.
    if re.fullmatch(r'[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:[A-Za-z0-9_./-]+',url): pass
    else:
        parsed=urllib.parse.urlsplit(url)
        if parsed.scheme not in ('https','ssh') or not parsed.hostname or parsed.password or parsed.query or parsed.fragment or (parsed.scheme=='https' and parsed.username): return False
    fetch_env={**env,'GIT_SSH_COMMAND':safe_ssh(root,env),'GIT_ALLOW_PROTOCOL':'https:ssh'}
    # A private empty config namespace suppresses insteadOf rewrites while keeping repository refs.
    raw,has_rewrites=git_read(root,['config','--local','--get-regexp',r'^url\..*\.insteadof$'],env)
    if has_rewrites and raw: return False
    _,ok=git_read(root,['fetch','--quiet','--no-tags','--no-recurse-submodules','--no-write-fetch-head','--no-auto-maintenance','--refmap=','--upload-pack=git-upload-pack',url,'+'+merge+':'+upstream],fetch_env,seconds=4,limit=1024)
    return ok

def repository_status(root,env,deadline):
    result={'state':'ready','branch':None,'branches':0,'ahead':None,'behind':None,'upstream':False,'remoteFresh':False,'changed':0,'staged':0,'modified':0,'untracked':0,'conflicts':0,'files':[],'partial':False,'checkedAt':int(time.time()*1000)}
    try: result['branch']=git_text(root,['symbolic-ref','--quiet','--short','HEAD'],env)
    except ValueError: pass
    branches=git_text(root,['for-each-ref','--count=4097','--format=%(refname)','refs/heads/'],env).splitlines()
    result['branches']=len(branches);result['partial']=len(branches)>4096
    try:
        upstream=git_text(root,['rev-parse','--symbolic-full-name','@{upstream}'],env)
        result['upstream']=bool(upstream)
        if result['branch'] and time.monotonic()<deadline:
            try: result['remoteFresh']=refresh_upstream(root,result['branch'],upstream,env)
            except (ValueError,OSError): pass
        ahead,behind=git_text(root,['rev-list','--left-right','--count','HEAD...@{upstream}'],env).split()
        result['ahead'],result['behind']=int(ahead),int(behind)
    except ValueError: pass
    configured,_=git_read(root,['config','--local','--name-only','--get-regexp',r'^filter\.'],env)
    if configured.strip():
        result['partial']=True
        if result['branch']: result['branch']=result['branch'][:160]
        return result
    raw,complete=git_read(root,['status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=all'],env)
    result['partial'] |= not complete
    records=raw.split(b'\0');i=0
    while i<len(records)-1:
        record=records[i];i+=1
        if len(record)<4: continue
        status=record[:2].decode('ascii',errors='replace')
        name=''.join(c for c in record[3:].decode('utf-8',errors='replace') if c.isprintable())[:160]
        result['changed']+=1
        if status=='??': result['untracked']+=1
        elif 'U' in status or status in ('AA','DD'): result['conflicts']+=1
        else:
            if status[0]!=' ': result['staged']+=1
            if status[1]!=' ': result['modified']+=1
        if len(result['files'])<8: result['files'].append({'name':name,'status':status})
        if 'R' in status or 'C' in status: i+=1
    if result['branch']: result['branch']=result['branch'][:160]
    return result

def git_status(values,source_env):
    env={k:v for k,v in source_env.items() if not k.startswith('GIT_')}
    env.update({'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0','GIT_ASKPASS':'/bin/false','SSH_ASKPASS':'/bin/false','SSH_ASKPASS_REQUIRE':'never','GIT_OPTIONAL_LOCKS':'0','LC_ALL':'C','GIT_PAGER':'cat'})
    global GIT_DEADLINE
    deadline=time.monotonic()+22;GIT_DEADLINE=deadline;cache={};folders={};rows=[]
    for item in values[:500]:
        process=item.get('pm_id');folder=item.get('pm2_env',{}).get('pm_cwd','')
        status={'state':'unavailable'}
        try:
            if not isinstance(folder,str) or not folder.startswith('/') or len(folder)>4096: raise ValueError('Invalid directory')
            if folder in folders: status=folders[folder]
            elif time.monotonic()>=deadline or len(cache)>=24: status={'state':'limited'}
            else:
                raw,ok=git_read(folder,['rev-parse','--show-toplevel'],env)
                if not ok: status={'state':'notRepository'}
                else:
                    root=os.fsdecode(raw.rstrip(b'\n'))
                    if root not in cache: cache[root]=repository_status(root,env,deadline)
                    status=cache[root]
                folders[folder]=status
        except (OSError,ValueError,subprocess.SubprocessError): pass
        rows.append({'id':process,'git':status})
    # Send each repository once even when hundreds of processes share it.
    repositories=[];indices={};projected=[]
    for row in rows:
        key=json.dumps(row['git'],sort_keys=True)
        if key not in indices:
            indices[key]=len(repositories);repositories.append(row['git'])
        projected.append({'id':row['id'],'repository':indices[key]})
    if len(json.dumps(repositories))>180000:
        repositories=[{k:v for k,v in status.items() if k!='files'} for status in repositories]
    return {'processes':projected,'repositories':repositories}
