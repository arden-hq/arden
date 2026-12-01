import { useCallback, useRef, useState, type ReactNode } from "react";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { motion, useReducedMotionConfig } from "motion/react";
import { SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { SurfaceFoot } from "@/components/layout/SurfaceFoot";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import { SurfaceLevelProvider } from "@/components/workspace/useSurfaceLevel";
import { useRetainedPresence } from "@/components/workspace/useRetainedPresence";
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

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  sm: "flex flex-col w-[min(25rem,calc(100vw-2rem))] max-h-[82vh] overflow-hidden",
  md: "flex flex-col w-[min(32.5rem,calc(100vw-2rem))] max-h-[82vh] overflow-hidden",
  lg: "flex flex-col w-[min(45rem,calc(100vw-2rem))] max-h-[82vh] overflow-hidden",
  xl: "flex flex-col w-[min(55rem,calc(100vw-2rem))] max-h-[82vh] overflow-hidden",
  xxl: "flex flex-col w-[min(64rem,calc(100vw-2rem))] max-h-[88vh] overflow-hidden",
  fit: String.raw`grid w-auto max-h-none overflow-visible [&>.dialog\_\_cell]:contents [&>.dialog\_\_cell>img]:rounded-[var(--surface-radius)]`
};

const DIALOG_CELL_CLASS =
  "dialog__cell grid flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] min-w-0 min-h-0";

function FadeCell({ fade, children }: { fade: false | FadeProps; children: ReactNode }) {
  if (fade === false) return <div className={DIALOG_CELL_CLASS}>{children}</div>;
  return (
    <motion.div {...fade} className={DIALOG_CELL_CLASS}>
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
}: DialogProps): React.JSX.Element | null {
  const layerRef = useRef<HTMLDivElement>(null);
  const [layerMounted, setLayerMounted] = useState(false);
  const attachLayer = useCallback((node: HTMLDivElement | null) => {
    layerRef.current = node;
    setLayerMounted(node !== null);
  }, []);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const present = useRetainedPresence(
    open,
    (reducedMotion ? MOTION.reduced : MOTION.base) * 1_000,
    onExited
  );
  const overlayLayer = useOverlayLayer(layerRef, present && layerMounted, onClose, {
    dismissTransientsOnOpen,
    dismissDisabled: disableEscape,
    sharedScrim: true,
    sharedScrimOpen: open,
    scrimTone
  });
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

  const root = document.querySelector<HTMLElement>("#app");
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

  let fullHeightClass = "";
  if (fullHeight) {
    fullHeightClass =
      size === "xxl"
        ? "h-[88vh] [@media(max-height:38rem)]:h-[calc(100vh-1rem)]"
        : "h-[82vh] [@media(max-height:38rem)]:h-[calc(100vh-1rem)]";
  }

  return (
    <BaseDialog.Root
      open={present}
      modal="trap-focus"
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key" && !disableEscape) onClose();
      }}
    >
      <BaseDialog.Portal container={root}>
        <OverlayLayerScope layer={overlayLayer}>
          <SurfaceKindScope kind="dialog">
            <div
              ref={attachLayer}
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
                <BaseDialog.Popup
                  role={role}
                  aria-modal="true"
                  aria-label={label}
                  data-surface-level={6}
                  data-surface="dialog"
                  {...CORNER.shell}
                  data-size={size}
                  data-full-height={fullHeight ? "" : undefined}
                  data-covered={covered ? "" : undefined}
                  className={`dialog surface-panel surface-sheet surface-radius-lg focus-visible:outline-none pointer-events-auto ${DIALOG_SIZE_CLASS[size]} ${fullHeightClass} ${
                    size !== "fit" ? "[@media(max-height:38rem)]:max-h-[calc(100vh-1rem)]" : ""
                  }`}
                  onClick={(event) => event.stopPropagation()}
                  render={
                    <motion.div
                      initial={
                        originDelta
                          ? { opacity: 0, scale: 0.94, x: originDelta.x, y: originDelta.y }
                          : POSE_SHEET_IN
                      }
                      animate={open ? shown : hidden}
                      transition={reducedMotion ? { duration: MOTION.reduced } : transition}
                    />
                  }
                >
                  <span
                    aria-hidden
                    className={`pointer-events-none absolute inset-0 rounded-[inherit] bg-[color-mix(in_oklab,var(--ink)_8%,transparent)] transition-opacity duration-[var(--motion-base)] ease-[var(--smooth-out)] ${covered ? "opacity-100" : "opacity-0"}`}
                  />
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
                </BaseDialog.Popup>
              </div>
            </div>
          </SurfaceKindScope>
        </OverlayLayerScope>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
