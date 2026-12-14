import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, Ellipsis } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { safeError } from "./api";
import { newApp } from "./app-deployment-model";
import { type NginxRoute, nginxRoutes } from "./nginx-routes";
import { appDomainDraft } from "./proxy-domain-model";
import type {
  ProxyFile,
  ProxyInstance,
  ProxyIntent,
} from "./proxy-workspace-types";

function caddyRoutes(files: ProxyFile[]): NginxRoute[] {
  return files.flatMap((file) => {
    // Recognize conventional top-level Caddyfile sites; leave other syntax to the editor.
    const sites = [];
    const blocks =
      /^([\w.:-]+(?:\/[\w.:-]+)*(?:[ ,]+[\w.:-]+(?:\/[\w.:-]+)*)*)[ \t]*\{[^\S\n]*\n([\s\S]*?)^\}[ \t]*(?:#.*)?$/gm;
    for (const match of file.content.matchAll(blocks)) {
      const addresses = match[1].split(/[\s,]+/);
      const domains = addresses.map((address) =>
        address.replace(/^https?:\/\//, ""),
      );
      if (domains.some((domain) => !validHost(domain))) continue;
      const destination = /^\s*reverse_proxy\s+([^\s{]+)/m.exec(match[2])?.[1];
      sites.push({
        file: file.path,
        start: /[{}]/.test(match[2]) ? undefined : match.index,
        end: /[{}]/.test(match[2]) ? undefined : match.index + match[0].length,
        domains: domains.join(" "),
        listen: match[1],
        location: "/",
        destination: destination ? `proxy_pass: ${destination}` : "See config",
        scheme: addresses.every((address) => address.startsWith("http://"))
          ? ("http" as const)
          : ("https" as const),
      });
    }
    return sites;
  });
}

const validHost = (host: string) =>
  host.length <= 253 &&
  host.includes(".") &&
  host
    .split(".")
    .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));

export function ProxyRouteList({
  instance,
  files,
  filter,
  busy,
  adding,
  onAddClose,
  onEdit,
  onReview,
  onCheckCertificate,
}: {
  instance: ProxyInstance;
  files: ProxyFile[];
  filter: string;
  busy: boolean;
  adding: boolean;
  onAddClose: () => void;
  onEdit: (path: string) => void;
  onReview: (intent: ProxyIntent, label?: string) => void;
  onCheckCertificate: (domain: string) => Promise<string>;
}) {
  const [view, setView] = useState<{ title: string; routes: NginxRoute[] }>();
  const [certs, setCerts] = useState<
    Record<string, { text: string; ok?: boolean }>
  >({});
  const [domain, setDomain] = useState("");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("");
  const [path, setPath] = useState("");
  const [included, setIncluded] = useState(false);
  const [error, setError] = useState("");
  const routes =
    instance.manager === "nginx"
      ? nginxRoutes(files)
      : instance.manager === "caddy"
        ? caddyRoutes(files)
        : [];
  const groups = new Map<string, NginxRoute[]>();
  for (const route of routes) {
    const names = [
      ...new Set(route.domains.split(/[\s·]+/).filter(validHost)),
    ].sort();
    const key =
      names.join(" ") ||
      (route.domains.startsWith("Default host")
        ? "Default site"
        : route.domains);
    const group = groups.get(key) ?? [];
    const canonical =
      files.find((file) => file.path === route.file)?.target ?? route.file;
    if (
      !group.some(
        (item) =>
          item.start === route.start &&
          item.end === route.end &&
          item.location === route.location &&
          item.destination === route.destination &&
          (files.find((file) => file.path === item.file)?.target ??
            item.file) === canonical,
      )
    )
      groups.set(key, [...group, route]);
  }

  async function checkCertificate(name: string) {
    setCerts((old) => ({ ...old, [name]: { text: "Checking…" } }));
    try {
      const text = await onCheckCertificate(name);
      setCerts((old) => ({ ...old, [name]: { text, ok: true } }));
    } catch (failure) {
      setCerts((old) => ({
        ...old,
        [name]: { text: safeError(failure), ok: false },
      }));
    }
  }

  function add() {
    setError("");
    try {
      const number = Number(port);
      if (
        !validHost(domain) ||
        !Number.isInteger(number) ||
        number < 1 ||
        number > 65535
      )
        throw Error("Enter a hostname and a port from 1 to 65535.");
      const configured = instance.roots.find((root) => root.directory);
      const destination =
        path.trim() ||
        (instance.manager === "caddy"
          ? files.find((file) => file.path.endsWith("/Caddyfile"))?.path
          : configured && `${configured.host}/conf.d/${domain}.conf`);
      if (!destination) throw Error("Choose the active configuration path.");
      const draft = appDomainDraft(
        instance,
        { ...newApp(""), name: domain, domain, port: number },
        destination,
        host.trim(),
        files,
      );
      onAddClose();
      onReview(
        {
          operation: "save",
          ...draft,
          revision:
            files.find((file) => file.path === destination)?.revision ??
            "missing",
        },
        `Add ${domain}`,
      );
    } catch (failure) {
      setError(safeError(failure));
    }
  }

  return (
    <section className="space-y-3" aria-label="Proxy routes">
      <h2 className="text-sm font-semibold">Routes</h2>
      {error && !adding && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5">URL</th>
              <th className="px-4 py-2.5">Upstream</th>
              <th className="px-4 py-2.5">SSL</th>
              <th className="px-4 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {[...groups]
              .filter(([key, group]) =>
                `${key} ${group.map((item) => item.destination).join(" ")}`
                  .toLowerCase()
                  .includes(filter.trim().toLowerCase()),
              )
              .map(([key, group]) => {
                const first = group[0];
                const name = key.split(" ")[0];
                const https = group.some(
                  (item) =>
                    item.scheme === "https" ||
                    /\b(?:ssl|quic)\b/.test(item.listen),
                );
                const url = validHost(name)
                  ? `${https ? "https" : "http"}://${name}`
                  : "";
                const upstreams = [
                  ...new Set(
                    group
                      .filter((item) =>
                        /^(?:proxy_pass|fastcgi_pass|grpc_pass|uwsgi_pass|Site files):/.test(
                          item.destination,
                        ),
                      )
                      .map((item) =>
                        item.destination.replace(
                          /^[^:]+: (?:https?:\/\/)?/,
                          "",
                        ),
                      ),
                  ),
                ];
                const file = files.find((item) => item.path === first.file);
                const editable = !!file?.editable && instance.editable;
                const spans = [
                  ...new Map(group.map((item) => [item.start, item])).values(),
                ].sort((a, b) => (b.start ?? 0) - (a.start ?? 0));
                const deletable =
                  editable &&
                  !!url &&
                  group.every(
                    (item) =>
                      item.file === file?.path &&
                      item.domains.split(/[\s·]+/).every(validHost) &&
                      item.start !== undefined &&
                      item.end !== undefined,
                  );
                const canRequest =
                  deletable &&
                  instance.manager === "caddy" &&
                  !https &&
                  spans.length === 1 &&
                  first.listen === `http://${name}` &&
                  !files.some(({ content }) =>
                    /^\s*auto_https\s+(?:off|disable_certs|disable_redirects|ignore_loaded_certs)/m.test(
                      content,
                    ),
                  );
                const cert = certs[name];
                return (
                  <tr key={key} className="border-t hover:bg-muted/20">
                    <th scope="row" className="px-4 py-2.5 font-medium">
                      {url ? (
                        <a
                          href={url}
                          className={`whitespace-nowrap hover:underline ${https ? "text-primary" : "text-red-400"}`}
                          onClick={(event) => {
                            event.preventDefault();
                            void openUrl(url).catch((failure) =>
                              setError(safeError(failure)),
                            );
                          }}
                        >
                          {url}
                        </a>
                      ) : (
                        key
                      )}
                      {url && key.includes(" ") && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          +{key.split(" ").length - 1}
                        </span>
                      )}
                    </th>
                    <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                      {upstreams[0] ?? "—"}
                      {upstreams.length > 1 && ` +${upstreams.length - 1}`}
                    </td>
                    <td className="px-4 py-2.5 text-xs" title={cert?.text}>
                      {cert?.ok ? (
                        <span className="inline-flex items-center gap-1 text-green-500">
                          <Check className="size-3.5" /> Verified
                        </span>
                      ) : https && url ? (
                        cert && cert.ok === undefined ? (
                          <span role="status">Checking…</span>
                        ) : (
                          <Button
                            size="xs"
                            variant="ghost"
                            className={
                              cert?.ok === false
                                ? "text-destructive"
                                : "text-muted-foreground"
                            }
                            onClick={() => void checkCertificate(name)}
                          >
                            {cert?.ok === false
                              ? "Retry SSL check"
                              : "Check SSL"}
                          </Button>
                        )
                      ) : (
                        <span className="text-muted-foreground">HTTP only</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Menu>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={`Actions for ${name}`}
                              disabled={busy}
                            />
                          }
                        >
                          <Ellipsis />
                        </MenuTrigger>
                        <MenuContent>
                          <MenuItem
                            onClick={() =>
                              setView({ title: key, routes: group })
                            }
                          >
                            View
                          </MenuItem>
                          <MenuItem
                            disabled={!editable}
                            onClick={() => onEdit(first.file)}
                          >
                            Edit
                          </MenuItem>
                          {https && url && (
                            <MenuItem
                              onClick={() => void checkCertificate(name)}
                            >
                              Check certificate
                            </MenuItem>
                          )}
                          {canRequest && file && (
                            <MenuItem
                              onClick={() => {
                                const start = first.start ?? 0;
                                const content =
                                  file.content.slice(0, start) +
                                  name +
                                  file.content.slice(
                                    start + first.listen.length,
                                  );
                                onReview(
                                  {
                                    operation: "save",
                                    path: file.path,
                                    revision: file.revision,
                                    content,
                                  },
                                  `Request SSL for ${name}`,
                                );
                              }}
                            >
                              Request SSL & redirect HTTP
                            </MenuItem>
                          )}
                          <MenuItem
                            disabled={!deletable}
                            onClick={() => {
                              if (!file) return;
                              let content = file.content;
                              for (const span of spans)
                                content =
                                  content.slice(0, span.start) +
                                  content.slice(span.end);
                              onReview(
                                {
                                  operation: "save",
                                  path: file.path,
                                  revision: file.revision,
                                  content,
                                },
                                `Delete ${key}`,
                              );
                            }}
                          >
                            Delete
                          </MenuItem>
                        </MenuContent>
                      </Menu>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
        {!groups.size && (
          <p className="p-4 text-sm text-muted-foreground">
            No routes found in the readable configuration.
          </p>
        )}
      </div>
      <Dialog
        open={!!view}
        onOpenChange={(open) => {
          if (!open) setView(undefined);
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-auto">
          <DialogHeader>
            <DialogTitle>{view?.title}</DialogTitle>
            <DialogDescription>
              Listeners, destinations and configuration sources
            </DialogDescription>
          </DialogHeader>
          {view?.routes.map((item) => (
            <div
              key={JSON.stringify(item)}
              className="space-y-1 border-b pb-2 text-sm"
            >
              <p>
                {item.listen} · {item.location}
              </p>
              <p>{item.domains}</p>
              <p>{item.destination}</p>
              <button
                type="button"
                className="break-all text-left text-xs text-primary hover:underline"
                onClick={() => {
                  onEdit(item.file);
                  setView(undefined);
                }}
              >
                {item.file}
              </button>
            </div>
          ))}
          {instance.manager === "caddy" && (
            <p className="text-xs text-muted-foreground">
              Caddy manages renewal for certificates issued through automatic
              HTTPS.
            </p>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          if (!open) {
            setError("");
            onAddClose();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add route</DialogTitle>
            <DialogDescription>{instance.name}</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm" htmlFor="route-domain">
            Domain
            <Input
              id="route-domain"
              value={domain}
              onChange={(e) => setDomain(e.target.value.trim().toLowerCase())}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1 text-sm" htmlFor="route-host">
              Upstream host
              <Input
                id="route-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm" htmlFor="route-port">
              Port
              <Input
                id="route-port"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
          </div>
          <label className="grid gap-1 text-sm" htmlFor="route-path">
            Configuration path
            <Input
              id="route-path"
              value={path}
              placeholder="Use default location"
              onChange={(e) => setPath(e.target.value)}
            />
          </label>
          <label
            className="flex items-center gap-2 text-sm"
            htmlFor="route-included"
          >
            <Checkbox
              id="route-included"
              checked={included}
              onCheckedChange={(value) => setIncluded(!!value)}
            />
            This configuration is loaded by the selected proxy
          </label>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onAddClose}>
              Cancel
            </Button>
            <Button disabled={!included || busy} onClick={add}>
              Review route
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
