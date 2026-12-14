import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type AppDocument, useAppWorkflows } from "./app-deployment-model";
import { appDomainDraft } from "./proxy-domain-model";
import type { ProxyFile, ProxyInstance } from "./proxy-workspace-types";

export function ProxyDomainRoute({
  routeAppIds,
  profileId,
  instance,
  files,
  busy,
  onDraft,
  onTest,
  upstream,
}: {
  routeAppIds?: string[];
  profileId: string;
  upstream?: { host: string; port: number; status: number };
  onTest: (host: string, port: number) => void;
  instance: ProxyInstance;
  files: ProxyFile[];
  busy: boolean;
  onDraft: (draft: { path: string; content: string; appId: string }) => void;
}) {
  const workflows = useAppWorkflows();
  const apps = (
    JSON.parse(workflows.data ?? '{"apps":[]}') as AppDocument
  ).apps.filter(
    (app) =>
      app.profileId === profileId &&
      app.domain &&
      (!routeAppIds || routeAppIds.includes(app.id)),
  );
  const [open, setOpen] = useState(false);
  const [appId, setAppId] = useState("");
  const [path, setPath] = useState("");
  const [host, setHost] = useState(
    instance.kind === "system" ? "127.0.0.1" : "",
  );
  const [included, setIncluded] = useState(false);
  const [error, setError] = useState("");
  if (!apps.length) return null;
  const app = apps.find((app) => app.id === appId);
  function choose(id: string) {
    setAppId(id);
    setIncluded(false);
    setError("");
    const app = apps.find((app) => app.id === id);
    const root = instance.roots.find((root) => root.directory);
    if (!root || !app) return;
    const active = files.find((file) => file.path.endsWith("/Caddyfile"));
    setPath(
      instance.manager === "caddy"
        ? (active?.path ?? `${root.host}/Caddyfile`)
        : instance.manager === "nginx"
          ? `${root.host}/conf.d/vps-pilot-${app.name}.conf`
          : `${root.host}/dynamic/vps-pilot-${app.name}.yml`,
    );
  }
  return (
    <div className="border-b p-3">
      <Button
        size="sm"
        variant="outline"
        disabled={busy || !instance.editable || !!instance.labelRoutes}
        onClick={() => {
          setOpen(!open);
          if (!appId && apps[0]) choose(apps[0].id);
        }}
      >
        Add app domain
      </Button>
      {open && (
        <div className="mt-4 space-y-3">
          <Select
            value={appId}
            onValueChange={(value) => {
              if (value) choose(value);
            }}
          >
            <SelectTrigger aria-label="App domain">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {apps.map((app) => (
                <SelectItem key={app.id} value={app.id}>
                  {app.domain} · {app.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="grid gap-3 sm:grid-cols-2">
            <label
              className="grid gap-2 text-sm"
              htmlFor={`domain-path-${instance.id}`}
            >
              Configuration path
              <Input
                id={`domain-path-${instance.id}`}
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
            </label>
            <label
              className="grid gap-2 text-sm"
              htmlFor={`domain-host-${instance.id}`}
            >
              Upstream host · port {app?.port ?? "—"}
              <Input
                id={`domain-host-${instance.id}`}
                value={host}
                placeholder={
                  instance.kind === "podman"
                    ? "Host address reachable from Podman"
                    : "Host address reachable from this proxy"
                }
                onChange={(e) => setHost(e.target.value)}
              />
            </label>
          </div>
          <label
            className="flex items-start gap-2 text-xs text-muted-foreground"
            htmlFor={`domain-included-${instance.id}`}
          >
            <Checkbox
              id={`domain-included-${instance.id}`}
              checked={included}
              onCheckedChange={(value) => setIncluded(!!value)}
            />
            {instance.manager === "traefik"
              ? "This file is in a directory watched by Traefik’s file provider."
              : "This file is loaded by the active proxy configuration."}
          </label>
          <p className="text-xs text-muted-foreground">
            Creates an editable draft for review.{" "}
            {instance.kind !== "system"
              ? "Confirm the app binds to an address reachable from this container; container localhost cannot reach a host PM2 app. "
              : ""}
            {instance.manager === "nginx"
              ? "This template adds HTTP routing; TLS needs your existing certificate setup."
              : instance.manager === "traefik"
                ? "Entry points and TLS must match your existing Traefik setup."
                : "Caddy handles HTTPS according to its existing global and site settings."}
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !app || !host}
              onClick={() => {
                if (!app) return;
                try {
                  appDomainDraft(instance, app, path, host, files);
                  setError("");
                  onTest(host, app.port);
                } catch (error) {
                  setError(
                    error instanceof Error
                      ? error.message
                      : "Invalid upstream.",
                  );
                }
              }}
            >
              Test upstream
            </Button>
            {upstream?.host === host && upstream?.port === app?.port && (
              <span className="self-center text-xs text-primary">
                HTTP {upstream.status} · reachable
              </span>
            )}
            <Button
              size="sm"
              disabled={
                busy ||
                !app ||
                !included ||
                upstream?.host !== host ||
                upstream?.port !== app.port
              }
              onClick={() => {
                if (!app) return;
                try {
                  onDraft({
                    ...appDomainDraft(instance, app, path, host, files),
                    appId: app.id,
                  });
                  setOpen(false);
                } catch (error) {
                  setError(
                    error instanceof Error
                      ? error.message
                      : "Cannot create domain draft.",
                  );
                }
              }}
            >
              Create route draft
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
