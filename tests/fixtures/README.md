# Disposable integration fixtures

These fixtures never target an existing VPS. They use rootless Podman, fixed
fixture labels, generated credentials, and temporary app-profile storage.

Build the Debian fixture:

```sh
podman build --network host -t localhost/vps-pilot-fixture:debian12 -f tests/fixtures/Containerfile tests/fixtures
```

Build-time package scripts cannot start services (`policy-rc.d` denies startup).
Host networking during the build permits package downloads where pasta/slirp is
unavailable. Runtime systemd checks use no network:

```sh
podman run -d --name vps-pilot-fixture-systemd --label org.vps-pilot.fixture=true --network none --systemd always --memory 512m --pids-limit 256 localhost/vps-pilot-fixture:debian12
VPS_PILOT_CONTAINER_FIXTURE=vps-pilot-fixture-systemd cargo test --manifest-path src-tauri/Cargo.toml --lib --locked disposable_systemd_container -- --ignored
podman rm -f vps-pilot-fixture-systemd
```

The lifecycle test refuses containers without the fixture name prefix and label.
It starts/restarts/stops and enables/disables only `vps-pilot-fixture.service`.

Run real OpenSSH/PTY validation:

```sh
./tests/fixtures/run-ssh.sh
```

The script creates a separate container listening only on an ephemeral loopback
port. It generates a private key in a mode-0700 temporary directory, compares the
server fingerprint with its public host key, and deletes the container and key on
exit. SSH fixture credentials never enter profile storage, logs, or command
arguments. The test verifies actual PTY command output and partial Linux
inspection reporting when systemd is unavailable.

Browser checks use a mocked desktop bridge, two fictional server profiles, and
synthetic output:

```sh
bunx playwright install chromium
bun run test:e2e
# Or use installed Chrome:
PLAYWRIGHT_CHROME=/usr/bin/google-chrome bun run test:e2e
```

Browser mocks do not establish native WebKit behavior or privileged-installation
safety. Native default tests use in-process disposable SSH servers and never
connect to a real server or reuse the user's SSH agent.

## Live sampler benchmark

This benchmark is explicitly local/disposable. Never run it on the important VPS.
Build the fixture above, then run a network-isolated, resource-limited container:

```sh
podman run --rm --name vps-pilot-fixture-monitor-benchmark \
  --label org.vps-pilot.fixture=true --network none \
  --memory 128m --cpus 1 --pids-limit 32 \
  --volume "$PWD/src-tauri/src/ssh/sampler.py:/workspace/src-tauri/src/ssh/sampler.py:ro" \
  --volume "$PWD/tests/fixtures/benchmark-monitor.py:/workspace/tests/fixtures/benchmark-monitor.py:ro" \
  localhost/vps-pilot-fixture:debian12 \
  python3 -u /workspace/tests/fixtures/benchmark-monitor.py --samples 10
```

This command compares 10 requests at each 1-, 2-, and 5-second interval, including process
startup, with a budget below 1% of one CPU core and below 20 MiB peak RSS.
The script defaults to 30 samples per interval when --samples is omitted.
It measures only the sampler, excluding SSH transport and desktop rendering.
The OpenSSH test separately verifies real typed samples and remote process exit
after closing the stream. Browser tests cover sharing, pause, backoff,
interval changes, tooltips, popover details, and narrow layouts.

### SFTP Files fixture

Run `bash tests/fixtures/run-ssh.sh disposable_openssh_sftp` for just the
file-operation integration test. It creates a unique folder under the disposable
container's root home, exercises listing/edit/upload/stale checks and private
Git-ignored backups, and removes only its own test files. The wrapper destroys
the labeled container afterward. No production VPS is used.


The SFTP fixture also exercises the file-manager operation engine: bounded
recursive copies, mode/symlink preservation, ZIP downloads with link exclusions,
single-use/no-overwrite review, cancellation leaving only private partial data,
trash/restore and rename. Cleanup touches only the test's unique fixture path.
Linux mount-boundary parsing and protected system/data paths have native unit
tests. None of these checks may run against an important or production VPS.

