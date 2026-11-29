import type { NewApp } from "./app-deployment-model";
import type { ProxyFile, ProxyInstance } from "./proxy-workspace-types";
export function appDomainDraft(
  instance: ProxyInstance,
  app: NewApp,
  path: string,
  host: string,
  files: ProxyFile[],
) {
  if (!instance.editable || instance.labelRoutes)
    throw Error(
      "This route is owned by the proxy’s deployment or labels. Use its owning configuration.",
    );
  if (!app.domain || !/^[A-Za-z0-9.-]+$/.test(app.domain))
    throw Error("Save a valid app domain first.");
  if (!path.startsWith("/") || path.split("/").includes(".."))
    throw Error(
      "Choose an absolute configuration path within the detected proxy source.",
    );
  if (
    !/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])$/.test(
      host,
    )
  )
    throw Error(
      "Enter a reachable host address without a scheme or path. Put IPv6 addresses in brackets.",
    );
  if (
    instance.kind !== "system" &&
    /^(?:localhost(?:\.localdomain)?|.*\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::(?:1)?\])$/i.test(
      host,
    )
  )
    throw Error(
      "Container localhost is not the VPS host. Enter a host address reachable from this proxy’s network.",
    );
  if (
    files.some((file) =>
      file.content.toLowerCase().includes(app.domain.toLowerCase()),
    )
  )
    throw Error(
      "This domain already appears in the proxy configuration. Review its existing route first.",
    );
  const upstream = `http://${host}:${app.port}`;
  const existing = files.find((file) => file.path === path);
  if (existing && !existing.editable)
    throw Error("This configuration file is not editable.");
  if (instance.manager === "caddy") {
    if (path.endsWith(".json"))
      throw Error(
        "Choose an active Caddyfile or imported Caddy text file for this route.",
      );
    return {
      path,
      content: `${existing?.content ?? ""}\n${app.domain} {\n\treverse_proxy ${upstream}\n}\n`,
    };
  }
  if (existing)
    throw Error(
      "Choose a new included configuration file so existing routes are preserved.",
    );
  if (instance.manager === "nginx") {
    if (!path.endsWith(".conf")) throw Error("Choose an included .conf file.");
    return {
      path,
      content: `server {\n    listen 80;\n    server_name ${app.domain};\n    location / {\n        proxy_pass ${upstream};\n        proxy_set_header Host $host;\n        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto $scheme;\n    }\n}\n`,
    };
  }
  if (!/\.ya?ml$/.test(path))
    throw Error(
      "Choose a new YAML file in a watched Traefik dynamic directory.",
    );
  const key = `vps-pilot-${app.id}`;
  return {
    path,
    content: `http:\n  routers:\n    ${key}:\n      rule: ${JSON.stringify(`Host(\`${app.domain}\`)`)}\n      service: ${key}\n  services:\n    ${key}:\n      loadBalancer:\n        servers:\n          - url: ${JSON.stringify(upstream)}\n`,
  };
}
