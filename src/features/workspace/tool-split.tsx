import { ArrowLeftRight, Columns2, Square } from "lucide-react";
import type { RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import type { ToolId } from "./fixtures";

export type ToolPair = [ToolId, ToolId];
export const clampSplit = (ratio: number) => Math.max(25, Math.min(75, ratio));
export function SplitToolControls({
  tabs,
  selected,
  pair,
  labels,
  onSplit,
  onSwap,
  onUnsplit,
}: {
  tabs: ToolId[];
  selected: ToolId;
  pair: ToolPair | null;
  labels: Record<ToolId, string>;
  onSplit: (id: ToolId) => void;
  onSwap: () => void;
  onUnsplit: () => void;
}) {
  const choices = [
    ...new Set([...tabs, "terminal", "pm2", "files", "proxy"] as ToolId[]),
  ].filter((id) => id !== selected);
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Menu>
        <Tooltip content="Split tool view">
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Split tool view"
              >
                <Columns2 />
              </Button>
            }
          />
        </Tooltip>
        <MenuContent>
          {choices.map((id) => (
            <MenuItem key={id} onClick={() => onSplit(id)}>
              Split with {labels[id]}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {pair && (
        <>
          <Tooltip content="Swap split views">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Swap split views"
              onClick={onSwap}
            >
              <ArrowLeftRight />
            </Button>
          </Tooltip>
          <Tooltip content="Unsplit tools">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Unsplit tools"
              onClick={onUnsplit}
            >
              <Square />
            </Button>
          </Tooltip>
        </>
      )}
    </div>
  );
}
export function ToolDivider({
  ratio,
  container,
  onChange,
  onCommit,
}: {
  ratio: number;
  container: RefObject<HTMLElement | null>;
  onChange: (value: number) => void;
  onCommit: () => void;
}) {
  function move(event: React.PointerEvent<HTMLHRElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = container.current?.getBoundingClientRect();
    if (box?.width)
      onChange(clampSplit(((event.clientX - box.x) / box.width) * 100));
  }
  return (
    <hr
      aria-label="Resize split tools"
      aria-orientation="vertical"
      aria-valuenow={Math.round(ratio)}
      aria-valuemin={25}
      aria-valuemax={75}
      tabIndex={0}
      className="relative z-0 m-0 h-full min-h-40 cursor-col-resize touch-none border-0 bg-border outline-none hover:bg-primary focus-visible:bg-primary"
      style={{ gridColumn: 2, gridRow: 1 }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        move(event);
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
        onCommit();
      }}
      onPointerCancel={onCommit}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        onChange(
          event.key === "Home"
            ? 25
            : event.key === "End"
              ? 75
              : clampSplit(ratio + (event.key === "ArrowRight" ? 5 : -5)),
        );
        onCommit();
      }}
    />
  );
}