Docker-specific checks:
- python3 tests/fixtures/docker-format.py runs the actual Docker CLI against a
  temporary loopback fake Engine API, with an explicit --host. It never uses an
  existing/default daemon or container, and validates list/details/stats formats
  plus omission of environment values.
- bash tests/fixtures/run-ssh.sh disposable_openssh_container_style verifies the
  real SSH PTY+exec channel branch used by container shells.
These two checks alone do not validate lifecycle mutations. The separate real-VM
matrix below validates the dedicated protocol. Never substitute the important VPS
or default Docker daemon.


### Real disposable Docker VM

run-docker-vm.py requires KVM, SSH/OpenSSL and a private downloaded QEMU/image
cache (VPS_PILOT_VM_TOOLS, default /tmp/vps-pilot-docker-vm-tools).
No host Docker daemon or package installation. On Debian use apt-get download
for qemu-system-x86/common/data, seabios, qemu-utils and runtime libraries;
place .deb files in the cache. The launcher extracts them under cache/root.
Cache an official Alpine cloud-init QCOW2 as alpine.qcow2 with its matching
official SHA-512 file as alpine.sha512; it verifies the image before boot.

Validated image: Alpine 3.24.2 x86_64 cloud-init r2, from
https://dl-cdn.alpinelinux.org/alpine/latest-stable/releases/cloud/.
Run python3 tests/fixtures/run-docker-vm.py in a separate terminal. It prints
the private fixture.json path and creates a unique ephemeral SSH key/disk,
loopback SSH forwarding, and Docker inside the guest. Wait for cloud-init and
the guest marker. If initial Docker startup failed, start it only in that
explicitly identified guest. Requires 1.5 GiB RAM, two virtual CPUs and a sparse
6 GiB disposable disk.

Use the exact generated metadata path:

    VPS_PILOT_DOCKER_VM_FILE=/tmp/vps-pilot-docker-vm-EXAMPLE/fixture.json python3 tests/fixtures/docker-management-vm.py
    VPS_PILOT_DOCKER_VM_FILE=/tmp/vps-pilot-docker-vm-EXAMPLE/fixture.json cargo test --locked --manifest-path src-tauri/Cargo.toml --lib disposable_docker_vm_bound_approvals -- --ignored
    python3 tests/fixtures/docker-policy.test.py

The matrix changes only the guest clock by nine days for age-based cleanup.
It tests lifecycle/create/pull/deploy/config backups, stale/unsafe refusals and
exact resource cleanup while preserving volumes. Native tests verify approval
binding/replay/disconnect. Tests reject non-loopback/non-generated metadata and
require the disposable guest marker.

Stop the launcher with Ctrl-C afterward: it terminates QEMU, closes its seed HTTP
server and removes ephemeral keys/disks/metadata unless explicitly retaining
artifacts. Downloaded tools/image remain reusable. Never use an important VPS.


### Cleanup expansion matrix

On a fresh app-created marked disposable VM, run docker-cleanup-vm.py with
VPS_PILOT_DOCKER_VM_FILE set to its generated fixture.json. This is destructive
only inside that guest: it tests default system prune, --all, actual BuildKit
cache, rollback holds, protected stopped/mounted workloads, dependent resource
cleanup, and preservation of running infrastructure and volumes. It installs
docker-cli-buildx inside the guest for the cache fixture, never on the host.
The guest clock is deliberately moved for seven-day policy tests, and restored
for TLS downloads. Rerun with a fresh VM if a failed run left protected fixture
objects. The native ignored disposable_docker_vm_bound_approvals test also
checks native typed confirmation, batch cancellation, exact removals, stale
targets and replay. Stop the VM launcher after all tests.

### Configuration discovery

`python3 -B tests/fixtures/configuration-probe.test.py` runs mocked local policy
cases for metadata parsing, permission failures, rule families/comment suppression,
output limits and SSH policy uncertainty. It never contacts a VPS.

`bash tests/fixtures/run-ssh.sh disposable_openssh_runs_real_pty_and_reports_partial_inspections`
now also executes the real fixed configuration probe through the native API,
checks server/connection identity, wrong-generation rejection, Debian detection
and partial SSH policy evidence, then exercises the preexisting PTY/monitor flow.
The disposable OpenSSH container is destroyed afterward. This is not UFW/SSH
mutation or rollback certification, and is not an overhead benchmark.

