import { useLayoutEffect, useState } from "react";

let secondaryOwner: symbol | null = null;

// Portalled dialogs share the actual tab-bar boundary, including zoom and notices.
export function useModalBoundary(
  kind: "primary" | "secondary" = "primary",
  active = true,
) {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!bar || !active) return;
    const root = document.documentElement;
    const property =
      kind === "primary" ? "--vps-tabs-bottom" : "--vps-secondary-tabs-bottom";
    const owner = Symbol();
    if (kind === "secondary") secondaryOwner = owner;
    function measure() {
      if (!bar) return;
      const zoom = Number.parseFloat(getComputedStyle(root).zoom) || 1;
      const value = `${Math.max(0, bar.getBoundingClientRect().bottom / zoom)}px`;
      if (root.style.getPropertyValue(property) !== value)
        root.style.setProperty(property, value);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    if (bar.parentElement) observer.observe(bar.parentElement);
    const styleObserver = new MutationObserver(measure);
    styleObserver.observe(root, {
      attributes: true,
      attributeFilter: ["style"],
    });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      styleObserver.disconnect();
      window.removeEventListener("resize", measure);
      if (kind === "primary" || secondaryOwner === owner) {
        root.style.removeProperty(property);
        if (kind === "secondary") secondaryOwner = null;
      }
    };
  }, [bar, kind, active]);
  return setBar;
}
