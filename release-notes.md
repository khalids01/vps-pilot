# VPS Pilot 0.2.26

- Move existing stats layouts to the app footer, keeping collapse controls and the optional Top setting.
- Keep both VPS tabs and secondary tool tabs clear above modal backdrops, including at different zoom levels.
- Split two tools side by side with a draggable divider, swap and unsplit controls, and saved per-server layouts. Terminal sessions survive these layout changes.
- Move SSH connection counts and peers into the compact connection information dropdown, loading them only when opened.
- Suggest deployment parent directories, preview the full clone destination, and mark required fields with red asterisks.
- Create missing deployment parent folders during explicit repository preparation or deployment, without overwriting existing files or following symlinks.
