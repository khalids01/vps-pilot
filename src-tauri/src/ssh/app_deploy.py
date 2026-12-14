"""Account-scoped new-app adapter. All reviewed inputs use private SSH stdin.
Only public key / bounded progress projections leave this process; never key bytes,
repository files, package output or application environment values.
"""
import base64
import contextlib
import ctypes
import fcntl
import hashlib
import http.client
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
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import urllib.parse


class Refused(Exception):
    pass


class CommandTimedOut(Refused):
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


STAGING_REMOTE = re.compile(
    r'(?:https://[A-Za-z0-9][A-Za-z0-9.-]*(?::[0-9]{1,5})?/|'
    r'ssh://(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*(?::[0-9]{1,5})?/|'
    r'(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*:)'
    r'(?P<path>[A-Za-z0-9_./~-]+)'
)

def staging_remote(origin):
    # Keep HTTPS userinfo on the VPS. Only a clean clone URL crosses IPC.
    url = urllib.parse.urlsplit(origin) if origin.startswith('https://') else None
    clean = urllib.parse.urlunsplit(url._replace(netloc=url.netloc.rsplit('@', 1)[-1])) if url else origin
    match = STAGING_REMOTE.fullmatch(clean)
    require(len(clean) <= 512 and match and match['path'].strip('/') and
            ('://' not in clean or clean.startswith(('https://', 'ssh://'))) and
            not any(part in ('.', '..') for part in match['path'].split('/')),
            'Staging needs an HTTPS or SSH Git remote with a repository path and no query or fragment.')
    return clean


def repository_id(config, origin):
    if not config.get('stagingSource') or config['deployKey']:
        return repo(origin)
    with contextlib.suppress(Refused):
        return repo(origin)
    require(staging_remote(origin) == origin, "Staging workflows require a credential-free repository URL.")
    return origin


def staging_git_env(config, env):
    if not config.get('stagingSource') or config['deployKey']:
        return env
    _, source = json.loads(config['stagingSource'])
    source = no_links(pathlib.Path(source))
    _, raw = command(['git', 'config', '--local', '--get', 'remote.origin.url'], env=env, cwd=source)
    origin = raw.decode().strip()
    clean = staging_remote(origin)
    require(clean == config['repository'], 'The source repository changed. Reopen staging settings.')
    # Let Git resolve SSH aliases, credential helpers and URL rewrites normally.
    # Source-only HTTPS credentials are an in-memory Git header, never argv or clone config.
    updated = dict(env)
    if not clean.startswith('https://') and 'GIT_SSH_COMMAND' not in updated:
        code, ssh = command(['git', 'config', '--local', '--get', 'core.sshCommand'], env=env, cwd=source)
        if code == 0 and ssh.strip():
            updated['GIT_SSH_COMMAND'] = ssh.decode().strip()
    if clean != origin:
        url = urllib.parse.urlsplit(origin)
        user = urllib.parse.unquote(url.username or '')
        password = urllib.parse.unquote(url.password or '')
        credential = base64.b64encode(f'{user}:{password}'.encode()).decode()
        updated = {key: value for key, value in updated.items() if not key.startswith('GIT_TRACE')}
        count = int(updated.get('GIT_CONFIG_COUNT', '0'))
        updated.update({'GIT_CONFIG_COUNT': str(count + 2),
                        f'GIT_CONFIG_KEY_{count}': 'http.' + clean + '.extraHeader',
                        f'GIT_CONFIG_VALUE_{count}': 'Authorization: Basic ' + credential,
                        f'GIT_CONFIG_KEY_{count + 1}': 'http.' + clean + '.followRedirects',
                        f'GIT_CONFIG_VALUE_{count + 1}': 'false'})
    return updated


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
    finished = False
    try:
        poll.register(process.stdout, selectors.EVENT_READ)
        deadline = time.monotonic() + seconds
        while poll.get_map():
            if time.monotonic() >= deadline:
                raise CommandTimedOut('Command timed out; inspect the deployment before retrying.')
            for key, _ in poll.select(.2):
                data = os.read(key.fileobj.fileno(), 8192)
                if not data:
                    poll.unregister(key.fileobj)
                    continue
                result.extend(data)
                require(len(result) <= 4 * 1024 * 1024, 'Command output exceeded its limit; inspect the deployment.')
        code = process.wait(timeout=3)
        finished = True
        return code, bytes(result)
    finally:
        poll.close()
        process.stdout.close()
        if not finished:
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


