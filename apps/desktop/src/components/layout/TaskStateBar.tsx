import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { ROUTE_FADE_TRANSITION, EXIT_FAST, MOTION } from "@/lib/motion/tokens";
import { type WorkState, WORK_STATE } from "@/domain/work/workState";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import "./task-state-bar.css";

export function TaskStateBar({
  state,
  stop,
  badge,
  live,
  rule,
  children
}: {
  readonly state: WorkState;
  readonly stop: string | undefined;
  readonly badge: ReactNode;
  readonly live: ReactNode;
  readonly rule: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <>
      <div
        className={`task-peek__state ${CONTENT_LINE}`}
        data-line=""
        data-state={state}
        data-stop={stop}
        data-live={live ? "" : undefined}
      >
        {badge}
        <span className="task-peek__grow" />
        {children}
      </div>
      {live && <div className={`task-peek__live-slot ${CONTENT_LINE}`}>{live}</div>}
      <AnimatePresence initial={false}>{rule && <TaskRule key="rule" />}</AnimatePresence>
    </>
  );
}

export function TaskStateMark({ state }: { readonly state?: WorkState }): React.JSX.Element {
  return (
    <span
      className="task-peek__mark"
      data-working={state === WORK_STATE.working ? "true" : undefined}
      aria-hidden
    >
      <TaskStateGlyph state={state} />
    </span>
  );
}

function TaskRule(): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div
      className="task-peek__rule"
      aria-hidden
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST }}
      transition={reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
    />
  );
}
