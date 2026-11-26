import { useCallback, useRef, useState, type ReactNode } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { motion, useReducedMotionConfig, type Transition } from "motion/react";
import clsx from "clsx";
import { PopPresence } from "@/components/ui/PopPresence";
import {
  ROUTE_FADE_TRANSITION,
  DISTANCE,
  MOTION,
  REDUCED_SETTLED,
  SPRING_DISCLOSURE
} from "@/lib/motion/tokens";

interface CollapseProps {
  open: boolean;
  children: ReactNode;
  className?: string | undefined;
  transition?: Transition | undefined;
  mode?: CollapsePropsMode;
  lazy?: boolean | undefined;
  onClosed?: (() => void) | undefined;
}

const COLLAPSE_PROPS_MODE = { reveal: "reveal", height: "height" } as const;
type CollapsePropsMode = (typeof COLLAPSE_PROPS_MODE)[keyof typeof COLLAPSE_PROPS_MODE];

const CLIP_BLEED = 4;
const SIDE_BLEED = 10000;

export function Collapse({
  open,
  children,
  className,
  mode = "reveal",
  transition,
  lazy,
  onClosed
}: CollapseProps): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  if (mode === COLLAPSE_PROPS_MODE.height) {
    return (
      <HeightCollapse
        open={open}
        className={className}
        transition={transition}
        lazy={lazy}
        onClosed={onClosed}
      >
        {children}
      </HeightCollapse>
    );
  }
  return (
    <PopPresence>
      {open && (
        <motion.div
          initial={
            reducedMotion
              ? { opacity: 0 }
              : {
                  opacity: 0,
                  y: -DISTANCE.contentSwap,
                  clipPath: `inset(-${CLIP_BLEED}px -${SIDE_BLEED}px 100% -${SIDE_BLEED}px)`
                }
          }
          animate={
            reducedMotion
              ? {
                  ...REDUCED_SETTLED,
                  clipPath: "none",
                  transitionEnd: { clipPath: "none" },
                  transition: { duration: MOTION.reduced }
                }
              : {
                  opacity: 1,
                  y: 0,
                  clipPath: `inset(-${CLIP_BLEED}px -${SIDE_BLEED}px)`,
                  transition: ROUTE_FADE_TRANSITION
                }
          }
          exit={
            reducedMotion
              ? { opacity: 0, transition: { duration: MOTION.reduced } }
              : {
                  opacity: 0,
                  y: -DISTANCE.dissolve,
                  clipPath: `inset(-${CLIP_BLEED}px -${SIDE_BLEED}px 100% -${SIDE_BLEED}px)`,
                  transition: ROUTE_FADE_TRANSITION
                }
          }
          className={className}
        >
          {children}
        </motion.div>
      )}
    </PopPresence>
  );
}

function HeightCollapse({
  open,
  children,
  className,
  transition: override,
  lazy,
  onClosed
}: Omit<CollapseProps, "mode">) {
  const reducedMotion = useReducedMotionConfig();
  const innerRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const [snapFirstMeasure, setSnapFirstMeasure] = useState(open);
  const [settledClosed, setSettledClosed] = useState(!open);
  if (open && settledClosed) setSettledClosed(false);
  const [settledOpen, setSettledOpen] = useState(open);

  const measureRef = useCallback((element: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    innerRef.current = element;
    if (!element) return;
    if (element.offsetHeight > 0) setContentHeight(element.offsetHeight);
    const observer = new ResizeObserver(() => {
      if (element.offsetHeight > 0) setContentHeight(element.offsetHeight);
    });
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  useAfterLayout(() => {
    if (open && innerRef.current && innerRef.current.offsetHeight > 0) {
      setContentHeight(innerRef.current.offsetHeight);
    }
  }, [open]);

  if (!open && settledOpen) setSettledOpen(false);
  const landed = open && settledOpen;

  const [firstHeight, setFirstHeight] = useState<number | null>(null);
  if (snapFirstMeasure && contentHeight !== null && firstHeight === null)
    setFirstHeight(contentHeight);
  if (snapFirstMeasure && !open) setSnapFirstMeasure(false);
  const snapping = snapFirstMeasure && (contentHeight === null || contentHeight === firstHeight);
  const transition = snapping || landed ? { duration: 0 } : (override ?? SPRING_DISCLOSURE);
  return (
    <motion.div
      hidden={!open && settledClosed}
      aria-hidden={!open}
      inert={!open}
      className={clsx(landed ? "h-auto!" : "overflow-y-clip", className)}
      data-collapse-moving={landed ? undefined : ""}
      initial={false}
      animate={{ height: open ? (contentHeight ?? 0) : 0, opacity: reducedMotion && !open ? 0 : 1 }}
      transition={
        reducedMotion
          ? { height: { duration: 0 }, opacity: { duration: MOTION.reduced } }
          : transition
      }
      onAnimationComplete={() => {
        if (open) {
          setSettledOpen(true);
        } else {
          setSettledClosed(true);
          onClosed?.();
        }
      }}
    >
      <div ref={measureRef} className="collapse__measure">
        {lazy && !open && settledClosed ? null : children}
      </div>
    </motion.div>
  );
}
