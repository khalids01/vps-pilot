# New application deployments — 2026-11-29

User-authorized increment: upgrade New app into Deploy new app; save multiple
per-server GitHub JS application workflows, run selected/all sequentially, use
existing PM2-style execution tabs, and provide copyable DNS records on Server Info.
Keep the existing project-edit and redeployment flows.

Implementation order:
1. Native typed storage, one-use connection-bound reviews, dedicated repository
   deploy keys and strict GitHub host verification; safe clone/preflight/run adapter.
2. Compact deployment modal and saved workflow list, repository preparation,
   example-based secret environment editing, sequential runs and PM2 refresh.
3. Server Info address/DNS table, DNS checks and proxy-owned domain configuration
   handoff. Detect host/Docker/Podman ownership without changing manager-generated
   files. Container localhost must never be suggested as a host upstream.
4. Disposable adapter/browser checks, frontend/Rust checks, and isolated commits.

Keys remain on the VPS in an owner-only app namespace. Only public keys leave it.
No SSH config/global Git edits, credentials in URLs, secret persistence, silent
folder overwrites, automatic privilege escalation, migration retry or important
VPS testing. Existing environment/proxy single-use reviews stay in force. Runtime
port checks are observations and cannot prevent races with external operators.
Persist workflow metadata and domain intent, not successful-deployment claims.
Existing uncommitted project changes predate this increment and must be preserved
and excluded from its commits.

## Implemented

- New app is now Deploy new app, with a three-step themed modal. Repository-only
  key generation/access testing comes before destination/runtime requirements.
- Dedicated Ed25519 keys and GitHub HTTPS-authenticated host-key metadata stay in
  owner-only remote app metadata. Repository-local Git configuration selects the
  key for later pulls; global Git/SSH settings are unchanged.
- Clone preparation discovers bounded example-file paths and lockfiles. The
  existing masked environment editor creates a reviewed owner-only env file from
  a selected example, including nested/custom project locations. Secrets remain
  on the VPS; saved definitions contain only paths and non-secret commands.
- New per-server workflows use versioned typed SQLite storage with stale-write
  protection. Selection/all-app batches use existing sequential execution tabs.
  Host listeners, accessible Docker/Podman reservations, PM2 names, destination
  ownership and launch identity are rechecked; socket ownership follows the PM2
  process tree. Only the app's own process gets a port exemption on redeploy.
- Server Info provides hostname/system/interface addresses, editable provider/NAT
  DNS targets, A/AAAA records, individual copy buttons and a zone-format Copy all.
  Resolver observations are separate from HTTP/proxy/TLS status.
- Proxy file editing supports local rootful/account Podman as well as host services
  and Docker. Rootless actions stay with the authenticated account; rootful work
  retains explicit sudo approvals. Per-account private backups and operation locks
  complement the existing root proxy lock. Known generated-manager deployments,
  label routes, API/resume sources and unsafe mounts are not overwritten.
- Saved app domains can create route drafts in the selected proxy editor. The user
  confirms the file is included/watched, tests HTTP reachability from that exact
  proxy network, reviews the diff and applies through existing validators/backups.
  Container loopback is rejected for a host PM2 app. Nginx/Traefik templates retain
  the existing TLS/entrypoint setup; the UI states their limits explicitly.

## Verification and limits

Offline real Git/SSH-key tests cover key reuse/modes, symlinks, clone publication,
no-overwrite/ownership and bounded example discovery. A disposable rootless Podman
Debian 12/Node 24/PM2 6.0.14 container covers initial deployment, npm child-process
socket ownership, redeploy, name/port conflicts, failure stop, missing/owner-only
env files and suppressed secret output. PM2 requires ps/procps to manage runtime
child processes; preflight checks it before deployment.

Real disposable rootless Podman Caddy 2, Nginx stable Alpine and Traefik 3 proxies
cover detection, identities, editable directory binds, invalid candidate rejection
(Caddy/Nginx), atomic save, backup, reload/restart and stale/explicit restore. The
extension retains the existing host/Docker isolation, CAS and approval behavior.
Rootful Podman follows the shared container adapter and sudo transport; this
increment's real Podman integration runs are rootless, not rootful VM certification.

