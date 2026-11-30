
# Podman extension to the fixed proxy workspace. Never selects a remote engine.
# Existing file protections/validation/CAS/backup behavior stays in the base adapter.
import pwd
import ipaddress

_base_run = run
_base_inventory = inventory
_base_docker_instances = docker_instances
_base_main = main
_base_backup_root = backup_root
_podman_active = False


def _podman_command(args, seconds=20, allow=False):
    user = pwd.getpwuid(os.geteuid())
    env = {'PATH':'/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'HOME':user.pw_dir,
           'XDG_RUNTIME_DIR':'/run/user/' + str(user.pw_uid), 'LC_ALL':'C', 'LANG':'C'}
    with tempfile.TemporaryFile() as output:
        child = subprocess.Popen(['podman', '--remote=false', *args], env=env, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            deadline = time.monotonic() + seconds
            while child.poll() is None:
                if time.monotonic() > deadline or output.tell() > LIMIT:
                    raise ValueError('Podman command timed out or exceeded its output limit')
                time.sleep(.04)
            output.seek(0)
            data = output.read(LIMIT + 1)
            if len(data) > LIMIT:
                raise ValueError('Podman response exceeds its output limit')
            if child.returncode and not allow:
                raise ValueError('Podman command failed; check this account’s local engine and container configuration')
            return data.decode(errors='replace')
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()


def run(args, seconds=20, allow=False):
    if _podman_active and args[0] == 'docker':
        if args[1] == 'info':
            info = json.loads(_podman_command(['info','--format','json']))
            host, store = info.get('host') or {}, info.get('store') or {}
            if not store.get('graphRoot'):
                raise ValueError('Cannot establish local Podman storage identity')
            return json.dumps({'id': digest([os.geteuid(), store['graphRoot']]), 'name':host.get('hostname')})
        return _podman_command(args[1:], seconds, allow)
    return _base_run(args, seconds, allow)


def podman_instances():
    global _podman_active
    previous = _podman_active
    try:
        _podman_active = True
        items = _base_docker_instances()
        rootless = os.geteuid() != 0
        for item in items:
            item['id'] = ('podman-user:' if rootless else 'podman:') + item['container']
            item['kind'] = 'docker' if previous else 'podman'
            item['engine'] = 'podman'
            item['rootless'] = rootless
            item['identity'] = digest([os.geteuid(), item.pop('_identity', item)])
        return items
    finally:
        _podman_active = previous


def inventory():
    if _podman_active:
        return {'instances': podman_instances(), 'warnings': []}
    result = _base_inventory()
    if shutil.which('podman'):
        try:
            result['instances'] += podman_instances()
        except (OSError, ValueError, subprocess.SubprocessError):
            result['warnings'].append('Podman inspection unavailable for this account; other users’ rootless engines are not inspected')
    return result


def _backup_no_links(path):
    # Backup namespaces are deliberately forbidden as editable configuration paths.
    # Check this internally constructed private path without clean_path's allowlist.
    for component in [*reversed(path.parents), path]:
        if stat.S_ISLNK(component.lstat().st_mode):
            raise ValueError('Symlink proxy backup directories are forbidden')


def _user_backup_base():
    home = pathlib.Path(pwd.getpwuid(os.geteuid()).pw_dir)
    base = home / '.vps-pilot-proxy'
    base.mkdir(mode=0o700, exist_ok=True)
    _backup_no_links(base)
    meta = base.stat()
    if meta.st_uid != os.geteuid() or meta.st_mode & 0o077:
        raise ValueError('Unsafe account proxy backup directory')
    return base


def backup_root(instance):
    if not (_podman_active and os.geteuid() != 0):
        return _base_backup_root(instance)
    folder = _user_backup_base() / digest(instance['id'])
    folder.mkdir(mode=0o700, exist_ok=True)
    _backup_no_links(folder)
    meta = folder.stat()
    if meta.st_uid != os.geteuid() or meta.st_mode & 0o077:
        raise ValueError('Unsafe account proxy backup directory')
    return folder


def probe_upstream(instance, request):
    host, port = request.get('host', ''), request.get('port', 0)
    if not isinstance(host, str) or not re.fullmatch(r'(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])', host) or not isinstance(port, int) or not 1 <= port <= 65535:
        raise ValueError('Choose a valid upstream host and port')
    local = host.lower() in ('localhost', 'localhost.localdomain') or host.lower().endswith('.localhost')
    with contextlib.suppress(ValueError):
        address = ipaddress.ip_address(host.strip('[]'))
        local = local or address.is_loopback or address.is_unspecified
    if instance['kind'] != 'system' and local:
        raise ValueError('Container loopback cannot reach a PM2 app on the VPS host')
    url = 'http://' + host + ':' + str(port) + '/'
    # The fixed shell program receives the validated URL as a positional argument.
    # No response headers/body can cross IPC; only the numeric HTTP status is used.
    code = 'if command -v curl >/dev/null 2>&1; then curl -sS -I --connect-timeout 4 --max-time 8 --output /dev/null --write-out "HTTP_CODE=%{http_code}" "$1"; elif command -v wget >/dev/null 2>&1; then wget -S --spider -T 5 "$1"; else printf "NO_PROBE_TOOL"; fi'
    try:
        text = service_command(instance, ['/bin/sh', '-c', code + '; exit 0', 'vps-pilot-probe', url], 15)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError('Upstream probe unavailable or timed out in the selected proxy network') from None
    match = re.search(r'HTTP_CODE=([1-5][0-9]{2})|HTTP/[0-9.]+ ([1-5][0-9]{2})', text)
    if not match:
        raise ValueError('No HTTP response from this proxy network. Check the app bind address and container gateway; the image must provide curl or wget.')
    status = int(match.group(1) or match.group(2))
    return {'upstream':{'host':host, 'port':port, 'status':status}, 'message':'Upstream returned HTTP ' + str(status) + ' from the selected proxy network. DNS and TLS are not checked.'}


def _rootless_main(request):
    instance = select_instance(request)
    operation = request.get('operation')
    if operation == 'upstream':
        return probe_upstream(instance, request)
    if operation == 'open':
        items = files(instance)
        return {'files':items, 'treeRevision':tree_revision(items), 'instance':instance}
    if operation == 'logs':
        return {'logs':run(['docker','logs','--tail','150',instance['container']], allow=True)[-64000:]}
    if operation == 'validate':
        if not instance['actions']:
            raise ValueError('This proxy requires manual ownership review; validation actions are disabled')
        return {'message':validate(instance)}
    if operation in ('save', 'restore') and not instance['editable']:
        raise ValueError('This configuration source is read-only')
    if operation not in ('save','reload','restart','restore'):
        raise ValueError('Unsupported account proxy operation')
    base = _user_backup_base()
    fd = os.open(base / 'operation.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lock:
        meta = os.fstat(lock.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_uid != os.geteuid() or meta.st_mode & 0o077 or meta.st_nlink != 1:
            raise ValueError('Unsafe account proxy operation lock')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        instance = select_instance(request)
        if operation in ('reload','restart'):
            return lifecycle(instance, operation)
        if operation == 'save':
            return save(instance, request)
        ident = request.get('backupId', '')
        if not re.fullmatch(r'[0-9]{1,25}', ident):
            raise ValueError('Invalid backup identity')
        record = json.loads((backup_root(instance) / (ident + '.json')).read_text())
        if record['path'] != request.get('path'):
            raise ValueError('Backup path does not match the reviewed target')
        path, _ = target(instance, record['path'])
        if path.is_symlink() or not path.is_file() or digest(read_regular(path)[0]) != record['saved']:
            raise ValueError('Configuration changed after saving. Reopen before restoring.')
        if record['previous'] is None:
            path.unlink()
        else:
            write_atomic(path, record['previous'].encode(), record['mode'], record['uid'], record['gid'])
        return {'message':'Previous file restored. Validate and reload/restart to apply it.'}


def main(request):
    global _podman_active
    selected = str(request.get('instanceId', ''))
    if not selected.startswith(('podman:', 'podman-user:')):
        return _base_main(request)
    if selected.startswith('podman-user:') and os.geteuid() == 0:
        raise ValueError('Select the connected account’s rootless Podman instance without elevation')
    if selected.startswith('podman:') and os.geteuid() != 0:
        raise ValueError('Rootful Podman requires administrator approval')
    _podman_active = True
    try:
        result = _rootless_main(request) if os.geteuid() != 0 else _base_main(request)
        for item in result.get('instances', []) + ([result['instance']] if result.get('instance') else []):
            if item.get('engine') == 'podman':
                item['kind'] = 'podman'
        return result
    finally:
        _podman_active = False
