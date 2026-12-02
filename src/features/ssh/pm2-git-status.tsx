import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  FilePenLine,
  GitBranch,
  LoaderCircle,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export interface GitStatus {
  state: "ready" | "notRepository" | "unavailable" | "limited";
  branch?: string | null;
  branches?: number;
  ahead?: number | null;
  behind?: number | null;
  upstream?: boolean;
  remoteFresh?: boolean;
  changed?: number;
  staged?: number;
  modified?: number;
  untracked?: number;
  conflicts?: number;
  files?: { name: string; status: string }[];
  partial?: boolean;
  checkedAt?: number;
}
export function Pm2GitStatus({
  name,
  status,
  loading,
  stale,
}: {
  name: string;
  status?: GitStatus;
  loading: boolean;
  stale: boolean;
}) {
  const ready = status?.state === "ready";
  const clean = ready && !status.changed && !status.partial;
  const synchronized =
    clean &&
    !stale &&
    status.upstream &&
    status.ahead === 0 &&
    status.behind === 0 &&
    status.remoteFresh;
  const summary = !status
    ? loading
      ? "Checking Git"
      : "Git unavailable"
    : status.state === "notRepository"
      ? "No Git repository"
      : !ready
        ? status.state === "limited"
          ? "Check limit reached"
          : "Git unavailable"
        : [
            status.branch ?? "Detached HEAD",
            status.behind ? `${status.behind} behind` : null,
            status.ahead ? `${status.ahead} ahead` : null,
            status.changed ? `${status.changed} changed` : null,
            synchronized ? "Clean and synchronized" : null,
          ]
            .filter(Boolean)
            .join(" · ");
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={300}
        closeDelay={150}
        render={
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-1.5"
            aria-label={`Git status for ${name}: ${summary}`}
          />
        }
      >
        {loading && !status ? (
          <LoaderCircle className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" />
        ) : (
          <>
            {!!status?.behind && (
              <ArrowDownToLine className="size-3.5 text-amber-600 dark:text-amber-300" />
            )}
            {!!status?.ahead && (
              <ArrowUpFromLine className="size-3.5 text-primary" />
            )}
            {!!status?.changed && (
              <span className="inline-flex items-center gap-0.5 text-xs tabular-nums text-amber-600 dark:text-amber-300">
                <FilePenLine className="size-3.5" />
                {status.partial ? "≥" : ""}
                {status.changed}
              </span>
            )}
            {status?.partial && !status.changed && (
              <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-300" />
            )}
            {synchronized ? (
              <Check className="size-3.5 text-primary" />
            ) : (
              !status?.ahead &&
              !status?.behind &&
              !status?.changed &&
              !status?.partial && (
                <GitBranch className="size-3.5 text-muted-foreground" />
              )
            )}
          </>
        )}
      </PopoverTrigger>
      <PopoverContent
        className="w-72 space-y-2 p-3 text-xs"
        aria-label={`Git details for ${name}`}
      >
        {ready ? (
          <>
            <div className="flex items-start justify-between gap-3">
              <strong className="break-all font-medium">
                {status.branch ?? "Detached HEAD"}
              </strong>
              <span className="shrink-0 text-muted-foreground">
                {status.branches} local{" "}
                {status.branches === 1 ? "branch" : "branches"}
              </span>
            </div>
            <p>
              {status.upstream
                ? `${status.behind ?? "—"} behind · ${status.ahead ?? "—"} ahead`
                : "No upstream"}
            </p>
            <p>
              {status.changed
                ? [
                    status.staged ? `${status.staged} staged` : null,
                    status.modified ? `${status.modified} modified` : null,
                    status.untracked ? `${status.untracked} untracked` : null,
                    status.conflicts ? `${status.conflicts} conflicted` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : status.partial
                  ? "Working tree check incomplete"
                  : "Working tree clean"}
            </p>
            {!!status.files?.length && (
              <ul className="space-y-1 border-t pt-2 font-mono text-[11px] text-muted-foreground">
                {status.files.map((file) => (
                  <li
                    key={`${file.status}:${file.name}`}
                    className="flex gap-2"
                  >
                    <span className="w-5 shrink-0 whitespace-pre">
                      {file.status}
                    </span>
                    <span className="break-all">{file.name}</span>
                  </li>
                ))}
                {(status.changed ?? 0) > status.files.length && (
                  <li>+{(status.changed ?? 0) - status.files.length} more</li>
                )}
              </ul>
            )}
            <p className="border-t pt-2 text-[11px] text-muted-foreground">
              {status.upstream && !status.remoteFresh
                ? "Remote refresh unavailable · cached refs · "
                : ""}
              {stale ? "Stale · " : ""}
              {status.partial ? "Partial · " : ""}
              {status.checkedAt
                ? `Checked ${new Date(status.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                : ""}
            </p>
          </>
        ) : (
          <p>
            {summary}
            {status?.state === "limited" ? " · Refresh to check again" : ""}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
