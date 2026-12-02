import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { type ServerProfile, safeError } from "./api";
import { useConfiguration } from "./configuration-context";
import { nginxRoutes } from "./nginx-routes";
import { ProxyConfigEditor } from "./proxy-config-editor";
import { ProxyTextEditor as TextEditor } from "./proxy-text-editor";
import type {
  ProxyInstance,
  ProxyIntent,
  ProxyLocation,
  ProxyResult,
} from "./proxy-workspace-types";
import { statusBadge } from "./structured-report";

interface Plan {
  privileged?: boolean;
  id: string;
  command: string;
  operation: string;
  path: string;
  instanceId: string;
}

export function RemoteProxy({
  profile,
  connected,
  active: isActive = true,
}: {
  profile: ServerProfile;
  connected: boolean;
  active?: boolean;
}) {
  const { connectionId } = useConfiguration();
  const [instances, setInstances] = useState<ProxyInstance[]>([]);
  const [locations, setLocations] = useState<ProxyLocation[]>([]);
  const [location, setLocation] = useState("");
  const [detected, setDetected] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [workspace, setWorkspace] = useState<ProxyResult | null>(null);
  const [active, setActive] = useState<ProxyInstance | null>(null);
  const [intent, setIntent] = useState<ProxyIntent | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [password, setPassword] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [logs, setLogs] = useState<string | null>(null);
  const [backup, setBackup] = useState<{
    id: string;
    instance: ProxyInstance;
    path: string;
  } | null>(null);
  const generation = useRef(0);
  const inventoryRead = useRef<{ connectionId: string; time: number } | null>(
    null,
  );
  const pending = useRef<string | null>(null);
  const clearReview = useCallback(() => {
    const id = pending.current;
    pending.current = null;
    setPlan(null);
    setIntent(null);
    setPassword("");
    setAck(false);
    if (id)
      void invoke("ssh_proxy_workspace_reject", { reviewId: id }).catch(
        () => {},
      );
  }, []);
  useEffect(() => {
    void profile.id;
    void profile.revision;
    void connectionId;
    inventoryRead.current = null;
    generation.current++;
    setInstances([]);
    setLocations([]);
    setLocation("");
    setDetected(false);
    setWarnings([]);
    setWorkspace(null);
    setActive(null);
    setLogs(null);
    setBackup(null);
    setError("");
    setMessage("");
    setBusy(false);
    clearReview();
    return () => {
      generation.current++;
      if (pending.current)
        void invoke("ssh_proxy_workspace_reject", {
          reviewId: pending.current,
        }).catch(() => {});
    };
    // Clear all secret-bearing drafts when server identity changes.
  }, [profile.id, profile.revision, connectionId, clearReview]);
  useEffect(() => {
    function hidden() {
      if (document.hidden) {
        generation.current++;
        clearReview();
        setWorkspace(null);
        setLogs(null);
        setActive(null);
        setBusy(false);
      }
    }
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  });
  useEffect(() => {
    if (!isActive) {
      generation.current++;
      clearReview();
      setBusy(false);
    }
  }, [isActive, clearReview]);
  async function review(next: ProxyIntent, instance?: ProxyInstance) {
    if (!connected || !connectionId || busy) return;
    const current = ++generation.current;
    clearReview();
    setBusy(true);
    setError("");
    setMessage("");
    setAck(false);
    const request = {
      ...next,
      instanceId: instance?.id ?? next.instanceId ?? active?.id ?? "",
      identity: instance?.identity ?? next.identity ?? active?.identity ?? "",
      profileId: profile.id,
      profileRevision: profile.revision,
      connectionId,
    };
    try {
      const result = await invoke<Plan>("ssh_proxy_workspace_review", {
        request,
      });
      if (current !== generation.current) {
        void invoke("ssh_proxy_workspace_reject", { reviewId: result.id });
        return;
      }
      pending.current = result.id;
      setIntent(request);
      setPlan(result);
    } catch (failure) {
      if (current === generation.current) setError(safeError(failure));
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  async function execute() {
    if (!plan || !intent || busy) return;
    const current = ++generation.current;
    const approved = plan;
    const operation = intent.operation;
    const secret = password;
    setPassword("");
    pending.current = null;
    setPlan(null);
    setIntent(null);
    setBusy(true);
    setError("");
    try {
      const result = await invoke<ProxyResult>("ssh_proxy_workspace_execute", {
        reviewId: approved.id,
        password: secret,
        acknowledgeTraefik: ack,
      });
      if (current !== generation.current) return;
      if (result.instances) {
        setInstances(result.instances);
        setLocations(result.locations ?? []);
        setDetected(true);
        setWarnings(result.warnings ?? []);
        setWorkspace(null);
        setActive(null);
        setBackup(null);
        setLogs(null);
      }
      if (result.files && result.instance) {
        setWorkspace(result);
        setActive(result.instance);
        setInstances((old) =>
          old.map((item) =>
            item.id === result.instance?.id ? result.instance : item,
          ),
        );
      }
      if (result.upstream)
        setWorkspace((old) =>
          old ? { ...old, upstream: result.upstream } : old,
        );
      if (result.logs !== undefined) setLogs(result.logs);
      if (result.backupId && result.instance)
        setBackup({
          id: result.backupId,
          instance: result.instance,
          path: approved.path,
        });
      if (operation === "restore") {
        setWorkspace(null);
        setBackup(null);
      }
      if (result.message) setMessage(result.message);
      if (operation === "restart") {
        setWorkspace(null);
        setInstances([]);
        setActive(null);
        setMessage(
          (result.message ?? "") +
            " Refresh inventory to update the instance identity.",
        );
      }
    } catch (failure) {
      if (current === generation.current) setError(safeError(failure));
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const inventory = useCallback(
    async (path = "") => {
      if (!connected || !connectionId) return;
      const current = ++generation.current;
      inventoryRead.current = { connectionId, time: Date.now() };
      setBusy(true);
      setError("");
      try {
        const review = await invoke<Plan>("ssh_proxy_workspace_review", {
          request: {
            operation: "inspect",
            path,
            profileId: profile.id,
            profileRevision: profile.revision,
            connectionId,
          },
        });
        if (current !== generation.current) {
          await invoke("ssh_proxy_workspace_reject", { reviewId: review.id });
          return;
        }
        const result = await invoke<ProxyResult>(
          "ssh_proxy_workspace_execute",
          {
            reviewId: review.id,
            password: "",
            acknowledgeTraefik: false,
          },
        );
        if (current !== generation.current) return;
        setInstances(result.instances ?? []);
        setLocations(result.locations ?? []);
        setWarnings(result.warnings ?? []);
        setDetected(true);
      } catch (failure) {
        if (current === generation.current) setError(safeError(failure));
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [connected, connectionId, profile.id, profile.revision],
  );
  useEffect(() => {
    if (!isActive || !connected || !connectionId) return;
    if (
      inventoryRead.current?.connectionId === connectionId &&
      Date.now() - inventoryRead.current.time < 30_000
    )
      return;
    void inventory();
  }, [connected, connectionId, inventory, isActive]);

  const routes =
    workspace?.instance?.manager === "nginx"
      ? nginxRoutes(workspace.files ?? [])
      : [];
  const selected =
    instances.find((item) => item.id === intent?.instanceId) ?? active;
  const original =
    workspace?.files?.find((file) => file.path === intent?.path)?.content ?? "";
  return (
    <section aria-label="Proxy managers" className="min-w-0 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Proxy</h1>
        <Button disabled={!connected || busy} onClick={() => void inventory()}>
          {busy ? "Working…" : error ? "Retry" : "Refresh"}
        </Button>
      </div>
      <div className="space-y-2 border-b pb-4">
        <label
          htmlFor="proxy-location"
          className="text-xs text-muted-foreground"
        >
          Proxy configuration location (optional)
        </label>
        <div className="flex gap-2">
          <Input
            id="proxy-location"
            placeholder="/var/www/caddy or /path/to/Caddyfile"
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            disabled={busy}
          />
          <Button
            variant="outline"
            disabled={!connected || busy || !location.startsWith("/")}
            onClick={() => void inventory(location)}
          >
            Find location
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Checks web-port owners, startup paths and existing service/container
          mounts. Discovery does not move files or change a running proxy.
        </p>
      </div>
      {locations.length > 0 && (
        <details
          aria-label="Proxy location evidence"
          className="space-y-3 border-b pb-4"
        >
          <summary className="cursor-pointer text-xs text-muted-foreground">
            Discovery details · listeners and configuration paths
          </summary>
          {locations.map((item) => (
            <div
              key={`${item.pid}-${item.config}-${item.evidence}`}
              className="space-y-1 text-xs"
            >
              <p className="font-medium">
                {item.manager ?? "Port owner / selected location"}
                {item.pid ? ` · PID ${item.pid}` : ""}
                {item.ports.length ? ` · ports ${item.ports.join(", ")}` : ""}
              </p>
              {item.config && (
                <p className="break-all font-mono text-muted-foreground">
                  {item.config}
                </p>
              )}
              <p className="text-muted-foreground">
                {item.evidence}. {item.message}
              </p>
              {item.instances?.map((id) => {
                const match = instances.find((instance) => instance.id === id);
                return match ? (
                  <Button
                    key={id}
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void review({ operation: "open" }, match)}
                  >
                    View {match.name}
                  </Button>
                ) : null;
              })}
            </div>
          ))}
        </details>
      )}
      {error && (
        <p
          role="alert"
          className="whitespace-pre-wrap break-all text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {warnings.length > 0 && connected && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            void review({ operation: "inventory", path: location })
          }
        >
          Read inventory with sudo
        </Button>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="text-xs text-muted-foreground">
          {warning}
        </p>
      ))}
      {instances.length === 0 && !busy && (
        <p className="text-sm text-muted-foreground">
          {detected
            ? "No proxy instances detected."
            : connected
              ? "Proxy inventory is unavailable."
              : "Connect to load proxy instances."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Open Domains & configs on a proxy to read its domain mappings and
        configuration files. Administrator reads require approval.
      </p>
      <div className="grid gap-3 lg:grid-cols-2">
        {instances.map((instance) => (
          <article
            key={instance.id}
            aria-label={`${instance.manager} ${instance.name}`}
            className="min-w-0 space-y-3 rounded-xl border bg-card p-4"
          >
            <div className="flex flex-wrap justify-between gap-2">
              <h2 className="font-semibold">
                {instance.manager === "nginx"
                  ? "Nginx"
                  : instance.manager === "traefik"
                    ? "Traefik"
                    : "Caddy"}{" "}
                <span className="text-xs font-normal text-muted-foreground">
                  {instance.kind === "docker"
                    ? "Docker"
                    : instance.kind === "podman"
                      ? instance.rootless
                        ? "Podman · account"
                        : "Podman · root"
                      : "systemd"}
                </span>
              </h2>
              {statusBadge(instance.status)}
            </div>
            <p className="break-all text-sm">{instance.name}</p>
            {instance.roots.map((root) => (
              <p
                key={`${root.host}-${root.container}`}
                className="break-all font-mono text-xs text-muted-foreground"
              >
                {root.host}
                {instance.kind !== "system" ? ` → ${root.container}` : ""}
              </p>
            ))}
            {instance.composeProject && (
              <p className="text-xs text-muted-foreground">
                Compose · {instance.composeProject} / {instance.composeService}
              </p>
            )}
            {instance.labelRoutes && (
              <p className="text-xs text-muted-foreground">
                Container-label routes belong to their application’s Compose
                configuration; this editor manages mounted file configuration.
              </p>
            )}
            {instance.message && (
              <p className="text-xs text-muted-foreground">
                {instance.message}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !connected || !instance.roots.length}
                onClick={() => review({ operation: "open" }, instance)}
              >
                Domains & configs
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !connected || !instance.actions}
                onClick={() => review({ operation: "validate" }, instance)}
              >
                Validate
              </Button>
              {instance.manager !== "traefik" && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !connected || !instance.actions}
                  onClick={() => review({ operation: "reload" }, instance)}
                >
                  Reload
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !connected || !instance.actions}
                onClick={() => review({ operation: "restart" }, instance)}
              >
                Restart
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || !connected}
                onClick={() => review({ operation: "logs" }, instance)}
              >
                Logs
              </Button>
            </div>
          </article>
        ))}
      </div>
      {workspace?.instance?.manager === "nginx" && (
        <section
          aria-label="Nginx domain mappings"
          className="space-y-3 rounded-xl border bg-card p-4"
        >
          <h2 className="font-semibold">Domains → ports and sites</h2>
          <p className="text-xs text-muted-foreground">
            Configuration snapshot for {workspace.instance.name}. Includes,
            variables and named upstreams may need inspection in Configurations
            below. These mappings do not verify live traffic or upstream health.
          </p>
          {routes.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr>
                    {[
                      "Domain",
                      "Listen",
                      "Path",
                      "Destination / site",
                      "Config file",
                    ].map((title) => (
                      <th key={title} className="border-b p-2">
                        {title}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {routes.map((route) => (
                    <tr key={JSON.stringify(route)}>
                      {[
                        route.domains,
                        route.listen,
                        route.location,
                        route.destination,
                        route.file,
                      ].map((value) => (
                        <td
                          key={value}
                          className="border-b p-2 align-top break-all"
                        >
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No complete Nginx server blocks could be read. Inspect the
              configuration files and included sources below.
            </p>
          )}
        </section>
      )}
      {workspace?.files && workspace.instance && workspace.treeRevision && (
        <ProxyConfigEditor
          profileId={profile.id}
          upstream={workspace.upstream}
          key={workspace.instance.id}
          instance={workspace.instance}
          files={workspace.files}
          treeRevision={workspace.treeRevision}
          busy={busy || !connected}
          onIntent={(next) => review(next, workspace.instance)}
          onClose={() => setWorkspace(null)}
        />
      )}
      {backup && (
        <Button
          variant="outline"
          disabled={busy || !connected}
          onClick={() =>
            review(
              { operation: "restore", backupId: backup.id, path: backup.path },
              backup.instance,
            )
          }
        >
          Restore last backup
        </Button>
      )}
      {logs !== null && (
        <section aria-label="Proxy logs" className="rounded-xl border">
          <div className="flex items-center justify-between p-3">
            <h2 className="text-sm font-medium">Logs</h2>
            <Button size="sm" variant="ghost" onClick={() => setLogs(null)}>
              Close logs
            </Button>
          </div>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all border-t p-3 text-xs">
            {logs || "No recent logs."}
          </pre>
        </section>
      )}
      <Dialog
        open={!!plan}
        onOpenChange={(open) => {
          if (!open) clearReview();
        }}
      >
        <DialogContent
          className={
            intent?.operation === "save"
              ? "max-h-[90dvh] overflow-auto sm:max-w-5xl"
              : "max-h-[85dvh] overflow-auto sm:max-w-xl"
          }
        >
          <DialogHeader>
            <DialogTitle>
              {intent?.operation === "save"
                ? "Review configuration changes"
                : `Approve proxy ${intent?.operation ?? "operation"}`}
            </DialogTitle>
            <DialogDescription>
              {profile.name}
              {selected ? ` · ${selected.name}` : ""}
              {intent?.path ? ` · ${intent.path}` : ""}
            </DialogDescription>
          </DialogHeader>
          {intent?.operation === "save" && (
            <div className="h-80">
              <TextEditor
                key={plan?.id}
                path={intent.path ?? ""}
                label="Proxy configuration diff"
                original={original}
                value={intent.content ?? ""}
                readOnly
              />
            </div>
          )}
          {(intent?.operation === "restart" ||
            intent?.operation === "save") && (
            <p className="text-xs text-muted-foreground">
              {selected?.manager === "traefik"
                ? "Traefik has no offline configuration test. Applying restarts this proxy and can interrupt traffic. Dynamic file watchers may apply a saved file immediately. Process verification does not verify every route."
                : intent.operation === "save"
                  ? "Validate the candidate, back up the original file, save and reload. Failed application restores the file; runtime recovery may need a separate restart."
                  : "Restart can briefly interrupt traffic."}
            </p>
          )}
          {intent?.operation === "save" && selected?.manager === "traefik" && (
            <label
              htmlFor="proxy-traefik-ack"
              className="flex items-center gap-2 text-sm"
            >
              <Checkbox
                id="proxy-traefik-ack"
                checked={ack}
                onCheckedChange={(value) => setAck(!!value)}
              />
              I understand the Traefik validation and restart limits
            </label>
          )}
          <details>
            <summary className="cursor-pointer text-xs">
              {plan?.privileged === false
                ? "Account command"
                : "Administrator command"}
            </summary>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-xs">
              {plan?.command}
            </pre>
          </details>
          {plan?.privileged !== false && (
            <Input
              aria-label="Proxy sudo password"
              type="password"
              autoComplete="off"
              value={password}
              placeholder="Sudo password, if required"
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={clearReview}>
              Cancel
            </Button>
            <Button
              disabled={
                busy ||
                (intent?.operation === "save" &&
                  selected?.manager === "traefik" &&
                  !ack)
              }
              onClick={() => void execute()}
            >
              {intent?.operation === "save"
                ? "Save & apply"
                : intent?.operation === "restore"
                  ? "Restore file"
                  : "Approve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
