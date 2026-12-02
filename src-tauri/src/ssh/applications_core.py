"""Fixed-catalog Application workflow. All requests and credentials arrive on private stdin."""
import contextlib, fcntl, selectors, signal, stat
exec(USER_CODE)
exec(APP_USER_CODE)
exec(APP_DNF_CODE)
APP_PACKAGES={'git':'git','curl':'curl','ripgrep':'ripgrep','fd':'fd-find','fzf':'fzf','jq':'jq','btop':'btop','unzip':'unzip','tmux':'tmux','bat':'bat','eza':'eza','rsync':'rsync','direnv':'direnv'}
APP_COMMANDS={**{item:item for item in APP_PACKAGES},'ripgrep':'rg','fd':'fdfind','bat':'batcat'}
APP_IDS=[*APP_USER_IDS,*APP_PACKAGES]
APP_ENV={'PATH':'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin','LANG':'C.UTF-8','LC_ALL':'C','DEBIAN_FRONTEND':'noninteractive','APT_LISTCHANGES_FRONTEND':'none'}

def setup_error(error):
    if isinstance(error,ValueError): return str(error)[:256]
    if isinstance(error,urllib.error.HTTPError): return 'Official download returned HTTP '+str(error.code)
    if isinstance(error,urllib.error.URLError): return 'Official download or TLS verification failed; check server connectivity'
    if isinstance(error,subprocess.TimeoutExpired): return 'Application operation timed out; check installed before retrying'
    if isinstance(error,OSError) and error.errno==28: return 'Server disk space is exhausted'
    return 'Application operation failed; check installed before retrying'

def root_directory(path):
    if not path.exists(): path.mkdir(mode=0o700)
    meta=path.lstat()
    if path.is_symlink() or not path.is_dir() or meta.st_uid!=0 or meta.st_mode&0o022: raise ValueError('Unsafe application lock directory')

@contextlib.contextmanager
def quiet_output():
    sys.stdout.flush();sys.stderr.flush();out=os.dup(1);err=os.dup(2)
    with open(os.devnull,'wb') as sink:
        try: os.dup2(sink.fileno(),1);os.dup2(sink.fileno(),2);yield
        finally: sys.stdout.flush();sys.stderr.flush();os.dup2(out,1);os.dup2(err,2);os.close(out);os.close(err)

def app_command(args,seconds=60,accepted=(0,),limit=2*1024*1024):
    binaries={'apt-get':'/usr/bin/apt-get','dpkg':'/usr/bin/dpkg','dpkg-query':'/usr/bin/dpkg-query','rpm':'/usr/bin/rpm'}
    if not args or args[0] not in binaries: raise ValueError('Unsupported package command')
    args=[binaries[args[0]],*args[1:]]
    p=subprocess.Popen(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=APP_ENV,start_new_session=True)
    data=bytearray();deadline=time.monotonic()+seconds
    try:
        with selectors.DefaultSelector() as select:
            select.register(p.stdout,selectors.EVENT_READ)
            while time.monotonic()<deadline:
                if not select.select(.2): continue
                block=os.read(p.stdout.fileno(),16384)
                if not block:
                    code=p.wait(timeout=max(.1,deadline-time.monotonic()))
                    if code not in accepted: raise ValueError(os.path.basename(args[0])+' failed; check package sources, package locks and available disk space')
                    return bytes(data)
                data.extend(block)
                if len(data)>limit: raise ValueError('Package response exceeds its limit')
        raise ValueError('Package operation timed out; check installed before retrying')
    finally:
        if p.poll() is None:
            with contextlib.suppress(ProcessLookupError): os.killpg(p.pid,signal.SIGTERM)
            try: p.wait(timeout=5)
            except subprocess.TimeoutExpired: os.killpg(p.pid,signal.SIGKILL);p.wait()
        p.stdout.close()

