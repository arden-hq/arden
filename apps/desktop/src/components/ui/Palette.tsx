import { useCallback, useRef, useState, type ReactNode } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { motion, useReducedMotionConfig } from "motion/react";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import { MOTION, POSE_SHEET_IN, SHEET_EXIT_TRANSITION, sheetMotion } from "@/lib/motion/tokens";
import { useRetainedPresence } from "@/components/workspace/useRetainedPresence";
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
  kind: "command" | "detailed";
  children: ReactNode;
}): React.JSX.Element | null {
  const layerRef = useRef<HTMLDivElement>(null);
  const [layerMounted, setLayerMounted] = useState(false);
  const attachLayer = useCallback((node: HTMLDivElement | null) => {
    layerRef.current = node;
    setLayerMounted(node !== null);
  }, []);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const present = useRetainedPresence(
    open,
    (reducedMotion ? MOTION.reduced : Math.max(MOTION.base, SHEET_EXIT_TRANSITION.duration)) * 1_000
  );
  const overlayLayer = useOverlayLayer(layerRef, present && layerMounted, onClose, {
    sharedScrim: true,
    sharedScrimOpen: open
  });
  const pose = sheetMotion({ open, reducedMotion });

  const root = document.querySelector<HTMLElement>("#app");
  if (!root || !present) return null;
  return (
    <BaseDialog.Root open={present} modal="trap-focus" disablePointerDismissal>
      <BaseDialog.Portal container={root}>
        <OverlayLayerScope layer={overlayLayer}>
          <div
            ref={attachLayer}
            data-overlay-layer="modal"
            data-overlay-state={open ? "open" : "closing"}
            aria-hidden={open ? undefined : "true"}
            inert={open ? undefined : true}
            className="contents"
          >
            <div className="fixed inset-0 z-[var(--z-sheet)] pointer-events-none">
              <BaseDialog.Popup
                role="dialog"
                aria-modal="true"
                aria-label={label}
                {...CORNER.menu}
                data-picker-layout="palette"
                data-palette-kind={kind}
                className="surface-panel surface-sheet palette pointer-events-auto [--surface-radius:var(--r-menu)] absolute top-[11vh] left-[max(1rem,calc(50%-19.25rem))] right-[max(1rem,calc(50%-19.25rem))] max-h-[min(31.25rem,86vh)] overflow-hidden bg-[var(--floating)] shadow-[var(--shadow-5)] max-[46.25rem]:top-18 max-[46.25rem]:inset-x-2 [@media(max-height:38rem)]:top-10 [@media(max-height:38rem)]:max-h-[calc(100vh-5rem)]"
                onClick={(event) => event.stopPropagation()}
                render={
                  <motion.div
                    initial={reducedMotion ? { opacity: 0 } : POSE_SHEET_IN}
                    animate={pose.pose}
                    transition={pose.transition}
                  />
                }
              >
                {children}
              </BaseDialog.Popup>
            </div>
          </div>
        </OverlayLayerScope>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
