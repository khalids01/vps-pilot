# VPS Pilot 0.2.22

- Fix GitHub repository access testing when GitHub’s public host-key metadata exceeds 64 KB, while keeping a bounded download and strict SSH host verification.
- Show clear errors for missing or rejected deploy keys, API rate limits, TLS/DNS problems and blocked GitHub connections. Deploy-key access does not require GitHub account login inside VPS Pilot.
- Accept accessible empty repositories and repair interrupted app-owned host-key caches safely.
- Clear previously verified access after a failed retest and bound access checks separately from long deployments.