def app_system():
    values={}
    for line in pathlib.Path('/etc/os-release').read_text().splitlines():
        if '=' in line:
            key,value=line.split('=',1);values[key]=value.strip('"')
    family=values.get('ID','');version=values.get('VERSION_ID','')
    if family in ('debian','ubuntu') and (family,version) in {('debian','12'),('debian','13'),('ubuntu','22.04'),('ubuntu','24.04'),('ubuntu','26.04'),('ubuntu','26.10')}: manager='apt'
    elif family in ('almalinux','rocky') and version.split('.')[0] in ('9','10'): manager='dnf'
    else: raise ValueError('Application supports Debian 12/13, Ubuntu 22.04–26.10 and AlmaLinux/Rocky 9/10')
    if os.uname().machine not in ('x86_64','aarch64'): raise ValueError('Application supports Linux x86_64 and arm64')
    return {'name':values.get('PRETTY_NAME',family)[:96],'id':family,'version':version,'manager':manager}

def app_packages(system):
    packages=dict(APP_PACKAGES)
    if system['manager']=='dnf':
        versions=package_versions(system,['curl','curl-minimal'])
        if 'curl' not in versions and 'curl-minimal' in versions: packages['curl']='curl-minimal'
    return packages

def app_user(account,action,item,plan=None):
    code=USER_CODE+'\n'+APP_USER_CODE+"\ntry:\n r=json.loads(sys.stdin.readline(131073));print(json.dumps(user_action(r)))\nexcept Exception as e:\n print(json.dumps({'error':str(e)[:256] if isinstance(e,ValueError) else 'User application operation failed'}));sys.exit(1)"
    args=['/usr/bin/python3','-I','-S','-u','-c',code]
    if os.geteuid()!=account.pw_uid:
        if os.geteuid()!=0: raise ValueError('Application account changed')
        args=['/usr/sbin/runuser','-u',account.pw_name,'--',*args]
    result=subprocess.run(args,input=(json.dumps({'action':action,'item':item,'plan':plan})+'\n').encode(),stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=750 if action=='install' else 30,env={**APP_ENV,'HOME':account.pw_dir,'USER':account.pw_name,'LOGNAME':account.pw_name})
    if len(result.stdout)>65536: raise ValueError('Application result exceeds its limit')
    try: value=json.loads(result.stdout)
    except ValueError: raise ValueError('Application result was interrupted; check installed again') from None
    if result.returncode or 'error' in value: raise ValueError(value.get('error','Application operation failed'))
    return value

def package_versions(system,packages):
    if not packages: return {}
    if system['manager']=='apt':
        raw=app_command(['dpkg-query','-W','-f=${Package}\t${db:Status-Abbrev}\t${Version}\n',*sorted(set(packages))],accepted=(0,1))
        return {p[0]:p[2] for line in raw.decode(errors='replace').splitlines() if len(p:=line.split('\t'))==3 and p[1].startswith('ii')}
    raw=app_command(['rpm','-q','--qf','%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}.%{ARCH}\n',*sorted(set(packages))],accepted=tuple(range(256)))
    lines=raw.decode(errors='replace').splitlines()
    if not lines or any('\t' not in line and not re.fullmatch(r'package [a-z0-9.+-]+ is not installed',line) for line in lines): raise ValueError('Cannot verify installed RPM packages')
    return {p[0]:p[1] for line in raw.decode(errors='replace').splitlines() if len(p:=line.split('\t'))==2}