def context(create_namespace=True):
    home = pathlib.Path.home()
    roots = sorted((home / '.nvm/versions/node').glob('*/bin'), reverse=True)
    roots += [home / '.bun/bin', home / '.local/bin', home / '.npm-global/bin', pathlib.Path('/usr/local/bin'), pathlib.Path('/usr/bin'), pathlib.Path('/bin')]
    env = {**os.environ, 'PATH': ':'.join(map(str, roots)), 'GIT_TERMINAL_PROMPT': '0', 'GIT_ASKPASS': '/bin/false', 'SSH_ASKPASS': '/bin/false', 'SSH_ASKPASS_REQUIRE': 'never', 'GCM_INTERACTIVE': 'never', 'NO_COLOR': '1'}
    # mkdir only our own immediate namespace; do not touch user SSH configuration.
    namespace = private_dir(home / '.vps-pilot-deploy') if create_namespace else None
    return home, env, namespace


def key_info(owner_repo, namespace, env, create=False):
    require(shutil.which('ssh-keygen', path=env.get('PATH')), 'OpenSSH client tools (ssh and ssh-keygen) must be installed on this VPS to use deploy keys.')
    keydir = namespace / hashlib.sha256(owner_repo.lower().encode()).hexdigest()
    if create:
        private_dir(keydir)
    else:
        require(os.path.lexists(keydir), 'Create/show the deploy key first, then add its public key to this repository in GitHub Settings → Deploy keys.')
        no_links(keydir)
        info = keydir.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Unsafe deployment metadata directory.')
    key = keydir / 'id_ed25519'
    if not create:
        require(os.path.lexists(key), 'Create/show the deploy key first, then add its public key to this repository in GitHub Settings → Deploy keys.')
    if create and not key.exists():
        require(not key.is_symlink() and not (keydir / 'id_ed25519.pub').exists(), 'Existing deploy key files need manual review.')
        require(shutil.which('ssh-keygen', path=env.get('PATH')), 'OpenSSH client tools (ssh and ssh-keygen) must be installed on this VPS before creating deploy keys.')
        checked(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'vps-pilot:' + owner_repo, '-f', str(key)], env=env)
        os.chmod(keydir / 'id_ed25519.pub', 0o600)
    private_file(key)
    public = ' '.join(checked(['ssh-keygen', '-y', '-P', '', '-f', str(key)], env=env).decode().split()[:2])
    require(re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/=]+', public), 'Deploy key is invalid.')
    return keydir, key, public + ' vps-pilot:' + owner_repo


GITHUB_META_URL = 'https://api.github.com/meta'
GITHUB_META_LIMIT = 2 * 1024 * 1024
HOST_CACHE_LIMIT = 128 * 1024


class NoGithubRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, url):
        raise Refused('GitHub host-key source redirected unexpectedly. No host keys were changed.')


def validate_host_keys(keys):
    require(isinstance(keys, list) and 0 < len(keys) <= 10, 'GitHub host-key response is invalid. No host keys were changed.')
    for key in keys:
        require(isinstance(key, str) and len(key) <= 8192 and re.fullmatch(r'(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/=]+', key), 'GitHub host-key response is invalid. No host keys were changed.')
        try:
            decoded = base64.b64decode(key.split(' ')[1], validate=True)
            kind = key.split(' ')[0].encode('ascii')
            require(len(decoded) >= 4 + len(kind) and int.from_bytes(decoded[:4], 'big') == len(kind) and decoded[4:4+len(kind)] == kind, 'GitHub host-key response is invalid. No host keys were changed.')
        except (ValueError, TypeError):
            raise Refused('GitHub host-key response is invalid. No host keys were changed.') from None
    return keys


