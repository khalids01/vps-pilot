import { Expand, Minimize2, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** Changes presentation in place so live terminal channels stay mounted. */
export function TerminalView({
  label,
  children,
  defaultOptionsVisible = true,
}: {
  label: string;
  children: ReactNode;
  defaultOptionsVisible?: boolean;
}) {
  const [fullView, setFullView] = useState(false);
  const [optionsVisible, setOptionsVisible] = useState(defaultOptionsVisible);
  const optionsId = useId();
  const section = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const resize = (value: number) =>
    setHeight(Math.max(384, Math.min(2400, value)));

  return (
    <section
      ref={section}
      style={!fullView && height ? { height, flex: "none" } : undefined}
      aria-label={label}
      className={`terminal-view flex min-h-96 flex-1 flex-col gap-3 ${fullView ? "terminal-view-full fixed inset-0 z-40 bg-background p-3" : ""}`}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b pb-2">
        <span className="min-w-0 break-words text-xs text-muted-foreground">
          {label}
        </span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={optionsVisible}
            aria-controls={optionsId}
            onClick={() => setOptionsVisible((visible) => !visible)}
          >
            <SlidersHorizontal aria-hidden="true" />
            {optionsVisible ? "Hide options" : "Show options"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-pressed={fullView}
            onClick={() => setFullView((full) => !full)}
          >
            {fullView ? (
              <Minimize2 aria-hidden="true" />
            ) : (
              <Expand aria-hidden="true" />
            )}
            {fullView ? "Exit full view" : "Full terminal view"}
          </Button>
        </div>
      </div>
      <div
        id={optionsId}
        className={`terminal-view-content flex min-h-0 flex-1 flex-col gap-3 ${optionsVisible ? "" : "terminal-options-hidden"}`}
      >
        {children}
      </div>
      {!fullView && (
        <button
          type="button"
          aria-label="Resize terminal height"
          title="Drag to resize terminal height; use arrow keys for small adjustments"
          className="flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center rounded border-0 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.preventDefault();
            drag.current = {
              y: event.clientY,
              height: section.current?.getBoundingClientRect().height ?? 384,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (
              drag.current &&
              event.currentTarget.hasPointerCapture(event.pointerId)
            )
              resize(drag.current.height + event.clientY - drag.current.y);
          }}
          onPointerUp={(event) => {
            drag.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            resize(
              (section.current?.getBoundingClientRect().height ?? 384) +
                (event.key === "ArrowDown" ? 32 : -32),
            );
          }}
        >
          <span className="h-1 w-12 rounded-full bg-border" />
        </button>
      )}
    </section>
  );
}
