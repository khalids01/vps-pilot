"""Account-scoped new-app adapter. All reviewed inputs use private SSH stdin.
Only public key / bounded progress projections leave this process; never key bytes,
repository files, package output or application environment values.
"""
import contextlib
import ctypes
import fcntl
import hashlib
import ipaddress
import json
import os
import pathlib
import re
import selectors
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import urllib.request


class Refused(Exception):
    pass


class CommandFailed(Refused):
    def __init__(self, code):
        self.code = code
        super().__init__('Command failed (exit ' + str(code) + '). Output is withheld because deployment commands can print secrets. Inspect the app on the server before retrying.')


def require(condition, message):
    if not condition:
        raise Refused(message)


def emit(**event):
    print(json.dumps(event), flush=True)


def repo(value):
    match = re.fullmatch(r'(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(?:\.git)?/?', value)
    require(match and all(part not in ('.', '..') for part in match.groups()), 'Enter a GitHub.com repository URL without credentials or query parameters.')
    return '/'.join(match.groups())


def no_links(path, missing=False):
    path = pathlib.Path(path)
    require(path.is_absolute() and '..' not in path.parts, 'Choose an absolute path without parent traversal.')
    for part in [*reversed(path.parents), path]:
        try:
            require(not stat.S_ISLNK(part.lstat().st_mode), 'Symlink paths need manual review.')
        except FileNotFoundError:
            require(missing and part == path, 'Choose an existing parent directory.')
    return path


def private_dir(path):
    no_links(path.parent)
    try:
        path.mkdir(mode=0o700)
    except FileExistsError:
        pass
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Unsafe deployment metadata directory.')
    return path


def private_file(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and not info.st_mode & 0o077, 'Unsafe deployment metadata file.')
    return path


def write_private(path, data):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as out:
        out.write(data)


def command(args, env=None, cwd=None, seconds=45):
    # No raw external output crosses IPC: package scripts, Git hooks and errors can
    # disclose credentials. A private bounded pipe is drained and discarded.
    process = subprocess.Popen(args, env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    result = bytearray()
    poll = selectors.DefaultSelector()
    try:
        poll.register(process.stdout, selectors.EVENT_READ)
        deadline = time.monotonic() + seconds
        while poll.get_map():
            require(time.monotonic() < deadline, 'Command timed out; inspect the deployment before retrying.')
            for key, _ in poll.select(.2):
                data = os.read(key.fileobj.fileno(), 8192)
                if not data:
                    poll.unregister(key.fileobj)
                    continue
                result.extend(data)
                require(len(result) <= 4 * 1024 * 1024, 'Command output exceeded its limit; inspect the deployment.')
        code = process.wait(timeout=3)
        return code, bytes(result)
    finally:
        poll.close()
        process.stdout.close()
        if process.poll() is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


def checked(args, **kwargs):
    code, data = command(args, **kwargs)
    if code != 0:
        raise CommandFailed(code)
    return data


def context():
    home = pathlib.Path.home()
    roots = sorted((home / '.nvm/versions/node').glob('*/bin'), reverse=True)
    roots += [home / '.bun/bin', home / '.local/bin', home / '.npm-global/bin', pathlib.Path('/usr/local/bin'), pathlib.Path('/usr/bin'), pathlib.Path('/bin')]
    env = {**os.environ, 'PATH': ':'.join(map(str, roots)), 'GIT_TERMINAL_PROMPT': '0', 'NO_COLOR': '1'}
    # mkdir only our own immediate namespace; do not touch user SSH configuration.
    namespace = private_dir(home / '.vps-pilot-deploy')
    return home, env, namespace


def key_info(owner_repo, namespace, env, create=False):
    keydir = namespace / hashlib.sha256(owner_repo.lower().encode()).hexdigest()
    if create:
        private_dir(keydir)
    else:
        no_links(keydir)
    key = keydir / 'id_ed25519'
    if create and not key.exists():
        require(not key.is_symlink() and not (keydir / 'id_ed25519.pub').exists(), 'Existing deploy key files need manual review.')
        checked(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'vps-pilot:' + owner_repo, '-f', str(key)], env=env)
        os.chmod(keydir / 'id_ed25519.pub', 0o600)
    private_file(key)
    public = ' '.join(checked(['ssh-keygen', '-y', '-P', '', '-f', str(key)], env=env).decode().split()[:2])
    require(re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/=]+', public), 'Deploy key is invalid.')
    return keydir, key, public + ' vps-pilot:' + owner_repo


