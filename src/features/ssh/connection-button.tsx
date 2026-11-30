import { LoaderCircle, PlugZap, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { ConnectionStatus } from "./api";

export function ConnectionButton({
  status,
  error = false,
  busy = false,
  name,
  className = "",
  onClick,
}: {
  status?: ConnectionStatus["status"];
  error?: boolean;
  busy?: boolean;
  name?: string;
  className?: string;
  onClick: () => void;
}) {
  const connected = status === "connected";
  const pending = busy || status === "connecting";
  const failed = !connected && (error || status === "failed");
  const attention = !connected && !pending && !failed;
  const action = pending ? "Connecting…" : connected ? "Disconnect" : "Connect";
  const label = name
    ? `${action}${pending ? "" : connected ? " from" : " to"} ${name}`
    : action;
  return (
    <Tooltip
      content={`${connected ? "Connected" : failed ? "Connection error" : pending ? "Connecting" : "Disconnected"} · ${label}`}
    >
      <Button
        aria-label={label}
        data-connection-state={
          connected
            ? "connected"
            : failed
              ? "failed"
              : pending
                ? "connecting"
                : "disconnected"
        }
        variant="outline"
        size={name && !connected ? "sm" : "icon-sm"}
        disabled={!status || pending}
        onClick={onClick}
        style={{
          color: connected
            ? "var(--success)"
            : failed
              ? "var(--destructive)"
              : "var(--warning)",
          borderColor: "color-mix(in srgb, currentColor 45%, transparent)",
        }}
        className={`${attention ? "connection-attention" : ""} ${className}`}
      >
        {pending ? (
          <LoaderCircle className="motion-safe:animate-spin" />
        ) : connected ? (
          <Unplug />
        ) : (
          <PlugZap />
        )}
        {name && !connected && <span>{action}</span>}
      </Button>
    </Tooltip>
  );
}
