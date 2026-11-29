# VPS Pilot 0.2.23

- Execute PM2 runtime/package-manager commands with an explicit interpreter and verify executable, arguments and process identity.
- Verify listeners across all runtime threads, including worker-spawned children, and allow up to 60 seconds for startup with three consecutive healthy checks.
- Report crashes, exit codes, wrong ports and fixed startup-error categories without exposing application logs or secrets.
- Stop only the verified workflow-owned process after failed startup, retain its registration for an explicit retry, and refresh the process list after failures.
