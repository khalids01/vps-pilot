"""Read-only PM2 projection. Never returns process environment or raw jlist."""
import json,os,pathlib,subprocess,sys

# Connect only to a pre-existing PM2 daemon. The CLI can spawn a daemon
# when the socket is stale, so the MCP path uses PM2's own RPC client modules.
MCP_STATUS = r"""
const path = require('path');
const [root, socket, selected] = process.argv.slice(1);
const fromPm2 = require('module').createRequire(path.join(root, 'package.json'));
function pm2Module(name) {
    const bundled = path.join(root, 'modules', name);
    return require('fs').existsSync(bundled) ? require(bundled) : fromPm2(name);
}
const axon = pm2Module('pm2-axon');
const rpc = pm2Module('pm2-axon-rpc');
const connection = axon.socket('req');
const client = new rpc.Client(connection);
const states = new Set(['online', 'stopped', 'stopping', 'launching', 'errored', 'waiting_restart']);
function finish(result) {
    console.log(JSON.stringify(result));
    connection.close();
}
connection.once('error', (error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') process.exit(1);
    finish({daemon: 'not_running', processes: [], total: 0, truncated: false});
});
connection.once('connect', () => client.call('getMonitorData', {}, (error, rows) => {
    if (error || !Array.isArray(rows)) process.exit(1);
    const matches = rows.filter((item) => selected === '' || item.pm_id === Number(selected));
    const processes = matches.slice(0, 25).map((item) => {
        const status = String(item.pm2_env?.status || '').replaceAll(' ', '_');
        return {
            id: item.pm_id,
            name: Array.from(String(item.name ?? '')).filter(c => !/[\p{C}]/u.test(c)).slice(0, 64).join(''),
            status: states.has(status) ? status : 'unknown'
        };
    });
    finish({daemon: 'running', processes, total: matches.length, truncated: matches.length > 25});
}));
connection.connect(socket);
"""

def mcp_status(pm2, env, daemon, selected):
    import socket as sockets
    import stat

    def empty(state):
        return {'daemon': state, 'processes': [], 'total': 0, 'truncated': False}

    if pm2 is None:
        return empty('not_installed')
    socket = daemon / 'rpc.sock'
    try:
        info = socket.stat(follow_symlinks=False)
    except FileNotFoundError:
        return empty('not_running')
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.geteuid():
        raise ValueError('Unexpected PM2 socket')
    with sockets.socket(sockets.AF_UNIX) as probe:
        probe.settimeout(1)
        try:
            probe.connect(str(socket))
        except (ConnectionRefusedError, FileNotFoundError):
            return empty('not_running')
    node = subprocess.run(
        ['node', '-e', MCP_STATUS, str(pm2.resolve().parent.parent), str(socket), selected],
        capture_output=True, env=env, timeout=5, check=True,
    )
    if len(node.stdout) > 16384:
        raise ValueError('PM2 output limit exceeded')
    return json.loads(node.stdout)

def main():
    home=pathlib.Path.home()
    roots=[home/'.local/bin',home/'.npm-global/bin',pathlib.Path('/usr/local/bin'),pathlib.Path('/usr/bin')]
    roots+=sorted((home/'.nvm/versions/node').glob('*/bin'),reverse=True)
    candidates=[p/'pm2' for p in roots if (p/'pm2').is_file()]
    if not candidates:
        if sys.argv[1:2] == ['--mcp-status']:
            return mcp_status(None, None, None, '')
        return {'installed':False,'processes':[]}
    pm2=candidates[0];env={**os.environ,'PATH':str(pm2.parent)+':'+':'.join(map(str,[p for p in roots if '.nvm/' in str(p)]+roots))+':/bin','NO_COLOR':'1'}
    # Avoid starting a PM2 daemon merely by inspecting an account.
    daemon=pathlib.Path(env.get('PM2_HOME',str(home/'.pm2')))
    if sys.argv[1:2] == ['--mcp-status']:
        return mcp_status(pm2, env, daemon, sys.argv[2] if len(sys.argv) > 2 else '')
    if not (daemon/'rpc.sock').exists(): return {'installed':True,'processes':[]}
    result=subprocess.run([str(pm2),'jlist'],capture_output=True,env=env,timeout=20)
    if result.returncode or len(result.stdout)>4*1024*1024: raise ValueError('Cannot read PM2 processes')
    values=json.loads(result.stdout);rows=[]
    if len(sys.argv)>1 and sys.argv[1]=="--git": return git_status(values,env)
    if len(sys.argv)>1:
        selected=next((v for v in values if v.get('pm_id')==int(sys.argv[1])),None)
        if selected is None: raise ValueError('Process disappeared')
        logs=[]
        for key in ('pm_out_log_path','pm_err_log_path'):
            path=pathlib.Path(selected.get('pm2_env',{}).get(key,''))
            try:
                import stat
                fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
                try:
                    info=os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid(): continue
                    os.lseek(fd,max(0,info.st_size-32768),os.SEEK_SET)
                    logs.append(os.read(fd,32768).decode(errors='replace'))
                finally: os.close(fd)
            except OSError: continue
        return {'logs':'\n'.join(logs)}
    for item in values[:500]:
        config=item.get('pm2_env',{});monitor=item.get('monit',{})
        def text(v): return ''.join(c for c in str(v)[:256] if c.isprintable())
        rows.append(dict(id=item['pm_id'],name=text(item.get('name','')),status=text(config.get('status','unknown')),uptime=config.get('pm_uptime'),restarts=config.get('restart_time',0),cpu=monitor.get('cpu',0),memory=monitor.get('memory',0),folder=text(config.get('pm_cwd',''))))
    return {'installed':True,'processes':rows}
if __name__=='__main__':
    try: print(json.dumps(main()))
    except Exception: print(json.dumps({'error':'PM2 status unavailable for this account'}));sys.exit(1)