### Configuration discovery overhead

With local rootless Podman and the Debian fixture image already built above:

```sh
python3 -B tests/fixtures/benchmark-configuration.py
# Optionally preserve a report at a new path:
python3 -B tests/fixtures/benchmark-configuration.py --trials 5 --output /tmp/vps-pilot-configuration-results.json
```

The driver requires local rootless Podman, never pulls an image and creates only
its own uniquely named, nonce-labeled guest. It has no networking or host mounts,
a read-only root, temporary /tmp and /run, and limits of 128 MiB, one CPU and 32
processes. Cleanup verifies the nonce before removing the guest with zero stop
grace, retries transient failures and explicitly reports uncertain cleanup rather
than claiming success. Missing image,
unsupported resource controls, timeout and invalid evidence fail the run without
printing raw probe output. Existing report files are preserved.

One warmup precedes 1–10 sequential measured invocations (five by default). Each
uses the actual probe with native-style JSON identity on stdin. The guest measures
probe elapsed time and Linux wait4 CPU usage, including reaped descendants. RSS
is the largest individual process, **not total process-tree peak memory**. Output
records only byte counts and section-state totals. No evidence values, keys or
hostname are recorded. Reports include source SHA256 and immutable image ID.

See `configuration-benchmark-results.json` for the checked-in Debian 12 result.
These are warm-cache one-shot measurements; the guest has no running SSH daemon
or systemd PID 1 and few installed packages. SSH transport, Podman exec startup,
desktop rendering, active-systemd and broader distribution/load measurements
remain outside this benchmark. It does not change or certify the live monitoring
budget, and does not enable any configuration mutation.

`python3 -B tests/fixtures/configuration-benchmark.test.py` checks bounded output,
bidirectional pipe backpressure, timeout/reaping and cleanup failure/ownership
cases locally, without launching Podman or contacting any server.

Docker database protocol tests: `python3 tests/fixtures/docker-database.test.py`.
They run the actual remote adapter against a private temporary Docker CLI fixture,
exercise all four engine command paths, binary streaming, identity mismatch and
credential-safe errors. They never contact Docker or a database. Native tests
cover request validation, cancellation leases and private no-overwrite local
staging; browser fixtures cover review/download/failure/cancel/credential lifetime.
These fixtures do not establish restoration compatibility with every real server
version. Validate restores separately on disposable databases before relying on
production backups; never use the important user VPS for integration tests.


### Six-step provisioning — November 2026

`python3 -B tests/fixtures/setup-packages.test.py` exercises the bundled adapters
without contacting a server or writing to the host home. Native setup-package
unit tests validate typed selections, reviews, progress and concurrency. Browser
coverage is selected by `six-step setup|staged administrator|guided access`.
Browser mocks establish UI behavior, not privileged integration safety.

The `setup-*-vm.py` scripts are destructive **inside a disposable guest only**.
They refuse execution outside a root container, use loopback SSH and assert the
VM marker. Never substitute a production address/key. Stage source/scripts into
a private local directory (avoid network-filesystem Docker mounts):

```sh
docker build -f tests/fixtures/setup-vm.Containerfile -t vps-pilot-setup-fixture .
fixture_dir=$(mktemp -d /tmp/vps-pilot-setup.XXXXXX)
chmod 700 "$fixture_dir"
mkdir "$fixture_dir/source"
cp src-tauri/src/ssh/setup_*.py "$fixture_dir/source/"
cp tests/fixtures/setup-*-vm.py tests/fixtures/setup-vm-boot.py "$fixture_dir/"
docker run -d --name vps-pilot-setup-fixture --label org.vps-pilot.fixture=true   --memory 4g --cpus 3 -v "$fixture_dir:/fixture"   -v "$fixture_dir/source:/source:ro" vps-pilot-setup-fixture   python3 -u /fixture/setup-vm-boot.py
```

