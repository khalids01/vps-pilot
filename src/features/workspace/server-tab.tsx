import { useSortable } from "@dnd-kit/react/sortable";
import { GripVertical, Server, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TabsTrigger } from "@/components/ui/tabs";
import { Tooltip } from "@/components/ui/tooltip";
import type { ConnectionStatus } from "@/features/ssh/api";
import { ConnectionButton } from "@/features/ssh/connection-button";
import type { SampleServer } from "./fixtures";
import type { Environment } from "./fleet-data";
import { EnvironmentBadge } from "./fleet-store";

export function ServerTab({
  server,
  index,
  environment,
  onClose,
  onActivate,
  onConnectionAction,
  connectionError,
}: {
  server: Pick<SampleServer, "id" | "name"> & {
    detail?: string;
    connectionStatus?: ConnectionStatus["status"];
  };
  index: number;
  environment: Environment;
  onClose: () => void;
  onActivate?: () => void;
  onConnectionAction?: () => void;
  connectionError?: boolean;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id: server.id,
    index,
    group: "vps-tabs",
    type: "vps-tab",
    accept: "vps-tab",
  });
  return (
    <div
      ref={ref}
      className={`relative shrink-0 ${isDragging ? "z-20 opacity-80" : ""}`}
    >
      <TabsTrigger
        id={`tab-${server.id}`}
        value={server.id}
        onClick={onActivate}
        aria-label={
          server.detail ? `${server.name} · ${server.detail}` : server.name
        }
        className={
          server.detail
            ? server.connectionStatus === "connected"
              ? "pr-20 pl-8"
              : "pr-32 pl-8"
            : "pr-10 pl-8"
        }
      >
        <Server className="size-3.5" aria-hidden="true" />
        <Tooltip content={server.detail || server.name}>
          <span>{server.name}</span>
        </Tooltip>
        <EnvironmentBadge environment={environment} />
      </TabsTrigger>
      {server.detail && onConnectionAction && (
        <ConnectionButton
          error={connectionError}
          name={server.name}
          status={server.connectionStatus}
          onClick={onConnectionAction}
          className="absolute top-1 right-8 h-7"
        />
      )}
      <Button
        ref={handleRef}
        variant="ghost"
        size="icon-xs"
        aria-label={`Reorder ${server.name} tab`}
        aria-describedby="server-reorder-help"
        className="absolute top-2 left-1 touch-none cursor-grab text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Close ${server.name} ${server.detail ? "SSH" : "sample"} tab`}
        className="absolute top-2 right-1.5 text-muted-foreground"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
