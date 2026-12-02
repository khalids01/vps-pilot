#!/usr/bin/env python3
"""Run only against the two explicitly named disposable local Application fixtures."""
import json,pathlib,subprocess,tempfile,sys
ROOT=pathlib.Path(__file__).parents[2]
NAMES={'debian':'vps-pilot-applications-debian-test','alma':'vps-pilot-applications-alma-test'}

def program():
    source=ROOT/'src-tauri/src/ssh'
    core='USER_CODE='+json.dumps((source/'setup_user_tools.py').read_text())+'\nAPP_USER_CODE='+json.dumps((source/'applications_user.py').read_text())+'\nAPP_DNF_CODE='+json.dumps((source/'applications_dnf.py').read_text())+'\n'+(source/'applications_core.py').read_text()
    return 'CORE='+json.dumps(core)+'\nexec(CORE)\n'+(source/'setup_packages.py').read_text()

def setup(name):
    assert name in NAMES.values()
    with tempfile.NamedTemporaryFile('w',suffix='.py') as file:
        file.write(program());file.flush();subprocess.run(['podman','cp',file.name,name+':/tmp/application-worker.py'],check=True,stdout=subprocess.DEVNULL)
    subprocess.run(['podman','exec',name,'chmod','644','/tmp/application-worker.py'],check=True)

def call(name,action,item='',operation='',plan=None,user='root',password='',expect_error=False):
    assert name in NAMES.values()
    request={'action':action,'items':['application'],'user':user,'item':item,'operation':operation,'plan':plan,'sudoPassword':password}
    result=subprocess.run(['podman','exec','-i','--user',user,name,'/usr/bin/python3','-I','-S','-u','/tmp/application-worker.py'],input=(json.dumps(request)+'\n').encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=1200)
    values=[json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    value=values[-1] if values else {}
    if expect_error:
        assert result.returncode!=0 and 'error' in value,'Expected refusal';return value
    assert result.returncode==0 and 'items' in value,value.get('error','Invalid worker result')
    return value

def prepare(name,item,operation,**kwargs):return call(name,'prepare',item,operation,**kwargs)['plan']
def apply(name,item,operation,plan,**kwargs):return call(name,'install',item,operation,plan,**kwargs)
def row(value,item):return next(r for r in value['items'] if r['id']==item)

def extended_debian(name):
    # Local fixture bootstrap only. Production Application never changes sudoers or passwords.
    subprocess.run(['podman','exec',name,'apt-get','-y','--no-install-recommends','install','sudo'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    subprocess.run(['podman','exec','-i',name,'chpasswd'],input=b'node:fixture-applications-only\n',check=True)
    subprocess.run(['podman','exec',name,'/bin/sh','-c',"printf 'node ALL=(ALL) ALL\\n' > /etc/sudoers.d/vps-pilot-applications; chmod 440 /etc/sudoers.d/vps-pilot-applications"],check=True)
    assert call(name,'scan',user='node')['account']=='node'
    plan=prepare(name,'neovim','install',user='node');result=apply(name,'neovim','install',plan,user='node',password='fixture-applications-only');assert row(result,'neovim')['status']=='installed'
    plan=prepare(name,'neovim','remove',user='node')
    refused=call(name,'install','neovim','remove',plan,user='node',password='wrong-fixture-password',expect_error=True);assert 'Sudo authentication' in refused['error']
    result=apply(name,'neovim','remove',plan,user='node',password='fixture-applications-only');assert row(result,'neovim')['status']=='missing'
    print('debian: real sudo user install/remove and wrong-password refusal passed',flush=True)
    plan=prepare(name,'fzf','install');apply(name,'fzf','install',plan)
    subprocess.run(['podman','exec',name,'/bin/sh','-c',"mkdir -p /tmp/application-dependent/DEBIAN; printf 'Package: vps-pilot-app-dependent\\nVersion: 1.0\\nArchitecture: all\\nMaintainer: Fixture <fixture@example.invalid>\\nDepends: fzf\\nDescription: disposable dependency fixture\\n' > /tmp/application-dependent/DEBIAN/control; dpkg-deb --build /tmp/application-dependent /tmp/application-dependent.deb >/dev/null; dpkg -i /tmp/application-dependent.deb >/dev/null"],check=True)
    assert 'dependent packages' in call(name,'prepare','fzf','remove',expect_error=True)['error']
    subprocess.run(['podman','exec',name,'mv','/root/.config/nvim','/root/.config/nvim-fixture-preserved'],check=True)
    plan=prepare(name,'lazyvim-starter','install');result=apply(name,'lazyvim-starter','install',plan);assert row(result,'lazyvim-starter')['status']=='installed' and not row(result,'neovim')['canRemove']
    assert 'Required by' in call(name,'prepare','neovim','remove',expect_error=True)['error']
    plan=prepare(name,'lazyvim-starter','remove');result=apply(name,'lazyvim-starter','remove',plan);assert row(result,'lazyvim-starter')['status']=='missing' and row(result,'neovim')['status']=='installed'
    print('debian: real reverse-dependency protection, root LazyVim and recoverable config uninstall passed',flush=True)


def main():
    targets=sys.argv[1:] or ['debian','alma']
    for target in targets:
        name=NAMES[target];setup(name)
        inventory=call(name,'scan');assert inventory['account']=='root';assert row(inventory,'neovim')['status']=='missing'
        print(target+': root inventory passed',flush=True)
        plan=prepare(name,'','refresh');apply(name,'','refresh',plan)
        print(target+': confirmed package metadata refresh passed',flush=True)
        package='tmux' if target=='alma' else 'fzf'
        plan=prepare(name,package,'install');result=apply(name,package,'install',plan);assert row(result,package)['status']=='installed'
        stale=call(name,'install',package,'install',plan,expect_error=True);assert 'changed' in stale['error']
        plan=prepare(name,package,'remove');result=apply(name,package,'remove',plan);assert row(result,package)['status']=='missing'
        print(target+': real package install/remove and stale-plan refusal passed',flush=True)
        plan=prepare(name,'neovim','install')
        if plan.get('bootstrap'):
            result=apply(name,'neovim','install',plan);assert result['nextItem']=='neovim'
            # Trust this test environment's public CA chain; production TLS verification is unchanged.
            subprocess.run(['podman','cp','/etc/ssl/certs/ca-certificates.crt',name+':/tmp/fixture-public-ca.crt'],check=True)
            subprocess.run(['podman','exec',name,'cp','/tmp/fixture-public-ca.crt','/etc/ssl/certs/ca-certificates.crt'],check=True)
            plan=prepare(name,'neovim','install')
        result=apply(name,'neovim','install',plan);assert row(result,'neovim')['status']=='installed' and row(result,'neovim')['canRemove']
        subprocess.run(['podman','exec',name,'/bin/sh','-c','mkdir -p /root/.config/nvim; printf fixture-config > /root/.config/nvim/user-config.txt'],check=True)
        plan=prepare(name,'neovim','remove');result=apply(name,'neovim','remove',plan);assert row(result,'neovim')['status']=='missing'
        subprocess.run(['podman','exec',name,'test','-f','/root/.config/nvim/user-config.txt'],check=True)
        print(target+': official Neovim root install/remove, verification and config preservation passed',flush=True)
        if target=='debian':extended_debian(name)

if __name__=='__main__':main()