def app_rows(account,system):
    packages=app_packages(system);versions=package_versions(system,[*packages.values(),'neovim']);rows=[]
    for item in APP_IDS:
        row={'id':item,'status':'missing','version':'','scope':'user' if item in APP_USER_IDS else 'system','source':'Official release' if item in APP_USER_IDS else 'Signed distribution package','canRemove':False,'message':''}
        if item in APP_USER_IDS:
            try:
                probe=app_user(account,'probe',item)
                if probe['installed']:
                    row.update(status='installed',version=probe['version'],source='Application managed' if probe['managed'] else 'External installation',canRemove=probe['managed'])
                    if not probe['managed'] and item=='neovim' and 'neovim' in versions and probe.get('path','') in ('/usr/bin/nvim','/bin/nvim'): row.update(version=versions['neovim'],source='Signed distribution package',scope='system',canRemove=True)
                    if not row['canRemove']: row['message']='External installation is preserved; no safe removal record'
                elif probe['conflict']: row.update(status='unknown',message='Existing files need manual review')
            except Exception: row.update(status='unknown',message='Application ownership could not be verified')
        else:
            command=APP_COMMANDS[item];names={'fd':['fd','fdfind'],'bat':['bat','batcat']}.get(item,[command])
            path=next((pathlib.Path(folder)/name for folder in [account.pw_dir+'/.local/bin','/usr/local/bin','/usr/bin','/bin','/usr/sbin'] for name in names if (pathlib.Path(folder)/name).is_file() and os.access(pathlib.Path(folder)/name,os.X_OK)),None)
            if path and str(path.resolve()).startswith(('/usr/bin/','/usr/sbin/')) and packages[item] in versions: row.update(status='installed',version=versions[packages[item]],canRemove=True)
            elif path: row.update(status='installed',source='External installation',message='External installation is preserved; no safe removal record')
            elif packages[item] in versions: row.update(status='unknown',version=versions[packages[item]],message='Package is registered but its executable is missing')
        rows.append(row)
    lazy=next(r for r in rows if r['id']=='lazyvim-starter')['status']=='installed'
    if lazy:
        for row in rows:
            if row['id'] in ('neovim','git','ripgrep','fd'): row.update(canRemove=False,message='Required by the installed LazyVim configuration')
    return rows

def check_system_usage(item):
    names=APP_USER_IDS.get(item) or {'fd':['fd','fdfind'],'bat':['bat','batcat']}.get(item,[APP_COMMANDS.get(item,item)])
    targets={str((pathlib.Path(folder)/name).resolve()) for folder in ['/usr/bin','/bin','/usr/sbin','/sbin'] for name in names}
    processes=list(pathlib.Path('/proc').glob('[0-9]*'))
    if len(processes)>8192: raise ValueError('Too many processes to verify application use safely')
    for process in processes:
        try:
            target=os.readlink(process/'exe').removesuffix(' (deleted)')
            if target in targets: raise ValueError('Application is running; close it before uninstalling')
        except (FileNotFoundError,ProcessLookupError): continue
        except PermissionError:
            if os.geteuid()==0: raise ValueError('Cannot verify running applications with this account; uninstall was refused') from None


def app_snapshot(account,system):
    digest=hashlib.sha256()
    if system['manager']=='apt':
        paths=[pathlib.Path('/var/lib/dpkg/status'),pathlib.Path('/etc/apt/sources.list'),pathlib.Path('/etc/apt/trusted.gpg'),*sorted(pathlib.Path('/etc/apt/sources.list.d').glob('*')),*sorted(pathlib.Path('/etc/apt/trusted.gpg.d').glob('*')),*sorted(pathlib.Path('/usr/share/keyrings').glob('*.gpg'))]
    else:
        digest.update(app_command(['rpm','-qa','--qf','%{NAME}\t%{EPOCHNUM}:%{VERSION}-%{RELEASE}.%{ARCH}\n']))
        paths=[pathlib.Path('/etc/dnf/dnf.conf'),*sorted(pathlib.Path('/etc/yum.repos.d').glob('*.repo')),*sorted(pathlib.Path('/etc/pki/rpm-gpg').glob('*'))]
    if len(paths)>256: raise ValueError('Too many package source files')
    for path in paths:
        if not path.is_file(): continue
        if path.stat().st_size>64*1024*1024: raise ValueError('Package state exceeds its limit')
        digest.update(str(path).encode());digest.update(path.read_bytes())
    digest.update(json.dumps(app_rows(account,system),sort_keys=True).encode())
    digest.update(str((account.pw_uid,account.pw_gid,account.pw_dir,system)).encode())
    return digest.hexdigest()

