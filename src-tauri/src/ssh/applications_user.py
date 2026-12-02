"""Account-owned application receipts. No arbitrary paths, scripts or file contents in results."""
import contextlib, stat
APP_USER_IDS={'neovim':['nvim'],'bun':['bun','bunx'],'uv':['uv','uvx'],'go':['go','gofmt'],'herdr':['herdr'],'lazyvim-starter':[]}

def app_directory(path,create=False):
    if create and not path.exists(): path.mkdir(mode=0o700)
    meta=path.lstat()
    if not stat.S_ISDIR(meta.st_mode) or path.is_symlink() or meta.st_uid!=os.geteuid() or meta.st_mode&0o022: raise ValueError('Application directory ownership changed')
    return path

def app_store(create=False):
    path=pathlib.Path.home()/'.local/share/vps-pilot-tools'
    if create: app_directory(path,True)
    else: app_directory(path)
    return path

def receipt_path(item,create=False):
    folder=app_directory(app_store(create)/'applications',create)
    return folder/(item+'.json')

def app_receipt(item):
    try:
        path=receipt_path(item);meta=path.lstat()
        if path.is_symlink() or not stat.S_ISREG(meta.st_mode) or meta.st_uid!=os.geteuid() or meta.st_nlink!=1 or meta.st_size>32768 or meta.st_mode&0o077: raise ValueError('Unsafe application receipt')
        value=json.loads(path.read_text())
        if value.get('id')!=item or value.get('uid')!=os.geteuid() or value.get('schema')!=1: raise ValueError('Application receipt does not match this account')
        return value
    except FileNotFoundError: return None

def user_probe(item):
    if item not in APP_USER_IDS: raise ValueError('Unknown user application')
    home=pathlib.Path.home();record=app_receipt(item)
    if item=='lazyvim-starter':
        config=home/'.config/nvim/lua/config/lazy.lua'
        installed=False
        if config.is_file() and not config.is_symlink() and config.stat().st_size<65536:
            installed=b'LazyVim/LazyVim' in config.read_bytes()
        return {'installed':installed,'managed':bool(installed and record),'version':record['version'] if record and installed else '', 'conflict':(os.path.lexists(home/'.config/nvim') or bool(record)) and not installed, 'receipt':record}
    path=next((home/'.local/bin'/name for name in APP_USER_IDS[item] if os.path.lexists(home/'.local/bin'/name)),None)
    if path is None:
        path=next((pathlib.Path(folder)/APP_USER_IDS[item][0] for folder in ['/usr/local/bin','/usr/bin','/bin'] if (pathlib.Path(folder)/APP_USER_IDS[item][0]).is_file()),None)
    installed=bool(path and path.is_file() and os.access(path,os.X_OK))
    return {'installed':installed,'managed':bool(installed and record),'version':record['version'] if installed and record else '', 'conflict':bool((path or record) and not installed), 'receipt':record,'path':str(path) if path else ''}

def file_hash(path):
    if path.stat().st_size>256*1024*1024: raise ValueError('Application executable exceeds verification limit')
    digest=hashlib.sha256()
    with open(path,'rb') as content:
        for block in iter(lambda:content.read(1024*1024),b''): digest.update(block)
    return digest.hexdigest()

def user_identity(item,record):
    home=pathlib.Path.home();store=app_store();identity=[]
    if item=='lazyvim-starter':
        path=home/'.config/nvim';meta=path.lstat()
        if path.is_symlink() or meta.st_uid!=os.geteuid() or not path.is_dir(): raise ValueError('Neovim configuration ownership changed')
        identity.append([str(path),meta.st_dev,meta.st_ino])
    else:
        if set(record.get('links',{}))!=set(APP_USER_IDS[item]): raise ValueError('Application receipt is incomplete')
        for name,target in record['links'].items():
            path=home/'.local/bin'/name;meta=path.lstat()
            if not path.is_symlink() or meta.st_uid!=os.geteuid() or os.readlink(path)!=target: raise ValueError('Application executable changed; preserve it for manual review')
            resolved=path.resolve(strict=True)
            if not resolved.is_relative_to(store) or not resolved.is_file(): raise ValueError('Executable is not in managed application storage')
            first=store/resolved.relative_to(store).parts[0];rootmeta=first.lstat()
            if first.is_symlink() or not first.name.startswith(item+'-') or rootmeta.st_uid!=os.geteuid(): raise ValueError('Application artifact ownership changed')
            identity.append([name,target,meta.st_dev,meta.st_ino,str(first),rootmeta.st_dev,rootmeta.st_ino,file_hash(resolved)])
    return identity

def check_in_use(item):
    targets={(pathlib.Path.home()/'.local/bin'/name).resolve() for name in APP_USER_IDS[item]}
    processes=list(pathlib.Path('/proc').glob('[0-9]*'))
    if len(processes)>8192: raise ValueError('Too many processes to verify application use safely')
    for process in processes:
        try:
            if process.stat().st_uid==os.geteuid() and (process/'exe').resolve(strict=True) in targets:
                raise ValueError('Application is running; close it before uninstalling')
        except (FileNotFoundError,ProcessLookupError,PermissionError): continue

def user_action(r):
    item=r['item'];action=r['action']
    if item not in APP_USER_IDS: raise ValueError('Unknown user application')
    if action=='probe': return user_probe(item)
    if action=='prepare-remove':
        record=app_receipt(item)
        if not record: raise ValueError('External installation has no Application removal record; it will be preserved')
        check_in_use(item)
        if user_identity(item,record)!=record.get('identity'): raise ValueError('Managed application files changed; preserve them for manual review')
        return {'identity':user_identity(item,record),'receiptHash':hashlib.sha256(json.dumps(record,sort_keys=True).encode()).hexdigest(),'backup':item+'-'+os.urandom(8).hex()}
    if action=='install':
        if user_probe(item)['installed']: raise ValueError('Application is already installed')
        if app_receipt(item): raise ValueError('An incomplete installation needs manual review')
        user_install(item,r['plan'],allow_root=True)
        record={'schema':1,'uid':os.geteuid(),'id':item,'version':r['plan']['version'],'links':{name:os.readlink(pathlib.Path.home()/'.local/bin'/name) for name in APP_USER_IDS[item]}}
        record['identity']=user_identity(item,record)
        path=receipt_path(item,True)
        with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'w') as out: json.dump(record,out)
        return user_probe(item)
    if action=='remove':
        plan=r['plan'];record=app_receipt(item)
        if not record or hashlib.sha256(json.dumps(record,sort_keys=True).encode()).hexdigest()!=plan['receiptHash'] or user_identity(item,record)!=plan['identity']: raise ValueError('Application changed since confirmation; check installed again')
        check_in_use(item)
        if not re.fullmatch(re.escape(item)+r'-[a-f0-9]{16}',plan['backup']): raise ValueError('Invalid recovery path')
        backups=app_directory(app_store()/'uninstalled',True)
        destination=backups/plan['backup']
        if os.path.lexists(destination): raise ValueError('Recovery destination already exists')
        destination.mkdir(mode=0o700)
        if item=='lazyvim-starter': (pathlib.Path.home()/'.config/nvim').rename(destination/'nvim-config')
        else:
            roots={entry[4] for entry in plan['identity']}
            for name in APP_USER_IDS[item]: (pathlib.Path.home()/'.local/bin'/name).unlink()
            for index,root in enumerate(sorted(roots)): pathlib.Path(root).rename(destination/str(index))
        receipt_path(item).unlink()
        return {**user_probe(item),'recovery':str(destination)}
    raise ValueError('Unknown application action')
