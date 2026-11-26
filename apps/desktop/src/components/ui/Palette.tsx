import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotionConfig } from "motion/react";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import { MOTION, POSE_SHEET_IN, SHEET_EXIT_TRANSITION, sheetMotion } from "@/lib/motion/tokens";
import { useRetainedPresence } from "@/components/workspace/useRetainedPresence";
import "@/components/ui/palette.css";
import "@/components/layout/picker-layout.css";
import { CORNER } from "@/components/layout/corners";

export function Palette({
  open,
  onClose,
  label,
  kind,
  children
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  /** "command": one-line rows; "detailed": rows with a title and a detail line. */
  kind: "command" | "detailed";
  children: ReactNode;
}): React.ReactPortal | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const present = useRetainedPresence(
    open,
    (reducedMotion ? MOTION.reduced : Math.max(MOTION.base, SHEET_EXIT_TRANSITION.duration)) * 1_000
  );
  const overlayLayer = useOverlayLayer(layerRef, present, onClose, {
    sharedScrim: true,
    sharedScrimOpen: open
  });
  useFocusTrap(panelRef, present);
  const pose = sheetMotion({ open, reducedMotion });

  const root = document.querySelector("#app");
  if (!root || !present) return null;
  return createPortal(
    <OverlayLayerScope layer={overlayLayer}>
      <div
        ref={layerRef}
        data-overlay-layer="modal"
        data-overlay-state={open ? "open" : "closing"}
        aria-hidden={open ? undefined : "true"}
        inert={open ? undefined : true}
        className="contents"
      >
        <div className="fixed inset-0 z-[var(--z-sheet)] pointer-events-none">
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            {...CORNER.menu}
            data-picker-layout="palette"
            data-palette-kind={kind}
            className="surface-panel surface-sheet palette pointer-events-auto"
            initial={reducedMotion ? { opacity: 0 } : POSE_SHEET_IN}
            animate={pose.pose}
            transition={pose.transition}
            onClick={(event) => event.stopPropagation()}
          >
            {children}
          </motion.div>
        </div>
      </div>
    </OverlayLayerScope>,
    root
  );
}
