import { useRef, type FocusEvent, type ReactNode } from "react";
import { motion, useReducedMotionConfig, type Transition } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { DISTANCE, EASE_OUT, MOTION, POPOVER_ENTER_TRANSITION } from "@/lib/motion/tokens";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { useOnMount } from "@/lib/react/useOnMount";
import "./dock-card.css";

const DOCK_SHOWN = { opacity: 1, y: 0, scale: 1 };
const DOCK_HIDDEN = { opacity: 0, y: DISTANCE.contentSwap, scale: 0.985 };

function dockTransition(docked: boolean, reduced: boolean): Transition {
  if (reduced) return { duration: MOTION.reduced };
  return docked ? POPOVER_ENTER_TRANSITION : { duration: MOTION.base, ease: EASE_OUT };
}

function keepFocusNear(event: FocusEvent<HTMLElement>): void {
  if (event.relatedTarget !== null) return;
  const card = event.currentTarget;
  queueMicrotask(() => {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    if (card.isConnected && card.parentElement?.hasAttribute("data-open"))
      card.focus({ preventScroll: true });
    else document.getElementById("message-input")?.focus({ preventScroll: true });
  });
}

export function DockCard({
  landings,
  docked,
  arrive,
  label,
  onGone,
  onRoom,
  pager,
  children
}: {
  landings: number;
  docked: boolean;
  arrive: DockCardArrive;
  label: string;
  onGone: () => void;
  onRoom: (card: HTMLElement, height: number) => void;
  pager: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  const cardRef = useRef<HTMLElement>(null);
  const reduced = useReducedMotionConfig() ?? false;
  const exit = useExitDeadline(docked, !docked, reduced ? MOTION.reduced : MOTION.base, onGone);
  const roomRef = useLatest(onRoom);

  useResizeObserver(
    cardRef,
    () => {
      const card = cardRef.current;
      if (card) roomRef.current(card, docked ? card.offsetHeight : 0);
    },
    [docked],
    { immediate: true }
  );
  useOnMount(() => {
    const card = cardRef.current;
    return () => {
      if (card) roomRef.current(card, 0);
    };
  });

  useFocusWhen(landings !== 0, () => cardRef.current?.focus({ preventScroll: true }), {
    restartOn: [landings]
  });

  return (
    <div className="ask-dock reading-column" data-open={docked || undefined}>
      <motion.section
        ref={cardRef}
        className="ask-dock__card surface-panel"
        aria-label={label}
        inert={!docked || undefined}
        tabIndex={-1}
        data-paged={pager ? "" : undefined}
        initial={arrive === "snap" || reduced ? false : DOCK_HIDDEN}
        animate={docked ? DOCK_SHOWN : DOCK_HIDDEN}
        transition={dockTransition(docked, reduced)}
        onBlur={keepFocusNear}
        onAnimationComplete={() => {
          if (!docked) exit.onExitComplete();
        }}
      >
        {pager}
        {children}
      </motion.section>
    </div>
  );
}

type DockCardArrive = "snap" | "slide";
