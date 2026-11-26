import { type ReactNode, useSyncExternalStore } from "react";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { usePresenceInert } from "@/lib/motion/presence";
import { EXIT_FAST, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import { CloseButton } from "@/components/ui/CloseButton";
import "@/components/layout/activity-preview.css";
import type { PreviewDragHandlers } from "@/hooks/usePreviewPosition";
export function ActivityPreviewShell({
  ariaLabel,
  className,
  style,
  active,
  dragging,
  dragHandlers,
  owner,
  children
}: {
  ariaLabel: string;
  className?: string;
  style: { left: number; top: number; width: number; height: number };
  active: boolean;
  dragging: boolean;
  dragHandlers: PreviewDragHandlers;
  owner: "user" | "agent";
  children: ReactNode;
}): React.JSX.Element {
  const presence = usePresenceInert();
  const reducedMotion = useReducedMotionConfig();
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const shellProps = {
    className: ["browser-preview", className].filter(Boolean).join(" "),
    "data-reveal-scope": "",
    style,
    "data-active": active && presented ? "true" : undefined,
    "data-dragging": dragging ? "true" : undefined,
    "data-owner": owner,
    role: "group",
    tabIndex: 0,
    "aria-label": ariaLabel,
    "aria-keyshortcuts": "ArrowLeft ArrowRight ArrowUp ArrowDown"
  };
  return (
    <motion.div
      {...shellProps}
      {...dragHandlers}
      {...presence}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST }}
      transition={reducedMotion ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
    >
      {children}
    </motion.div>
  );
}

export function ActivityPreviewTray({
  children,
  dismissLabel,
  onDismiss
}: {
  children?: ReactNode;
  dismissLabel: string;
  onDismiss: () => void;
}): React.JSX.Element {
  return (
    <div className="browser-preview__tray-row">
      {children}
      <CloseButton
        variant="bare"
        push
        className="browser-preview__act"
        label={dismissLabel}
        title={dismissLabel}
        onClick={onDismiss}
      />
    </div>
  );
}

export function ActivityPreviewWaiting(): React.JSX.Element {
  return <span className="browser-preview__first">Preparing preview…</span>;
}

export function ActivityPreviewGlow({
  src,
  style,
  active
}: {
  src: string;
  style: { left: number; top: number; width: number; height: number };
  active: boolean;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  return (
    <motion.div
      className="browser-preview-glow"
      aria-hidden
      style={style}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST }}
      transition={reducedMotion ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
    >
      <div
        className="browser-preview-glow__light"
        data-active={active && presented ? "true" : undefined}
      >
        <AnimatePresence initial={false}>
          <motion.img
            key={src}
            src={src}
            alt=""
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{
              duration: reducedMotion ? MOTION.reduced : MOTION.ambientCrossfade,
              ease: "easeInOut"
            }}
          />
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
