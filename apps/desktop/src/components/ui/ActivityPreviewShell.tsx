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
    className: [
      "browser-preview fixed z-[var(--z-panel-overlay-chrome)] rounded-panel text-[var(--media-foreground)] cursor-grab touch-none select-none data-[dragging=true]:cursor-grabbing focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] data-[owner=user]:after:content-[''] data-[owner=user]:after:absolute data-[owner=user]:after:inset-0 data-[owner=user]:after:z-3 data-[owner=user]:after:rounded-[inherit] data-[owner=user]:after:shadow-[inset_0_0_0_2px_var(--accent)] data-[owner=user]:after:pointer-events-none",
      className
    ]
      .filter(Boolean)
      .join(" "),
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
    <div className="absolute z-2 top-0 right-0 left-0 flex min-w-0 items-center gap-1 p-2 opacity-[var(--reveal,1)] [pointer-events:var(--reveal-events,auto)] translate-y-[calc((1-var(--reveal,1))*-3px)] [transition:opacity_var(--motion-snap)_var(--smooth-out)_var(--reveal-delay,0ms),transform_var(--motion-snap)_var(--smooth-out)_var(--reveal-delay,0ms)] [[data-dragging=true]_&]:[--reveal:1] [[data-dragging=true]_&]:[--reveal-events:auto] [[data-reduce-motion=true]_&]:transition-none">
      {children}
      <CloseButton
        variant="bare"
        push
        className="browser-preview__glass grid size-6 place-items-center rounded-control text-[color-mix(in_oklab,var(--media-foreground)_78%,transparent)] transition-colors duration-fast ease-out hover:text-[var(--media-foreground)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--media-background),0_0_0_4px_var(--focus-color)]"
        label={dismissLabel}
        title={dismissLabel}
        onClick={onDismiss}
      />
    </div>
  );
}

export function ActivityPreviewWaiting(): React.JSX.Element {
  return (
    <span className="browser-preview__first absolute inset-0 pointer-events-none grid place-items-center text-[color-mix(in_oklab,var(--media-foreground)_60%,transparent)] [font:var(--weight-regular)_var(--text-metadata)/1_var(--sans)]">
      Preparing preview…
    </span>
  );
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
      className="fixed z-[calc(var(--z-panel-overlay)-1)] translate-y-2.5 scale-[0.92] pointer-events-none"
      aria-hidden
      style={style}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST }}
      transition={reducedMotion ? { duration: MOTION.reduced } : POPOVER_ENTER_TRANSITION}
    >
      <div
        className="browser-preview-glow__light absolute inset-0 blur-[32px] saturate-140 opacity-32 origin-center [&_img]:absolute [&_img]:inset-0 [&_img]:size-full [&_img]:rounded-panel [&_img]:object-cover"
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
