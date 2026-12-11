import type { ReactElement, ReactNode, Ref } from "react";

const DOCK_BASE =
  "absolute w-[var(--sidebar-width,288px)] overflow-hidden top-0 bottom-0 left-0 max-w-[100vw] bg-transparent shadow-none [&_.workspace-rail]:[--typeset-ground:var(--shell-bg)] [&_.workspace-rail]:[--surface-radius:var(--r-control)] [&_.workspace-rail]:[--surface-inset:0px] [&_.workspace-rail]:bg-transparent";

const OVERLAY_CLASS =
  "surface-panel surface-sidebar surface-radius-lg absolute w-[var(--sidebar-width,288px)] overflow-hidden top-2 bottom-2 left-2 z-[var(--z-panel-overlay)] max-w-[calc(100vw-1rem)]";

export function RailDock({
  ref,
  place,
  collapsed,
  children
}: {
  ref: Ref<HTMLDivElement>;
  place: RailDockPlace;
  collapsed: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      ref={ref}
      className={place === "dock" ? DOCK_BASE : OVERLAY_CLASS}
      data-rail-dock=""
      data-place={place}
      data-collapsed={collapsed ? "true" : "false"}
      style={{ pointerEvents: collapsed ? "none" : "auto" }}
      aria-hidden={collapsed}
      inert={collapsed}
    >
      {children}
    </div>
  );
}

export type RailDockPlace = "dock" | "overlay";
