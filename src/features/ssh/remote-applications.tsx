import { Channel, invoke } from "@tauri-apps/api/core";
import { Download, Package, RefreshCw, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { type ServerProfile, safeError } from "./api";
import { useCommandActivity } from "./command-activity";
import { useConfiguration } from "./configuration-context";
import {
  quickSetupCatalogEntry,
  quickSetupCatalogLabel,
} from "./quick-setup-catalog";

const catalog = [
  "neovim",
  "lazyvim-starter",
  "git",
  "curl",
  "ripgrep",
  "fd",
  "fzf",
  "jq",
  "btop",
  "unzip",
  "tmux",
  "bat",
  "eza",
  "rsync",
  "direnv",
  "bun",
  "uv",
  "go",
  "herdr",
];
type Operation = "install" | "remove" | "refresh";
interface AppRow {
  id: string;
  status: "installed" | "missing" | "unknown";
  version: string;
  source: string;
  scope: "user" | "system";
  canRemove: boolean;
  message: string;
}
interface Inventory {
  items: AppRow[];
  system: { name: string; manager: string };
  account: string;
  home: string;
  message?: string;
  nextItem?: string | null;
  recovery?: string | null;
}
interface Review {
  reviewId: string;
  command: string;
  details: {
    item: string;
    operation: Operation;
    account: string;
    home: string;
    system: Inventory["system"];
    packages: { name: string; version: string; action: string }[];
    tools: {
      id: string;
      version: string;
      source: string;
      message: string;
      artifacts: { url: string; sha256: string }[];
    }[];
    recovery: string | null;
    bootstrap?: boolean;
  };
}
export function RemoteApplications({
  profile,
  connected,
  active = true,
}: {
  profile: ServerProfile;
  connected: boolean;
  active?: boolean;
}) {
  const { connectionId } = useConfiguration();
  const activity = useCommandActivity();
  const [observedAt, setObservedAt] = useState(0);
  const [inventory, setInventory] = useState<Inventory | null>(null),
    [search, setSearch] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [review, setReview] = useState<Review | null>(null),
    [password, setPassword] = useState("");
  const generation = useRef(0),
    attempted = useRef(false),
    running = useRef(false),
    reviewRef = useRef<Review | null>(null),
    visible = useRef(active),
    mounted = useRef(true);
  visible.current = active;
  reviewRef.current = review;
  const source = {
    profileId: profile.id,
    profileRevision: profile.revision,
    connectionId,
  };
  const closeReview = useCallback(() => {
    const value = reviewRef.current;
    reviewRef.current = null;
    setReview(null);
    setPassword("");
    if (value)
      void invoke("ssh_applications_reject", {
        reviewId: value.reviewId,
      }).catch(() => {});
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      const value = reviewRef.current;
      if (value)
        void invoke("ssh_applications_reject", {
          reviewId: value.reviewId,
        }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    void profile.id;
    void profile.revision;
    void connectionId;
    generation.current++;
    attempted.current = false;
    setInventory(null);
    setObservedAt(0);
    setError("");
    setMessage("");
    setBusy(false);
    running.current = false;
    closeReview();
  }, [profile.id, profile.revision, connectionId, closeReview]);
  useEffect(() => {
    if (!active || !connected) closeReview();
  }, [active, connected, closeReview]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) closeReview();
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [closeReview]);
  async function scan() {
    if (!connected || !connectionId || running.current) return;
    const token = generation.current;
    running.current = true;
    attempted.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await invoke<Inventory>("ssh_applications_scan", {
        source,
      });
      if (mounted.current && token === generation.current) {
        setInventory(result);
        setObservedAt(Date.now());
      }
    } catch (e) {
      if (mounted.current && token === generation.current)
        setError(safeError(e));
    } finally {
      if (mounted.current && token === generation.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!active || !connected || !connectionId || attempted.current) return;
    let canceled = false;
    void Promise.resolve().then(() => {
      if (!canceled) void scan();
    });
    return () => {
      canceled = true;
    };
  });

  async function prepare(item: string, operation: Operation) {
    if (running.current || !connected) return;
    const token = generation.current;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("Preparing confirmation…");
    try {
      const value = await invoke<Review>("ssh_applications_prepare", {
        source,
        item,
        operation,
      });
      if (
        mounted.current &&
        token === generation.current &&
        visible.current &&
        !document.hidden
      ) {
        reviewRef.current = value;
        setReview(value);
      } else
        void invoke("ssh_applications_reject", {
          reviewId: value.reviewId,
        }).catch(() => {});
    } catch (e) {
      if (mounted.current && token === generation.current)
        setError(safeError(e));
    } finally {
      if (mounted.current && token === generation.current) {
        running.current = false;
        setBusy(false);
        setMessage("");
      }
    }
  }
  async function apply() {
    if (!review || running.current) return;
    const captured = review;
    const secret = password;
    setPassword("");
    reviewRef.current = null;
    setReview(null);
    const token = generation.current;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("Applying…");
    const label =
      captured.details.operation === "refresh"
        ? "Update package lists"
        : `${captured.details.operation === "install" ? "Install" : "Uninstall"} ${quickSetupCatalogLabel(captured.details.item)}`;
    const log = activity.begin(label, captured.command);
    let nextItem: string | null = null;
    const onProgress = new Channel<{ phase: string; message: string }>();
    onProgress.onmessage = (event) => {
      activity.update(log, { output: event.message });
      if (mounted.current && token === generation.current)
        setMessage(event.message);
    };
    try {
      const result = await invoke<Inventory>("ssh_applications_apply", {
        reviewId: captured.reviewId,
        sudoPassword: secret,
        onProgress,
      });
      nextItem = result.nextItem ?? null;
      activity.update(log, {
        status: "completed",
        message: result.message ?? "Verified",
        ended: Date.now(),
      });
      if (mounted.current && token === generation.current) {
        setInventory(result);
        setObservedAt(Date.now());
        setMessage(
          (result.message ?? "Verified") +
            (result.recovery ? ` · Recovery: ${result.recovery}` : ""),
        );
      }
    } catch (e) {
      activity.update(log, {
        status: "failed",
        message: "Check installed before retrying.",
        ended: Date.now(),
      });
      if (mounted.current && token === generation.current) {
        setError(safeError(e));
        setMessage("");
        setInventory(null);
      }
    } finally {
      if (mounted.current && token === generation.current) {
        running.current = false;
        setBusy(false);
        if (nextItem && visible.current && !document.hidden)
          void prepare(nextItem, "install");
      }
    }
  }
  const rows = catalog.filter((id) =>
    `${quickSetupCatalogLabel(id)} ${quickSetupCatalogEntry(id)?.description ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  return (
    <section aria-label="Application" className="space-y-5">
      <header className="flex flex-wrap items-center gap-3">
        <div className="mr-auto">
          <h2 className="text-xl font-medium">Application</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {inventory
              ? `${inventory.system.name} · User tools: ${inventory.account} (${inventory.home})`
              : "Install and remove tools on this server."}
          </p>
          {!!observedAt && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              Checked{" "}
              {new Date(observedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </p>
          )}
        </div>
        <Button
          variant="outline"
          disabled={busy || !connected}
          onClick={() => void scan()}
        >
          <RefreshCw
            className={busy ? "animate-spin motion-reduce:animate-none" : ""}
          />
          Check installed
        </Button>
      </header>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative mr-auto w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2 size-4 text-muted-foreground" />
          <Input
            aria-label="Search applications"
            placeholder="Search applications…"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Button
          variant="ghost"
          disabled={busy || !connected || !inventory}
          onClick={() => void prepare("", "refresh")}
        >
          Update package lists
        </Button>
      </div>
      {!connected && (
        <p className="text-sm text-muted-foreground">
          Connect this VPS to manage applications.
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="break-all text-sm text-muted-foreground">
          {message}
        </p>
      )}
      <div className="divide-y rounded-xl border">
        {rows.map((id) => {
          const row = inventory?.items.find((item) => item.id === id);
          const installed = row?.status === "installed";
          const known = !!row && row.status !== "unknown";
          return (
            <article
              key={id}
              aria-label={`${quickSetupCatalogLabel(id)} application`}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
            >
              <Package className="size-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-48">
                <h3 className="break-words text-sm font-medium">
                  {quickSetupCatalogLabel(id)}{" "}
                  <span
                    className="ml-2 break-all text-xs font-normal text-muted-foreground"
                    title={row?.version}
                  >
                    {row?.version?.match(/^[a-f0-9]{40}$/)
                      ? row.version.slice(0, 12)
                      : row?.version}
                  </span>
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {row?.message ||
                    (row?.source
                      ? `${row.source} · ${row.scope === "user" ? profile.username : "System"}`
                      : quickSetupCatalogEntry(id)?.description)}
                </p>
              </div>
              <span
                className={`text-xs ${installed ? "text-primary" : "text-muted-foreground"}`}
              >
                {installed
                  ? "Installed"
                  : row?.status === "missing"
                    ? "Not installed"
                    : "Unknown"}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  busy || !connected || !known || (installed && !row?.canRemove)
                }
                onClick={() =>
                  void prepare(id, installed ? "remove" : "install")
                }
              >
                {installed ? <Trash2 /> : <Download />}
                {installed ? "Uninstall" : "Install"}
              </Button>
            </article>
          );
        })}
        {!rows.length && (
          <p className="p-6 text-sm text-muted-foreground">
            No matching applications.
          </p>
        )}
      </div>
      <Dialog
        open={!!review}
        onOpenChange={(open) => {
          if (!open) closeReview();
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {review?.details.bootstrap
                ? `Install prerequisites for ${quickSetupCatalogLabel(review.details.item)}?`
                : review?.details.operation === "refresh"
                  ? "Update package lists?"
                  : `${review?.details.operation === "remove" ? "Uninstall" : "Install"} ${quickSetupCatalogLabel(review?.details.item ?? "")}?`}
            </DialogTitle>
            <DialogDescription>
              {profile.name} · {profile.username}@{profile.host}:{profile.port}
            </DialogDescription>
          </DialogHeader>
          {review && (
            <div className="space-y-4 text-sm">
              <p>
                {review.details.bootstrap
                  ? "Install CA certificates first. The application download has its own confirmation afterward."
                  : review.details.operation === "refresh"
                    ? "Refresh signed package metadata. Installed packages stay at their current versions."
                    : review.details.operation === "remove"
                      ? "Remove this application only. Configuration and recovery files are preserved."
                      : `Install for ${review.details.account}. System dependencies require administrator access.`}
              </p>
              {!!review.details.packages.length && (
                <div className="rounded-lg border p-3">
                  <p className="mb-2 text-xs text-muted-foreground">
                    Package transaction
                  </p>
                  <ul className="space-y-1 font-mono text-xs">
                    {review.details.packages.map((p) => (
                      <li key={p.name} className="break-all">
                        {p.action} {p.name} {p.version}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {review.details.tools.map((tool) => (
                <div
                  key={tool.id}
                  className="space-y-1 rounded-lg border p-3 text-xs"
                >
                  <strong className="break-all">
                    {quickSetupCatalogLabel(tool.id)} · {tool.version}
                  </strong>
                  <p className="break-all text-muted-foreground">
                    {tool.source}
                  </p>
                  <p className="text-muted-foreground">{tool.message}</p>
                  <details>
                    <summary className="cursor-pointer">
                      Artifact checksums
                    </summary>
                    {tool.artifacts.map((a) => (
                      <p key={a.url} className="mt-2 break-all font-mono">
                        SHA-256 {a.sha256}
                      </p>
                    ))}
                  </details>
                </div>
              ))}
              {review.details.recovery && (
                <p className="break-all text-xs text-muted-foreground">
                  Recovery folder: {review.details.home}
                  /.local/share/vps-pilot-tools/uninstalled/
                  {review.details.recovery}
                </p>
              )}
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  Connection command
                </summary>
                <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg border p-2 text-[10px]">
                  {review.command}
                </pre>
              </details>
              {profile.username !== "root" && (
                <label
                  htmlFor={`application-sudo-${profile.id}`}
                  className="flex flex-col gap-2 text-sm"
                >
                  Sudo password
                  <PasswordInput
                    id={`application-sudo-${profile.id}`}
                    autoComplete="off"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    maxLength={4096}
                  />
                </label>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={closeReview}>
              Cancel
            </Button>
            <Button onClick={() => void apply()} disabled={busy}>
              {review?.details.operation === "remove"
                ? "Uninstall"
                : review?.details.operation === "refresh"
                  ? "Update package lists"
                  : "Install"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
