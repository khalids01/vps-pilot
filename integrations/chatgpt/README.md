# VPS Pilot local MCP

Build the app and the stdio companion from the same checkout on Linux x86-64.
Use paths on the same machine where ChatGPT desktop and VPS Pilot run. The app
and companion need executable files that are writable only by their owners.
The native peer check uses Linux `SO_PEERPIDFD`.

From the repository root:

```sh
umask 022
mkdir -p "$HOME/.local/share"
bun install --frozen-lockfile
bun run tauri build --debug --no-bundle
cargo build --locked --manifest-path crates/vps-pilot-mcp/Cargo.toml

python3 integrations/chatgpt/package.py \
  --output "$HOME/.local/share/vps-pilot-marketplace" \
  --app-exe "$PWD/src-tauri/target/debug/vps-pilot" \
  --companion "$PWD/crates/vps-pilot-mcp/target/debug/vps-pilot-mcp"
```

The output's parent directory must exist. Choose a fresh output path when
rebuilding the package. The package copies the companion into the plugin and
records the canonical app executable and current private `XDG_RUNTIME_DIR` in
the generated MCP config. Keep the app
and the package on mutually compatible builds. The private wire protocol rejects
version mismatches.

## Personal marketplace registration

1. For a new personal marketplace, copy the generated
   `.agents/plugins/marketplace.json` to `~/.agents/plugins/marketplace.json`.
   Change the VPS Pilot entry's `source.path` to
   `./.local/share/vps-pilot-marketplace/plugins/vps-pilot`, or the corresponding
   path relative to your home directory. If you already have a marketplace,
   merge only that entry and keep the existing marketplace name and entries.
2. Restart ChatGPT desktop. In **Plugins Directory**, select your personal
   marketplace and install **VPS Pilot**. Use a local chat. During a plugin-only
   smoke test, keep any direct `vps_pilot` MCP registration disabled to avoid
   duplicate tools.
3. Start the same VPS Pilot executable used during packaging. In
   **Settings → Local MCP access**, select the companion in the installed
   plugin cache. The local cache path is
   `~/.codex/plugins/cache/<marketplace-name>/vps-pilot/<installed-version>/bin/vps-pilot-mcp`.
   The host may use the package version or `local` for that directory.
   Enable access, call `servers_list`, then approve the disposable profile in
   VPS Pilot. In an unpacked development run, use the binary actually launched
   by the host, since pairing verifies its executable identity.
4. Verify `servers_list` and `server_overview` with a disposable SSH profile.
   Selecting another window still triggers the existing focus-loss lock when
   enabled. If the app locks, the call returns `APP_LOCKED`.

This package uses a local subprocess and the app's private Unix socket. It has
no hosted dependencies at runtime. Tauri release packaging is independent.
For updates, disable local access first, rebuild from matching sources, refresh
the plugin installation, and enable access for the new cached executable.

[OpenAI local plugin packaging and personal marketplaces](https://developers.openai.com/plugins/build/plugins)

## Direct Codex CLI setup

Build both binaries as above. From the repository root:

```sh
codex mcp add vps_pilot \
  --env "VPS_PILOT_APP_EXE=$PWD/src-tauri/target/debug/vps-pilot" \
  --env "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR" \
  -- "$PWD/crates/vps-pilot-mcp/target/debug/vps-pilot-mcp"
codex mcp list
```

Open the matching VPS Pilot executable. In **Settings → Local MCP access**,
enter the absolute path to the directly built companion and enable access.
Start a new Codex session, request an exact alias lookup, and approve only the
disposable server in VPS Pilot. The companion path must match the executable
your client starts. Disable local MCP before switching between the direct
binary and the plugin cache copy.

## Availability and updates

Keep VPS Pilot open and the profile connected through the app. Access defaults
off after app restart. A grant expires after 15 minutes and ends on revoke,
app lock, or companion disconnect. If focus loss locks the app, the client
returns `APP_LOCKED`. Unlock in VPS Pilot and approve a fresh session when
appropriate.

- `APP_UNAVAILABLE` means check that the registered app executable is open,
  local access is enabled, and both endpoints use the same private runtime directory.
- `APPROVAL_REQUIRED` means review the pending request in VPS Pilot Settings.
- `DISCONNECTED` means connect the target in VPS Pilot.
- `UPDATE_REQUIRED` means rebuild both binaries from the same checkout.
  Disable MCP first, then regenerate the local plugin package and update only
  its marketplace entry. Refresh or reinstall the plugin and restart the
  client. For direct stdio, update the registration if either path changed.
  Start the matching app and enable access for the current companion path.

## Revoke or remove

Select **Revoke access** in VPS Pilot Settings to end a session, or **Disable
local MCP** to stop the bridge.

- **Personal marketplace:** Uninstall VPS Pilot in the desktop Plugins Directory
  or run `codex plugin remove vps-pilot@vps-pilot-local`, using your marketplace
  name. To remove the listing, remove only the VPS Pilot entry from
  `~/.agents/plugins/marketplace.json` and restart the desktop app.
- **Direct stdio:** Run `codex mcp remove vps_pilot`, or remove its server table
  and nested settings if you configured it by hand. Restart Codex and verify
  with `codex mcp list`.

These steps preserve VPS Pilot profiles, saved credentials, and SSH settings.

## PM2 status and locked overview smoke test

Use matching builds and the plugin package at version 0.2.0. With a connected
disposable profile, select **Also share PM2 process status** in the normal
pairing review. Resolve the profile by alias, then call `pm2_status` with its
ID. A running daemon can report a stopped process. A missing daemon is
reported separately and will stay stopped. Inventory is capped at 25 matches
and includes the total and truncation status. PM2 reads have no one-shot
locked approval.

For locked overview testing, use an approved session with app lock enabled.
If focus loss blocks initial pairing, issue the first request from a delayed
local client while VPS Pilot is open and unlocked, then approve it inside
VPS Pilot. With the known ID in that same session, arm **Review next read** in
Settings, switch to the client, and ask for disk or memory. Return within
30 seconds, unlock in VPS Pilot, and approve the shown scope. See the
[locked-read fixture](../../tests/fixtures/locked-read-review.md) for details.
