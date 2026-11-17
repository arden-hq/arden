import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotionConfig,
  type MotionStyle
} from "motion/react";
import "@/components/workspace/peek-ticket.css";
import { useExitDeadline, usePresenceInert } from "@/lib/motion/presence";
import { useEffect, useLayoutEffect, useRef, type ReactNode, useState } from "react";
import {
  OverlayLayerScope,
  useDismissOnOutsidePress,
  useOverlayLayer
} from "@/lib/dom/overlayStack";
import { useLatest } from "@/hooks/useLatest";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import {
  DISTANCE,
  MOTION,
  PEEK_ENTER_TRANSITION,
  PEEK_EXIT_TRANSITION,
  POSE_PEEK_IN,
  POSE_PEEK_OUT,
  POSE_PEEK_VISIBLE
} from "@/lib/motion/tokens";
import { CORNER } from "@/components/layout/corners";
import clsx from "clsx";

const FOCUSABLE = [
  "[data-peek-close]",
  "[role=tab]",
  "button:not(:disabled)",
  "a[href]",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

function isRestorable(target: HTMLElement | null): target is HTMLElement {
  return Boolean(
    target && target.isConnected && !target.hasAttribute("disabled") && !target.closest("[inert]")
  );
}

type PeekSurfaceProps = {
  open: boolean;
  onClose: () => void;
  onExited?: (() => void) | undefined;
  children: ReactNode;
  ariaLabel?: string | undefined;
  ariaLabelledBy?: string | undefined;
  id?: string | undefined;
  className?: string | undefined;
  flow?: "stack" | "grid" | "plane" | undefined;
  layer?: string | undefined;
  disableEscape?: boolean | undefined;
  blocksInput?: boolean | undefined;
  keepUnderBlocking?: boolean | undefined;
  focusOnOpen?: boolean | undefined;
  focusSelector?: string | undefined;
  closeOnOutsidePointerDown?: boolean | undefined;
  motionPreset?: "peek" | "peek-down" | "fade" | undefined;
  outsidePointerDownIgnoreSelector?: string | undefined;
  style?: MotionStyle | undefined;
  dataMode?: string | undefined;
};

export function PeekSurface({
  open,
  onClose,
  onExited,
  children,
  ariaLabel,
  ariaLabelledBy,
  id,
  className,
  flow = "stack",
  layer = "peek",
  disableEscape = false,
  blocksInput = false,
  keepUnderBlocking = false,
  focusOnOpen = false,
  focusSelector = FOCUSABLE,
  closeOnOutsidePointerDown = false,
  motionPreset = "peek",
  outsidePointerDownIgnoreSelector,
  style,
  dataMode
}: PeekSurfaceProps) {
  const previousOpen = useRef(false);
  const sessionActive = useRef(false);
  const restoreTarget = useRef<HTMLElement | null>(null);
  const focusedInside = useRef(false);
  const latestOpen = useLatest(open);
  const restoreFrame = useRef<number | null>(null);

  useLayoutEffect(() => {
    if (open && !previousOpen.current) {
      if (restoreFrame.current !== null) {
        cancelAnimationFrame(restoreFrame.current);
        restoreFrame.current = null;
      }
      if (!sessionActive.current) {
        const active = document.activeElement;
        restoreTarget.current =
          active instanceof HTMLElement && active !== document.body ? active : null;
        focusedInside.current = false;
        sessionActive.current = true;
      }
    }
    previousOpen.current = open;
  }, [open]);

  const restoreFocus = () => {
    const target = restoreTarget.current;
    const shouldRestore = focusOnOpen || focusedInside.current;
    sessionActive.current = false;
    restoreTarget.current = null;
    focusedInside.current = false;
    if (!target || !shouldRestore) return;

    restoreFrame.current = requestAnimationFrame(() => {
      restoreFrame.current = null;
      if (latestOpen.current || !isRestorable(target)) return;
      if (document.activeElement !== document.body && document.activeElement !== target) return;
      target.focus({ preventScroll: true });
    });
  };

  const exit = useExitDeadline(open, !open, PEEK_EXIT_TRANSITION.duration);

  return (
    <AnimatePresence key={exit.generation} onExitComplete={exit.onExitComplete}>
      {open && (
        <PeekSurfaceLayer
          key="layer"
          ariaLabel={ariaLabel}
          ariaLabelledBy={ariaLabelledBy}
          id={id}
          blocksInput={blocksInput}
          keepUnderBlocking={keepUnderBlocking}
          className={className}
          flow={flow}
          disableEscape={disableEscape}
          focusOnOpen={focusOnOpen}
          focusSelector={focusSelector}
          closeOnOutsidePointerDown={closeOnOutsidePointerDown}
          motionPreset={motionPreset}
          outsidePointerDownIgnoreSelector={outsidePointerDownIgnoreSelector}
          layer={layer}
          style={style}
          dataMode={dataMode}
          onClose={onClose}
          onFocusInside={() => {
            focusedInside.current = true;
          }}
          onExited={() => {
            restoreFocus();
            onExited?.();
          }}
        >
          {children}
        </PeekSurfaceLayer>
      )}
    </AnimatePresence>
  );
}

function peekPoses(motionPreset: PeekSurfaceProps["motionPreset"], reducedMotion: boolean) {
  if (reducedMotion) {
    return {
      hidden: { opacity: 0 },
      visible: { opacity: 1 },
      exit: { opacity: 0, transition: { duration: MOTION.reduced } }
    };
  }
  if (motionPreset === "fade") {
    return {
      hidden: { opacity: 0 },
      visible: { opacity: 1 },
      exit: { opacity: 0, transition: PEEK_EXIT_TRANSITION }
    };
  }
  if (motionPreset === "peek-down") {
    return {
      hidden: { opacity: 0, y: DISTANCE.peekEnter },
      visible: { opacity: 1, y: 0 },
      exit: { opacity: 0, y: DISTANCE.peekExit, transition: PEEK_EXIT_TRANSITION }
    };
  }
  return {
    hidden: POSE_PEEK_IN,
    visible: POSE_PEEK_VISIBLE,
    exit: { ...POSE_PEEK_OUT, transition: PEEK_EXIT_TRANSITION }
  };
}

function PeekSurfaceLayer({
  ariaLabel,
  ariaLabelledBy,
  id,
  blocksInput,
  keepUnderBlocking,
  children,
  className,
  flow = "stack",
  disableEscape,
  focusOnOpen,
  focusSelector = FOCUSABLE,
  closeOnOutsidePointerDown,
  motionPreset = "peek",
  outsidePointerDownIgnoreSelector,
  layer,
  style,
  dataMode,
  onClose,
  onExited,
  onFocusInside
}: Omit<PeekSurfaceProps, "open"> & {
  onFocusInside: () => void;
  onExited: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const isPresent = useIsPresent();
  const presence = usePresenceInert();
  const reducedMotion = useReducedMotionConfig() ?? false;
  const hasFocused = useRef(false);
  const [pointerMoved, setPointerMoved] = useState(false);
  const onExitedRef = useLatest(onExited);
  const isPresentRef = useLatest(isPresent);

  const self = useOverlayLayer(ref, true, onClose, {
    dismissDisabled: disableEscape,
    blocksInput,
    keepUnderBlocking,
    present: isPresent
  });

  useEffect(
    () => () => {
      if (!isPresentRef.current) onExitedRef.current();
    },
    [isPresentRef, onExitedRef]
  );

  useLayoutEffect(() => {
    if (!isPresent || !focusOnOpen || hasFocused.current) return;
    const node = ref.current;
    if (!node) return;
    const frame = requestAnimationFrame(() => {
      if (!isPresent) return;
      hasFocused.current = true;
      const target = node.querySelector<HTMLElement>(focusSelector);
      (target instanceof HTMLElement ? target : node).focus({
        preventScroll: true
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen, focusSelector, isPresent]);

  useDismissOnOutsidePress(
    ref,
    Boolean(closeOnOutsidePointerDown) && isPresent,
    onClose,
    outsidePointerDownIgnoreSelector === undefined
      ? undefined
      : (target) =>
          target instanceof Element && target.closest(outsidePointerDownIgnoreSelector) !== null
  );

  const { hidden, visible, exit } = peekPoses(motionPreset, reducedMotion);

  return (
    <motion.aside
      ref={ref}
      data-overlay-layer={layer}
      data-peek-state={isPresent ? "open" : "closing"}
      data-mode={dataMode}
      {...CORNER.shell}
      role="dialog"
      aria-modal={blocksInput ? "true" : "false"}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      id={id}
      {...presence}
      tabIndex={-1}
      initial={hidden}
      animate={visible}
      exit={exit}
      transition={reducedMotion ? { duration: MOTION.reduced } : PEEK_ENTER_TRANSITION}
      onFocusCapture={onFocusInside}
      onPointerMove={pointerMoved ? undefined : () => setPointerMoved(true)}
      data-pointer={pointerMoved ? "moved" : undefined}
      // No standing will-change: it kept the surface on its own compositor
      // layer, which macOS draws a step off the window's ground (the docked
      // Details panel read 0.090 beside the chat's 0.091). Motion promotes the
      // layer while it animates.
      style={{
        ...style,
        ...(isPresent ? {} : { pointerEvents: "none" as const })
      }}
      className={clsx(
        "surface-peek z-[var(--z-peek)]",
        flow === "stack" && "flex flex-col overflow-hidden",
        className
      )}
    >
      <OverlayLayerScope layer={self}>
        <SurfaceKindScope kind="peek">{children}</SurfaceKindScope>
      </OverlayLayerScope>
    </motion.aside>
  );
}
