
# On-demand, read-only evidence. Ports identify listeners, not proxy ownership.
_discovery_main = main


def web_socket_ports():
    sockets = {}
    for name in ('tcp', 'tcp6', 'udp', 'udp6'):
        with open('/proc/net/' + name) as source:
            text = source.read(LIMIT + 1)
        if len(text) > LIMIT:
            raise ValueError('Web socket table exceeds its limit')
        for line in text.splitlines()[1:]:
            fields = line.split()
            if len(fields) > 9 and (name.startswith('udp') or fields[3] == '0A'):
                port = int(fields[1].split(':')[-1], 16)
                if port in (80, 443):
                    sockets[fields[9]] = port
    return sockets


def discovery_process(pid, ports, socket_ports=None):
    base = pathlib.Path('/proc') / str(pid)
    before = (base / 'stat').read_text().rsplit(')', 1)[1].split()[19]
    if socket_ports is not None:
        verified = set()
        for index, entry in enumerate((base / 'fd').iterdir()):
            if index >= 4096:
                raise ValueError('Listener descriptor inspection exceeds its limit')
            with contextlib.suppress(FileNotFoundError, ProcessLookupError):
                link = os.readlink(entry)
                if link.startswith('socket:[') and link[8:-1] in socket_ports:
                    verified.add(socket_ports[link[8:-1]])
        ports = set(ports) & verified
        if not ports:
            raise ValueError('Listener socket ownership changed or is unverified')
    exe = os.readlink(base / 'exe')
    manager = pathlib.Path(exe).name
    result = {'pid': pid, 'ports': sorted(ports), 'binary': exe, 'manager': manager if manager in ROOTS else None,
              'config': '', 'evidence': 'listener', 'message': 'Port owner is not a recognized Nginx, Caddy or Traefik executable.'}
    if manager in ROOTS:
        with open(base / 'cmdline', 'rb') as source:
            raw = source.read(65537)
        if len(raw) > 65536:
            raise ValueError('Process arguments exceed the inspection limit')
        args = raw.decode().rstrip('\0').split('\0')
        if manager == 'nginx' and len(args) == 1 and args[0].startswith('nginx: master process '):
            args = shlex.split(args[0][len('nginx: master process '):])
        cwd = os.readlink(base / 'cwd')
        config, explicit = '', False
        for index, arg in enumerate(args):
            if arg in ('--config', '--configFile', '-c') and index + 1 < len(args):
                config, explicit = args[index + 1], True
            elif arg.lower().startswith(('--configfile=', '--config=')):
                config, explicit = arg.split('=', 1)[1], True
        if not config:
            config = argv_config(manager, args, cwd)
            if manager == 'caddy' and config == os.path.join(cwd, 'Caddyfile'):
                result['message'] = 'Caddyfile found in the process working directory; file-mode ownership must still be verified.'
        if not config.startswith('/'):
            config = os.path.normpath(os.path.join(cwd, config))
        clean_path(config)
        result.update(config=config, cwd=cwd, evidence='listener + executable + configuration argument' if explicit else 'listener + executable; default configuration is unverified',
                      message='Discovered configuration location. No files or services were changed.' if explicit else 'No explicit configuration argument. Confirm this path before using it.')
    if manager == 'caddy' and '--resume' in args:
        result.update(config='', evidence='listener + executable + --resume', message='Caddy uses resume/API state. Command-line files are not treated as the active configuration; use its owning deployment.')
    if (base / 'stat').read_text().rsplit(')', 1)[1].split()[19] != before:
        raise ValueError('Listener process changed during inspection')
    return result


def discover_locations(instances, hint=''):
    locations, warnings = [], []
    # Inspect only listeners on the web ports, not every process or filesystem.
    if shutil.which('ss'):
        try:
            output = run(['ss', '-H', '-lntup', '( sport = :80 or sport = :443 )'], seconds=5, allow=True)
            owners = {}
            for line in output.splitlines()[:256]:
                fields = line.split()
                if len(fields) < 5:
                    continue
                endpoint = fields[4]
                try:
                    port = int(endpoint.rsplit(':', 1)[1])
                except (ValueError, IndexError):
                    continue
                if port not in (80, 443):
                    continue
                pids = [int(value) for value in re.findall(r'pid=(\d+)', line)]
                if not pids:
                    warnings.append('Port ' + str(port) + ': process ownership is unavailable to this account; use reviewed sudo inventory if needed.')
                for pid in pids:
                    if pid > 1:
                        owners.setdefault(pid, set()).add(port)
            socket_ports = web_socket_ports()
            deadline = time.monotonic() + 5
            for pid, ports in list(owners.items())[:64]:
                if time.monotonic() > deadline:
                    warnings.append("Web-port process inspection reached its time budget; remaining owners are unverified.")
                    break
                try:
                    item = discovery_process(pid, ports, socket_ports)
                    matching = [instance['id'] for instance in instances if instance.get('pid') == pid or instance.get('kind') == 'system' and item['config'] and instance.get('config') == item['config']]
                    item['instances'] = matching
                    locations.append(item)
                except (OSError, ValueError, UnicodeError, IndexError):
                    warnings.append('A web-port listener could not be inspected safely. No ownership was inferred.')
        except (OSError, ValueError, subprocess.SubprocessError):
            warnings.append('Web-port ownership inspection is unavailable. Known service/container inventory is still shown.')
    else:
        warnings.append('Install iproute2 (ss) to inspect web-port ownership; existing service/container discovery remains available.')
    if hint:
        try:
            path = allowed_host(clean_path(hint))
            meta = path.stat()
            if not (stat.S_ISREG(meta.st_mode) or stat.S_ISDIR(meta.st_mode)):
                raise ValueError('Choose a regular configuration file or directory')
            if path.is_dir() and str(path) in ('/', '/etc', '/var', '/var/www', '/home', '/root', '/usr', '/opt', '/srv', '/tmp'):
                raise ValueError('Choose a specific proxy configuration directory, not a broad system directory')
            matches = []
            for instance in instances:
                config = pathlib.Path(instance.get('config', '/'))
                roots = [pathlib.Path(root['host']) for root in instance.get('roots', [])]
                if instance['kind'] == 'system' and (config == path or path.is_dir() and config.is_relative_to(path)) or any(root == path or path.is_dir() and root.is_relative_to(path) for root in roots):
                    matches.append(instance['id'])
            for item in locations:
                config = pathlib.Path(item['config']) if item['config'] else None
                if config and (config == path or path.is_dir() and config.is_relative_to(path)):
                    matches += item.get('instances', [])
            locations.append({'config': str(path), 'ports': [], 'pid': None, 'manager': None, 'instances': sorted(set(matches)),
                              'evidence': 'user-selected existing directory' if path.is_dir() else 'user-selected existing file',
                              'message': 'Matched existing proxy ownership.' if matches else 'Location exists, but active proxy ownership is unverified. No editing or lifecycle permissions were granted.'})
        except (OSError, ValueError):
            warnings.append('Selected location could not be verified. Use an existing, specific configuration path without symlinks or protected storage.')
    return locations, list(dict.fromkeys(warnings))[:64]


def main(request):
    result = _discovery_main(request)
    if request.get('operation') == 'inventory':
        locations, warnings = discover_locations(result.get('instances', []), request.get('path', ''))
        result['locations'] = locations
        result['warnings'] = result.get('warnings', []) + warnings
    return result
