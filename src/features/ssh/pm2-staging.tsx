import { DragDropProvider } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type ServerProfile, safeError } from "./api";
import {
  type AppDocument,
  appOperation,
  appWorkflowsKey,
  batchIssue,
  type NewApp,
  newApp,
} from "./app-deployment-model";
import { parseEnv, serializeEnv } from "./env-model";
import { EnvTextEditor } from "./env-text-editor";
import { environmentFiles, filesApi } from "./files-api";
import { type App, SortableCommand } from "./pm2-deployments";
import type { ProxyInstance } from "./proxy-workspace-types";
import { RemoteProxy } from "./remote-proxy";

type Process = { id: number; name: string; folder: string };
type Draft = {
  app: NewApp;
  root: string;
  sourceName: string;
  sourceEnv: string;
  sourceDomain: string;
  commandIds: string[];
  dependencies?: string[];
  portCheck?: {
    port: number;
    available?: boolean;
    suggestion?: number;
    error?: string;
  };
  routeApplied?: boolean;
  domainCheck?: { message: string; ok: boolean };
  env?: string;
  suggestedEnv?: string;
  sourceEnvMissing?: boolean;
  savedEnvPath?: string;
  changes?: string[];
  status?: string;
};

const normalize = (path: string) =>
  "/" +
  path
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
const overlaps = (left: string, right: string) => {
  const a = normalize(left);
  const b = normalize(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
};

function primaryHost(content: string) {
  for (const { key, value } of parseEnv(content).entries) {
    if (!/^(?:APP_URL|PUBLIC_URL|BETTER_AUTH_URL)$/.test(key)) continue;
    try {
      const url = new URL(value);
      if (
        /^https?:$/.test(url.protocol) &&
        url.hostname.includes(".") &&
        !/^[0-9.]+$/.test(url.hostname)
      )
        return url.hostname;
    } catch {
      // The value might be an unresolved dotenv reference.
    }
  }
  return "";
}

export function Pm2Staging({
  profile,
  connectionId,
  processes,
  selected,
  onClose,
  onDeployed,
}: {
  profile: ServerProfile;
  connectionId: string;
  processes: Process[];
  selected: Process[];
  onClose: () => void;
  onDeployed: () => Promise<void>;
}) {
  const cache = useQueryClient();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [workflows, setWorkflows] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState(false);
  const [dependenciesReviewed, setDependenciesReviewed] = useState(false);
  const [finished, setFinished] = useState(false);
  const [proxyInstances, setProxyInstances] = useState<ProxyInstance[]>([]);
  const [proxy, setProxy] = useState(false);
  const source = {
    profileId: profile.id,
    profileRevision: profile.revision,
    connectionId,
  };
  const readEnv = (path: string) => environmentFiles.read(source, path);

  const proxyManagers = proxyInstances.filter(
    ({ manager }) => manager === "nginx" || manager === "caddy",
  );
  const configurable = proxyManagers.some(
    ({ editable, roots, labelRoutes, status }) =>
      editable &&
      roots.length > 0 &&
      !labelRoutes &&
      ["active", "running"].includes(status),
  );
  const loadOnOpen = useEffectEvent(load);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void loadOnOpen();
  }, []);

  async function load() {
    setBusy(true);
    setError("");
    try {
      const [saved, commands] = await Promise.all([
        invoke<string>("ssh_app_workflows_load"),
        invoke<string>("ssh_pm2_workflows_load"),
      ]);
      const doc = JSON.parse(saved) as AppDocument;
      const deploymentCommands = JSON.parse(commands) as { apps: App[] };
      const result: Draft[] = [];
      for (const process of selected) {
        const blank = newApp(profile.id);
        const info = await appOperation(
          profile,
          connectionId,
          { ...blank, folder: process.folder },
          "inspect",
        );
        if (!info.root || !info.repository || !info.ports)
          throw Error("Repository or port inventory is unavailable.");
        const production = doc.apps.find(
          (app) =>
            app.profileId === profile.id &&
            app.name === process.name &&
            normalize(`${app.folder}/${app.workdir}`) ===
              normalize(process.folder),
        );
        const name = `stage-${process.name}`;
        const stagingSource = JSON.stringify([
          process.name,
          normalize(process.folder),
        ]);
        const sibling = info.root.replace(/\/([^/]+)$/, "/stage-$1");
        const existing = doc.apps.find(
          (app) =>
            app.profileId === profile.id &&
            (app.stagingSource
              ? app.stagingSource === stagingSource
              : app.name === name) &&
            app.branch === "stage" &&
            app.repository === info.repository,
        );
        const steps = deploymentCommands.apps
          .find((app) =>
            app.targets.some(
              (target) =>
                target.profileId === profile.id &&
                target.name === process.name &&
                target.folder === process.folder,
            ),
          )
          ?.steps.filter((step) => step.enabled)
          .map((step) => step.text);
        const workdir = info.workdir ?? "";
        const sourceEnv =
          production?.envFile || [workdir, ".env"].filter(Boolean).join("/");
        const envPath = `${info.root}/${sourceEnv}`;
        const domain =
          production?.domain || primaryHost((await readEnv(envPath)).content);
        const port = info.ports.find(
          (port) => !result.some(({ app }) => app.port === port),
        );
        if (!existing && !port)
          throw Error("No available staging ports found.");
        const app: NewApp = {
          ...(existing ?? {
            ...blank,
            name,
            repository: info.repository,
            branch: "stage",
            folder: result.some(({ app }) => app.folder === sibling)
              ? `${sibling}-${process.name}`
              : sibling,
            workdir,
            deployKey: production?.deployKey ?? false,
            envFile: sourceEnv,
            commands: production?.commands ??
              steps ?? ["git pull --ff-only", ...blank.commands],
            launch: production?.launch ?? blank.launch,
            port: port ?? blank.port,
            domain: domain ? `stage.${domain}` : "",
          }),
          stagingSource,
        };
        result.push({
          app,
          root: info.root,
          sourceName: process.name,
          sourceEnv: `${info.root}/${sourceEnv}`,
          sourceDomain: domain,
          commandIds: app.commands.map(() => crypto.randomUUID()),
          portCheck: info.ports.includes(app.port)
            ? { port: app.port, available: true }
            : undefined,
        });
      }
      const found = await (async () => {
        const plan = await invoke<{ id: string }>(
          "ssh_proxy_workspace_review",
          {
            request: { ...source, operation: "inspect" },
          },
        );
        return invoke<{ instances?: ProxyInstance[] }>(
          "ssh_proxy_workspace_execute",
          {
            reviewId: plan.id,
            password: "",
            acknowledgeTraefik: false,
          },
        );
      })().catch(() => null);
      setProxyInstances(found?.instances ?? []);
      setWorkflows(saved);
      setDrafts(result);
    } catch (cause) {
      setError(safeError(cause));
    } finally {
      setBusy(false);
    }
  }

  function patch(id: string, change: Partial<NewApp>) {
    setDrafts((old) =>
      old.map((row) =>
        row.app.id === id ? { ...row, app: { ...row.app, ...change } } : row,
      ),
    );
  }

  function updateCommands(
    id: string,
    commands: string[],
    commandIds: string[],
  ) {
    setDrafts((rows) =>
      rows.map((row) =>
        row.app.id === id
          ? { ...row, commandIds, app: { ...row.app, commands } }
          : row,
      ),
    );
  }

  async function checkPort(app: NewApp) {
    const { id, port } = app;
    const setCheck = (portCheck: Draft["portCheck"]) =>
      setDrafts((rows) =>
        rows.map((row) =>
          row.app.id === id && row.app.port === port
            ? { ...row, portCheck }
            : row,
        ),
      );
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setCheck({ port, error: "Enter a port from 1024 to 65535." });
      return;
    }
    setCheck({ port });
    try {
      const result = await appOperation(profile, connectionId, app, "port");
      const inBatch = drafts.some(
        (row) =>
          row.app.id !== id &&
          row.app.startPm2 !== false &&
          row.app.port === port,
      );
      setCheck({
        port,
        available: result.available === true && !inBatch,
        suggestion: result.ports?.find(
          (candidate) => !drafts.some((row) => row.app.port === candidate),
        ),
      });
    } catch (cause) {
      setCheck({ port, error: safeError(cause) });
    }
  }

  async function verifyDomain(app: NewApp, https: boolean) {
    setBusy(true);
    let domainCheck: Draft["domainCheck"];
    try {
      const receipt = await appOperation(
        profile,
        connectionId,
        { ...app, port: https ? 443 : 80 },
        "verify",
      );
      domainCheck = { ok: true, message: receipt.message ?? "Domain verified" };
    } catch (cause) {
      domainCheck = { ok: false, message: safeError(cause) };
    } finally {
      setBusy(false);
    }
    setDrafts((rows) =>
      rows.map((row) =>
        row.app.id === app.id ? { ...row, domainCheck } : row,
      ),
    );
  }

  function recordRouteResult(
    appId: string,
    manager: ProxyInstance["manager"] | undefined,
    failure?: string,
  ) {
    const app = drafts.find(
      (row) => row.app.id === appId && row.status === "App running",
    )?.app;
    if (!app) return;
    if (failure) {
      setDrafts((rows) =>
        rows.map((row) =>
          row.app.id === app.id
            ? {
                ...row,
                domainCheck: {
                  ok: false,
                  message: `Proxy setup failed · ${failure}`,
                },
              }
            : row,
        ),
      );
    } else {
      setDrafts((rows) =>
        rows.map((row) =>
          row.app.id === appId ? { ...row, routeApplied: true } : row,
        ),
      );
      void verifyDomain(app, manager === "caddy");
    }
  }

  async function prepare() {
    const issue = batchIssue(drafts.map(({ app }) => app));
    if (
      issue ||
      drafts.some(
        ({ app }) =>
          drafts.some(({ root }) => overlaps(app.folder, root)) ||
          processes.some(
            (process) =>
              process.name !== app.name &&
              process.folder &&
              overlaps(app.folder, process.folder),
          ),
      )
    ) {
      setError(
        issue ?? "Choose staging folders outside all production checkouts.",
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const originals = await Promise.all(
        drafts.map(async (row) => ({
          row,
          file: await readEnv(row.sourceEnv),
        })),
      );
      const domains = new Map<string, string>();
      for (const { row, file } of originals) {
        const host = row.sourceDomain || primaryHost(file.content);
        if (host && row.app.domain && !domains.has(host))
          domains.set(host, row.app.domain);
      }
      setDrafts(
        originals.map(({ row, file }) => {
          const doc = parseEnv(file.content);
          const changes: string[] = [];
          const entries = doc.entries.map((entry) => {
            let value = entry.value;
            if (entry.key === "PORT") value = String(row.app.port);
            if (/(?:URL|ORIGIN|CORS)/.test(entry.key)) {
              value = value.replace(/https?:\/\/[^\s,;]+/g, (text) => {
                try {
                  const url = new URL(text);
                  if (url.username || url.password) return text;
                  const host = domains.get(url.hostname);
                  if (!host) return text;
                  const authority = url.host;
                  url.host = host;
                  url.port = "";
                  return text.replace(authority, url.host);
                } catch {
                  return text;
                }
              });
            }
            if (value !== entry.value) changes.push(entry.key);
            return { ...entry, value };
          });
          const suggestedEnv = serializeEnv(doc, entries);
          return {
            ...row,
            env: suggestedEnv,
            suggestedEnv,
            sourceEnvMissing: file.revision === "missing",
            changes,
            dependencies: entries
              .filter(
                ({ key, value }) =>
                  value &&
                  /(?:DATABASE|(?:^|_)DB(?:_|$)|REDIS|CACHE|MONGO|AMQP|SMTP|PROD)/i.test(
                    key,
                  ),
              )
              .map(({ key }) => key),
          };
        }),
      );
      setDependenciesReviewed(false);
      setReview(true);
    } catch (cause) {
      setError(safeError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function deploy() {
    setBusy(true);
    setError("");
    try {
      for (const { env } of drafts) {
        if (parseEnv(env ?? "").duplicates.length)
          throw Error("Resolve duplicate environment keys before deploying.");
      }
      const doc = JSON.parse(workflows) as AppDocument;
      const ids = new Set(drafts.map(({ app }) => app.id));
      const apps = [
        ...doc.apps.filter((app) => !ids.has(app.id)),
        ...drafts.map(({ app }) => app),
      ];
      const value = JSON.stringify({ version: 1, apps });
      if (value !== workflows) {
        await invoke("ssh_app_workflows_save", { expected: workflows, value });
        cache.setQueryData(appWorkflowsKey, value);
        setWorkflows(value);
      }
      for (const { app, env } of drafts) {
        setDrafts((rows) =>
          rows.map((row) =>
            row.app.id === app.id ? { ...row, status: "Deploying…" } : row,
          ),
        );
        let status = app.startPm2 === false ? "Prepared" : "App running";
        let savedEnvPath: string | undefined;
        try {
          await appOperation(profile, connectionId, app, "prepare");
          if (app.envFile) {
            const path = `${app.folder}/${app.envFile}`;
            const current = await readEnv(path);
            if (current.revision === "missing" || current.content !== env) {
              const fileReview = await environmentFiles.review(
                source,
                current,
                env ?? "",
              );
              const receipt = await filesApi.commit(
                profile.id,
                fileReview.token,
              );
              savedEnvPath = receipt.path;
            } else {
              savedEnvPath = current.path;
            }
          }
          await appOperation(profile, connectionId, app, "deploy");
        } catch (cause) {
          status = safeError(cause);
        }
        setDrafts((rows) =>
          rows.map((row) =>
            row.app.id === app.id ? { ...row, status, savedEnvPath } : row,
          ),
        );
      }
      setFinished(true);
      await onDeployed();
    } catch (cause) {
      setError(safeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!busy}
        className="max-h-[90dvh] overflow-auto sm:max-w-4xl"
      >
        <DialogHeader>
          <DialogTitle>
            Stage {selected.length}{" "}
            {selected.length === 1 ? "service" : "services"} on {profile.name}
          </DialogTitle>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!drafts.length &&
          (busy ? (
            <p role="status">Inspecting staging settings…</p>
          ) : (
            error && <Button onClick={load}>Retry inspection</Button>
          ))}
        {drafts.map(
          ({
            app,
            sourceName,
            sourceEnv,
            env,
            suggestedEnv,
            sourceEnvMissing,
            savedEnvPath,
            changes,
            dependencies,
            status,
            commandIds,
            portCheck,
            domainCheck,
            routeApplied,
          }) => (
            <section key={app.id} className="grid gap-3 rounded-md border p-4">
              <h3 className="font-medium">
                {sourceName} → {app.name}
              </h3>
              {status && (
                <p role="status" className="text-sm">
                  {status}
                </p>
              )}
              <p className="break-all text-xs text-muted-foreground">
                {app.repository} · stage
              </p>
              {!review && (
                <>
                  <label
                    className="grid gap-1 text-sm"
                    htmlFor={`folder-${app.id}`}
                  >
                    Clone directory
                    <Input
                      id={`folder-${app.id}`}
                      value={app.folder}
                      onChange={(e) =>
                        patch(app.id, { folder: e.target.value })
                      }
                    />
                  </label>
                  <label
                    className="grid gap-1 text-sm"
                    htmlFor={`domain-${app.id}`}
                  >
                    <span className="flex items-center gap-2">
                      Staging domain
                      {proxyManagers.map((manager) => (
                        <span
                          key={manager.id}
                          className="rounded border px-2 text-xs"
                        >
                          {manager.manager}
                        </span>
                      ))}
                    </span>
                    <Input
                      id={`domain-${app.id}`}
                      value={app.domain}
                      placeholder="stage.example.com"
                      onChange={(e) =>
                        patch(app.id, { domain: e.target.value.trim() })
                      }
                    />
                  </label>
                  {app.domain && !configurable && (
                    <p className="text-xs text-amber-500">
                      No configurable Caddy or Nginx detected. Domain setup will
                      be skipped.
                    </p>
                  )}
                  <label
                    className="grid gap-1 text-sm"
                    htmlFor={`port-${app.id}`}
                  >
                    Port
                    <Input
                      id={`port-${app.id}`}
                      type="number"
                      min={1024}
                      max={65535}
                      value={app.port || ""}
                      onChange={(e) =>
                        patch(app.id, { port: Number(e.target.value) })
                      }
                      onBlur={() => {
                        if (app.startPm2 !== false) void checkPort(app);
                      }}
                    />
                  </label>
                  {app.startPm2 !== false && portCheck?.port === app.port && (
                    <div
                      role="status"
                      className={`text-xs ${portCheck.available ? "text-green-500" : portCheck.error || portCheck.available === false ? "text-destructive" : "text-muted-foreground"}`}
                    >
                      {portCheck.error ??
                        (portCheck.available === undefined
                          ? "Checking port…"
                          : portCheck.available
                            ? `Port ${app.port} is available.`
                            : `Port ${app.port} is already in use or selected.`)}
                      {portCheck.available === false &&
                        portCheck.suggestion && (
                          <Button
                            size="xs"
                            variant="outline"
                            className="ml-2"
                            onClick={() => {
                              const port = portCheck.suggestion;
                              if (!port) return;
                              patch(app.id, { port });
                              void checkPort({ ...app, port });
                            }}
                          >
                            Use port {portCheck.suggestion}
                          </Button>
                        )}
                    </div>
                  )}
                  <Select
                    onValueChange={(manager) => {
                      if (!manager) return;
                      const commands = app.commands.map((command) => {
                        if (
                          /^(?:npm (?:ci|install)|bun (?:i|install)(?: --frozen-lockfile)?)$/.test(
                            command,
                          )
                        )
                          return manager === "bun"
                            ? "bun install --frozen-lockfile"
                            : "npm ci";
                        return command.replace(
                          /^(?:npm|bun) run /,
                          `${manager} run `,
                        );
                      });
                      updateCommands(app.id, commands, commandIds);
                    }}
                  >
                    <SelectTrigger aria-label="Build package manager">
                      <SelectValue placeholder="Build package manager" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="bun">Bun</SelectItem>
                      <SelectItem value="npm">npm</SelectItem>
                    </SelectContent>
                  </Select>
                  <div className="grid gap-2">
                    <h4 className="text-sm">Deploy commands</h4>
                    <DragDropProvider
                      onDragEnd={(event) => {
                        const source = event.operation.source;
                        if (
                          event.canceled ||
                          !isSortable(source) ||
                          source.index === source.initialIndex
                        )
                          return;
                        const from = commandIds.indexOf(String(source.id));
                        if (
                          from < 0 ||
                          source.index < 0 ||
                          source.index >= commandIds.length
                        )
                          return;
                        const order = [...commandIds];
                        const [moved] = order.splice(from, 1);
                        order.splice(source.index, 0, moved);
                        updateCommands(
                          app.id,
                          order.map(
                            (id) => app.commands[commandIds.indexOf(id)],
                          ),
                          order,
                        );
                      }}
                    >
                      {commandIds.map((id, index) => (
                        <SortableCommand key={id} id={id} index={index}>
                          <Input
                            aria-label={`Command ${index + 1}`}
                            value={app.commands[index]}
                            onChange={(event) =>
                              updateCommands(
                                app.id,
                                app.commands.map((item, i) =>
                                  i === index ? event.target.value : item,
                                ),
                                commandIds,
                              )
                            }
                          />
                          <Button
                            variant="ghost"
                            aria-label={`Remove command ${index + 1}`}
                            onClick={() =>
                              updateCommands(
                                app.id,
                                app.commands.filter((_, i) => i !== index),
                                commandIds.filter((_, i) => i !== index),
                              )
                            }
                          >
                            ×
                          </Button>
                        </SortableCommand>
                      ))}
                    </DragDropProvider>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={commandIds.length >= 18}
                      onClick={() =>
                        updateCommands(
                          app.id,
                          [...app.commands, ""],
                          [...commandIds, crypto.randomUUID()],
                        )
                      }
                    >
                      Add command
                    </Button>
                  </div>
                  <label
                    className="flex items-center gap-2 text-sm"
                    htmlFor={`start-${app.id}`}
                  >
                    <Checkbox
                      id={`start-${app.id}`}
                      checked={app.startPm2 !== false}
                      onCheckedChange={(checked) =>
                        patch(app.id, { startPm2: !!checked })
                      }
                    />
                    Start PM2 service
                  </label>
                  {app.startPm2 !== false && (
                    <>
                      <label
                        className="grid gap-1 text-sm"
                        htmlFor={`name-${app.id}`}
                      >
                        PM2 service name
                        <Input
                          id={`name-${app.id}`}
                          value={app.name}
                          onChange={(event) =>
                            patch(app.id, { name: event.target.value })
                          }
                        />
                      </label>
                      <Select
                        onValueChange={(runtime) => {
                          if (runtime)
                            patch(app.id, { launch: `${runtime} run start` });
                        }}
                      >
                        <SelectTrigger aria-label="PM2 runtime preset">
                          <SelectValue placeholder="PM2 runtime preset" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="bun">Bun</SelectItem>
                          <SelectItem value="npm">Node (npm)</SelectItem>
                        </SelectContent>
                      </Select>
                      <label
                        className="grid gap-1 text-sm"
                        htmlFor={`launch-${app.id}`}
                      >
                        PM2 launch command
                        <Input
                          id={`launch-${app.id}`}
                          value={app.launch}
                          onChange={(event) =>
                            patch(app.id, { launch: event.target.value })
                          }
                        />
                      </label>
                    </>
                  )}
                </>
              )}
              {review && (
                <>
                  <p className="break-all text-sm">
                    {app.folder} · port {app.port}{" "}
                    {app.domain && `· ${app.domain}`}
                  </p>
                  {finished && status === "App running" && app.domain && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {domainCheck && (
                        <span
                          role="status"
                          className={
                            domainCheck.ok
                              ? "text-green-500"
                              : "text-destructive"
                          }
                        >
                          {domainCheck.ok || !routeApplied
                            ? domainCheck.message
                            : `Domain check failed · ${domainCheck.message}`}
                        </span>
                      )}
                      {routeApplied && (
                        <>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void verifyDomain(app, false)}
                          >
                            Verify HTTP
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void verifyDomain(app, true)}
                          >
                            Verify HTTPS
                          </Button>
                        </>
                      )}
                      {!configurable && (
                        <span className="text-amber-500">
                          Domain setup skipped
                        </span>
                      )}
                    </div>
                  )}
                  {finished && savedEnvPath && (
                    <p className="break-all text-xs text-muted-foreground">
                      {env
                        ? "Environment file saved on VPS"
                        : "Empty environment file saved on VPS"}{" "}
                      · {savedEnvPath}
                    </p>
                  )}
                  {!finished && (
                    <>
                      {sourceEnvMissing && (
                        <p className="text-xs text-amber-500">
                          Source environment file is missing. Add any values
                          staging needs before deploying.
                        </p>
                      )}
                      <p className="break-all text-xs text-muted-foreground">
                        Environment source {sourceEnv}. Deployment writes this
                        draft to the staging environment file. Review database,
                        cache, credentials and other shared dependencies before
                        deployment.
                      </p>
                      {dependencies?.length ? (
                        <p className="text-xs text-amber-500">
                          Review shared dependencies: {dependencies.join(", ")}
                        </p>
                      ) : null}
                      {changes?.length ? (
                        <p className="text-xs">
                          Suggested changes for {changes.join(", ")}
                        </p>
                      ) : null}
                      <EnvTextEditor
                        label="Staging environment"
                        value={env ?? ""}
                        dirty={env !== suggestedEnv}
                        disabled={busy}
                        onChange={(value) =>
                          setDrafts((rows) =>
                            rows.map((row) =>
                              row.app.id === app.id
                                ? { ...row, env: value }
                                : row,
                            ),
                          )
                        }
                      />
                    </>
                  )}
                </>
              )}
            </section>
          ),
        )}
        {drafts.length > 0 && !review && (
          <Button
            disabled={
              busy ||
              drafts.some(
                ({ app, portCheck }) =>
                  app.startPm2 !== false &&
                  portCheck?.port === app.port &&
                  portCheck.available === undefined &&
                  !portCheck.error,
              )
            }
            onClick={prepare}
          >
            {busy ? "Reading environment…" : "Review staging environments"}
          </Button>
        )}
        {review &&
          !finished &&
          drafts.some(({ dependencies }) => dependencies?.length) && (
            <label
              htmlFor="staging-dependencies-reviewed"
              className="flex items-center gap-2 text-sm"
            >
              <Checkbox
                id="staging-dependencies-reviewed"
                checked={dependenciesReviewed}
                disabled={busy}
                onCheckedChange={(checked) =>
                  setDependenciesReviewed(!!checked)
                }
              />
              I reviewed which dependencies staging can share.
            </label>
          )}
        {review && !finished && (
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setReview(false);
              }}
            >
              Back
            </Button>
            <Button
              disabled={
                busy ||
                (!dependenciesReviewed &&
                  drafts.some(({ dependencies }) => dependencies?.length))
              }
              onClick={deploy}
            >
              {busy ? "Deploying…" : "Confirm and deploy staging"}
            </Button>
          </div>
        )}
        {!proxy &&
          !busy &&
          ((!review && drafts.some(({ app }) => app.domain) && !configurable) ||
            (finished &&
              configurable &&
              drafts.some(
                ({ status, app }) => status === "App running" && app.domain,
              ))) && (
            <Button variant="outline" onClick={() => setProxy(true)}>
              {finished ? "Configure staging domains" : "Check proxy access"}
            </Button>
          )}
        {proxy && (
          <RemoteProxy
            profile={profile}
            connected
            onInventory={setProxyInstances}
            onStagingRouteResult={recordRouteResult}
            routeAppIds={
              finished && configurable
                ? drafts
                    .filter(({ status }) => status === "App running")
                    .map(({ app }) => app.id)
                : []
            }
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
