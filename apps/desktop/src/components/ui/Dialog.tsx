import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotionConfig } from "motion/react";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { SurfaceFoot } from "@/components/layout/SurfaceFoot";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import { SurfaceLevelProvider } from "@/components/workspace/SurfaceLevel";
import { useRetainedPresence } from "@/components/workspace/useRetainedPresence";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import {
  OverlayLayerScope,
  useCoveredByOverlay,
  useOverlayLayer,
  type ScrimTone
} from "@/lib/dom/overlayStack";
import {
  EASE_DECELERATE,
  MOTION,
  POSE_SHEET_IN,
  POSE_SHEET_OUT,
  POSE_SHEET_VISIBLE,
  ROUTE_FADE_TRANSITION,
  SHEET_ENTER_TRANSITION,
  SHEET_EXIT_TRANSITION,
  modalOriginTransform
} from "@/lib/motion/tokens";
import { statusToneOf } from "@/lib/theme/statusTone";
import { CORNER } from "@/components/layout/corners";

export type DialogSize = "sm" | "md" | "lg" | "xl" | "xxl" | "fit";

type DialogTone = "success" | "warning" | "danger" | "neutral";

interface DialogHeader {
  title: ReactNode;
  meta?: ReactNode;
  status?: ReactNode;
  statusTone?: DialogTone;
  actions?: ReactNode;
  closeLabel?: string;
  stacked?: boolean;
  closable?: boolean;
}

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  size?: DialogSize;
  fullHeight?: boolean;
  header?: DialogHeader | undefined;
  footer?: ReactNode;
  footerStart?: ReactNode;
  footerNote?: string | undefined;
  swapKey?: string;
  scroll?: boolean;
  body?: "content" | "review";
  disableEscape?: boolean;
  elevated?: boolean;
  dismissTransientsOnOpen?: boolean;
  ariaLabel?: string;
  role?: "dialog" | "alertdialog";
  origin?: { x: number; y: number } | null;
  scrimTone?: ScrimTone;
  onExited?: (() => void) | undefined;
}

function FadeCell({ fade, children }: { fade: false | FadeProps; children: ReactNode }) {
  if (fade === false) return <div className="dialog__cell">{children}</div>;
  return (
    <motion.div {...fade} className="dialog__cell">
      {children}
    </motion.div>
  );
}

type FadeProps = {
  initial: { opacity: number };
  animate: { opacity: number };
  transition: { duration: number; ease: readonly [number, number, number, number] };
};

export function Dialog({
  open,
  onClose,
  children,
  size = "md",
  fullHeight = false,
  header,
  footer,
  footerStart,
  footerNote,
  swapKey,
  scroll = true,
  body = "content",
  disableEscape,
  elevated = false,
  dismissTransientsOnOpen = true,
  ariaLabel,
  role = "dialog",
  origin = null,
  scrimTone = "default",
  onExited
}: DialogProps): React.ReactPortal | null {
  const panelRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const present = useRetainedPresence(
    open,
    (reducedMotion ? MOTION.reduced : MOTION.base) * 1_000,
    onExited
  );
  const overlayLayer = useOverlayLayer(layerRef, present, onClose, {
    dismissTransientsOnOpen,
    dismissDisabled: disableEscape,
    sharedScrim: true,
    sharedScrimOpen: open,
    scrimTone
  });
  useFocusTrap(panelRef, present);
  const covered = useCoveredByOverlay(layerRef);

  const [heldOrigin, setHeldOrigin] = useState<{ x: number; y: number } | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setHeldOrigin(origin);
  }
  if (!open && !present && heldOrigin !== null) setHeldOrigin(null);
  const originDelta = modalOriginTransform(heldOrigin);
  const shown = originDelta ? { opacity: 1, scale: 1, x: 0, y: 0 } : POSE_SHEET_VISIBLE;
  const hidden = originDelta
    ? { opacity: 0, scale: 0.94, x: originDelta.x * 0.6, y: originDelta.y * 0.6 }
    : POSE_SHEET_OUT;
  const transition = open ? SHEET_ENTER_TRANSITION : SHEET_EXIT_TRANSITION;

  const root = document.querySelector("#app");
  if (!root) return null;

  const label = ariaLabel ?? (typeof header?.title === "string" ? header.title : undefined);
  const fade = {
    initial: { opacity: 0 },
    animate: { opacity: open ? 1 : 0 },
    transition: { duration: reducedMotion ? MOTION.reduced : MOTION.base, ease: EASE_DECELERATE }
  };
  const content = (
    <SurfaceLevelProvider level={5}>
      {swapKey === undefined ? (
        children
      ) : (
        <motion.div
          key={swapKey}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
        >
          {children}
        </motion.div>
      )}
    </SurfaceLevelProvider>
  );

  return createPortal(
    <OverlayLayerScope layer={overlayLayer}>
      <SurfaceKindScope kind="dialog">
        {present && (
          <div
            ref={layerRef}
            data-overlay-layer="modal"
            data-overlay-state={open ? "open" : "closing"}
            aria-hidden={open ? undefined : "true"}
            inert={open ? undefined : true}
            className="contents"
          >
            <div
              className={`fixed inset-0 grid pointer-events-none place-items-center ${
                elevated ? "z-[var(--z-nested)]" : "z-[var(--z-sheet)]"
              }`}
            >
              <motion.div
                ref={panelRef}
                role={role}
                aria-modal="true"
                aria-label={label}
                tabIndex={-1}
                data-surface-level={5}
                data-surface="dialog"
                {...CORNER.shell}
                data-size={size}
                data-full-height={fullHeight ? "" : undefined}
                data-covered={covered ? "" : undefined}
                className="dialog surface-panel surface-sheet surface-radius-lg focus-visible:outline-none pointer-events-auto"
                initial={
                  originDelta
                    ? { opacity: 0, scale: 0.94, x: originDelta.x, y: originDelta.y }
                    : POSE_SHEET_IN
                }
                animate={open ? shown : hidden}
                transition={reducedMotion ? { duration: MOTION.reduced } : transition}
                onClick={(event) => event.stopPropagation()}
              >
                {header && (
                  <SurfaceHead
                    title={header.title}
                    meta={header.meta}
                    status={header.status}
                    statusTone={header.statusTone && statusToneOf(header.statusTone)}
                    actions={header.actions}
                    stacked={header.stacked}
                    onClose={header.closable === false ? undefined : onClose}
                    closeLabel={header.closeLabel}
                  />
                )}
                {scroll ? (
                  <SurfaceBody kind={body}>{content}</SurfaceBody>
                ) : (
                  <FadeCell fade={header !== undefined && fade}>{content}</FadeCell>
                )}
                {footer && (
                  <SurfaceFoot start={footerStart} note={footerNote}>
                    {footer}
                  </SurfaceFoot>
                )}
              </motion.div>
            </div>
          </div>
        )}
      </SurfaceKindScope>
    </OverlayLayerScope>,
    root
  );
}