Wait for `Disposable Debian VM ready` in container logs. The boot driver downloads
and checksum-checks a Debian 12 arm64 cloud image, generates ephemeral SSH keys,
and starts a 24 GiB QEMU guest with systemd. SSH ports are exposed only within the
container; Docker publishes no host ports. Initial host-key acceptance is confined
to this generated local guest; subsequent requests require its pinned identity.

On a fresh guest, run **one** security path: `setup-security-vm.py` tests timed
recovery and success; `setup-security-socket-vm.py` expects socket activation;
`setup-security-reboot-vm.py` exercises reboot recovery and socket activation after
the first security success. Read each script's starting-state assertions. Start
from a new fixture directory for a different sequence. After successful migration,
`setup-stacks-vm.py` installs Docker and Dokploy through the hardened guest port.
`setup-wrapper-vm.py` then tests the actual sudo wrapper and both checkpoint
messages with another SSH-only apply (existing Docker networking is preserved).
Copy each selected script into the container or execute its `/fixture/` path.
`setup-user-tools-integration.py` runs in a disposable Debian container with a
`fixture` user and sudo/runuser prerequisites; it must never run on the host.

Observed on Debian 12 arm64: all eight user-tool installers and repeat-install
skips; Docker engine/Compose; Dokploy services, proxy and loopback dashboard;
interrupted platform retry; key/sudo verification; SSH/UFW migration, client-loss
rollback, real reboot recovery and socket activation. LazyVim plugin hydration,
PM2 boot startup, other OS/CPU combinations and native WebKit rendering remain
outside those claims. No important VPS was contacted.

After validation, stop/remove the exact fixture container, then remove its private
`fixture_dir` (including generated keys and disks). Never run global Docker prune.
The test tools/image may be retained for reuse.

### PM2 deployment adapter

Stage `src-tauri/src/ssh/pm2_*.py` plus `pm2-integration.py` as `test.py` in a private
local `/tmp` directory. Build `pm2.Containerfile` as `vps-pilot-pm2-fixture` and run:

```sh
docker run --rm --network none --label org.vps-pilot.fixture=true \
  -v /tmp/vps-pilot-pm2-fixture:/source:ro vps-pilot-pm2-fixture \
  python3 -B /source/test.py
```

The fixture requires an unprivileged Docker guest. It starts a real PM2 6.0.14
process, runs the bundled adapters, checks ordered commands and restart/online
verification, failed-step short circuit, process identity mismatch, recent logs
and interrupted child-group termination. It never contacts a VPS. Tested Debian
12 arm64 / Node 24; other environments are not implied certified. Browser coverage
checks shared workflow persistence, server bindings and pause/skip batch behavior;
native tests check bounded typed input and SQLite compare-and-swap. These do not
promise transactional Git/database rollback or HTTP application health. A deliberate
retry reruns the full workflow; commands must not contain saved secrets. Each step
gets the project cwd and a new Bash process; use explicit commands rather than
relying on `cd`/`export` persisting between steps. No automatic connections or sudo
passwords. Stop after current prevents subsequent deployments, without killing a
migration in progress. SSH loss/timeouts can leave an uncertain remote outcome;
inspect before manually retrying. Output remains in bounded workspace memory.

### Caddy proxy adapter

`python3 -B tests/fixtures/proxy.test.py` runs seven local policy tests without
contacting a server or changing services. Native `proxy::tests` cover typed
manager/operation allowlists and snapshot handling; existing SSH approval tests
cover the shared single-use, connection/revision-bound sudo protocol.

`proxy-vm.py` requires a root Docker container, a marked disposable Debian VM
booted by `setup-vm-boot.py`, its generated `/fixture/key` and pinned known_hosts.
Stage the bundled `src-tauri/src/ssh/proxy.py` as `/fixture/proxy.py`, stage
`proxy-vm.py` in that directory and run it inside the fixture tools container.
Use only the generated loopback VM. It installs distro Caddy and modifies only
that guest's `/etc/caddy/Caddyfile` and a fixture directory under `/srv`. It checks
root/unprivileged snapshot consistency, real reload/restart and invocation IDs,
static HTTP responses, updates visible without reload, invalid config preventing
reload, and preservation of a mode-0600 Caddyfile.save. Stop/remove the exact
fixture container and delete its private keys/disks afterward. Never use a client
or important VPS for this fixture. Debian 12 arm64 is the observed environment;
other systemd/distribution and native WebKit combinations require release QA.

