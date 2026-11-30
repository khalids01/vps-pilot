import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
} from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { type ToolId, toolIds } from "./fixtures";

export function toolTabs(value: unknown, selected: ToolId): ToolId[] {
  const valid = Array.isArray(value)
    ? value.filter(
        (id): id is ToolId => toolIds.includes(id) && id !== "helper",
      )
    : [];
  return [...new Set([...valid, selected])].slice(0, toolIds.length);
}
export function closeToolTab(
  tabs: ToolId[],
  selected: ToolId,
  closing: ToolId,
) {
  const index = tabs.indexOf(closing);
  const next = tabs.filter((id) => id !== closing);
  if (!next.length) next.push("overview");
  return {
    tabs: next,
    selected:
      selected === closing
        ? next[Math.min(Math.max(index, 0), next.length - 1)]
        : selected,
  };
}
export function ToolTabs({
  tabs,
  selected,
  labels,
  onSelect,
  onClose,
  onSplit,
}: {
  tabs: ToolId[];
  selected: ToolId;
  labels: Record<ToolId, string>;
  onSelect: (tool: ToolId) => void;
  onClose: (tool: ToolId) => void;
  onSplit?: (tool: ToolId) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Server tools"
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      onKeyDown={(event) => {
        const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
        if (
          !keys.includes(event.key) ||
          (event.target as HTMLElement).getAttribute("role") !== "tab"
        )
          return;
        event.preventDefault();
        const index = tabs.indexOf(selected);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
                tabs.length;
        onSelect(tabs[next]);
        const buttons =
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="tab"]',
          );
        buttons[next]?.focus();
      }}
    >
      {tabs.map((id) => (
        <ContextMenu key={id}>
          <ContextMenuTrigger
            render={<div />}
            className={`flex shrink-0 items-center rounded-md ${id === selected ? "bg-accent text-primary" : "text-muted-foreground"}`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={id === selected}
              tabIndex={id === selected ? 0 : -1}
              onClick={() => onSelect(id)}
              className="rounded-md px-3 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {labels[id]}
            </button>
            {tabs.length > 1 && (
              <Tooltip content={`Close ${labels[id]} tab`}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Close ${labels[id]} tool tab`}
                  onClick={() => onClose(id)}
                >
                  <X className="size-3" />
                </Button>
              </Tooltip>
            )}
          </ContextMenuTrigger>
          <ContextMenuContent>
            <MenuItem
              disabled={id === selected || !onSplit}
              onClick={() => onSplit?.(id)}
            >
              Open in split view
            </MenuItem>
            <MenuItem onClick={() => onClose(id)}>Close tool tab</MenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </div>
  );
}
