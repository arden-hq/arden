import type { ReactElement, ReactNode, Ref } from "react";
import clsx from "clsx";
import { motion } from "motion/react";
import { SIDEBAR_TRANSITION } from "@/lib/motion/tokens";

const DOCK_BASE =
  "absolute w-[var(--sidebar-width,288px)] overflow-hidden top-0 bottom-0 left-0 z-[var(--z-shell)] max-w-[100vw] bg-surface-sunken shadow-[inset_-1px_0_0_var(--edge)] [&_.workspace-rail]:[--typeset-ground:var(--sunken)] [&_.workspace-rail]:[--surface-radius:var(--r-control)] [&_.workspace-rail]:[--surface-inset:0px] [&_.workspace-rail]:bg-transparent [&_.workspace-rail]:transition-opacity [&_.workspace-rail]:duration-[var(--motion-snap)] [&_.workspace-rail]:ease-[var(--smooth-out)] motion-reduce:[&_.workspace-rail]:duration-[1ms] motion-reduce:[&_.workspace-rail]:delay-0";

const DOCK_COLLAPSED =
  "[&_.workspace-rail]:opacity-0 [&_.workspace-rail]:duration-[var(--motion-base)]";

const OVERLAY_CLASS =
  "surface-panel surface-sidebar surface-radius-lg absolute w-[var(--sidebar-width,288px)] overflow-hidden top-2 bottom-2 left-2 z-[var(--z-panel-overlay)] max-w-[calc(100vw-1rem)]";

export function RailDock({
  ref,
  place,
  collapsed,
  onMoveStart,
  onMoveEnd,
  children
}: {
  ref: Ref<HTMLDivElement>;
  place: RailDockPlace;
  collapsed: boolean;
  onMoveStart: () => void;
  onMoveEnd: () => void;
  children: ReactNode;
}): ReactElement {
  const dock = place === "dock";
  const dockClass = clsx(DOCK_BASE, collapsed && DOCK_COLLAPSED);
  return (
    <motion.div
      ref={ref}
      className={dock ? dockClass : OVERLAY_CLASS}
      data-place={place}
      data-collapsed={collapsed ? "true" : "false"}
      initial={false}
      animate={{ x: collapsed ? "-100%" : 0 }}
      transition={SIDEBAR_TRANSITION}
      onAnimationStart={onMoveStart}
      onAnimationComplete={onMoveEnd}
      style={{ pointerEvents: collapsed ? "none" : "auto" }}
      aria-hidden={collapsed}
      inert={collapsed}
    >
      {children}
    </motion.div>
  );
}

export type RailDockPlace = "dock" | "overlay";
