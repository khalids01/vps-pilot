"""DNF4 structured transactions: no plugins, dependency removals, upgrades or unsigned RPMs."""
import sysconfig, logging

def dnf_module():
    for folder in {sysconfig.get_path('purelib'),sysconfig.get_path('platlib'),'/usr/lib/python'+str(sys.version_info.major)+'.'+str(sys.version_info.minor)+'/site-packages','/usr/lib64/python'+str(sys.version_info.major)+'.'+str(sys.version_info.minor)+'/site-packages'}:
        if not folder: continue
        path=pathlib.Path(folder)
        if path.is_dir() and path.stat().st_uid==0 and not path.stat().st_mode&0o022 and folder not in sys.path: sys.path.append(folder)
    try: import dnf
    except ImportError: raise ValueError('The distribution DNF4 Python API is required for safe package management') from None
    return dnf

@contextlib.contextmanager
def dnf_base(available=True):
    dnf=dnf_module();logging.disable(logging.CRITICAL)
    with tempfile.TemporaryDirectory(prefix='vps-pilot-app-dnf-') as folder, dnf.Base() as base:
        base.conf.read();base.conf.plugins=False;base.conf.install_weak_deps=False;base.conf.clean_requirements_on_remove=False
        base.conf.gpgcheck=True;base.conf.assumeyes=False;base.conf.logdir=folder
        if os.geteuid()!=0:
            cache=pathlib.Path.home()/'.cache/vps-pilot-applications'
            cache.mkdir(parents=True,exist_ok=True,mode=0o700)
            app_directory(cache);base.conf.cachedir=str(cache/'dnf');base.conf.persistdir=folder+'/state'
        base.read_all_repos()
        for repo in base.repos.iter_enabled(): repo.gpgcheck=True
        base.fill_sack(load_system_repo=True,load_available_repos=available)
        yield base

def dnf_goal(base,packages,operation):
    installed={pkg.name for pkg in base.sack.query().installed()}
    for name in packages:
        if operation=='remove': base.remove(name)
        else:
            try: base.install(name,strict=True)
            except Exception: raise ValueError('Package '+name+' is unavailable from enabled signed repositories; no repositories were enabled') from None
    try: base.resolve(allow_erasing=False)
    except Exception: raise ValueError('Package dependencies cannot be resolved without replacing installed packages') from None
    adds=sorted(base.transaction.install_set,key=str);removes=sorted(base.transaction.remove_set,key=str)
    if operation=='remove':
        if adds or {p.name for p in removes}!=set(packages): raise ValueError('Uninstall would remove dependent packages; operation refused')
    elif removes or any(p.name in installed for p in adds): raise ValueError('Installation would replace or upgrade existing packages; operation refused')
    if len(adds)+len(removes)>128: raise ValueError('Package transaction exceeds its safety limit')
    result=[]
    for p in [*adds,*removes]:
        value={'name':p.name,'version':p.evr,'arch':p.arch,'action':'remove' if p in removes else 'install','repository':p.reponame}
        if p in adds:
            checksum=p.chksum
            if not checksum: raise ValueError('Package repository did not provide an artifact checksum')
            value['checksum']=str(checksum[0])+':'+bytes(checksum[1]).hex()
        result.append(value)
    return result

def dnf_prepare(packages,operation):
    with quiet_output(),dnf_base(available=operation!='remove') as base: return dnf_goal(base,packages,operation)

def dnf_apply(packages,operation,expected):
    with quiet_output(),dnf_base(available=operation!='remove') as base:
        if dnf_goal(base,packages,operation)!=expected: raise ValueError('Package transaction changed since confirmation; check installed and review again')
        if operation!='remove':
            additions=list(base.transaction.install_set);base.download_packages(additions)
            for package in additions:
                code,_=base.package_signature_check(package)
                if code==1:
                    # Import only locally installed distribution-vendor key files, never remote keys.
                    repo=base.repos[package.reponame]
                    for url in repo.gpgkey:
                        parsed=urllib.parse.urlsplit(url);path=pathlib.Path(urllib.parse.unquote(parsed.path))
                        if parsed.scheme!='file' or path.parent!=pathlib.Path('/etc/pki/rpm-gpg') or not path.name.startswith(('RPM-GPG-KEY-AlmaLinux','RPM-GPG-KEY-Rocky','RPM-GPG-KEY-rocky')): raise ValueError('Repository signing key requires manual review')
                        meta=path.lstat()
                        if path.is_symlink() or meta.st_uid!=0 or meta.st_mode&0o022 or not path.is_file(): raise ValueError('Unsafe repository signing key')
                    base.package_import_key(package,askcb=lambda *args:True)
                    code,_=base.package_signature_check(package)
                if code!=0: raise ValueError('RPM signature verification failed; no transaction was applied')
        base.do_transaction()
