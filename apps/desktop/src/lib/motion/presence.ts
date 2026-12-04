import {
  useIsPresent,
  useReducedMotionConfig,
  type TargetAndTransition,
  type Transition
} from "motion/react";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { useLatest } from "@/lib/react/useLatest";
import {
  DISSOLVE_OUT,
  EXIT_FAST,
  MOTION,
  POPOVER_ENTER_TRANSITION,
  REDUCED_SETTLED,
  RISE_IN,
  RISE_SETTLED
} from "@/lib/motion/tokens";

export interface PresenceInertProps {
  inert?: true;
  "aria-hidden"?: true;
  onClickCapture: (event: SyntheticEvent) => void;
  onDoubleClickCapture: (event: SyntheticEvent) => void;
  onPointerDownCapture: (event: SyntheticEvent) => void;
  onKeyDownCapture: (event: SyntheticEvent) => void;
  onSubmitCapture: (event: SyntheticEvent) => void;
}

export function usePresenceInert(): PresenceInertProps {
  const isPresent = useIsPresent();
  const blockWhileLeaving = (event: SyntheticEvent): void => {
    if (isPresent) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const blockers = {
    onClickCapture: blockWhileLeaving,
    onDoubleClickCapture: blockWhileLeaving,
    onPointerDownCapture: blockWhileLeaving,
    onKeyDownCapture: blockWhileLeaving,
    onSubmitCapture: blockWhileLeaving
  };
  return isPresent ? blockers : { ...blockers, inert: true, "aria-hidden": true };
}

export interface PresenceRiseProps extends PresenceInertProps {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
  transition: Transition;
}

export function usePresenceRise({
  from = RISE_IN,
  to = DISSOLVE_OUT,
  enter = POPOVER_ENTER_TRANSITION
}: {
  from?: TargetAndTransition | undefined;
  to?: TargetAndTransition | undefined;
  enter?: Transition | undefined;
} = {}): PresenceRiseProps {
  const inert = usePresenceInert();
  const reducedMotion = useReducedMotionConfig();
  if (reducedMotion) {
    return {
      ...inert,
      initial: { opacity: 0 },
      animate: REDUCED_SETTLED,
      exit: { opacity: 0, transition: { duration: MOTION.reduced } },
      transition: { duration: MOTION.reduced }
    };
  }
  return {
    ...inert,
    initial: from,
    animate: { ...RISE_SETTLED, scale: 1, transitionEnd: { filter: "none" } },
    exit: { ...to, transition: EXIT_FAST },
    transition: enter
  };
}

const EXIT_GRACE_MS = 500;

export function useExitDeadline(
  change: unknown,
  armed: boolean,
  durationSeconds: number,
  onExited?: () => void
): { generation: number; onExitComplete: () => void } {
  const [generation, setGeneration] = useState(0);
  const previous = useRef(change);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cutShort = useRef(false);
  const echo = useRef(false);
  const exited = useLatest(onExited);
  const clear = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => {
    if (Object.is(previous.current, change)) return;
    previous.current = change;
    clear();
    if (echo.current) echo.current = false;
    else cutShort.current = false;
    if (!armed) return;
    timer.current = setTimeout(
      () => {
        timer.current = undefined;
        cutShort.current = true;
        echo.current = true;
        setGeneration((value) => value + 1);
        exited.current?.();
      },
      durationSeconds * 1000 + EXIT_GRACE_MS
    );
  }, [armed, change, clear, durationSeconds, exited]);
  useEffect(() => clear, [clear]);
  const onExitComplete = useCallback(() => {
    clear();
    if (cutShort.current) {
      cutShort.current = false;
      return;
    }
    exited.current?.();
  }, [clear, exited]);
  return { generation, onExitComplete };
}
