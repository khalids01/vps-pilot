# VPS Pilot 0.2.21

- Upgrade **Deploy new app** with GitHub deploy-key setup, repository cloning, optional clone folder names, example-based environment editing, and editable install/build commands.
- Save multiple app workflows and deploy selected apps sequentially through PM2, with port, process-name, and repository-ownership checks.
- Add **Server Info** with copyable A/AAAA DNS records, provider address overrides, and explicit DNS checks.
- Create reviewed app-domain configuration drafts for Nginx, Caddy, and Traefik, including local Docker and Podman proxies and upstream reachability checks.
- Keep generated-manager configurations protected and use the existing themed controls across desktop and narrow layouts.

Deployment command output is withheld to protect environment secrets. Real Podman integration testing covers rootless deployments; rootful Podman still requires separate VM certification.
