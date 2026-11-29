import { useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ToolId } from "@/features/workspace/fixtures";
import { type ServerProfile, safeError } from "./api";
import { AppDeploymentForm } from "./app-deployment-form";
import {
  type AppDocument,
  appOperation,
  appWorkflowsKey,
  batchIssue,
  type NewApp,
  newApp,
  useAppWorkflows,
} from "./app-deployment-model";
import type { RunTask } from "./pm2-run-panel";

export function NewAppDeployments({
  profile,
  connectionId,
  connected,
  active,
  open,
  onClose,
  onTasks,
  onDeployed,
  onNavigate,
}: {
  profile: ServerProfile;
  connectionId: string | null | undefined;
  connected: boolean;
  active: boolean;
  open: boolean;
  onClose: () => void;
  onTasks: (tasks: RunTask[]) => void;
  onDeployed: () => Promise<void>;
  onNavigate?: (tool: ToolId) => void;
}) {
  const saved = useAppWorkflows();
  const cache = useQueryClient();
  const [editing, setEditing] = useState<NewApp | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [review, setReview] = useState<NewApp[] | null>(null);
  const [removing, setRemoving] = useState<NewApp | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const close = useCallback(() => {
    setEditing(null);
    onClose();
  }, [onClose]);
  useEffect(() => {
    if (open) setEditing(newApp(profile.id));
  }, [open, profile.id]);
  useEffect(() => {
    if (!active || !connected) {
      setEditing(null);
      setReview(null);
      onClose();
    }
  }, [active, connected, onClose]);
  useEffect(() => {
    void connectionId;
    void profile.revision;
    setEditing(null);
    setReview(null);
    setRemoving(null);
    setChosen([]);
  }, [connectionId, profile.revision]);
  const doc: AppDocument = JSON.parse(saved.data ?? '{"version":1,"apps":[]}');
  const apps = doc.apps.filter((app) => app.profileId === profile.id);
  const available =
    connected && !!connectionId && !!saved.data && !saved.isError;
  async function persist(apps: NewApp[]) {
    if (!saved.data) throw Error("Load saved workflows before making changes.");
    const value = JSON.stringify({ version: 1, apps });
    await invoke("ssh_app_workflows_save", { expected: saved.data, value });
    cache.setQueryData(appWorkflowsKey, value);
  }
  function prepareReview(apps: NewApp[]) {
    const issue = batchIssue(apps);
    if (issue) {
      setError(issue);
      return;
    }
    setError("");
    setReview(structuredClone(apps));
  }
  function run() {
    if (!review || !connectionId) return;
    const capturedConnection = connectionId,
      capturedProfile = { ...profile };
    try {
      onTasks(
        review.map((app) => ({
          name: app.name,
          folder: app.folder,
          commands: [
            "Check port and process name",
            "Clone / verify repository",
            "Verify environment file",
            ...app.commands,
            `PM2 · ${app.launch} · PORT=${app.port}`,
          ],
          execute: async (output) => {
            try {
              await appOperation(
                capturedProfile,
                capturedConnection,
                app,
                "deploy",
                (event) => output.onmessage(event),
              );
            } finally {
              await onDeployed().catch(() => {});
            }
          },
        })),
      );
      setReview(null);
    } catch (error) {
      setError(safeError(error));
    }
  }
  return (
    <>
      {apps.length > 0 && (
        <section
          aria-label="New app workflows"
          className="space-y-3 border-t pt-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">App deployments</h2>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!available || !chosen.length}
                onClick={() =>
                  prepareReview(apps.filter((app) => chosen.includes(app.id)))
                }
              >
                Deploy selected{chosen.length > 0 ? ` (${chosen.length})` : ""}
              </Button>
              <Button
                size="sm"
                disabled={!available}
                onClick={() => prepareReview(apps)}
              >
                Deploy all
              </Button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">App</th>
                  <th className="px-3 py-2">Destination</th>
                  <th className="px-3 py-2">Port</th>
                  <th className="px-3 py-2">Domain</th>
                  <th className="py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {apps.map((app) => (
                  <tr key={app.id} className="border-b last:border-0">
                    <td className="py-3 pr-3">
                      <label
                        className="flex items-center gap-2"
                        htmlFor={`deploy-${app.id}`}
                      >
                        <Checkbox
                          id={`deploy-${app.id}`}
                          checked={chosen.includes(app.id)}
                          onCheckedChange={(value) =>
                            setChosen((old) =>
                              value
                                ? [...old, app.id]
                                : old.filter((id) => id !== app.id),
                            )
                          }
                        />
                        {app.name}
                      </label>
                    </td>
                    <td
                      className="max-w-64 truncate px-3 py-3 text-xs text-muted-foreground"
                      title={app.folder}
                    >
                      {app.folder}
                    </td>
                    <td className="px-3 py-3 tabular-nums">{app.port}</td>
                    <td className="px-3 py-3">{app.domain || "—"}</td>
                    <td className="py-3">
                      <div className="flex justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!available}
                          onClick={() => setEditing(structuredClone(app))}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!available}
                          onClick={() => prepareReview([app])}
                        >
                          Deploy
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={saving || !saved.data}
                          onClick={() => setRemoving(app)}
                        >
                          Remove
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {apps.some((app) => app.domain) && (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onNavigate?.("server-info")}
              >
                DNS records
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onNavigate?.("proxy")}
              >
                Configure domain routing
              </Button>
            </div>
          )}
        </section>
      )}
      {(error || saved.isError) && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-sm text-destructive">
            {error || safeError(saved.error)}
          </p>
          {saved.isError && (
            <Button size="sm" variant="outline" onClick={() => saved.refetch()}>
              Retry loading
            </Button>
          )}
        </div>
      )}
      {editing && available && (
        <AppDeploymentForm
          key={`${editing.id}:${connectionId}`}
          profile={profile}
          connectionId={connectionId ?? ""}
          initial={editing}
          onClose={close}
          onSave={async (app) => {
            await persist([
              ...doc.apps.filter((old) => old.id !== app.id),
              app,
            ]);
            close();
          }}
        />
      )}
      {open && !saved.data && !saved.isError && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading deployment workflows…
        </p>
      )}
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open) setReview(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              Deploy {review?.length} {review?.length === 1 ? "app" : "apps"}
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm">
            {profile.name} · {profile.username}@{profile.host}
          </p>
          <div className="space-y-4">
            {review?.map((app) => (
              <div key={app.id} className="space-y-2 border-b pb-4">
                <p className="text-sm font-medium">
                  {app.name} · port {app.port}
                </p>
                <p className="break-all text-xs text-muted-foreground">
                  {app.repository} → {app.folder}
                  {app.workdir ? `/${app.workdir}` : ""}
                </p>
                {app.envFile && (
                  <p className="text-xs">
                    Required env: {app.envFile} · set up through Edit before
                    deploying
                  </p>
                )}
                <pre className="whitespace-pre-wrap break-all font-mono text-xs">
                  {[
                    "Clone / verify owned repository",
                    ...app.commands,
                    `PM2: ${app.launch} (PORT=${app.port})`,
                  ].join("\n")}
                </pre>
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Apps run sequentially. A failure stops that app’s remaining steps;
            other selected apps continue. Commands run with your account’s
            permissions. Port checks cover host listeners and accessible local
            container reservations; other users’ rootless engines may be
            invisible. PM2 startup is verified for up to 60 seconds. If startup
            fails, only this workflow’s verified process is stopped and kept for
            an explicit retry. Domain routing is configured separately.
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReview(null)}>
              Cancel
            </Button>
            <Button disabled={!available} onClick={run}>
              Deploy
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open && !saving) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name} workflow?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Removes the saved workflow only. Repository files, deploy keys,
            running processes and domain routes stay on the server.
          </p>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => setRemoving(null)}
            >
              Cancel
            </Button>
            <Button
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await persist(
                    doc.apps.filter((app) => app.id !== removing?.id),
                  );
                  setRemoving(null);
                } catch (error) {
                  setError(safeError(error));
                } finally {
                  setSaving(false);
                }
              }}
            >
              Remove workflow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