def fetch_github_host_keys():
    # /meta also contains large IP-range lists. The former 64 KiB bound rejected
    # valid responses before repository authentication was even attempted.
    request = urllib.request.Request(GITHUB_META_URL, headers={'User-Agent': 'VPS-Pilot', 'Accept': 'application/vnd.github+json'})
    try:
        opener = urllib.request.build_opener(NoGithubRedirect())
        with opener.open(request, timeout=15) as response:
            require(response.geturl() == GITHUB_META_URL and response.getcode() == 200, 'GitHub host-key source returned an unexpected response. No host keys were changed.')
            data = response.read(GITHUB_META_LIMIT + 1)
        require(len(data) <= GITHUB_META_LIMIT, 'GitHub host-key response exceeds the 2 MiB safety limit. No host keys were changed.')
    except urllib.error.HTTPError as error:
        error.close()
        if error.code in (403, 429):
            raise Refused('GitHub public host-key lookup was rate-limited or blocked (HTTP ' + str(error.code) + '). No GitHub login is needed. Retry later or check this VPS’s HTTPS access to api.github.com.') from None
        raise Refused('GitHub public host-key lookup failed (HTTP ' + str(error.code) + '). Retry later; no host keys were changed.') from None
    except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as error:
        reason = getattr(error, 'reason', error)
        if isinstance(reason, ssl.SSLCertVerificationError):
            raise Refused('Cannot verify GitHub’s HTTPS certificate. Check the VPS clock and CA certificates; TLS verification remains enabled.') from None
        raise Refused('Cannot fetch GitHub’s public host keys. Check this VPS’s DNS and outbound HTTPS access to api.github.com, then retry. No GitHub login is needed.') from None
    try:
        metadata = json.loads(data)
    except (ValueError, UnicodeError, RecursionError):
        raise Refused('GitHub returned invalid host-key metadata. No host keys were changed.') from None
    require(isinstance(metadata, dict), 'GitHub returned invalid host-key metadata. No host keys were changed.')
    return validate_host_keys(metadata.get('ssh_keys'))


