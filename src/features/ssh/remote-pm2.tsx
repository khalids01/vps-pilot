import { Channel, invoke } from "@tauri-apps/api/core";
import { Ellipsis, RefreshCw, Terminal, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import type { ToolId } from "@/features/workspace/fixtures";
import { type ServerProfile, safeError } from "./api";
import { useConfiguration } from "./configuration-context";
import { filesApi, type RemoteDirectory } from "./files-api";
import { NewAppDeployments } from "./new-app-deployments";
import { Pm2Deployments } from "./pm2-deployments";
import { type GitStatus, Pm2GitStatus } from "./pm2-git-status";
import { ProjectCommandRunner, ProjectMenu } from "./pm2-project-actions";
import { usePm2Runs } from "./pm2-run-panel";
import { Pm2Staging } from "./pm2-staging";
import { ProjectEnv } from "./project-env";

import type { TerminalOpenRequest } from "./streams";
import { statusBadge } from "./structured-report";

interface Process {
  runFolder?: string;
  id: number;
  name: string;
  status: string;
  uptime: number | null;
  restarts: number;
  cpu: number;
  memory: number;
  folder: string;
}
export function RemotePm2({
  profile,
  connected,
  active = true,
  onNavigate,
  onOpenTerminal,
}: {
  profile: ServerProfile;
  connected: boolean;
  active?: boolean;
  onNavigate?: (tool: ToolId) => void;
  onOpenTerminal?: (requests: TerminalOpenRequest[]) => void;
}) {
  const { connectionId } = useConfiguration();
  const folderId = useId();
  const [staging, setStaging] = useState<Process[]>([]);
  const [newAppOpen, setNewAppOpen] = useState(false);
  const closeNewApp = useCallback(() => setNewAppOpen(false), []);
  const runs = usePm2Runs(profile, connectionId);
  const [envProject, setEnvProject] = useState<{
    process: Process;
    folder: string;
  } | null>(null);
  const generation = useRef(0);
  const lastRead = useRef<{ connectionId: string; time: number } | null>(null);
  const [availability, setAvailability] = useState("checking");
  const [commandRequest, setCommandRequest] = useState<{
    projects: Process[];
    commands: string[];
    restart: boolean;
  } | null>(null);
  const [editProject, setEditProject] = useState<{
    process: Process;
    nonce: number;
  } | null>(null);
  useEffect(() => {
    if (!active) setEnvProject(null);
    if (!active || !connected) setStaging([]);
  }, [active, connected]);
  const [rows, setRows] = useState<Process[]>([]);
  const [gitStatuses, setGitStatuses] = useState<Record<number, GitStatus>>({});
  const [gitLoading, setGitLoading] = useState(false);
  const lastGitRead = useRef(0);
  const gitInFlight = useRef(false);
  const gitRequest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Process | null>(null);
  const [folder, setFolder] = useState("");
  const [steps, setSteps] = useState(
    "git pull --ff-only\nbun install --frozen-lockfile\nbun run build",
  );
  const [directory, setDirectory] = useState<RemoteDirectory | null>(null);
  const [review, setReview] = useState<string[] | null>(null);
  const [restartTargets, setRestartTargets] = useState<Process[]>([]);
  const [checked, setChecked] = useState<number[]>([]);
  const [output, setOutput] = useState("");
  const [logTitle, setLogTitle] = useState("");
  const logRequest = useRef(0);
  const source = {
    profileId: profile.id,
    profileRevision: profile.revision,
    connectionId,
  };
  const restartCounts = useRef(new Map<number, number>());
  const [restarted, setRestarted] = useState<number[]>([]);
  const refresh = useCallback(
    async (forceGit = false) => {
      const seq = ++generation.current;
      setBusy(true);
      setError("");
      try {
        const result = await invoke<{
          installed: boolean;
          processes: Process[];
        }>("ssh_pm2_status", {
          profileId: profile.id,
          profileRevision: profile.revision,
          connectionId,
        });
        if (seq !== generation.current) return;
        setRestarted(
          result.processes
            .filter((process) => {
              const count = restartCounts.current.get(process.id);
              return count !== undefined && process.restarts > count;
            })
            .map((process) => process.id),
        );
        const nextCounts = new Map(
          result.processes.map((process) => [process.id, process.restarts]),
        );
        restartCounts.current = nextCounts;
        setRows(result.processes);
        if (
          result.processes.length &&
          !gitInFlight.current &&
          (forceGit || Date.now() - lastGitRead.current > 60_000)
        ) {
          const gitSeq = ++gitRequest.current;
          gitInFlight.current = true;
          lastGitRead.current = Date.now();
          setGitLoading(true);
          void invoke<{
            processes: { id: number; repository: number }[];
            repositories: GitStatus[];
          }>("ssh_pm2_status", {
            profileId: profile.id,
            profileRevision: profile.revision,
            connectionId,
            git: true,
          })
            .then((git) => {
              if (gitSeq === gitRequest.current)
                setGitStatuses(
                  Object.fromEntries(
                    git.processes.map((p) => [
                      p.id,
                      git.repositories[p.repository],
                    ]),
                  ),
                );
            })
            .catch(() => {
              if (gitSeq === gitRequest.current) lastGitRead.current = 0;
              if (gitSeq === gitRequest.current)
                setGitStatuses((old) =>
                  Object.keys(old).length
                    ? old
                    : Object.fromEntries(
                        result.processes.map((p) => [
                          p.id,
                          { state: "unavailable" },
                        ]),
                      ),
                );
            })
            .finally(() => {
              if (gitSeq === gitRequest.current) {
                gitInFlight.current = false;
                setGitLoading(false);
              }
            });
        }
        setChecked((selection) => selection.filter((id) => nextCounts.has(id)));
        setAvailability(
          !result.installed
            ? "missing"
            : result.processes.length
              ? "ready"
              : "empty",
        );
      } catch (e) {
        if (seq === generation.current) {
          setError(safeError(e));
          setAvailability((current) =>
            current === "checking" ? "unknown" : current,
          );
        }
      } finally {
        if (seq === generation.current) setBusy(false);
      }
    },
    [profile.id, profile.revision, connectionId],
  );
  useEffect(() => {
    void connectionId;
    lastRead.current = null;
    gitRequest.current++;
    gitInFlight.current = false;
    lastGitRead.current = 0;
    setGitStatuses({});
    setGitLoading(false);
    restartCounts.current.clear();
    setRestarted([]);
    void profile.revision;
    void profile.id;
    logRequest.current++;
    setOutput("");
    setLogTitle("");
    setEnvProject(null);
    setSelected(null);
    setReview(null);
    setCommandRequest(null);
    setRows([]);
    setChecked([]);
    setAvailability("unknown");
    setBusy(false);
    return () => {
      generation.current++;
    };
  }, [connectionId, profile.id, profile.revision]);
  useEffect(() => {
    if (!active || !connected || !connectionId) return;
    if (
      lastRead.current?.connectionId === connectionId &&
      Date.now() - lastRead.current.time < 30_000
    )
      return;
    lastRead.current = { connectionId, time: Date.now() };
    void refresh();
  }, [active, connected, connectionId, refresh]);

  async function logs(process: Process) {
    const request = ++logRequest.current;
    setLogTitle(process.name);
    setOutput("Loading logs…");
    setError("");
    try {
      const result = await invoke<{ logs: string }>("ssh_pm2_status", {
        ...source,
        process: process.id,
      });
      if (request === logRequest.current)
        setOutput(result.logs || "No recent logs.");
    } catch (e) {
      if (request === logRequest.current) setError(safeError(e));
    }
  }
  async function browse(path: string) {
    try {
      setDirectory(await filesApi.list(profile.id, path));
    } catch (e) {
      setError(safeError(e));
    }
  }
  async function restartMany(targets: Process[]) {
    setBusy(true);
    setError("");
    setRestartTargets(targets);
    try {
      const ids = [];
      for (const process of targets)
        ids.push(
          await invoke<string>("ssh_pm2_review", {
            deployment: {
              ...source,
              folder: process.folder,
              process: process.id,
              name: process.name,
              cwd: process.folder,
              steps: [],
            },
          }),
        );
      setSteps("");
      setReview(ids);
    } catch (e) {
      setError(safeError(e));
    } finally {
      setBusy(false);
    }
  }
  async function prepare(process: Process, restart = false) {
    if (restart) {
      await restartMany([process]);
      return;
    }
    setRestartTargets([]);
    setSelected(process);
    setFolder(process.folder);
    setSteps(
      restart
        ? ""
        : "git pull --ff-only\nbun install --frozen-lockfile\nbun run build",
    );
  }
  async function approve() {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      setReview([
        await invoke<string>("ssh_pm2_review", {
          deployment: {
            ...source,
            folder,
            process: selected.id,
            name: selected.name,
            cwd: selected.folder,
            steps: steps.split("\n").filter((s) => s.trim()),
          },
        }),
      ]);
    } catch (e) {
      setError(safeError(e));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!review) return;
    const id = review;
    setReview(null);
    setBusy(true);
    logRequest.current++;
    setLogTitle("");
    setOutput("");
    const channel = new Channel<Record<string, unknown>>();
    channel.onmessage = (e) =>
      setOutput((old) =>
        (
          old +
          (e.text ??
            e.message ??
            `Step ${Number(e.step ?? 0) + 1}: ${e.status}\n`)
        ).slice(-64000),
      );
    try {
      for (const reviewId of id)
        await invoke("ssh_pm2_apply", { reviewId, output: channel });
      setChecked([]);
      setSelected(null);
      await refresh();
    } catch (e) {
      setError(safeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4" aria-label="PM2">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">PM2</h1>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            disabled={busy || !connected}
            onClick={() => setNewAppOpen(true)}
          >
            Deploy new app
          </Button>
          <Button
            variant="outline"
            disabled={busy || !connected || !checked.length || !onOpenTerminal}
            onClick={() => {
              const processes = rows.filter((p) => checked.includes(p.id));
              if (
                processes.length > 12 ||
                processes.some((p) => !p.folder?.startsWith("/"))
              ) {
                setError(
                  "Select up to 12 processes with absolute project directories. Refresh PM2 if a directory is missing.",
                );
                return;
              }
              onOpenTerminal?.(
                processes.map((p) => ({
                  id: crypto.randomUUID(),
                  title: p.name,
                  cwd: p.folder,
                })),
              );
            }}
          >
            <Terminal />
            Open in Terminal
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Selected app actions"
                  disabled={busy || !connected || checked.length === 0}
                />
              }
            >
              <Ellipsis />
            </MenuTrigger>
            <MenuContent>
              <MenuItem
                onClick={() =>
                  setStaging([
                    ...new Map(
                      rows
                        .filter((p) => checked.includes(p.id))
                        .map((p) => [JSON.stringify([p.name, p.folder]), p]),
                    ).values(),
                  ])
                }
              >
                Prepare staging
              </MenuItem>
              <MenuItem
                onClick={() =>
                  setCommandRequest({
                    projects: rows.filter((p) => checked.includes(p.id)),
                    commands: ["git pull --ff-only", "bun i"],
                    restart: false,
                  })
                }
              >
                Run commands
              </MenuItem>
              <MenuItem
                onClick={() =>
                  restartMany(rows.filter((p) => checked.includes(p.id)))
                }
              >
                Restart selected
              </MenuItem>
            </MenuContent>
          </Menu>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Refresh"
            disabled={!connected || busy}
            onClick={() => void refresh(true)}
          >
            <RefreshCw className={busy ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {availability !== "ready" && (
        <p role="status" className="text-sm text-muted-foreground">
          {!connected
            ? "Connect to check PM2."
            : availability === "checking"
              ? "Checking PM2…"
              : availability === "missing"
                ? "PM2 is not installed for this account."
                : availability === "empty"
                  ? "PM2 is installed, but no managed projects were found for this account."
                  : "Could not check PM2. Try Refresh."}
        </p>
      )}
      {availability === "ready" && (
        <>
          <div className="overflow-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {[
                    "Process",
                    "Git",
                    "Status",
                    "Uptime",
                    "CPU",
                    "Memory",
                    "Restarts",
                    "",
                  ].map((v) => (
                    <th key={v} className="p-2 text-left">
                      {v}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="border-t">
                    <td className="p-2">
                      <label
                        className="flex items-center gap-2"
                        htmlFor={`pm2-process-${profile.id}-${p.id}`}
                      >
                        <Checkbox
                          id={`pm2-process-${profile.id}-${p.id}`}
                          checked={checked.includes(p.id)}
                          disabled={busy || !connected}
                          onCheckedChange={(v) =>
                            setChecked((old) =>
                              v
                                ? [...old, p.id]
                                : old.filter((id) => id !== p.id),
                            )
                          }
                        />
                        {p.name}
                      </label>
                    </td>
                    <td className="w-20">
                      <Pm2GitStatus
                        name={p.name}
                        status={gitStatuses[p.id]}
                        loading={gitLoading}
                        stale={
                          !connected ||
                          Date.now() - (gitStatuses[p.id]?.checkedAt ?? 0) >
                            120_000
                        }
                      />
                    </td>
                    <td>{statusBadge(p.status)}</td>
                    <td>
                      {p.uptime && p.status === "online"
                        ? `${Math.max(0, Math.floor((Date.now() - p.uptime) / 60000))}m`
                        : "—"}
                    </td>
                    <td>{p.cpu}%</td>
                    <td>{Math.round(p.memory / 1048576)} MB</td>
                    <td>
                      {p.restarts}
                      {restarted.includes(p.id) && (
                        <span className="ml-2 text-xs text-amber-600 dark:text-amber-300">
                          Increased
                        </span>
                      )}
                    </td>
                    <td className="flex gap-2 p-2">
                      <ProjectMenu
                        profileId={profile.id}
                        process={p}
                        disabled={busy || !connected}
                        onRun={(commands, restart, runFolder) =>
                          setCommandRequest({
                            projects: [{ ...p, runFolder }],
                            commands,
                            restart,
                          })
                        }
                        onEnv={(folder) =>
                          setEnvProject({ process: p, folder })
                        }
                        onLogs={() => logs(p)}
                        onRestart={() => prepare(p, true)}
                        onEdit={() =>
                          setEditProject({ process: p, nonce: Date.now() })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pm2Deployments seed={editProject} profileId={profile.id} />
          {selected && !review && (
            <div className="space-y-3 rounded-lg border p-4">
              <h2>{selected.name}</h2>
              <label htmlFor={folderId} className="block text-sm">
                Project folder
                <Input
                  id={folderId}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                />
              </label>
              <Button variant="outline" onClick={() => browse(folder)}>
                Browse
              </Button>
              {directory && (
                <div className="space-y-2">
                  <Button
                    variant="outline"
                    onClick={() => browse(directory.parent)}
                  >
                    Parent
                  </Button>
                  <Button
                    onClick={() => {
                      setFolder(directory.path);
                      setDirectory(null);
                    }}
                  >
                    Use this folder
                  </Button>
                  {directory.entries
                    .filter((e) => e.kind === "directory")
                    .map((e) => (
                      <Button
                        className="block"
                        variant="ghost"
                        key={e.path}
                        onClick={() => browse(e.path)}
                      >
                        {e.name}
                      </Button>
                    ))}
                </div>
              )}
              <label className="block text-sm">
                Commands
                <textarea
                  className="mt-2 min-h-32 w-full rounded-md border bg-background p-3 font-mono text-sm"
                  value={steps}
                  onChange={(e) => setSteps(e.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                Then restart {selected.name}
              </p>
              <Button disabled={busy || !connected} onClick={approve}>
                Review
              </Button>
            </div>
          )}
          {commandRequest && (
            <ProjectCommandRunner
              profile={profile}
              onRun={runs.start}
              request={commandRequest}
              onClose={() => setCommandRequest(null)}
            />
          )}
          {envProject && (
            <ProjectEnv
              key={`${profile.id}:${profile.revision}:${connectionId}:${envProject.process.id}:${envProject.folder}`}
              profile={profile}
              connectionId={connectionId}
              folder={envProject.folder}
              name={envProject.process.name}
              onClose={() => setEnvProject(null)}
              onRestart={() => restartMany([envProject.process])}
            />
          )}
          <Dialog
            open={!!review}
            onOpenChange={(open) => {
              if (!open) setReview(null);
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {restartTargets.length
                    ? "Restart processes"
                    : `Deploy ${selected?.name}`}
                </DialogTitle>
              </DialogHeader>
              <p className="text-sm">
                {profile.name} ·{" "}
                {restartTargets.length
                  ? restartTargets.map((p) => p.name).join(", ")
                  : folder}
              </p>
              <pre className="overflow-auto whitespace-pre-wrap text-xs">
                {restartTargets.length
                  ? restartTargets
                      .map((p) => `pm2 restart ${p.id} (${p.name})`)
                      .join("\n")
                  : `${steps}\npm2 restart ${selected?.id}`}
              </pre>
              <DialogFooter>
                <Button onClick={() => setReview(null)} variant="outline">
                  Cancel
                </Button>
                <Button onClick={apply}>
                  {restartTargets.length ? "Restart" : "Deploy"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      )}
      {active && connected && connectionId && staging.length > 0 && (
        <Pm2Staging
          key={connectionId}
          profile={profile}
          connectionId={connectionId}
          processes={rows}
          selected={staging}
          onClose={() => setStaging([])}
          onDeployed={() => refresh(true)}
        />
      )}
      <NewAppDeployments
        profile={profile}
        connectionId={connectionId}
        connected={connected}
        active={active}
        open={newAppOpen}
        onClose={closeNewApp}
        onTasks={runs.startTasks}
        onDeployed={() => refresh(true)}
        onNavigate={onNavigate}
      />
      {runs.panel}
      {output && (
        <section
          aria-label="PM2 process logs"
          className="space-y-2 rounded-lg border p-3"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">
              {logTitle ? `${logTitle} · Logs` : "Command output"}
            </h2>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Close logs"
              onClick={() => {
                logRequest.current++;
                setOutput("");
                setLogTitle("");
              }}
            >
              <X />
            </Button>
          </div>
          <pre className="h-dvh min-h-[32rem] overflow-auto whitespace-pre-wrap font-mono text-xs">
            {output}
          </pre>
        </section>
      )}
    </section>
  );
}
