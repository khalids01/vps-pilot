# VPS Pilot private desktop plugin

Build the app and the stdio companion from the same checkout on Linux x86-64.
Use paths on the same machine where ChatGPT desktop and VPS Pilot run. The app
and companion need executable files that are writable only by their owners.
The native peer check uses Linux `SO_PEERPIDFD`.

From the repository root:

```sh
umask 022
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