def apt_plan(packages,operation):
    for path in [pathlib.Path('/etc/apt/sources.list'),*pathlib.Path('/etc/apt/sources.list.d').glob('*')]:
        if path.is_file() and path.stat().st_size<1024*1024 and re.search(r'(?i)trusted\s*[:=]\s*(yes|true|1)',path.read_text(errors='replace')): raise ValueError('Unsigned trusted=yes package sources require manual review')
    args=['apt-get','-s','-o','Debug::NoLocking=1','-o','APT::Get::AllowUnauthenticated=false','--no-install-recommends']
    if operation=='install': args+=['--no-remove','--no-upgrade']
    raw=app_command([*args,'remove' if operation=='remove' else 'install',*packages],accepted=(0,)).decode(errors='replace')
    if 'E:' in raw or not raw.strip(): raise ValueError('Package candidate unavailable; use Update package lists, then review again')
    transaction=[]
    for line in raw.splitlines():
        if line.startswith('Remv '):
            name=line.split()[1];transaction.append({'name':name,'action':'remove','version':''})
        elif line.startswith('Inst '):
            match=re.match(r'Inst ([a-z0-9][a-z0-9.+:-]*) (?:\[([^]]+)\] )?\(([^ ]+)',line)
            if not match or match[2]: raise ValueError('Installation would upgrade existing packages; operation refused')
            transaction.append({'name':match[1],'action':'install','version':match[3]})
    removals={p['name'] for p in transaction if p['action']=='remove'}
    if (operation=='remove' and (removals!=set(packages) or any(p['action']!='remove' for p in transaction))) or (operation=='install' and removals): raise ValueError('Uninstall would remove dependent packages; operation refused')
    if len(transaction)>128: raise ValueError('Package transaction exceeds its limit')
    return transaction

def package_plan(system,packages,operation):
    if not packages:return []
    return apt_plan(packages,operation) if system['manager']=='apt' else dnf_prepare(packages,operation)

def apply_packages(system,packages,operation,transaction):
    if not packages:return
    if package_plan(system,packages,operation)!=transaction: raise ValueError('Package transaction changed since confirmation; review again')
    if system['manager']=='dnf': return dnf_apply(packages,operation,transaction)
    if operation=='remove': app_command(['dpkg','--remove',*packages],seconds=600)
    else:
        pinned=[p['name']+'='+p['version'] for p in transaction if p['action']=='install']
        if pinned: app_command(['apt-get','-y','--no-install-recommends','--no-remove','--no-upgrade','-o','APT::Get::AllowUnauthenticated=false','-o','Acquire::AllowInsecureRepositories=false','install',*pinned],seconds=900)

def validate(r):
    if r.get('action') not in ('scan','prepare','install') or r.get('items')!=['application'] or r.get('operation') not in ('','install','remove','refresh') or not isinstance(r.get('item'),str) or (r['item'] and r['item'] not in APP_IDS): raise ValueError('Invalid application request')
    if not isinstance(r.get('user'),str) or not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}',r['user']): raise ValueError('Invalid application account')
    account=pwd.getpwnam(r['user'])
    if r['action']!='install' and account.pw_uid!=os.geteuid(): raise ValueError('Connected account changed')
    return account

