import { invoke } from "@tauri-apps/api/core";
import { Ellipsis, Plus, RefreshCw, Search } from "lucide-react";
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
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { type ServerProfile, safeError } from "./api";
import { useConfiguration } from "./configuration-context";
import { ProxyConfigEditor } from "./proxy-config-editor";
import { ProxyRouteList } from "./proxy-route-list";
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
  savedPassword?: boolean;
  operation: string;
  path: string;
  instanceId: string;
}

export function RemoteProxy({
  routeAppIds,
  onStagingRouteResult,
  onInventory,
  profile,
  connected,
  active: isActive = true,
}: {
  routeAppIds?: string[];
  onInventory?: (instances: ProxyInstance[]) => void;
  onStagingRouteResult?: (
    appId: string,
    manager: ProxyInstance["manager"] | undefined,
    failure?: string,
  ) => void;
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
  const [useSavedPassword, setUseSavedPassword] = useState(false);
  const [passwordNeeded, setPasswordNeeded] = useState(false);
  const [filter, setFilter] = useState("");
  const [addingRoute, setAddingRoute] = useState(false);
  const [editor, setEditor] = useState<{ path?: string; revision: number }>();
  const editorSection = useRef<HTMLDivElement>(null);
  const [reviewLabel, setReviewLabel] = useState("");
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
  const stagedRoute = useRef<string | undefined>(undefined);
  const clearReview = useCallback(() => {
    const id = pending.current;
    pending.current = null;
    stagedRoute.current = undefined;
    setPlan(null);
    setIntent(null);
    setPassword("");
    setUseSavedPassword(false);
    setPasswordNeeded(false);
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
  function applyResult(result: ProxyResult, operation: string, path: string) {
    if (result.instances) {
      setInstances(result.instances);
      onInventory?.(result.instances);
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
        path: path,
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
  }

  async function review(
    next: ProxyIntent,
    instance?: ProxyInstance,
    routeAppId?: string,
    label = "",
  ) {
    if (!connected || !connectionId || busy) return;
    const current = ++generation.current;
    clearReview();
    setReviewLabel(label);
    stagedRoute.current = routeAppId;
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
      if (["open", "logs", "validate", "upstream"].includes(next.operation)) {
        const readPlan = await invoke<Plan>("ssh_proxy_workspace_review", {
          request: { ...request, accountOnly: true },
        });
        try {
          const result = await invoke<ProxyResult>(
            "ssh_proxy_workspace_execute",
            {
              reviewId: readPlan.id,
              password: "",
              acknowledgeTraefik: false,
            },
          );
          if (current === generation.current)
            applyResult(result, next.operation, readPlan.path);
          return;
        } catch (failure) {
          if (current !== generation.current) return;
          if (
            profile.username === "root" ||
            request.instanceId.startsWith("podman-user:")
          )
            throw failure;
        }
      }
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
        useSavedPassword,
      });
      if (current !== generation.current) return;
      applyResult(result, operation, approved.path);
      if (operation === "save" && stagedRoute.current)
        onStagingRouteResult?.(
          stagedRoute.current,
          result.instance?.manager ?? selected?.manager,
        );
    } catch (failure) {
      if (current !== generation.current) return;
      const detail = safeError(failure);
      if (detail.startsWith("Sudo requires a valid password")) {
        try {
          const retry = await invoke<Plan>("ssh_proxy_workspace_review", {
            request: intent,
          });
          if (current !== generation.current) {
            void invoke("ssh_proxy_workspace_reject", { reviewId: retry.id });
            return;
          }
          pending.current = retry.id;
          setIntent(intent);
          setPlan(retry);
          setPasswordNeeded(true);
          setUseSavedPassword(false);
        } catch (reviewError) {
          setError(safeError(reviewError));
        }
      } else {
        setError(detail);
        if (operation === "save" && stagedRoute.current)
          onStagingRouteResult?.(
            stagedRoute.current,
            selected?.manager,
            detail,
          );
      }
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const stagingRoutes = routeAppIds !== undefined;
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
        onInventory?.(result.instances ?? []);
        setLocations(result.locations ?? []);
        setWarnings(result.warnings ?? []);
        setDetected(true);
        const first = result.instances?.find(
          (item) =>
            item.roots.length &&
            ["active", "running"].includes(item.status) &&
            (!stagingRoutes || item.manager !== "traefik"),
        );
        if (first) {
          try {
            const open = await invoke<Plan>("ssh_proxy_workspace_review", {
              request: {
                operation: "open",
                accountOnly: true,
                instanceId: first.id,
                identity: first.identity,
                profileId: profile.id,
                profileRevision: profile.revision,
                connectionId,
              },
            });
            const config = await invoke<ProxyResult>(
              "ssh_proxy_workspace_execute",
              {
                reviewId: open.id,
                password: "",
                acknowledgeTraefik: false,
              },
            );
            if (
              current === generation.current &&
              config.files &&
              config.instance
            ) {
              setWorkspace(config);
              setActive(config.instance);
            }
          } catch {
            // Opening protected configurations remains available through explicit approval.
          }
        }
      } catch (failure) {
        if (current === generation.current) setError(safeError(failure));
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [
      connected,
      connectionId,
      profile.id,
      profile.revision,
      stagingRoutes,
      onInventory,
    ],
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

  const editorRevision = workspace?.files ? editor?.revision : undefined;
  useEffect(() => {
    if (editorRevision !== undefined)
      editorSection.current?.scrollIntoView({ block: "start" });
  }, [editorRevision]);

  async function checkCertificate(host: string) {
    if (!connectionId) throw Error("Connect first.");
    const plan = await invoke<Plan>("ssh_proxy_workspace_review", {
      request: {
        operation: "certificate",
        host,
        profileId: profile.id,
        profileRevision: profile.revision,
        connectionId,
      },
    });
    const result = await invoke<ProxyResult>("ssh_proxy_workspace_execute", {
      reviewId: plan.id,
      password: "",
      acknowledgeTraefik: false,
    });
    return result.message ?? "Certificate verified";
  }

  const selected =
    instances.find((item) => item.id === intent?.instanceId) ?? active;
  const original =
    workspace?.files?.find((file) => file.path === intent?.path)?.content ?? "";
  return (
    <section aria-label="Proxy managers" className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold">Proxy</h1>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input
            aria-label="Filter proxy routes"
            placeholder="Filter routes"
            className="w-48 pl-8"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <Button
          variant="outline"
          size="icon"
          aria-label="Refresh proxies"
          disabled={!connected || busy}
          onClick={() => void inventory()}
        >
          <RefreshCw />
        </Button>
        <Button
          disabled={
            busy ||
            !connected ||
            !workspace?.instance?.editable ||
            workspace.instance.labelRoutes ||
            workspace.instance.manager === "traefik"
          }
          onClick={() => setAddingRoute(true)}
        >
          <Plus /> Add route
        </Button>
      </header>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      )}
      <div className="divide-y rounded-lg border">
        {instances
          .filter(
            (instance) => !stagingRoutes || instance.manager !== "traefik",
          )
          .map((instance) => {
            const evidence = locations.filter((item) =>
              item.instances?.includes(instance.id),
            );
            const ports = [
              ...new Set(evidence.flatMap((item) => item.ports)),
            ].sort((a, b) => a - b);
            const current = workspace?.instance?.id === instance.id;
            return (
              <div
                key={instance.id}
                className={`flex items-center gap-3 px-3 py-2 ${current ? "bg-muted/30" : ""}`}
              >
                <Button
                  variant="ghost"
                  className="min-w-0 justify-start font-medium"
                  disabled={busy || !connected || !instance.roots.length}
                  onClick={() => {
                    setEditor(undefined);
                    void review({ operation: "open" }, instance);
                  }}
                >
                  {instance.manager === "nginx"
                    ? "Nginx"
                    : instance.manager === "caddy"
                      ? "Caddy"
                      : "Traefik"}
                </Button>
                <span className="truncate text-xs text-muted-foreground">
                  {instance.name}
                </span>
                {statusBadge(instance.status)}
                {!!ports.length && (
                  <span className="text-xs text-muted-foreground">
                    {ports.join(", ")}
                  </span>
                )}
                <div className="ml-auto">
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          disabled={busy || !connected}
                          aria-label={`Actions for ${instance.name}`}
                        />
                      }
                    >
                      <Ellipsis />
                    </MenuTrigger>
                    <MenuContent>
                      <MenuItem
                        disabled={!instance.roots.length}
                        onClick={() => {
                          setEditor({ revision: Date.now() });
                          void review({ operation: "open" }, instance);
                        }}
                      >
                        Open configuration
                      </MenuItem>
                      <MenuItem
                        disabled={
                          !instance.actions || instance.manager === "traefik"
                        }
                        onClick={() =>
                          void review({ operation: "validate" }, instance)
                        }
                      >
                        Validate
                      </MenuItem>
                      <MenuItem
                        disabled={
                          !instance.actions || instance.manager === "traefik"
                        }
                        onClick={() =>
                          void review({ operation: "reload" }, instance)
                        }
                      >
                        Reload
                      </MenuItem>
                      <MenuItem
                        disabled={!instance.actions}
                        onClick={() =>
                          void review({ operation: "restart" }, instance)
                        }
                      >
                        Restart
                      </MenuItem>
                      <MenuItem
                        onClick={() =>
                          void review({ operation: "logs" }, instance)
                        }
                      >
                        Logs
                      </MenuItem>
                    </MenuContent>
                  </Menu>
                </div>
              </div>
            );
          })}
        {!instances.length && (
          <p className="p-3 text-sm text-muted-foreground">
            {!connected
              ? "Connect to load proxies."
              : busy
                ? "Loading proxies…"
                : detected
                  ? "No proxy instances detected."
                  : "Proxy inventory unavailable."}
          </p>
        )}
      </div>
      {workspace?.files && workspace.instance && workspace.treeRevision && (
        <ProxyRouteList
          key={workspace.instance.id}
          instance={workspace.instance}
          files={workspace.files}
          filter={filter}
          busy={busy || !connected}
          adding={addingRoute}
          onAddClose={() => setAddingRoute(false)}
          onEdit={(path) => setEditor({ path, revision: Date.now() })}
          onReview={(next, label) =>
            void review(
              { ...next, treeRevision: workspace.treeRevision },
              workspace.instance,
              undefined,
              label,
            )
          }
          onCheckCertificate={checkCertificate}
        />
      )}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer py-2">Discovery and access</summary>
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex gap-2">
            <Input
              aria-label="Configuration location"
              placeholder="/etc/nginx/nginx.conf"
              value={location}
              onChange={(event) => setLocation(event.target.value)}
            />
            <Button
              variant="outline"
              disabled={busy || !connected || !location.startsWith("/")}
              onClick={() => void inventory(location)}
            >
              Find location
            </Button>
            <Button
              variant="outline"
              disabled={busy || !connected}
              onClick={() =>
                void review({ operation: "inventory", path: location })
              }
            >
              Inspect with sudo
            </Button>
          </div>
          {warnings.map((warning) => (
            <p key={warning} className="text-xs">
              {warning}
            </p>
          ))}
          {instances.map((instance) => (
            <p key={instance.id} className="break-all text-xs">
              {instance.name} · {instance.config}
              {instance.message && ` · ${instance.message}`}
            </p>
          ))}
          {[
            ...new Set(
              locations.map((item) =>
                [item.manager, item.config, item.evidence, item.message]
                  .filter(Boolean)
                  .join(" · "),
              ),
            ),
          ].map((detail) => (
            <p key={detail} className="break-all text-xs">
              {detail}
            </p>
          ))}
        </div>
      </details>
      {(editor || stagingRoutes) &&
        workspace?.files &&
        workspace.instance &&
        workspace.treeRevision && (
          <div ref={editorSection}>
            <ProxyConfigEditor
              routeAppIds={routeAppIds}
              profileId={profile.id}
              upstream={workspace.upstream}
              key={`${workspace.instance.id}-${editor?.revision ?? ""}`}
              initialPath={editor?.path}
              instance={workspace.instance}
              files={workspace.files}
              treeRevision={workspace.treeRevision}
              busy={busy || !connected}
              onIntent={(next, appId) =>
                review(next, workspace.instance, appId)
              }
              onClose={() => {
                setEditor(undefined);
                if (stagingRoutes) setWorkspace(null);
              }}
            />
          </div>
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
                ? reviewLabel || "Review configuration changes"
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
          {(intent?.operation === "reload" ||
            intent?.operation === "restore") && (
            <p className="text-sm text-muted-foreground">
              Applying this change reloads the live proxy.
            </p>
          )}
          {plan?.savedPassword && (
            <label
              htmlFor={`proxy-use-password-${profile.id}`}
              className="flex items-center gap-2 text-sm"
            >
              <Checkbox
                id={`proxy-use-password-${profile.id}`}
                checked={useSavedPassword}
                onCheckedChange={(value) => {
                  setUseSavedPassword(!!value);
                  setPassword("");
                }}
              />
              Use {profile.username}’s saved password
            </label>
          )}
          {passwordNeeded && !useSavedPassword && (
            <Input
              aria-label="Proxy sudo password"
              type="password"
              autoComplete="off"
              value={password}
              placeholder="Sudo password required"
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
                (passwordNeeded && !useSavedPassword && !password) ||
                (intent?.operation === "save" &&
                  selected?.manager === "traefik" &&
                  !ack)
              }
              onClick={() => void execute()}
            >
              {intent?.operation === "save"
                ? reviewLabel.startsWith("Delete ")
                  ? "Delete route & apply"
                  : "Save & apply"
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
