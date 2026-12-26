import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowRight,
  LoaderCircle,
  Play,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import {
  type ConnectionStatus,
  desktopAvailable,
  type ServerProfile,
  safeError,
} from "./api";

interface Forward {
  id: string;
  profileId: string;
  fromHost: boolean;
  sourceProfileId?: string;
  fromPort: number;
  toPort: number;
  active: boolean;
}

type ForwardAction = "create" | "start" | "stop" | "delete";

const host = "host";
const validPort = (value: string) =>
  /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;

export function PortForwarding({
  profiles,
  statuses,
}: {
  profiles: ServerProfile[];
  statuses: ConnectionStatus[];
}) {
  const connected = profiles.filter((profile) =>
    statuses.some(
      (status) =>
        status.profileId === profile.id && status.status === "connected",
    ),
  );
  const [from, setFrom] = useState("");
  const [destinations, setDestinations] = useState([
    { id: "first", machine: "", port: "" },
  ]);
  const [fromPort, setFromPort] = useState("");
  const [pending, setPending] = useState<{
    id: string;
    action: ForwardAction;
  } | null>(null);
  const [deleting, setDeleting] = useState<Forward | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState<{ id: string; message: string } | null>(
    null,
  );
  const tunnels = useQuery({
    queryKey: ["ssh", "port-forwarding"],
    queryFn: () => invoke<Forward[]>("ssh_forward_list"),
    enabled: desktopAvailable,
    refetchInterval: 2000,
    retry: false,
  });
  const label = (id: string) =>
    id === host
      ? "Host"
      : (profiles.find((profile) => profile.id === id)?.name ?? "VPS");
  const selectable = (id: string) =>
    id === host || connected.some((profile) => profile.id === id);
  const sameMachine = destinations.some(({ machine }) => machine === from);
  const selectedDestinations = destinations
    .map(({ machine }) => machine)
    .filter(Boolean);
  const duplicateDestination =
    new Set(selectedDestinations).size !== selectedDestinations.length;
  const destinationLimit = connected.length + (selectable(from) ? 0 : 1);
  const ready =
    desktopAvailable &&
    selectable(from) &&
    validPort(fromPort) &&
    !sameMachine &&
    !duplicateDestination &&
    destinations.every(
      ({ machine, port }) => selectable(machine) && validPort(port),
    );

  function updateDestination(
    id: string,
    patch: { machine?: string; port?: string },
  ) {
    setDestinations((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }
  async function run(
    id: string,
    action: ForwardAction,
    operation: () => Promise<unknown>,
  ) {
    setPending({ id, action });
    setError(null);
    try {
      await operation();
      return true;
    } catch (err) {
      setError({ id, message: safeError(err) });
      return false;
    } finally {
      await tunnels.refetch();
      setPending(null);
    }
  }
  const forwards = tunnels.data ?? [];
  const activeCount = forwards.filter((forward) => forward.active).length;
  function endpoint(forward: Forward, source: boolean) {
    const machine = source
      ? (forward.sourceProfileId ??
        (forward.fromHost ? host : forward.profileId))
      : forward.sourceProfileId || forward.fromHost
        ? forward.profileId
        : host;
    const port = source ? forward.fromPort : forward.toPort;
    return (
      <>
        {label(machine)}
        <span className="whitespace-nowrap">:{port}</span>
      </>
    );
  }
  function machineSelect(
    value: string,
    onChange: (value: string) => void,
    id: string,
    disabledMachines: readonly string[],
  ) {
    return (
      <Select
        value={value || null}
        onValueChange={(next) => onChange(next ?? "")}
        disabled={busy}
      >
        <SelectTrigger
          id={id}
          className="w-full min-w-0 text-base data-[size=default]:h-9 md:text-sm"
          title={value ? label(value) : undefined}
        >
          <SelectValue className="min-w-0 truncate">
            {value ? label(value) : "Select machine"}
          </SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectItem value={host} disabled={disabledMachines.includes(host)}>
            Host
          </SelectItem>
          {connected.map((profile) => (
            <SelectItem
              key={profile.id}
              value={profile.id}
              disabled={disabledMachines.includes(profile.id)}
            >
              <span className="truncate" title={profile.name}>
                {profile.name}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  return (
    <main
      aria-labelledby="port-forwarding-heading"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-7 sm:px-9 sm:py-9"
    >
      <div className="mx-auto w-full max-w-3xl">
        <header className="border-b border-border/70 pb-6">
          <h1
            id="port-forwarding-heading"
            className="text-2xl font-semibold tracking-tight"
          >
            Port Forwarding
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Access a TCP service on another machine through your SSH connection.
          </p>
        </header>
        <form
          className="space-y-5 border-b border-border/70 py-6"
          aria-busy={pending?.action === "create"}
          onSubmit={(event) => {
            event.preventDefault();
            if (ready && !busy)
              void run("create", "create", async () => {
                const failed: typeof destinations = [];
                const messages: string[] = [];
                for (const { id, machine, port } of destinations) {
                  try {
                    await invoke("ssh_forward_start", {
                      profileId: machine === host ? from : machine,
                      sourceProfileId:
                        from !== host && machine !== host ? from : null,
                      fromHost: from === host,
                      fromPort: Number(fromPort),
                      toPort: Number(port),
                    });
                  } catch (error) {
                    failed.push({ id, machine, port });
                    messages.push(
                      `${label(machine)}:${port} · ${safeError(error)}`,
                    );
                  }
                }
                if (failed.length > 0) {
                  if (failed.length < destinations.length)
                    setDestinations(failed);
                  throw messages.join("\n");
                }
              });
          }}
        >
          <div className="grid items-start gap-5 sm:grid-cols-2">
            <div className="grid min-w-0 gap-4">
              <div className="grid min-w-0 gap-2">
                <label htmlFor="forward-from" className="text-sm font-medium">
                  From
                </label>
                {machineSelect(
                  from,
                  setFrom,
                  "forward-from",
                  destinations.map(({ machine }) => machine),
                )}
              </div>
              <div className="grid gap-2">
                <label
                  htmlFor="forward-from-port"
                  className="text-sm font-medium"
                >
                  From Port
                </label>
                <Input
                  id="forward-from-port"
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={fromPort}
                  onChange={(event) => setFromPort(event.target.value)}
                  disabled={busy}
                  placeholder="3000"
                />
              </div>
            </div>
            <div className="min-w-0 space-y-4">
              {destinations.map(({ id, machine, port }, index) => {
                const suffix = index ? ` ${index + 1}` : "";
                const machineId = `forward-to-${id}`;
                const portId = `forward-to-port-${id}`;
                return (
                  <div key={id} className="grid min-w-0 gap-4">
                    <div className="grid min-w-0 gap-2">
                      <label
                        htmlFor={machineId}
                        className="text-sm font-medium"
                      >
                        To{suffix}
                      </label>
                      <div className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1">
                          {machineSelect(
                            machine,
                            (value) =>
                              updateDestination(id, { machine: value }),
                            machineId,
                            [
                              from,
                              ...destinations
                                .filter((row) => row.id !== id)
                                .map((row) => row.machine),
                            ],
                          )}
                        </div>
                        {destinations.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove destination ${index + 1}`}
                            disabled={busy}
                            onClick={() =>
                              setDestinations((rows) =>
                                rows.filter((row) => row.id !== id),
                              )
                            }
                          >
                            <X />
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="grid gap-2">
                      <label htmlFor={portId} className="text-sm font-medium">
                        To Port{suffix}
                      </label>
                      <Input
                        id={portId}
                        type="number"
                        min={1}
                        max={65535}
                        required
                        value={port}
                        onChange={(event) =>
                          updateDestination(id, { port: event.target.value })
                        }
                        disabled={busy}
                        placeholder="8080"
                      />
                    </div>
                  </div>
                );
              })}
              <Button
                type="button"
                variant="outline"
                disabled={busy || destinations.length >= destinationLimit}
                onClick={() =>
                  setDestinations((rows) => [
                    ...rows,
                    {
                      id: crypto.randomUUID(),
                      machine: "",
                      port: rows[0].port,
                    },
                  ])
                }
              >
                <Plus /> Add destination
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            {connected.length === 0
              ? "Connect to a VPS to enable forwarding."
              : sameMachine
                ? "Choose a destination different from the source."
                : duplicateDestination
                  ? "Choose a different machine for each destination."
                  : "The service will be accessible at 127.0.0.1 on each destination."}
          </p>
          <Button type="submit" size="lg" disabled={!ready || busy}>
            {pending?.action === "create" && (
              <LoaderCircle className="motion-safe:animate-spin" />
            )}
            {pending?.action === "create" ? "Starting…" : "Start Forwarding"}
          </Button>
          {error?.id === "create" && (
            <p
              role="alert"
              className="text-sm whitespace-pre-line text-destructive"
            >
              {error.message}
            </p>
          )}
        </form>
        <section
          aria-labelledby="saved-forwards-heading"
          className="space-y-4 py-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="saved-forwards-heading" className="text-sm font-semibold">
              Saved forwards
            </h2>
            {forwards.length > 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {activeCount} active · {forwards.length - activeCount} stopped
              </span>
            )}
          </div>
          {error && error.id !== "create" && !deleting && (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          )}
          {tunnels.error ? (
            <p role="alert" className="text-sm text-destructive">
              {safeError(tunnels.error)}
            </p>
          ) : tunnels.isLoading ? (
            <p role="status" className="text-sm text-muted-foreground">
              Loading forwards…
            </p>
          ) : forwards.length > 0 ? (
            <ul className="divide-y overflow-hidden rounded-lg border">
              {forwards.map((forward) => {
                const connected =
                  selectable(forward.profileId) &&
                  (!forward.sourceProfileId ||
                    selectable(forward.sourceProfileId));
                const loading = pending?.id === forward.id;
                return (
                  <li key={forward.id} className="@container px-4 py-3">
                    <div className="grid items-center gap-3 @lg:grid-cols-[minmax(0,1fr)_auto]">
                      <div className="min-w-0 space-y-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                          <span className="min-w-0 wrap-anywhere tabular-nums font-medium">
                            {endpoint(forward, true)}
                          </span>
                          <div className="flex min-w-0 items-center gap-2">
                            <ArrowRight
                              className="size-4 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 wrap-anywhere tabular-nums font-medium">
                              {endpoint(forward, false)}
                            </span>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span
                            className={`inline-flex items-center gap-1.5 ${forward.active ? "text-success" : ""}`}
                          >
                            <span
                              className="size-1.5 rounded-full bg-current"
                              aria-hidden="true"
                            />
                            {forward.active ? "Active" : "Stopped"}
                          </span>
                          {!forward.active && !connected && (
                            <span>· SSH connection required</span>
                          )}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 @lg:justify-end">
                        <Button
                          variant="outline"
                          disabled={busy || (!forward.active && !connected)}
                          onClick={() => {
                            const action = forward.active ? "stop" : "start";
                            void run(forward.id, action, () =>
                              invoke(
                                forward.active
                                  ? "ssh_forward_stop"
                                  : "ssh_forward_resume",
                                { id: forward.id },
                              ),
                            );
                          }}
                          className="min-w-20"
                        >
                          {loading && pending?.action !== "delete" ? (
                            <LoaderCircle className="motion-safe:animate-spin" />
                          ) : forward.active ? (
                            <Square />
                          ) : (
                            <Play />
                          )}
                          {loading && pending?.action !== "delete"
                            ? pending?.action === "stop"
                              ? "Stopping…"
                              : "Starting…"
                            : forward.active
                              ? "Stop"
                              : "Start"}
                        </Button>
                        <Tooltip content="Delete forward">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Delete forward"
                            disabled={busy}
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => {
                              setError(null);
                              setDeleting(forward);
                            }}
                          >
                            <Trash2 aria-hidden="true" />
                          </Button>
                        </Tooltip>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No saved forwards.</p>
          )}
        </section>
      </div>
      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDeleting(null);
            setError(null);
          }
        }}
      >
        {deleting && (
          <DialogContent showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>Delete port forward?</DialogTitle>
              <DialogDescription>
                {deleting.active
                  ? "This will stop the tunnel and remove its saved configuration."
                  : "This will remove the saved configuration."}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
              <span className="wrap-anywhere">{endpoint(deleting, true)}</span>
              <ArrowRight
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span className="wrap-anywhere">{endpoint(deleting, false)}</span>
            </div>
            {error?.id === deleting.id && (
              <p role="alert" className="text-sm text-destructive">
                {error.message}
              </p>
            )}
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setDeleting(null)}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  if (
                    await run(deleting.id, "delete", () =>
                      invoke("ssh_forward_delete", { id: deleting.id }),
                    )
                  )
                    setDeleting(null);
                }}
              >
                {pending?.action === "delete" && (
                  <LoaderCircle className="motion-safe:animate-spin" />
                )}
                {pending?.action === "delete" ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </main>
  );
}
