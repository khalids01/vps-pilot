import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, Check, Copy, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type ServerProfile, safeError } from "./api";
import {
  appIssue,
  appOperation,
  githubRepository,
  type NewApp,
} from "./app-deployment-model";
import { filesApi, type RemoteDirectory } from "./files-api";
import { ProjectEnv } from "./project-env";

function RequiredMark() {
  return (
    <span aria-hidden="true" className="text-destructive">
      *
    </span>
  );
}

const stages = ["Repository", "Setup", "Review"];
const installs: Record<string, string> = {
  npm: "npm ci",
  pnpm: "pnpm install --frozen-lockfile",
  yarn: "yarn install --immutable",
  bun: "bun install --frozen-lockfile",
};
export function AppDeploymentForm({
  profile,
  connectionId,
  initial,
  onClose,
  onSave,
}: {
  profile: ServerProfile;
  connectionId: string;
  initial: NewApp;
  onClose: () => void;
  onSave: (app: NewApp) => Promise<void>;
}) {
  const [app, setApp] = useState(initial);
  const [cloneParent, setCloneParent] = useState(
    initial.folder.slice(0, initial.folder.lastIndexOf("/")),
  );
  const [pathEditing, setPathEditing] = useState(false);
  const [pathSuggestions, setPathSuggestions] = useState<string[]>([]);
  const [pathLoading, setPathLoading] = useState(false);
  const pathRequest = useRef(0);
  const [cloneName, setCloneName] = useState(() => {
    const name = initial.folder.split("/").pop() ?? "";
    return name === githubRepository(initial.repository)?.split("/")[1]
      ? ""
      : name;
  });
  function destination(
    parent: string,
    name: string,
    repository = app.repository,
  ) {
    const folder = name || githubRepository(repository)?.split("/")[1];
    return parent && folder ? `${parent.replace(/\/$/, "")}/${folder}` : "";
  }
  const [commandIds, setCommandIds] = useState(() =>
    initial.commands.map(() => crypto.randomUUID()),
  );
  const [stage, setStage] = useState(0);
  const [setupVisited, setSetupVisited] = useState(false);
  const [publicKey, setPublicKey] = useState("");
  const [verified, setVerified] = useState(false);
  const [packageManager, setPackageManager] = useState(
    initial.commands[0]?.match(/^(npm|pnpm|yarn|bun)\b/)?.[1] ?? "npm",
  );
  const [prepared, setPrepared] = useState(false);
  const [examples, setExamples] = useState<string[]>([]);
  const [example, setExample] = useState("");
  const [envDirty, setEnvDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [directory, setDirectory] = useState<RemoteDirectory | null>(null);
  const alive = useRef(true);
  const nameEdited = useRef(!!initial.name);
  const id = useId();
  useEffect(() => {
    alive.current = true;
    const hidden = () => {
      if (document.hidden) onClose();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      alive.current = false;
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [onClose]);
  useEffect(() => {
    if (envDirty && !app.envFile)
      setApp((old) => ({ ...old, envFile: ".env" }));
  }, [envDirty, app.envFile]);
  useEffect(() => {
    if (!pathEditing) return;
    const request = ++pathRequest.current;
    const timer = window.setTimeout(async () => {
      setPathLoading(true);
      try {
        const typed = cloneParent.trim();
        const slash = typed.lastIndexOf("/");
        const parent = !typed
          ? "."
          : typed.endsWith("/")
            ? typed.replace(/\/+$/, "") || "/"
            : typed.slice(0, slash) || "/";
        const prefix = typed.endsWith("/") ? "" : typed.slice(slash + 1);
        const result = await filesApi.list(profile.id, parent);
        if (!alive.current || request !== pathRequest.current) return;
        const suggestions = result.entries
          .filter(
            (item) =>
              item.kind === "directory" &&
              !item.protected &&
              item.name.toLowerCase().startsWith(prefix.toLowerCase()),
          )
          .slice(0, 6)
          .map((item) => item.path);
        if (!typed)
          suggestions.unshift(
            `${result.path.replace(/\/$/, "")}/apps`,
            "/var/www/apps",
            "/srv/apps",
          );
        setPathSuggestions([...new Set(suggestions)].slice(0, 6));
      } catch {
        if (alive.current && request === pathRequest.current)
          setPathSuggestions([]);
      } finally {
        if (alive.current && request === pathRequest.current)
          setPathLoading(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      pathRequest.current += 1;
    };
  }, [cloneParent, pathEditing, profile.id]);
  function change<K extends keyof NewApp>(key: K, value: NewApp[K]) {
    setApp((old) => ({ ...old, [key]: value }));
    setError("");
    setNotice("");
    if (key === "repository" || key === "deployKey") {
      setPublicKey("");
      setVerified(false);
    }
    if (["repository", "branch", "folder", "deployKey"].includes(key)) {
      setPrepared(false);
      setExamples([]);
      setExample("");
    }
  }
  async function operation(kind: "key" | "test" | "prepare") {
    const issue =
      kind === "prepare"
        ? appIssue(app)
        : githubRepository(app.repository)
          ? null
          : "Enter a GitHub repository URL without credentials.";
    if (issue) {
      setError(issue);
      return;
    }
    setBusy(true);
    if (kind === "test" || kind === "key") setVerified(false);
    setError("");
    setNotice("");
    try {
      const result = await appOperation(profile, connectionId, app, kind);
      if (!alive.current) return;
      if (result.publicKey) setPublicKey(result.publicKey);
      if (kind === "test") setVerified(true);
      if (kind === "prepare") {
        setPrepared(true);
        if (result.packageManager) setPackageManager(result.packageManager);
        if (
          result.suggestedCommands &&
          !initial.name &&
          JSON.stringify(app.commands) === JSON.stringify(initial.commands)
        ) {
          change("commands", result.suggestedCommands);
          setCommandIds(
            result.suggestedCommands.map(() => crypto.randomUUID()),
          );
        }
        if (
          result.suggestedLaunch &&
          !initial.name &&
          app.launch === initial.launch
        )
          change("launch", result.suggestedLaunch);
        setExamples(result.examples ?? []);
        const first = result.examples?.[0] ?? "";
        setExample(first);
        if (first && !app.envFile)
          change(
            "envFile",
            first.replace(
              /(?:^|(?<=\/))\.?env\.(example|sample|template)$/,
              ".env",
            ),
          );
      }
      setNotice(
        result.message ??
          (kind === "key"
            ? "Copy the public key into this repository’s Deploy keys settings. Leave Allow write access unchecked."
            : "Repository prepared. Set up the environment before deployment."),
      );
    } catch (error) {
      if (alive.current) setError(safeError(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function browse(path: string) {
    setBusy(true);
    setError("");
    try {
      const result = await filesApi.list(profile.id, path);
      if (alive.current) setDirectory(result);
    } catch (error) {
      if (alive.current) setError(safeError(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  function field(
    label: string,
    key: "name" | "branch" | "workdir" | "envFile" | "launch" | "domain",
    placeholder?: string,
  ) {
    return (
      <label className="grid gap-2 text-sm" htmlFor={`${id}-${key}`}>
        <span>
          {label}
          {(key === "name" || key === "launch") && (
            <>
              {" "}
              <RequiredMark />
            </>
          )}
        </span>
        <Input
          aria-label={label}
          required={key === "name" || key === "launch"}
          id={`${id}-${key}`}
          value={app[key]}
          placeholder={placeholder}
          disabled={busy || (key === "envFile" && envDirty)}
          onChange={(e) => {
            if (key === "name") nameEdited.current = true;
            change(key, e.target.value);
          }}
        />
      </label>
    );
  }
  function goToStage(next: number) {
    if (envDirty && next === 2) {
      setError(
        "Save or discard environment changes before reviewing the workflow.",
      );
      return;
    }
    if (next === 1) setSetupVisited(true);
    setStage(next);
  }
  const repository = githubRepository(app.repository);
  const envFile = app.envFile || ".env";
  const savedDestination = !!initial.name && app.folder === initial.folder;
  const savedRepository =
    savedDestination &&
    app.repository === initial.repository &&
    app.branch === initial.branch &&
    app.deployKey === initial.deployKey;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent showCloseButton={!busy} className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {initial.name ? "Edit deployment" : "Deploy new app"}
          </DialogTitle>
        </DialogHeader>
        <nav
          className="flex items-center gap-1 border-b pb-3"
          aria-label="Deployment steps"
        >
          {stages.map((label, index) => (
            <Button
              key={label}
              size="sm"
              variant={stage === index ? "secondary" : "ghost"}
              disabled={busy}
              aria-current={stage === index ? "step" : undefined}
              onClick={() => goToStage(index)}
            >
              {index + 1}. {label}
            </Button>
          ))}
        </nav>
        <p className="text-xs text-muted-foreground">
          {profile.name} · {profile.username}@{profile.host}
        </p>
        {stage === 0 && (
          <div className="space-y-5">
            <label className="grid gap-2 text-sm" htmlFor={`${id}-repo`}>
              <span>
                GitHub repository <RequiredMark />
              </span>
              <Input
                required
                aria-label="GitHub repository"
                id={`${id}-repo`}
                placeholder="https://github.com/owner/repo"
                value={app.repository}
                disabled={busy}
                onChange={(e) => {
                  const value = e.target.value;
                  change("repository", value);
                  change("folder", destination(cloneParent, cloneName, value));
                  if (!nameEdited.current) {
                    const name = githubRepository(value)?.split("/")[1];
                    if (name) change("name", name);
                  }
                }}
              />
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              {field("PM2 process name", "name", "my-app")}
              {field("Branch (optional)", "branch", "Repository default")}
            </div>
            <div className="grid gap-2 text-sm">
              <label htmlFor={`${id}-folder`}>
                Parent directory <RequiredMark />
              </label>
              <div className="flex gap-2">
                <Input
                  aria-label="Parent directory"
                  id={`${id}-folder`}
                  placeholder="Choose a parent folder"
                  required
                  autoComplete="off"
                  onFocus={() => setPathEditing(true)}
                  value={cloneParent}
                  disabled={busy}
                  onChange={(e) => {
                    setPathSuggestions([]);
                    setPathLoading(false);
                    setCloneParent(e.target.value);
                    change("folder", destination(e.target.value, cloneName));
                  }}
                />
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => browse(".")}
                >
                  Browse
                </Button>
              </div>
              {pathEditing && (
                <fieldset
                  className="flex flex-wrap gap-1"
                  aria-label="Parent directory suggestions"
                >
                  {pathSuggestions.map((path) => (
                    <Button
                      key={path}
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setCloneParent(path);
                        change("folder", destination(path, cloneName));
                        setPathEditing(false);
                      }}
                    >
                      {path}
                    </Button>
                  ))}
                  {pathLoading && (
                    <span className="text-xs text-muted-foreground">
                      Finding folders…
                    </span>
                  )}
                </fieldset>
              )}
              <label htmlFor={`${id}-clone-name`} className="mt-2">
                Folder name (optional)
              </label>
              <Input
                id={`${id}-clone-name`}
                placeholder={repository?.split("/")[1] ?? "Repository name"}
                value={cloneName}
                disabled={busy}
                onChange={(e) => {
                  const name = e.target.value;
                  if (name.includes("/") || name === "." || name === "..") {
                    setError(
                      "Use a single folder name. Choose its parent directory above.",
                    );
                    return;
                  }
                  setCloneName(name);
                  change("folder", destination(cloneParent, name));
                }}
              />
              <p className="break-all text-xs text-muted-foreground">
                {app.folder
                  ? `Clone destination: ${app.folder}`
                  : "Uses the repository name unless you enter a folder name."}
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Missing parent folders are created during repository preparation.
              Existing folders and files are preserved.
            </p>
            {directory && (
              <div className="space-y-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-auto break-all text-xs">
                    {directory.path}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => browse(directory.parent)}
                  >
                    Parent
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setCloneParent(directory.path);
                      change("folder", destination(directory.path, cloneName));
                      setDirectory(null);
                    }}
                  >
                    Use parent folder
                  </Button>
                </div>
                <div className="flex max-h-40 flex-wrap gap-1 overflow-auto">
                  {directory.entries
                    .filter(
                      (item) => item.kind === "directory" && !item.protected,
                    )
                    .map((item) => (
                      <Button
                        key={item.path}
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => browse(item.path)}
                      >
                        {item.name}/
                      </Button>
                    ))}
                </div>
              </div>
            )}
            <div className="space-y-3 border-t pt-4">
              <label
                className="flex items-center gap-2 text-sm"
                htmlFor={`${id}-key`}
              >
                <Checkbox
                  id={`${id}-key`}
                  checked={app.deployKey}
                  disabled={busy}
                  onCheckedChange={(value) => change("deployKey", !!value)}
                />
                Use a dedicated GitHub deploy key
              </label>
              {app.deployKey ? (
                <>
                  <p className="text-xs text-muted-foreground">
                    Add the public key to this repository’s GitHub Deploy keys,
                    then test access. The private key stays on this VPS; no
                    GitHub account login is needed here.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || !repository}
                      onClick={() => operation("key")}
                    >
                      {publicKey
                        ? "Show existing public key"
                        : "Create / show public key"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!repository || busy}
                      onClick={() =>
                        invoke("ssh_app_github_settings", { app }).catch(
                          (error) => setError(safeError(error)),
                        )
                      }
                    >
                      Open GitHub deploy keys
                    </Button>
                  </div>
                  {publicKey && (
                    <div className="flex items-start gap-2">
                      <textarea
                        aria-label="Deploy public key"
                        readOnly
                        value={publicKey}
                        className="min-h-20 min-w-0 flex-1 rounded-lg border bg-input/30 p-3 font-mono text-xs"
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Copy public key"
                        onClick={() =>
                          navigator.clipboard.writeText(publicKey).then(
                            () => setNotice("Public key copied."),
                            () =>
                              setError(
                                "Clipboard unavailable. Select and copy the public key.",
                              ),
                          )
                        }
                      >
                        <Copy />
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Use existing server access. Public repositories can use HTTPS;
                  private access must already work without prompts.
                </p>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !repository}
                onClick={() => operation("test")}
              >
                {verified && <Check />}Test repository access
              </Button>
            </div>
          </div>
        )}
        <div className="space-y-5" hidden={stage !== 1}>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              disabled={busy || (!verified && !savedRepository)}
              onClick={() => operation("prepare")}
            >
              {prepared
                ? "Check prepared repository"
                : "Clone / prepare repository"}
            </Button>
            <span className="text-xs text-muted-foreground">
              {prepared
                ? "Repository ready"
                : !savedRepository && !verified
                  ? "Test repository access first"
                  : ""}
            </span>
          </div>
          {field(
            "Working directory inside repo",
            "workdir",
            "Leave empty for repository root",
          )}
          <div className="space-y-3 border-t pt-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-medium">Environment</h3>
              <span className="text-xs text-muted-foreground">Optional</span>
            </div>
            {examples.length > 0 && (
              <Select
                disabled={envDirty}
                value={example}
                onValueChange={(value) => {
                  setExample(value ?? "");
                  if (value)
                    change(
                      "envFile",
                      value.replace(
                        /\.env\.(example|sample|template)$/,
                        ".env",
                      ),
                    );
                }}
              >
                <SelectTrigger aria-label="Environment example">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {examples.map((path) => (
                    <SelectItem key={path} value={path}>
                      {path}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {field(
              "Environment file inside repo",
              "envFile",
              ".env or apps/api/.env",
            )}
            <ProjectEnv
              key={app.folder}
              profile={profile}
              connectionId={connectionId}
              name={app.name}
              folder={`${app.folder}/${envFile.split("/").slice(0, -1).join("/")}`.replace(
                /\/$/,
                "",
              )}
              initialFilename={envFile.split("/").pop()}
              templatePath={example ? `${app.folder}/${example}` : undefined}
              embedded
              ready={prepared || (setupVisited && savedDestination)}
              allowRestart={false}
              onDirtyChange={setEnvDirty}
              onClose={onClose}
              onRestart={() => {}}
            />
          </div>
          <div className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Install & build</h3>
              <Select
                value={packageManager}
                onValueChange={(value) => {
                  if (!value) return;
                  setPackageManager(value);
                  setCommandIds([crypto.randomUUID(), crypto.randomUUID()]);
                  change("commands", [installs[value], `${value} run build`]);
                  change("launch", `${value} run start`);
                }}
              >
                <SelectTrigger aria-label="Package manager">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.keys(installs).map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {app.commands.map((command, index) => (
              <div key={commandIds[index]} className="flex items-center gap-1">
                <span className="w-7 shrink-0 text-xs text-muted-foreground">
                  {index + 1} <RequiredMark />
                </span>
                <Input
                  required
                  aria-label={`Deployment command ${index + 1}`}
                  value={command}
                  disabled={busy}
                  onChange={(e) =>
                    change(
                      "commands",
                      app.commands.map((old, i) =>
                        i === index ? e.target.value : old,
                      ),
                    )
                  }
                  className="min-w-0 flex-1 font-mono text-xs"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Move command ${index + 1} up`}
                  disabled={busy || index === 0}
                  onClick={() => {
                    const commands = [...app.commands];
                    [commands[index - 1], commands[index]] = [
                      commands[index],
                      commands[index - 1],
                    ];
                    const ids = [...commandIds];
                    [ids[index], ids[index - 1]] = [ids[index - 1], ids[index]];
                    setCommandIds(ids);
                    change("commands", commands);
                  }}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Move command ${index + 1} down`}
                  disabled={busy || index === app.commands.length - 1}
                  onClick={() => {
                    const commands = [...app.commands];
                    [commands[index + 1], commands[index]] = [
                      commands[index],
                      commands[index + 1],
                    ];
                    const ids = [...commandIds];
                    [ids[index], ids[index + 1]] = [ids[index + 1], ids[index]];
                    setCommandIds(ids);
                    change("commands", commands);
                  }}
                >
                  <ArrowDown />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove command ${index + 1}`}
                  disabled={busy}
                  onClick={() => {
                    setCommandIds(commandIds.filter((_, i) => i !== index));
                    change(
                      "commands",
                      app.commands.filter((_, i) => i !== index),
                    );
                  }}
                >
                  <X />
                </Button>
              </div>
            ))}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || app.commands.length >= 18}
              onClick={() => {
                setCommandIds([...commandIds, crypto.randomUUID()]);
                change("commands", [...app.commands, ""]);
              }}
            >
              <Plus />
              Add command
            </Button>
            <p className="text-xs text-muted-foreground">
              Commands run in order as {profile.username}. Save commands without
              secrets; use the environment editor for values.
            </p>
          </div>
          {field("PM2 launch command", "launch", "npm run start")}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-2 text-sm" htmlFor={`${id}-port`}>
              <span>
                App port <RequiredMark />
              </span>
              <Input
                required
                aria-label="App port"
                id={`${id}-port`}
                type="number"
                min={1024}
                max={65535}
                value={app.port || ""}
                disabled={busy}
                onChange={(e) => change("port", Number(e.target.value))}
              />
            </label>
            {field("Domain (optional)", "domain", "app.example.com")}
          </div>
        </div>
        {stage === 2 && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-3">
              <dt className="text-muted-foreground">Repository</dt>
              <dd className="break-all">{repository || "—"}</dd>
              <dt className="text-muted-foreground">Destination</dt>
              <dd className="break-all">{app.folder || "—"}</dd>
              <dt className="text-muted-foreground">Working folder</dt>
              <dd>{app.workdir || "Repository root"}</dd>
              <dt className="text-muted-foreground">Environment</dt>
              <dd>{app.envFile || "None"}</dd>
              <dt className="text-muted-foreground">PM2 process</dt>
              <dd>
                {app.name} · PORT={app.port}
              </dd>
              <dt className="text-muted-foreground">Domain</dt>
              <dd>{app.domain || "None"}</dd>
            </dl>
            <ol className="space-y-2 rounded-lg border p-4 font-mono text-xs">
              <li>1. Clone / verify owned repository</li>
              {app.commands.map((command, index) => (
                <li key={commandIds[index]}>
                  {index + 2}. {command}
                </li>
              ))}
              <li>
                {app.commands.length + 2}. PM2 start · {app.launch}
              </li>
            </ol>
            <p className="text-xs text-muted-foreground">
              Saving does not deploy. Select saved workflows to review and run
              together. Ports are checked again before PM2 starts.
            </p>
            {app.domain && (
              <p className="text-xs text-muted-foreground">
                DNS records will be available in Server Info. Configure the
                route through the detected proxy’s file workspace after
                deployment.
              </p>
            )}
          </div>
        )}
        {(error || notice) && (
          <p
            role={error ? "alert" : "status"}
            className={`text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}
          >
            {error || notice}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {stage > 0 && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => goToStage(stage - 1)}
            >
              Back
            </Button>
          )}
          {stage < 2 ? (
            <Button
              disabled={busy}
              onClick={() => {
                const issue = appIssue(app);
                if (issue) setError(issue);
                else {
                  setError("");
                  goToStage(stage + 1);
                }
              }}
            >
              Continue
            </Button>
          ) : (
            <Button
              disabled={busy}
              onClick={async () => {
                const issue = appIssue(app);
                if (issue) {
                  setError(issue);
                  return;
                }
                setBusy(true);
                setError("");
                try {
                  await onSave(app);
                } catch (error) {
                  if (alive.current) setError(safeError(error));
                } finally {
                  if (alive.current) setBusy(false);
                }
              }}
            >
              {busy ? "Saving…" : "Save workflow"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
