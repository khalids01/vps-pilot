# VPS Pilot 0.2.25

- Replace connection actions with compact Info, Edit and Disconnect icons with hover/focus labels.
- Keep terminal split handles and drag layers beneath dialogs.
- Add persistent secondary tool tabs within each VPS, with keyboard navigation and safe close behavior that preserves sessions and running work.
- Add top/footer stats placement and icon collapse in Settings. Footer stats share the existing command bar and use the same sampler.
- Discover web-port owners and nonstandard proxy configuration locations, including Caddy working-directory files and custom Docker/Podman mounts. Allow an explicit configuration-location hint.

Nonstandard or unverified proxy deployments remain read-only. Discovery never moves files, reloads services, or grants mutation permissions from a path or port alone.
