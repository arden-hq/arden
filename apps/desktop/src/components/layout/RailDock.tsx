import type { ReactElement, ReactNode, Ref } from "react";
import { motion } from "motion/react";
import { SIDEBAR_TRANSITION } from "@/lib/motion/tokens";
import { RAIL_DOCK_PLACE, type RailDockPlace } from "./RailDockValues";
import "./rail-dock.css";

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
  return (
    <motion.div
      ref={ref}
      className={
        place === RAIL_DOCK_PLACE.overlay
          ? "rail-dock surface-panel surface-sidebar surface-radius-lg"
          : "rail-dock"
      }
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
