import { useQuery } from "@tanstack/react-query";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { safeError, useServerProfiles } from "@/features/ssh/api";

type Status = {
  enabled: boolean;
  executable: string | null;
  nextRead?: { id: string; alias: string | null; fields: string[] | null };
  review: { id: string; pid: number; granted: boolean } | null;
};

function Review({
  review,
  executable,
  busy,
  decide,
}: {
  review: NonNullable<Status["review"]>;
  executable: string;
  busy: boolean;
  decide: (selection: string[] | null, pm2?: boolean) => Promise<void>;
}) {
  const profiles = useServerProfiles();
  const [selection, setSelection] = useState<string[]>([]);
  const [pm2, setPm2] = useState(false);
  return (
    <div className="space-y-3 rounded-lg border border-border/70 p-3">
      <p className="break-all text-sm">
        <span className="font-medium">{executable}</span> (PID {review.pid})
      </p>
      {review.granted ? (
        <p className="text-sm text-muted-foreground">
          Approved for this connection for up to 15 minutes.
        </p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">
            Share selected servers
          </legend>
          <p className="text-sm text-muted-foreground">
            The client can read these display names, connection status, root
            disk space, and memory. The client may send this data to its AI
            provider.
          </p>
          {profiles.isPending && <p className="text-sm">Loading servers…</p>}
          {profiles.isError && (
            <p className="text-sm" role="alert">
              Could not load saved servers.
            </p>
          )}
          {profiles.data?.length === 0 && (
            <p className="text-sm">Save a server before approving access.</p>
          )}
          {profiles.data?.map((profile) => (
            <label
              className="flex items-center gap-2 text-sm"
              key={profile.id}
              htmlFor={`mcp-profile-${profile.id}`}
            >
              <Checkbox
                id={`mcp-profile-${profile.id}`}
                checked={selection.includes(profile.id)}
                disabled={busy}
                onCheckedChange={(checked) =>
                  setSelection((current) =>
                    checked
                      ? [...current, profile.id]
                      : current.filter((id) => id !== profile.id),
                  )
                }
              />
              {profile.name}
            </label>
          ))}
          <label
            className="flex items-center gap-2 text-sm"
            htmlFor="mcp-share-pm2"
          >
            <Checkbox
              id="mcp-share-pm2"
              checked={pm2}
              disabled={busy}
              onCheckedChange={setPm2}
            />
            Also share PM2 process status
          </label>
        </fieldset>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void decide(null)}
        >
          {review.granted ? "Revoke access" : "Reject"}
        </Button>
        {!review.granted && (
          <Button
            size="sm"
            disabled={busy || selection.length === 0}
            onClick={() => void decide(selection, pm2)}
          >
            Approve read access
          </Button>
        )}
      </div>
    </div>
  );
}

export function LocalMcpSettings() {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const linuxDesktop = isTauri() && navigator.userAgent.includes("Linux");
  const status = useQuery({
    queryKey: ["local-mcp-status"],
    queryFn: () => invoke<Status>("mcp_status"),
    enabled: linuxDesktop,
    refetchInterval: (query) => (query.state.data?.enabled ? 750 : false),
  });
  if (!linuxDesktop) return null;

  async function change(command: string, args?: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      await invoke(command, args);
    } catch (failure) {
      setError(safeError(failure));
    } finally {
      await status.refetch();
      setBusy(false);
    }
  }

  const current = status.data;
  const review = current?.review;
  return (
    <section
      aria-labelledby="local-mcp-heading"
      className="space-y-3 border-b border-border/70 py-6"
    >
      <h2 id="local-mcp-heading" className="text-sm font-semibold">
        Local MCP access
      </h2>
      {status.isError && (
        <p className="text-sm" role="alert">
          Could not check local MCP access.
        </p>
      )}
      {current?.enabled ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {review
                ? "A local client is connected."
                : "Waiting for the companion to request access."}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void change("mcp_disable")}
            >
              Disable local MCP
            </Button>
          </div>
          {review?.granted && !current.nextRead && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void change("mcp_next_read", { id: review.id, approve: null })
              }
            >
              Review next read
            </Button>
          )}
          {current.nextRead && (
            <div className="space-y-2 text-sm">
              <p>
                {current.nextRead.alias
                  ? `Read ${current.nextRead.fields?.join(" and ")} on ${current.nextRead.alias}?`
                  : "Armed for one overview request within 30 seconds."}
              </p>
              {current.nextRead.alias && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void change("mcp_next_read", {
                        id: current.nextRead?.id,
                        approve: false,
                      })
                    }
                  >
                    Reject read
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void change("mcp_next_read", {
                        id: current.nextRead?.id,
                        approve: true,
                      })
                    }
                  >
                    Approve this read
                  </Button>
                </div>
              )}
            </div>
          )}
          {review && current.executable && (
            <Review
              key={review.id}
              review={review}
              executable={current.executable}
              busy={busy}
              decide={(selection, pm2) =>
                change("mcp_review", { id: review.id, selection, pm2 })
              }
            />
          )}
        </>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void change("mcp_enable", { executable: path.trim() });
          }}
        >
          <label className="text-sm" htmlFor="local-mcp-executable">
            Companion executable path
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="local-mcp-executable"
              className="min-w-48 flex-1"
              placeholder="/home/you/.local/bin/vps-pilot-mcp"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={busy || !current || !path.trim().startsWith("/")}
            >
              Enable local MCP
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
