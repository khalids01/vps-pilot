# Workspace upgrades — 2026-11-30

User-authorized scope: compact connection actions; terminal modal layering;
per-VPS secondary tool tabs; movable/collapsible stats; safe custom proxy discovery.

Connection icons retain accessible names and tooltips. Dockview has an isolated
stacking context below shared dialogs, including split sashes and drag overlays.
Tool tabs persist only allowlisted tool IDs per server. Switching/closing tool tabs
keeps already-open components, terminals and work alive. Stateful-tool close reviews
explain this behavior; ending sessions stays explicit in their own controls. Tool
selection from sidebars/palette and restoration keeps the selected tab reachable.
Proxy file drafts survive tool switching; pending approvals are canceled. Identity
changes and app hiding retain existing secret-clear boundaries.

Stats placement/collapse are typed SQLite settings, with legacy defaults. The
existing command-footer hosts a React portal from the same metrics context, so no
second sampler or data stream is created. Top and footer use shared themed controls.

Proxy discovery is an on-demand bounded read of web-port listeners, executable and
configuration arguments/working directories, systemd and local engine bind mounts.
Socket ownership and process start identity are rechecked; ports are evidence, not
proof that a process is a proxy. The listener probe does not scan broad process/filesystem trees or read process environments.
Explicit file/directory hints report existing managed matches or unverified ownership.
Nonstandard executables/config locations remain read-only: no validator provisioning,
save, restore, reload or restart. Generated-manager and API/resume guards remain.
Existing standard proxy configurations retain validation/CAS/backup protections.

Verification: JS preference/layout tests, Rust legacy-setting/persistence and native
policy tests, four new browser regressions plus existing terminal/fleet/sidebar/env
flows, and real rootless Caddy/Nginx/Traefik integration. A separate network-none
container reproduces Caddy serving port 80 from /var/www/caddy and proves detection
without changing the live process or file. No important VPS was contacted. Tests
use isolated disposable containers; temporary preview servers are stopped.
