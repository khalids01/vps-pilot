import { PointerActivationConstraints } from "@dnd-kit/dom";
import {
  DragDropProvider,
  KeyboardSensor,
  PointerSensor,
} from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { Columns2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  MenuItem,
} from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { type ToolId, toolIds } from "./fixtures";
import type { ToolPair } from "./tool-split";

export function toolTabs(value: unknown): ToolId[] {
  return [
    ...new Set(
      Array.isArray(value)
        ? value.filter(
            (id): id is ToolId => toolIds.includes(id) && id !== "helper",
          )
        : [],
    ),
  ].slice(0, toolIds.length);
}
export function closeToolTab(
  tabs: ToolId[],
  selected: ToolId,
  closing: ToolId,
) {
  const index = tabs.indexOf(closing);
  const next = tabs.filter((id) => id !== closing);
  return {
    tabs: next,
    selected:
      selected === closing
        ? (next[Math.min(Math.max(index, 0), next.length - 1)] ?? "overview")
        : selected,
  };
}
export function reorderToolTabs(tabs: ToolId[], id: ToolId, index: number) {
  const result = [...tabs];
  const from = result.indexOf(id);
  if (from < 0 || index < 0 || index >= result.length) return result;
  result.splice(from, 1);
  result.splice(index, 0, id);
  return result;
}
interface ToolTabsProps {
  tabs: ToolId[];
  selected: ToolId;
  labels: Record<ToolId, string>;
  onSelect: (tool: ToolId) => void;
  onClose: (tool: ToolId) => void;
  onSplit: (pair: ToolPair) => void;
  onReorder: (tools: ToolId[]) => void;
}
function ToolTab({
  id,
  index,
  props,
  marked,
  onChoose,
  onSplit,
}: {
  id: ToolId;
  index: number;
  props: ToolTabsProps;
  marked: boolean;
  onChoose: (shift: boolean) => void;
  onSplit: () => void;
}) {
  const { ref, handleRef, isDragging } = useSortable({
    id,
    index,
    group: "tool-tabs",
    type: "tool-tab",
    accept: "tool-tab",
  });
  const { tabs, selected, labels, onClose, onReorder } = props;
  return (
    <div
      ref={ref}
      className={`relative shrink-0 ${isDragging ? "z-20 opacity-80" : ""}`}
    >
      <ContextMenu>
        <ContextMenuTrigger
          render={<div />}
          className={`flex items-center rounded-t-lg border border-b-0 ${selected === id ? "border-border bg-accent text-primary" : "border-transparent text-muted-foreground hover:bg-accent/40"} ${marked ? "ring-1 ring-inset ring-primary/60" : ""}`}
        >
          <button
            ref={handleRef}
            type="button"
            role="tab"
            aria-selected={marked || selected === id}
            data-tool-id={id}
            data-active={selected === id || undefined}
            tabIndex={
              selected === id || (!tabs.includes(selected) && index === 0)
                ? 0
                : -1
            }
            onClick={(event) => onChoose(event.shiftKey)}
            className="cursor-grab touch-none select-none rounded-tl-lg px-3 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
          >
            {labels[id]}
          </button>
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
        </ContextMenuTrigger>
        <ContextMenuContent>
          <MenuItem onClick={onSplit}>Open in split view</MenuItem>
          <MenuItem
            disabled={index === 0}
            onClick={() => onReorder(reorderToolTabs(tabs, id, index - 1))}
          >
            Move tab left
          </MenuItem>
          <MenuItem
            disabled={index === tabs.length - 1}
            onClick={() => onReorder(reorderToolTabs(tabs, id, index + 1))}
          >
            Move tab right
          </MenuItem>
          <MenuItem onClick={() => onClose(id)}>Close tool tab</MenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
export function ToolTabs(props: ToolTabsProps) {
  const { tabs, selected, onSelect, onSplit, onReorder } = props;
  const [selection, setSelection] = useState<ToolId[]>([]);
  const hasSelectedTab = tabs.includes(selected);
  useEffect(() => {
    setSelection(hasSelectedTab ? [selected] : []);
  }, [selected, hasSelectedTab]);
  const marked = selection.filter((id) => tabs.includes(id));
  function choose(id: ToolId, shift: boolean) {
    if (shift) {
      const anchor = marked[0] ?? (tabs.includes(selected) ? selected : id);
      setSelection(anchor === id ? [id] : [anchor, id]);
    } else {
      setSelection([id]);
      onSelect(id);
    }
  }
  function split(id?: ToolId) {
    const pair =
      marked.length === 2 && (!id || marked.includes(id))
        ? marked
        : id && id !== selected
          ? [selected, id]
          : [];
    if (pair.length === 2) {
      onSplit(pair as ToolPair);
      setSelection([]);
    }
  }
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <DragDropProvider
        sensors={[
          PointerSensor.configure({
            activationConstraints: [
              new PointerActivationConstraints.Distance({ value: 6 }),
            ],
          }),
          KeyboardSensor,
        ]}
        onDragEnd={(event) => {
          const source = event.operation.source;
          if (
            !event.canceled &&
            isSortable(source) &&
            source.group === "tool-tabs"
          )
            onReorder(
              reorderToolTabs(tabs, String(source.id) as ToolId, source.index),
            );
        }}
      >
        <div
          role="tablist"
          aria-label="Server tools"
          aria-multiselectable="true"
          className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto"
          onKeyDown={(event) => {
            if (
              !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) ||
              (event.target as HTMLElement).getAttribute("role") !== "tab"
            )
              return;
            event.preventDefault();
            const targetId = (event.target as HTMLElement).dataset
              .toolId as ToolId;
            const index = tabs.indexOf(targetId);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? tabs.length - 1
                  : (index +
                      (event.key === "ArrowRight" ? 1 : -1) +
                      tabs.length) %
                    tabs.length;
            if (tabs[next]) choose(tabs[next], event.shiftKey);
            event.currentTarget
              .querySelectorAll<HTMLButtonElement>('[role="tab"]')
              [next]?.focus();
          }}
        >
          {tabs.map((id, index) => (
            <ToolTab
              key={id}
              id={id}
              index={index}
              props={props}
              marked={marked.includes(id)}
              onChoose={(shift) => choose(id, shift)}
              onSplit={() => split(id)}
            />
          ))}
        </div>
      </DragDropProvider>
      {marked.length === 2 && (
        <Tooltip content="Split selected tabs">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Split selected tabs"
            onClick={() => split()}
          >
            <Columns2 />
          </Button>
        </Tooltip>
      )}
    </div>
  );
}