Caddy management currently requires a standard active `caddy.service` running as
`caddy`, a trusted `/usr/bin/caddy`, matching file-based run/reload commands and
root-owned, non-writable service/config paths. Custom dropins, environment files,
command hooks, lifecycle dependents, API/resume mode, external imports and
unsafe configuration are refused. Configuration validation runs as `caddy`; only
the fixed systemctl action runs privileged after approval. The adapter never
writes config, site builds or TLS files. Generic Caddy/Nginx/Traefik service gates
stay protected; future proxy adapters need their own detection and safety tests.

### Project environment editor

The existing ignored `disposable_openssh_sftp_files_are_backed_up_stale_checked_and_connection_bound`
fixture now exercises the actual environment read/review/commit protocol as well:
missing .env creation, mode 0600, backup contents, stale revisions and mismatched
connection rejection. Use the same generated-key/pinned-fingerprint loopback SSH
fixture above. For Docker on macOS, publish SSH only on a loopback host port;
ensure the disposable authorized_keys is owned by its guest account (Docker cp
may preserve a macOS uid). No host home or real VPS is an integration target.

`env-model.test.ts` checks dotenv exports, quoted/multiline/literal values,
duplicates, malformed-input errors, source-span edits, CRLF and exact value
round trips. Browser cases cover paste preview, explicit replacement, duplicate
resolution, masked values, add/remove/save confirmation, no secret local-storage
persistence, mobile layout and clearing on visibility loss. The dotenv library
is used only through parse; its filesystem/process.env loading API is never called.
The browser build externalizes its unused Node-only imports; the exercised parsing
path remains browser-compatible. Native env operations never use a remote shell.

### Proxy workspace fixtures (2026-11-18)

`proxy-workspace.test.py` is daemon-free policy/CAS coverage. The system, Docker
and transport scripts require a disposable container plus the explicit
`/tmp/vps-pilot-proxy-disposable` marker containing `proxy-workspace-fixture`.
Never run them on a client VPS or the default production Docker daemon.
The Docker script requires a nested local Unix-socket daemon and a fixture image
named `vps-pilot-proxy-fixture:local` containing Python, Caddy, Nginx and Traefik.
The system script requires a private systemd PID-1 container with test ports
8091/8092/8093 and standard service units. Transport installs/removes a fixture-only
sudo rule and tests private stdin, NOPASSWD, prompted sudo and wrong-password paths.

Observed passing: Debian 12 arm64, Caddy 2.6.2, Nginx 1.22.1, Traefik 3.6.0,
Docker 29. Caddy/Nginx validators run on a private candidate; running HTTP responses
survive invalid candidates. Docker validators use read-only mounts plus private
scratch dirs (including Debian Nginx cache paths) and only the CHOWN capability for
Nginx's private cache ownership. Tests verify stale-save refusal, apply/restore,
real HTTP output, stopped Traefik recovery and protected backups. No claim of
upstream/TLS health verification or universal custom-service compatibility.

## Linux device authentication

Run `python3 tests/fixtures/linux-device-auth.py --context desktop-linux` with an
explicit local Unix-socket Docker context. The fixture compiles the production
PAM and app-password modules, creates a disposable non-root account, and checks correct/wrong
passwords, account expiry, root rejection and missing, writable or permissive PAM
policies. Its random password travels only on stdin; no host mounts, host account
changes or VPS connections are used. The container is removed on completion.

Linux development builds need `libpam0g-dev` and `libclang-dev` on Debian/Ubuntu
in addition to the existing Tauri dependencies. Runtime packages require PAM;
the app verifies the current OS user through `/etc/pam.d/login` without editing
that policy. Fingerprint-only and multi-step authentication are outside this
password flow. macOS/Windows builds keep their existing native provider.

### Application manager

`python3 tests/fixtures/applications.test.py` checks fixed requests, dependency
removal/upgrade refusal, receipt identity, stale confirmation and configuration
recovery without running host package operations.