New browser tests cover repository-first key setup, clone/example env, no secret
workflow persistence, saved workflows, sequential failure continuation, failed-save
retry, DNS copying/checking and Podman domain-draft/network review. Existing PM2,
proxy and environment tests remain relevant regression coverage. Desktop/narrow
screenshots were visually inspected. No important/client VPS was contacted.

Package output is intentionally suppressed because arbitrary install/build scripts
can print environment secrets; progress, commands, timing and exit codes remain
visible. Failure does not undo successful migrations or kill unrelated processes.
Port checks cannot exclude external-administrator races or inspect another user's
rootless container engine. Saved workflows/domain records are intent, not proof of
a running deployment, DNS propagation, HTTP health or certificate validity.


## GitHub access correction — 2026-11-29

The 64 KiB `/meta` response bound rejected GitHub's large IP-range metadata before
repository authentication. Bound the response at 2 MiB, project/validate only SSH
keys, refuse redirects/TLS failures and atomically publish owner-only trust files.
Reuse valid cached keys; repair incomplete app-owned cache content only via
verified HTTPS. Never replace a valid cached key after SSH host verification fails.

Access failures now distinguish API throttling, missing deploy keys, key rejection,
repository authorization, TLS, DNS and network errors using fixed messages without
raw helper output. Empty Git repositories are accessible even without HEAD. Disable
interactive credential-helper prompts, bound native access operations at two
minutes and clear stale UI verification after a failed retest.

Offline regressions cover large/oversized/invalid metadata, cached trust, stale
writes, missing keys, unsafe paths and redacted errors. An isolated rootless
OpenSSH/Git fixture verifies the complete oversized-metadata → SSH authentication
→ empty-repository test → clone → later repository-local Git access path, rejects
an unauthorized key and refuses an actual server host-key mismatch. A separate
read-only check verifies a public GitHub HTTPS repository without credentials.
No important VPS or private GitHub repository was accessed for testing.


## PM2 startup correction — 2026-11-29

Use explicit direct execution for runtime/package-manager binaries and verify the
actual PM2 executable, interpreter and arguments. Track the PM2 registration's
creation timestamp in new ownership records; older records remain compatible.
Read child lists for every process thread, with bounded process/thread traversal,
so worker-spawned listeners are included without exempting unrelated listeners.
Require three consecutive healthy checks within 60 seconds instead of 15 seconds.
A crash/restart or readiness failure stops only the freshly revalidated owned
numeric PM2 ID, retains its registration and marker, and requires explicit retry.
Never stop by name, namespace or all; refuse cleanup if ownership/identity changed.
Startup errors project only fixed categories, status, numeric exit codes and owned
ports. A bounded read of a regular owner-owned PM2 error log within PM2_HOME/logs
can add a fixed hint; no raw log text or environment contents cross IPC. The UI
reviews failed-startup behavior and refreshes PM2 inventory even after failure.

Real isolated Bun/TypeScript and Node/PM2 fixtures cover multiple apps, redeploy,
startup beyond 15 seconds, crashes, wrong ports, stopped registration retry,
occupied-port rejection, worker-thread child ownership and secret suppression.
Offline tests cover identity replacement, lost ownership, numeric-ID-only stop,
readiness stability and safe log classification. No important VPS was contacted.


## Inline workflow environment values — 2026-11-29

Workflow Setup now embeds the shared environment editor directly: actual key/value
inputs and an open bulk dotenv paste area, rather than a filename-only entry and
separate nested dialog. Users can draft values before cloning; repository
preparation merges those draft values with the selected template/existing file.
Repository/Setup navigation preserves the in-memory editor. Unsaved changes block
final workflow review. The default destination becomes .env when values are entered.
Save still uses the existing connection-bound SFTP review/commit, 0600 permissions,
protected backups and stale-file checks. Values never enter workflow persistence.
The existing standalone Manage env dialog keeps its original controls.