def read_host_cache(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError:
        raise Refused('Cannot safely read the GitHub host-key cache. Existing files were preserved.') from None
    with os.fdopen(fd, 'rb') as file:
        info = os.fstat(file.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and info.st_nlink == 1 and not info.st_mode & 0o077 and info.st_size <= HOST_CACHE_LIMIT, 'Unsafe GitHub host-key cache. Existing files were preserved.')
        value = file.read(HOST_CACHE_LIMIT + 1)
    require(len(value) <= HOST_CACHE_LIMIT, 'Unsafe GitHub host-key cache. Existing files were preserved.')
    return value


def known_hosts_file(keydir):
    path = keydir / 'known_hosts'
    original = read_host_cache(path) if os.path.lexists(path) else None
    if original is not None:
        try:
            lines = original.decode('ascii').splitlines()
            require(all(line.startswith('github.com ') for line in lines), 'Invalid cached host keys')
            validate_host_keys([line[len('github.com '):] for line in lines])
            return path
        except (Refused, UnicodeError):
            # An interrupted older write may have left an empty/invalid cache.
            # Refresh only app-owned regular metadata through verified HTTPS.
            pass
    keys = fetch_github_host_keys()
    temporary = keydir / ('known-hosts-' + os.urandom(12).hex() + '.tmp')
    try:
        write_private(temporary, ''.join('github.com ' + key + '\n' for key in keys))
        if original is None:
            try:
                os.link(temporary, path, follow_symlinks=False)
            except FileExistsError:
                raise Refused('GitHub host-key cache changed during lookup. Test repository access again.') from None
        else:
            require(read_host_cache(path) == original, 'GitHub host-key cache changed during lookup. Existing files were preserved; test again.')
            os.replace(temporary, path)
    finally:
        with contextlib.suppress(FileNotFoundError):
            temporary.unlink()
    private_file(path)
    return path


def git_env(config, owner_repo, namespace, env):
    if not config['deployKey']:
        return env
    require(shutil.which('ssh', path=env.get('PATH')), 'OpenSSH client tools (ssh and ssh-keygen) must be installed on this VPS to use deploy keys.')
    keydir, key, _ = key_info(owner_repo, namespace, env)
    hosts = known_hosts_file(keydir)
    ssh = shlex.join(['ssh', '-F', '/dev/null', '-i', str(key), '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + str(hosts), '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=15'])
    return {**env, 'GIT_SSH_COMMAND': ssh}


def test_repository_access(config, owner_repo, env):
    require(shutil.which('git', path=env.get('PATH')), 'Git is not installed for this VPS account. Install Git before testing repository access.')
    ssh = config['deployKey'] or not config['repository'].startswith('https://')
    if ssh:
        require(shutil.which('ssh', path=env.get('PATH')), 'OpenSSH client tools must be installed on this VPS to test SSH repository access.')
    url = 'git@github.com:' + owner_repo + '.git' if config['deployKey'] else config['repository']
    try:
        # No --exit-code HEAD: an accessible empty repository is still accessible.
        code, output = command(['git', 'ls-remote', '--heads', '--', url], env=env, seconds=35)
    except CommandTimedOut:
        raise Refused('GitHub repository access timed out. Check this VPS’s DNS and outbound ' + ('SSH port 22' if ssh else 'HTTPS port 443') + ' access, then test again.') from None
    if code == 0:
        return
    # Only recognize known diagnostics; never return raw Git/SSH/helper output,
    # which may contain usernames, credential-helper details or secret values.
    message = output.decode(errors='replace').lower()
    if any(value in message for value in ('host key verification failed', 'remote host identification has changed', 'no ed25519 host key is known', 'no rsa host key is known')):
        raise Refused('GitHub SSH host verification failed. Existing trust was not bypassed. Check the VPS host-key configuration before retrying.')
    if 'permission denied' in message and 'publickey' in message:
        raise Refused('GitHub rejected this deploy key. Add the displayed public key to this exact repository’s Settings → Deploy keys, then test again. No account login is required.' if config['deployKey'] else 'Existing SSH credentials were rejected by GitHub. Use a dedicated deploy key or fix this account’s noninteractive repository access.')
    if 'repository not found' in message or 'authentication failed' in message or 'could not read username' in message or 'could not read password' in message or 'terminal prompts disabled' in message:
        raise Refused('GitHub could not find the repository or authorize this key. Check the URL and add the public key to that exact repository’s Deploy keys.' if config['deployKey'] else 'This repository needs noninteractive credentials. Use a dedicated deploy key for a private GitHub repository, or configure existing server access; a browser login on your computer does not authenticate the VPS.')
    if 'could not resolve' in message or 'name or service not known' in message or 'temporary failure in name resolution' in message:
        raise Refused('The VPS could not resolve GitHub. Check its DNS configuration and test again.')
    if any(value in message for value in ('connection timed out', 'connection refused', 'network is unreachable', 'no route to host', 'connection reset', 'connection closed')):
        raise Refused('The VPS could not connect to GitHub over ' + ('SSH port 22' if ssh else 'HTTPS port 443') + '. Check its outbound firewall/network access. This is not a GitHub account-login prompt.')
    raise Refused('GitHub repository access failed. Check the repository URL, the VPS network and whether this exact repository authorizes the selected key. Raw command output was withheld to protect credentials.')


def destination(config, home):
    folder = pathlib.Path(config['folder'])
    require(folder.is_absolute() and '..' not in folder.parts, 'Choose an absolute application path without parent traversal.')
    protected = ('/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/proc', '/sys', '/dev', '/run', '/boot', '/root', '/var/lib', '/var/log')
    require(not any(str(folder) == p or str(folder).startswith(p + '/') for p in protected) or folder.is_relative_to(home) and home == pathlib.Path('/root'), 'Choose an application directory, not a system path.')
    require(str(folder).startswith(('/home/', '/srv/', '/opt/', '/var/www/', str(home) + '/')) and folder != home and folder.parent != pathlib.Path('/'), 'Choose an application directory under your home, /srv, /opt or /var/www.')
    require(not any(p in ('.ssh', '.gnupg', '.pm2', '.vps-pilot-deploy', '.config', '.local') or p.startswith('.vps-pilot') for p in folder.parts), 'Protected destination directory.')
    missing = 0
    ancestor = pathlib.Path('/')
    for part in [*reversed(folder.parents), folder]:
        try:
            info = part.lstat()
            require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode), 'Application paths must use real directories without symlinks.')
            ancestor = part
        except FileNotFoundError:
            missing += 1
    require(missing <= 12, 'Choose an application path with at most 12 missing directory levels.')
    writable_parent = folder.parent if folder.parent.exists() else ancestor
    require(os.access(writable_parent, os.W_OK | os.X_OK), 'The nearest existing parent must be writable by the connected account.')
    return folder


def create_clone_parent(config, folder, env):
    # Validate the entire path before any mkdir. Never follow a symlink between
    # checks/creation, change an existing directory, or elevate privileges.
    home = pathlib.Path(env.get('HOME', str(pathlib.Path.home())))
    destination(config, home)
    fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    created = False
    try:
        for part in folder.parent.parts[1:]:
            try:
                next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            except FileNotFoundError:
                try:
                    os.mkdir(part, mode=0o750, dir_fd=fd)
                    created = True
                except FileExistsError:
                    pass
                next_fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = next_fd
    except OSError:
        raise Refused('Cannot safely create the deployment parent. Check permissions and symlink paths; existing files were preserved.') from None
    finally:
        os.close(fd)
    no_links(folder.parent)
    if created:
        emit(status='progress', message='Created missing parent directories for this deployment. Existing directories were not changed.\n')


def owned(folder, config, owner_repo):
    marker = no_links(folder / '.git' / 'vps-pilot-deployment.json')
    private_file(marker)
    data = json.loads(marker.read_text())
    require(data.get('id') == config['id'] and data.get('repo', '').lower() == owner_repo.lower() and data.get('folder') == str(folder), 'Destination belongs to another app. Choose a new folder.')
    return marker, data


def verify_branch(config, folder, env):
    if config['branch']:
        branch = checked(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'], env=env, cwd=folder).decode().strip()
        require(branch == config['branch'], 'Checkout branch changed. Review the deployment.')


def clone(config, folder, owner_repo, env):
    if folder.exists():
        owned(folder, config, owner_repo)
        origin = checked(['git', 'config', '--local', '--get', 'remote.origin.url'], env=env, cwd=folder).decode().strip()
        require(repository_id(config, origin).lower() == owner_repo.lower(), 'Repository origin changed. Review the deployment.')
        verify_branch(config, folder, env)
        return
    git_access = staging_git_env(config, env)
    create_clone_parent(config, folder, env)
    stage = pathlib.Path(tempfile.mkdtemp(prefix='.vps-pilot-clone-', dir=folder.parent))
    try:
        target = stage / 'repository'
        args = ['git', '-c', 'core.hooksPath=/dev/null', 'clone', '--no-recurse-submodules']
        if config['branch']:
            args += ['--branch', config['branch']]
        url = 'git@github.com:' + owner_repo + '.git' if config['deployKey'] else config['repository']
        checked([*args, '--', url, str(target)], env=git_access, seconds=300)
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


def process_sockets(process):
    """Read all thread children, including Bun/libuv worker-spawned processes."""
    require(process and isinstance(process.get('pid'), int) and process['pid'] > 1, 'App process is not running.')
    root = pathlib.Path('/proc') / str(process['pid'])
    before = (root / 'stat').read_text().rsplit(')', 1)[1].split()[19]
    pids, pending, sockets, threads = set(), [process['pid']], set(), 0
    while pending:
        pid = pending.pop()
        if pid in pids:
            continue
        pids.add(pid)
        require(len(pids) <= 128, 'App process tree exceeds its verification limit.')
        base = pathlib.Path('/proc') / str(pid)
        try:
            require(base.stat().st_uid == os.geteuid(), 'App process ownership changed.')
            for task in (base / 'task').iterdir():
                threads += 1
                require(threads <= 1024, 'App thread count exceeds its verification limit.')
                with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                    pending.extend(int(value) for value in (task / 'children').read_text().split())
            for entry in (base / 'fd').iterdir():
                with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                    target = os.readlink(entry)
                    if target.startswith('socket:['):
                        sockets.add(target[8:-1])
        except (FileNotFoundError, ProcessLookupError):
            if pid == process['pid']:
                raise
    require((root / 'stat').read_text().rsplit(')', 1)[1].split()[19] == before, 'App process changed during verification.')
    return sockets


def tcp_listeners():
    result = []
    for name in ('tcp', 'tcp6'):
        with open('/proc/net/' + name) as source:
            data = source.read(4 * 1024 * 1024 + 1)
        require(len(data) <= 4 * 1024 * 1024, 'Listening socket inventory exceeds its limit.')
        for line in data.splitlines()[1:]:
            parts = line.split()
            if len(parts) > 9 and parts[3] == '0A':
                result.append((int(parts[1].split(':')[-1], 16), parts[9]))
    return result


def owns_port(process, port):
    """Every TCP listener on this port must belong to the verified PM2 tree."""
    try:
        sockets = process_sockets(process)
        found = [inode for value, inode in tcp_listeners() if value == port]
        return bool(found) and all(inode in sockets for inode in found)
    except (Refused, OSError, ValueError, IndexError):
        return False


def launch_spec(config, workdir, env):
    try:
        args = shlex.split(config['launch'])
    except ValueError:
        raise Refused('The PM2 launch command has unmatched quotes.') from None
    require(args and not args[0].startswith('-'), 'Enter a launch executable and its arguments.')
    executable = shutil.which(args[0], path=env['PATH'])
    if executable:
        # Execute runtime/package-manager binaries directly, never as Node source.
        return executable, args[1:], 'none'
    target = no_links(workdir / args[0])
    require(target.is_relative_to(workdir) and target.is_file(), 'Launch executable is missing. Check the command and working folder.')
    runtime = {'.js': 'node', '.cjs': 'node', '.mjs': 'node', '.ts': 'bun', '.tsx': 'bun', '.sh': 'bash'}.get(target.suffix)
    if runtime:
        interpreter = shutil.which(runtime, path=env['PATH'])
        require(interpreter, 'The launch file needs ' + runtime + ' installed for this VPS account.')
        return interpreter, [str(target), *args[1:]], 'none'
    require(os.access(target, os.X_OK), 'Launch file is not executable. Choose an installed runtime and its entry file.')
    return str(target), args[1:], 'none'


def same_launch(process, reference):
    actual, expected = process.get('pm2_env', {}), reference.get('pm2_env', {})
    return all(process.get(key) == reference.get(key) for key in ('pm_id', 'name')) and all(actual.get(key) == expected.get(key) for key in ('pm_cwd', 'pm_exec_path', 'args', 'exec_interpreter', 'created_at'))


def startup_log_hint(process, env):
    """Classify a bounded private read; never project any application log text."""
    try:
        logs = no_links(pathlib.Path(env.get('PM2_HOME', str(pathlib.Path.home() / '.pm2'))) / 'logs')
        path = no_links(process.get('pm2_env', {}).get('pm_err_log_path', ''))
        require(path.is_relative_to(logs), 'Nonstandard PM2 log path.')
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as source:
            info = os.fstat(source.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid(), 'Unsafe PM2 log.')
            source.seek(max(0, info.st_size - 16384))
            output = source.read(16384).lower()
    except (Refused, OSError, ValueError, TypeError):
        return ''
    for markers, hint in [
        ((b'eaddrinuse', b'address already in use'), 'The startup log reports an address/port conflict. Check hard-coded ports and the start script.'),
        ((b'module_not_found', b'err_module_not_found', b'cannot find module', b'module not found', b'script not found'), 'The startup log reports a missing module or start script. Check production dependencies and build output.'),
        ((b'econnrefused', b'connection refused'), 'The startup log reports a refused service connection. Check the app’s database/cache/service endpoints.'),
        ((b'syntaxerror:',), 'The startup log reports a syntax error. Check the selected runtime and compiled entry file.'),
    ]:
        if any(marker in output for marker in markers):
            return ' ' + hint
    return ''


def startup_problem(process, port, restarted=False):
    """Only fixed diagnostics and numeric process/socket metadata leave the VPS."""
    details = process.get('pm2_env', {})
    status = details.get('status')
    if status not in ('online', 'stopped', 'errored', 'launching', 'waiting restart', 'stopping'):
        status = 'unknown'
    exit_code = details.get('exit_code')
    suffix = ' PM2 status: ' + status + (', exit ' + str(exit_code) if type(exit_code) is int and 0 <= exit_code <= 255 else '') + '.'
    try:
        sockets = process_sockets(process)
        ports = sorted({value for value, inode in tcp_listeners() if inode in sockets})
    except (Refused, OSError, ValueError, IndexError):
        ports = []
    if ports and port not in ports:
        return 'The app is listening on ' + ', '.join(map(str, ports[:8])) + ', but this workflow requires PORT=' + str(port) + '. Make the start script use this port or update the workflow. No port was changed automatically.' + suffix
    if restarted or status in ('stopped', 'errored', 'waiting restart') or (type(exit_code) is int and exit_code != 0):
        return 'The app exited or restarted before startup verification. Check its start script, production build and required environment values.' + suffix
    if port in ports:
        return 'The expected port did not remain exclusively owned by this app with a stable PM2 process. Check for a competing listener or repeated restarts.' + suffix
    return 'The app did not open TCP port ' + str(port) + ' within 60 seconds. Check the start script, environment and external-service connections; PM2 online alone does not confirm readiness.' + suffix


def verify_startup(config, folder, pm2, env, item, seconds=60):
    deadline, previous, stable = time.monotonic() + seconds, None, 0
    last = item
    while time.monotonic() < deadline:
        current = next((p for p in pm2_processes(pm2, env) if p.get('pm_id') == item['pm_id']), None)
        require(current and same_launch(current, item), 'PM2 process identity changed during startup. No process was stopped; inspect the server before retrying.')
        last = current
        signature = current.get('pm2_env', {})
        identity = current.get('pid'), signature.get('restart_time')
        if signature.get('status') in ('stopped', 'errored', 'waiting restart') or signature.get('restart_time', 0) > item.get('pm2_env', {}).get('restart_time', 0):
            break
        if signature.get('status') == 'online' and owns_port(current, config['port']):
            stable = stable + 1 if identity == previous else 1
            if stable >= 3:
                return
        else:
            stable = 0
        previous = identity
        time.sleep(1)
    restarted = last.get('pm2_env', {}).get('restart_time', 0) > item.get('pm2_env', {}).get('restart_time', 0)
    message = startup_problem(last, config['port'], restarted=restarted) + startup_log_hint(last, env)
    # Stop only the exact workflow-owned launch, never a name, namespace or all.
    # Keep the registration/marker so an explicit retry can safely reuse it.
    try:
        current = check_process(config, folder, pm2, env)
    except (Refused, OSError, ValueError):
        raise Refused(message + ' Process ownership changed; nothing was stopped. Inspect PM2 before retrying.') from None
    if current and same_launch(current, item) and current.get('pid') == last.get('pid') and current.get('pm2_env', {}).get('restart_time') == last.get('pm2_env', {}).get('restart_time'):
        try:
            checked([pm2, 'stop', str(current['pm_id'])], env=env)
            message += ' Only this workflow’s failed PM2 process was stopped; its registration was kept for retry.'
        except Refused:
            message += ' The failed process could not be stopped. Inspect its PM2 state before retrying.'
    else:
        message += ' Process identity changed; nothing was stopped. Inspect PM2 before retrying.'
    raise Refused(message)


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
    require(('createdAt' not in record or record['createdAt'] == actual.get('created_at')) and ('interpreter' not in record or record['interpreter'] == actual.get('exec_interpreter')), 'PM2 registration identity changed. Inspect this process before deploying.')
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
    start_pm2 = config.get('startPm2', True)
    pm2 = shutil.which('pm2', path=env['PATH']) if start_pm2 else None
    require(not start_pm2 or pm2, 'PM2 is not installed for this account. Install the JS stack in Quick Setup first.')
    require(not start_pm2 or shutil.which('ps', path=env['PATH']), 'PM2 process-tree handling requires ps (procps). Install it before deploying.')
    # Exempt only a verified owned process tree; never another app or a container.
    # Recheck immediately before launch; external administrators can still race.
    def preflight():
        current = check_process(config, folder, pm2, env) if folder.exists() else None
        require(current is not None or not any(p.get('name') == config['name'] for p in pm2_processes(pm2, env)), 'PM2 name is already used. Choose another process name.')
        check_port(config, current, env)
    if start_pm2:
        step(0, 'Check port and process name', preflight)
    clone_index = 1
    step(clone_index, 'Clone repository', lambda: clone(config, folder, owner_repo, env))
    workdir = project_folder(folder, config['workdir'])
    existing = check_process(config, folder, pm2, env) if start_pm2 else None
    def verify_environment():
        if config['envFile']:
            target = no_links(folder / config['envFile'], missing=True)
            require(target.is_relative_to(folder) and target.is_file(), 'Environment file is missing. Prepare the repository and use Set up environment before deploying.')
            info = target.stat()
            require(info.st_uid == os.geteuid() and not info.st_mode & 0o077, 'Environment file must be owned by this account with owner-only permissions.')
    step(2, "Verify environment file", verify_environment)
    runenv = {**env, 'PORT': str(config['port'])}
    for index, user_command in enumerate(config['commands'], 3):
        if config.get('stagingSource') and user_command.strip() == 'git pull --ff-only':
            step(index, user_command, lambda: checked(['git', 'pull', '--ff-only'], env=staging_git_env(config, runenv), cwd=workdir, seconds=900))
        else:
            step(index, user_command, lambda c=user_command: checked(['/bin/bash', '-c', c], env=runenv, cwd=workdir, seconds=900))
    if config.get('stagingSource'):
        verify_branch(config, folder, env)
    if not start_pm2:
        return
    index = len(config['commands']) + 3
    check_port(config, existing, env)
    current = check_process(config, folder, pm2, env)
    require((current or {}).get('pm_id') == (existing or {}).get('pm_id') and (current or {}).get('pid') == (existing or {}).get('pid'), 'PM2 process changed while commands ran; launch was skipped.')
    def start():
        executable, arguments, interpreter = launch_spec(config, workdir, runenv)
        options = ['--interpreter', interpreter, '--max-restarts', '3', '--restart-delay', '2000']
        if existing:
            # An explicit retry updates only this verified numeric ID.
            require(existing.get('pm2_env', {}).get('pm_exec_path') == executable and (existing.get('pm2_env', {}).get('args') or []) == arguments, 'Resolved launch executable changed. Review this owned PM2 process before retrying.')
            checked([pm2, 'restart', str(existing['pm_id']), '--update-env', *options], env=runenv, cwd=workdir)
        else:
            # Refuse PM2 ecosystem-file interpretation: one workflow launches one process.
            require(not any(value in executable for value in ('.json', '.yml', '.yaml', '.config.js', '.config.cjs', '.config.mjs')), 'Choose a runtime command or entry file, not a PM2 ecosystem configuration.')
            checked([pm2, 'start', executable, '--name', config['name'], '--cwd', str(workdir), *options, '--', *arguments], env=runenv, cwd=workdir)
        values = [p for p in pm2_processes(pm2, env) if p.get('name') == config['name']]
        require(len(values) == 1 and values[0].get('pm2_env', {}).get('pm_cwd') == str(workdir), 'PM2 launch identity could not be verified. Inspect the server.')
        item = values[0]
        actual = item.get('pm2_env', {})
        require(actual.get('pm_exec_path') == executable and (actual.get('args') or []) == arguments and actual.get('exec_interpreter') == interpreter, 'PM2 started with unexpected launch settings. Inspect the server before retrying.')
        marker, record = owned(folder, config, owner_repo)
        record['process'] = item['pm_id']
        record['launch'] = config['launch']
        record['executable'] = item.get('pm2_env', {}).get('pm_exec_path')
        record['arguments'] = item.get('pm2_env', {}).get('args')
        record['createdAt'] = actual.get('created_at')
        record['interpreter'] = actual.get('exec_interpreter')
        # Update only our own private .git marker, never application files.
        temporary = marker.parent / ('vps-pilot-' + os.urandom(8).hex() + '.tmp')
        write_private(temporary, json.dumps(record))
        os.replace(temporary, marker)
        verify_startup(config, folder, pm2, env, item)
    step(index, 'Start with PM2 and verify port', start)


def main(request):
    operation, config = request['operation'], request.get('app')
    if operation == 'port':
        _, env, _ = context(create_namespace=False)
        occupied = reserved_ports(env)
        port = config['port']
        candidates = list(range(port + 1, 65536)) + list(range(3000, port))
        emit(status='result', available=port not in occupied,
             ports=[candidate for candidate in candidates if candidate not in occupied][:20])
        return
    if operation == 'verify':
        domain = config['domain']
        scheme = 'https' if config.get('port') == 443 else 'http'
        client = (http.client.HTTPSConnection if scheme == 'https' else http.client.HTTPConnection)(domain, timeout=8)
        try:
            client.request('GET', '/', headers={'User-Agent': 'VPS Pilot staging check'})
            status = client.getresponse().status
            require(200 <= status < 300, f'{scheme.upper()} returned {status}. Check the route and upstream.')
            emit(status='result', message=f'{scheme.upper()} {status} · Domain verified')
        except (OSError, http.client.HTTPException):
            raise Refused(f'{scheme.upper()} check failed. Check DNS, proxy configuration and TLS.') from None
        finally:
            client.close()
        return
    if operation == 'inspect':
        _, env, _ = context(create_namespace=False)
        folder = no_links(pathlib.Path(config['folder']))
        git = ['git', '-c', 'core.fsmonitor=false']
        root = no_links(pathlib.Path(checked([*git, 'rev-parse', '--show-toplevel'], env=env, cwd=folder).decode().strip()))
        origin = checked([*git, 'config', '--local', '--get', 'remote.origin.url'], env=env, cwd=root).decode().strip()
        clean_origin = staging_remote(origin)
        occupied = reserved_ports(env)
        ports = [port for port in range(3000, 65536) if port not in occupied][:64]
        emit(status='result', repository=clean_origin, root=str(root),
             workdir='' if folder == root else str(folder.relative_to(root)),
             ports=ports)
        return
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
        owner_repo = repository_id(config, config['repository'])
        if operation == 'key':
            _, _, public = key_info(owner_repo, namespace, env, create=True)
            emit(status='result', publicKey=public)
            return
        require(shutil.which('git', path=env.get('PATH')), 'Git is not installed for this VPS account. Install Git before testing or cloning a repository.')
        env = git_env(config, owner_repo, namespace, env)
        if operation == 'test':
            test_repository_access(config, owner_repo, env)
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
            message = 'PM2 process online and port listening.' if config.get('startPm2', True) else 'Prepared without starting PM2.'
            emit(status='result', message=message)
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