`applications-integration.py` accepts only the explicit local Podman fixture names
`vps-pilot-applications-debian-test` and `vps-pilot-applications-alma-test`. Create
fresh rootless containers with no host mounts or published ports from the existing
Debian app-deploy fixture (with the `node` account) and `almalinux:9`, respectively.
Use root, a long-running sleep entrypoint, and bounded memory/PIDs/CPU. The test
changes packages/accounts/sudoers only inside these disposable fixtures. It
checks real root package and official Neovim install/remove on both distributions;
Debian additionally tests sudo and wrong passwords, installed reverse dependencies,
root LazyVim and recoverable configuration removal. Package metadata and official
artifacts require network access. In an intercepted-TLS test environment, copy only
the host's public CA bundle into the disposable image's system trust bundle; never
disable TLS verification or copy private keys. Remove the fixture containers with
`podman rm -fv` afterward. No important/client VPS or host package manager is used.

## Local MCP through Codex

On Linux x86-64 with Python 3 and Codex CLI installed, run from the repository root:

```sh
umask 022
cargo build --locked --manifest-path crates/vps-pilot-mcp/Cargo.toml
VPS_PILOT_MCP_FIXTURE_BIN="$PWD/crates/vps-pilot-mcp/target/debug/vps-pilot-mcp" \
  cargo test --locked --manifest-path src-tauri/Cargo.toml --lib \
  codex_mcp_disposable_ssh -- --ignored --nocapture
```

The fixture starts a disposable SSH server on loopback, verifies its host key
through the app's SSH service, and starts the same private bridge used by the
desktop. Its test-only authority approves a single synthetic profile. Codex runs
its native MCP client through app-server stdio with temporary configuration and
no model turn. The fixture neither launches the desktop window nor uses your
saved VPS profiles.

The recorded sequence includes `APP_LOCKED`, exact-alias lookup followed by an
overview, a known-ID overview in one call, `TARGET_UNAVAILABLE`, and
`INVALID_REQUEST` without reflecting the malformed parameter. Exactly two
fixed SSH commands are expected. Both successful overviews report 7,000 of
10,000 root bytes available and 4,096 of 8,192 memory bytes available, with an
age of 0–2 seconds. MCP Inspector also lists both tools while the bridge is
offline, and an offline read returns `APP_UNAVAILABLE`.

For a desktop smoke test, build the app with
`bun run tauri build --debug --no-bundle` and use a disposable SSH profile.
In **Settings → Local MCP access**, enter the absolute path to the companion
built above and enable it. The client configuration below registers only a
stdio server. Use absolute paths for both binaries and your private
`XDG_RUNTIME_DIR`; set a tool timeout long enough to complete the native review.

```toml
[mcp_servers.vps_pilot]
command = "/absolute/path/to/vps-pilot-mcp"
tool_timeout_sec = 70

[mcp_servers.vps_pilot.env]
VPS_PILOT_APP_EXE = "/absolute/path/to/src-tauri/target/debug/vps-pilot"
XDG_RUNTIME_DIR = "/run/user/1000"
```

The first tool call opens a pending review in Settings. Verify the shown
executable, select the disposable server, and approve read access. The grant
ends on revocation, app lock, socket disconnect, or after 15 minutes. Switching
focus with device lock enabled can return `APP_LOCKED`. The existing focus
policy is part of this test. Linux peer identity checks require kernel support
for `SO_PEERPIDFD` and refuse executables that are group- or world-writable.

### Desktop smoke test for locked overview and PM2

Start the synthetic SSH server in a separate terminal. It listens only on
loopback, prints its disposable credentials and host fingerprint, and stops
after 30 minutes or when interrupted.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib \
  desktop_mcp_fixture -- --ignored --nocapture
```

Add the printed profile as **Local SSH fixture**, verify its host fingerprint,
and connect. Use the matching app and plugin 0.2.0 as described in the
[local MCP guide](../../integrations/chatgpt/README.md). With separate PM2
consent, the fixture returns a truncated listing of 25 of 26 stopped processes
and a complete result for process ID 0. The one-shot review can read the same
fixture's disk and memory using its known opaque server ID.
