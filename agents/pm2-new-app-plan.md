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