def git_env(config, owner_repo, namespace, env):
    if not config['deployKey']:
        return env
    keydir, key, _ = key_info(owner_repo, namespace, env)
    hosts = keydir / 'known_hosts'
    # Trust GitHub's public host keys from its HTTPS-authenticated official meta
    # endpoint, never an unauthenticated ssh-keyscan result or accept-new.
    if not hosts.exists():
        request = urllib.request.Request('https://api.github.com/meta', headers={'User-Agent': 'VPS-Pilot', 'Accept': 'application/vnd.github+json'})
        with urllib.request.urlopen(request, timeout=15) as response:
            require(response.geturl() == 'https://api.github.com/meta', 'GitHub host-key source redirected unexpectedly.')
            data = response.read(65537)
        require(len(data) <= 65536, 'GitHub host-key response exceeds its limit.')
        keys = json.loads(data).get('ssh_keys', [])
        require(isinstance(keys, list) and 0 < len(keys) <= 10 and all(isinstance(k, str) and re.fullmatch(r'(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/=]+', k) for k in keys), 'GitHub host-key response is invalid.')
        write_private(hosts, ''.join('github.com ' + k + '\n' for k in keys))
    private_file(hosts)
    ssh = shlex.join(['ssh', '-F', '/dev/null', '-i', str(key), '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + str(hosts), '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=15'])
    return {**env, 'GIT_SSH_COMMAND': ssh}


def destination(config, home):
    folder = no_links(config['folder'], missing=True)
    protected = ('/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/proc', '/sys', '/dev', '/run', '/boot', '/root', '/var/lib', '/var/log')
    require(not any(str(folder) == p or str(folder).startswith(p + '/') for p in protected) or folder.is_relative_to(home) and home == pathlib.Path('/root'), 'Choose an application directory, not a system path.')
    require(str(folder).startswith(('/home/', '/srv/', '/opt/', '/var/www/', str(home) + '/')) and folder != home and folder.parent != pathlib.Path('/'), 'Choose an application directory under your home, /srv, /opt or /var/www.')
    require(not any(p in ('.ssh', '.gnupg', '.pm2', '.vps-pilot-deploy', '.config', '.local') or p.startswith('.vps-pilot') for p in folder.parts), 'Protected destination directory.')
    require(os.access(folder.parent, os.W_OK), 'The parent directory must be writable by the connected account.')
    return folder


def owned(folder, config, owner_repo):
    marker = no_links(folder / '.git' / 'vps-pilot-deployment.json')
    private_file(marker)
    data = json.loads(marker.read_text())
    require(data.get('id') == config['id'] and data.get('repo', '').lower() == owner_repo.lower() and data.get('folder') == str(folder), 'Destination belongs to another app. Choose a new folder.')
    return marker, data


def clone(config, folder, owner_repo, env):
    if folder.exists():
        owned(folder, config, owner_repo)
        origin = checked(['git', 'config', '--local', '--get', 'remote.origin.url'], env=env, cwd=folder).decode().strip()
        require(repo(origin).lower() == owner_repo.lower(), 'Repository origin changed. Review the deployment.')
        return
    stage = pathlib.Path(tempfile.mkdtemp(prefix='.vps-pilot-clone-', dir=folder.parent))
    try:
        target = stage / 'repository'
        args = ['git', '-c', 'core.hooksPath=/dev/null', 'clone', '--no-recurse-submodules']
        if config['branch']:
            args += ['--branch', config['branch']]
        url = 'git@github.com:' + owner_repo + '.git' if config['deployKey'] else config['repository']
        checked([*args, '--', url, str(target)], env=env, seconds=300)
        no_links(target / '.git')
        write_private(target / '.git' / 'vps-pilot-deployment.json', json.dumps({'id': config['id'], 'repo': owner_repo, 'folder': str(folder)}))
        if config['deployKey']:
            checked(['git', 'config', '--local', 'core.sshCommand', env['GIT_SSH_COMMAND']], env=env, cwd=target)
        # Linux renameat2(RENAME_NOREPLACE): never overwrite an externally-created
        # destination between clone and publication.
        libc = ctypes.CDLL(None, use_errno=True)
        require(hasattr(libc, 'renameat2'), 'Atomic no-overwrite publication is unavailable on this server.')
        result = libc.renameat2(-100, os.fsencode(target), -100, os.fsencode(folder), 1)
        require(result == 0, 'Destination changed during cloning; existing files were preserved.')
    finally:
        shutil.rmtree(stage)


def project_folder(folder, relative):
    path = no_links(folder / relative)
    require(path.is_relative_to(folder) and path.is_dir(), 'Choose an existing working directory inside the repository.')
    return path


def examples(folder):
    # Explicit preparation only. Bound traversal; never read example contents here.
    result, visited = [], 0
    for parent, directories, files in os.walk(folder, followlinks=False):
        visited += 1
        if visited > 200 or len(result) >= 50:
            break
        directories[:] = [d for d in directories if d not in ('.git', 'node_modules', '.next', 'dist', 'build', 'vendor') and not (pathlib.Path(parent) / d).is_symlink() and len((pathlib.Path(parent) / d).relative_to(folder).parts) <= 4]
        for name in files:
            if name in ('.env.example', '.env.sample', '.env.template', 'env.example') and not (pathlib.Path(parent) / name).is_symlink():
                result.append(str((pathlib.Path(parent) / name).relative_to(folder)))
    return sorted(result)


def listeners():
    ports = set()
    for file in ('tcp', 'tcp6', 'udp', 'udp6'):
        with open('/proc/net/' + file) as source:
            for line in source.read(4 * 1024 * 1024).splitlines()[1:]:
                fields = line.split()
                if len(fields) > 3 and (file.startswith('udp') or fields[3] == '0A'):
                    ports.add(int(fields[1].split(':')[-1], 16))
    return ports


def reserved_ports(env, include_host=True):
    ports = listeners() if include_host else set()
    for engine in ('docker', 'podman'):
        if not shutil.which(engine, path=env['PATH']):
            continue
        if engine == 'docker' and not pathlib.Path('/var/run/docker.sock').exists():
            continue
        args = ['docker', '--host', 'unix:///var/run/docker.sock'] if engine == 'docker' else ['podman', '--remote=false']
        code, data = command([*args, 'ps', '-aq', '--no-trunc'], env=env)
        require(code == 0, 'Cannot check ' + engine + ' port reservations for this account. Resolve engine access before deploying.')
        ids = data.decode().split()
        require(len(ids) <= 256, 'Container port inventory exceeds its limit.')
        if ids:
            raw = checked([*args, 'inspect', *ids], env=env)
            for item in json.loads(raw):
                bindings = (item.get('HostConfig') or {}).get('PortBindings') or {}
                for values in bindings.values():
                    for binding in values or []:
                        port = binding.get('HostPort', '')
                        if str(port).isdigit():
                            ports.add(int(port))
    return ports


def owns_port(process, port):
    """Match every listening socket on the selected port to this PM2 process tree.
    Supports npm/Bun launchers which spawn a child Node process. Failure is closed.
    """
    if not process or not isinstance(process.get('pid'), int) or process['pid'] <= 1:
        return False
    pids, pending, sockets = set(), [process['pid']], set()
    try:
        while pending:
            pid = pending.pop()
            if pid in pids:
                continue
            pids.add(pid)
            require(len(pids) <= 128, 'App process tree exceeds its verification limit.')
            children = pathlib.Path('/proc/%s/task/%s/children' % (pid, pid)).read_text().split()
            pending += [int(v) for v in children]
            for entry in pathlib.Path('/proc/%s/fd' % pid).iterdir():
                with contextlib.suppress(OSError):
                    target = os.readlink(entry)
                    if target.startswith('socket:['):
                        sockets.add(target[8:-1])
        found = []
        for name in ('tcp', 'tcp6'):
            for line in pathlib.Path('/proc/net/' + name).read_text().splitlines()[1:]:
                parts = line.split()
                if len(parts) > 9 and parts[3] == '0A' and int(parts[1].split(':')[-1], 16) == port:
                    found.append(parts[9])
        return bool(found) and all(inode in sockets for inode in found)
    except (OSError, ValueError):
        return False


def check_port(config, existing, env):
    container_ports = reserved_ports(env, include_host=False)
    require(config['port'] not in container_ports, 'The app port is reserved by a container. Choose another port.')
    require(config['port'] not in listeners() or owns_port(existing, config['port']), 'The app port is occupied by another process. Choose another port.')


def pm2_processes(pm2, env):
    home = pathlib.Path(env.get('PM2_HOME', str(pathlib.Path.home() / '.pm2')))
    if not (home / 'rpc.sock').exists():
        return []
    data = checked([pm2, 'jlist'], env=env)
    return json.loads(data)


def check_process(config, folder, pm2, env):
    marker, record = owned(folder, config, repo(config['repository']))
    current = [p for p in pm2_processes(pm2, env) if p.get('name') == config['name']]
    if not current:
        return None
    require(len(current) == 1 and record.get('process') == current[0].get('pm_id') and current[0].get('pm2_env', {}).get('pm_cwd') == str(project_folder(folder, config['workdir'])), 'PM2 name is already used or the managed process changed.')
    actual = current[0].get('pm2_env', {})
    require(record.get('launch') == config['launch'] and record.get('executable') == actual.get('pm_exec_path') and record.get('arguments') == actual.get('args'), 'PM2 launch settings changed. Review the existing process before deploying; its launch command was not replaced.')
    return current[0]


def step(index, label, action):
    emit(step=index, status='running', label=label)
    try:
        value = action()
    except Exception as error:
        emit(step=index, status='failed', code=getattr(error, 'code', None), message='Step stopped. Later steps were skipped.')
        raise
    emit(step=index, status='succeeded', code=0, message='Command output withheld to protect environment secrets.' if isinstance(value, bytes) else '')
    return value


def deploy(config, folder, owner_repo, env):
    pm2 = shutil.which('pm2', path=env['PATH'])
    require(pm2, 'PM2 is not installed for this account. Install the JS stack in Quick Setup first.')
    require(shutil.which('ps', path=env['PATH']), 'PM2 process-tree handling requires ps (procps). Install it before deploying.')
    # Exempt only a verified owned process tree; never another app or a container.
    # Recheck immediately before launch; external administrators can still race.
    def preflight():
        current = check_process(config, folder, pm2, env) if folder.exists() else None
        require(current is not None or not any(p.get('name') == config['name'] for p in pm2_processes(pm2, env)), 'PM2 name is already used. Choose another process name.')
        check_port(config, current, env)
    step(0, 'Check port and process name', preflight)
    clone_index = 1
    step(clone_index, 'Clone repository', lambda: clone(config, folder, owner_repo, env))
    workdir = project_folder(folder, config['workdir'])
    existing = check_process(config, folder, pm2, env)
    def verify_environment():
        if config['envFile']:
            target = no_links(folder / config['envFile'], missing=True)
            require(target.is_relative_to(folder) and target.is_file(), 'Environment file is missing. Prepare the repository and use Set up environment before deploying.')
            info = target.stat()
            require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Environment file must be owned by this account with owner-only permissions.')
    step(2, "Verify environment file", verify_environment)
    runenv = {**env, 'PORT': str(config['port'])}
    for index, user_command in enumerate(config['commands'], 3):
        step(index, user_command, lambda c=user_command: checked(['/bin/bash', '-c', c], env=runenv, cwd=workdir, seconds=900))
    index = len(config['commands']) + 3
    check_port(config, existing, env)
    current = check_process(config, folder, pm2, env)
    require((current or {}).get('pm_id') == (existing or {}).get('pm_id') and (current or {}).get('pid') == (existing or {}).get('pid'), 'PM2 process changed while commands ran; launch was skipped.')
    def start():
        if existing:
            checked([pm2, 'restart', str(existing['pm_id']), '--update-env'], env=runenv, cwd=workdir)
        else:
            args = shlex.split(config['launch'])
            require(args and not args[0].startswith('-'), 'Enter a launch executable and its arguments.')
            executable = shutil.which(args[0], path=runenv['PATH'])
            if not executable:
                executable = str(no_links(workdir / args[0]))
                require(pathlib.Path(executable).is_relative_to(folder), 'Launch executable must belong to the project or installed runtime.')
            checked([pm2, 'start', executable, '--name', config['name'], '--cwd', str(workdir), '--', *args[1:]], env=runenv, cwd=workdir)
        values = [p for p in pm2_processes(pm2, env) if p.get('name') == config['name']]
        require(len(values) == 1 and values[0].get('pm2_env', {}).get('pm_cwd') == str(workdir), 'PM2 launch identity could not be verified. Inspect the server.')
        item = values[0]
        marker, record = owned(folder, config, owner_repo)
        record['process'] = item['pm_id']
        record['launch'] = config['launch']
        record['executable'] = item.get('pm2_env', {}).get('pm_exec_path')
        record['arguments'] = item.get('pm2_env', {}).get('args')
        # Update only our own private .git marker, never application files.
        temporary = marker.parent / ('vps-pilot-' + os.urandom(8).hex() + '.tmp')
        write_private(temporary, json.dumps(record))
        os.replace(temporary, marker)
        previous = None
        for _ in range(15):
            time.sleep(1)
            current = next((p for p in pm2_processes(pm2, env) if p.get('pm_id') == item['pm_id']), None)
            signature = (current or {}).get('pm2_env', {})
            identity = (current or {}).get('pid'), signature.get('restart_time')
            if signature.get('status') == 'online' and owns_port(current, config['port']) and identity == previous:
                return
            previous = identity if signature.get('status') == 'online' and owns_port(current, config['port']) else None
        raise Refused('PM2 did not stay online with the expected listening port. Inspect the app; no automatic restart or rollback was attempted.')
    step(index, 'Start with PM2 and verify port', start)


def main(request):
    operation, config = request['operation'], request.get('app')
    home, env, namespace = context()
    lockfd = os.open(namespace / 'operation.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    private_file(namespace / 'operation.lock')
    with os.fdopen(lockfd, 'r+') as lock, contextlib.ExitStack() as resources:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        pm2_home = pathlib.Path(env.get('PM2_HOME', str(home / '.pm2')))
        pm2_lock = None
        if pm2_home.is_dir():
            no_links(pm2_home)
            pm2_lock = os.open(pm2_home / 'vps-pilot-deploy.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            resources.callback(os.close, pm2_lock)
            private_file(pm2_home / 'vps-pilot-deploy.lock')
            fcntl.flock(pm2_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        owner_repo = repo(config['repository'])
        if operation == 'key':
            _, _, public = key_info(owner_repo, namespace, env, create=True)
            emit(status='result', publicKey=public)
            return
        env = git_env(config, owner_repo, namespace, env)
        if operation == 'test':
            url = 'git@github.com:' + owner_repo + '.git' if config['deployKey'] else config['repository']
            code, _ = command(['git', 'ls-remote', '--exit-code', '--', url, 'HEAD'], env=env)
            require(code == 0, 'Cannot read this repository. Add the public key to this exact repository, check the URL and test again.')
            emit(status='result', message='Repository access verified.')
            return
        folder = destination(config, home)
        if operation == 'prepare':
            step(0, 'Clone repository', lambda: clone(config, folder, owner_repo, env))
            workdir = project_folder(folder, config['workdir'])
            manager, install = 'npm', 'npm install'
            for lockfile, candidate, cmd in [('bun.lock','bun','bun install --frozen-lockfile'), ('bun.lockb','bun','bun install --frozen-lockfile'), ('pnpm-lock.yaml','pnpm','pnpm install --frozen-lockfile'), ('yarn.lock','yarn','yarn install --immutable'), ('package-lock.json','npm','npm ci')]:
                if (workdir / lockfile).is_file():
                    manager, install = candidate, cmd
                    break
            scripts = {}
            package = workdir / 'package.json'
            if package.is_file() and not package.is_symlink() and package.stat().st_size <= 262144:
                with contextlib.suppress(ValueError, OSError):
                    scripts = json.loads(package.read_text()).get('scripts', {})
            emit(status='result', examples=examples(folder), packageManager=manager, suggestedCommands=[install] + ([manager + ' run build'] if isinstance(scripts, dict) and 'build' in scripts else []), suggestedLaunch=manager + ' run start' if isinstance(scripts, dict) and 'start' in scripts else None)
        elif operation == 'deploy':
            deploy(config, folder, owner_repo, env)
            emit(status='result', message='PM2 process online and port listening. HTTP, DNS and TLS require separate checks.')
        else:
            raise Refused('Unsupported deployment operation.')


if __name__ == '__main__':
    def interrupted(*unused):
        raise Refused('Deployment interrupted. Inspect the app before retrying.')
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, interrupted)
    try:
        value = json.loads(sys.stdin.readline(131073))
        main(value)
    except Exception as error:
        emit(status='failed', message=str(error) if isinstance(error, Refused) else 'Deployment unavailable. Check paths, permissions and installed tools on the server; inspect partial work before retrying.')
        sys.exit(1)