def run(r):
    account=validate(r);system=app_system();operation=r['operation'];item=r['item']
    if r['action']=='scan':return {'items':app_rows(account,system),'system':system,'account':account.pw_name,'home':account.pw_dir}
    if operation not in ('install','remove','refresh') or (operation!='refresh' and item not in APP_IDS): raise ValueError('Select an application action')
    if r['action']=='prepare':
        rows=app_rows(account,system);row=next((v for v in rows if v['id']==item),None)
        plan={'operation':operation,'item':item,'snapshot':app_snapshot(account,system),'packages':[],'transaction':[],'tools':[],'removal':None}
        if operation!='refresh':
            if row['status']=='unknown': raise ValueError(row['message'])
            if operation=='remove' and not row['canRemove']: raise ValueError(row['message'] or 'Application is not installed')
            if operation=='install' and row['status']=='installed': raise ValueError('Application is already installed')
            if operation=='remove':
                if row['scope']=='system':
                    check_system_usage(item);plan['packages']=[app_packages(system).get(item,'neovim')]
                else:plan['removal']=app_user(account,'prepare-remove',item)
            elif item in APP_PACKAGES:plan['packages']=[app_packages(system)[item]]
            else:
                if not package_versions(system,['ca-certificates']):
                    plan['packages']=['ca-certificates'];plan['bootstrap']=True
                else:
                    tools=['neovim','lazyvim-starter'] if item=='lazyvim-starter' else [item]
                    if item=='lazyvim-starter':
                        required=['git','ripgrep','fd']
                        if system['manager']=='apt':plan['packages']=['build-essential']
                        else:plan['packages']=['gcc','make']
                        plan['packages'] += [app_packages(system)[id] for id in required if next(v for v in rows if v['id']==id)['status']!='installed']
                    for tool in tools:
                        existing=next(v for v in rows if v['id']==tool)
                        if existing['status']=='installed':continue
                        if existing['status']=='unknown':raise ValueError(existing['message'])
                        plan['tools'].append(resolve_user(tool))
            if operation=='install':
                installed=package_versions(system,plan['packages']);plan['packages']=[p for p in plan['packages'] if p not in installed]
            plan['transaction']=package_plan(system,plan['packages'],operation)
        return {'items':[],'plan':plan,'review':{'operation':operation,'item':item,'system':system,'account':account.pw_name,'home':account.pw_dir,'packages':plan['transaction'],'tools':plan['tools'],'recovery':plan['removal']['backup'] if plan['removal'] else None,'bootstrap':plan.get('bootstrap',False)}}
    if os.geteuid()!=0:raise ValueError('Application changes require the approved administrator worker')
    plan=r.get('plan')
    if not isinstance(plan,dict) or plan.get('item')!=item or plan.get('operation')!=operation or plan.get('snapshot')!=app_snapshot(account,system):raise ValueError('Installed applications or package sources changed; check installed and review again')
    print(json.dumps({'progress':{'phase':'running','message':operation+' '+(item or 'package lists')}}),flush=True)
    recovery=None
    if operation=='refresh':
        if system['manager']=='apt':app_command(['apt-get','-o','Acquire::AllowInsecureRepositories=false','update'],seconds=600)
        else:
            with quiet_output(),dnf_base():pass
    else:
        if operation=='remove' and plan['packages']: check_system_usage(item)
        apply_packages(system,plan['packages'],operation,plan['transaction'])
        if operation=='install':
            for tool in plan['tools']:app_user(account,'install',tool['id'],tool)
        elif plan['removal']: recovery=app_user(account,'remove',item,plan['removal']).get('recovery')
    rows=app_rows(account,system)
    if operation!='refresh' and not plan.get('bootstrap'):
        expected='installed' if operation=='install' else 'missing'
        if next(v for v in rows if v['id']==item)['status']!=expected: raise ValueError('Application verification did not match; inspect the server before retrying')
    return {'items':rows,'system':system,'account':account.pw_name,'home':account.pw_dir,'recovery':recovery,'nextItem':item if plan.get('bootstrap') else None,'message':'Prerequisites installed; review the application download next' if plan.get('bootstrap') else 'Package lists updated' if operation=='refresh' else ('Installed ' if operation=='install' else 'Uninstalled ')+item}
