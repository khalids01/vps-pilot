import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { type ConnectionStatus, type ServerProfile, safeError } from "./api";

interface Snapshot {
  port: number;
  connections: { peer: string; port: number; local: string }[];
  error?: string;
}
export function SshConnections({
  profile,
  status,
  active,
}: {
  profile: ServerProfile;
  status?: ConnectionStatus;
  active: boolean;
}) {
  const connected = status?.status === "connected" && !!status.connectionId;
  const query = useQuery({
    queryKey: ["ssh", "incoming", profile.id, status?.connectionId],
    queryFn: async () => {
      const result = await invoke<Snapshot>("ssh_incoming_connections", {
        profileId: profile.id,
        connectionId: status?.connectionId,
      });
      if (result.error) throw Error(result.error);
      return result;
    },
    enabled: active && connected,
    staleTime: 15000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const data = connected ? query.data : undefined;
  return (
    <section
      aria-label="SSH connections"
      className="space-y-2 border-t pt-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span>SSH connections · {data?.connections.length ?? "—"}</span>
        {connected && (
          <Tooltip content="Refresh SSH connections">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Refresh SSH connections"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw
                className={query.isFetching ? "animate-spin" : undefined}
              />
            </Button>
          </Tooltip>
        )}
      </div>
      {!connected ? (
        <p className="text-muted-foreground">Disconnected</p>
      ) : query.error ? (
        <p role="alert">{safeError(query.error)}</p>
      ) : data ? (
        <>
          <p className="text-muted-foreground">Port {data.port} · TCP peers</p>
          <div className="max-h-32 overflow-auto font-mono text-muted-foreground">
            {data.connections.map((item) => (
              <p
                key={`${item.local}-${item.peer}-${item.port}`}
                className="break-all"
              >
                {item.peer.includes(":") ? `[${item.peer}]` : item.peer}:
                {item.port}
              </p>
            ))}
          </div>
        </>
      ) : (
        <p className="text-muted-foreground">
          {query.isFetching ? "Checking…" : "Unavailable"}
        </p>
      )}
    </section>
  );
}
