import { motion, useReducedMotionConfig } from "motion/react";
import { ROUTE_FADE_TRANSITION, EXIT_FAST, MOTION } from "@/lib/motion/tokens";
import { type WorkState, WORK_STATE } from "@/domain/work/workState";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";

export function StateMark({ state }: { state?: WorkState }): React.JSX.Element {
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

export function TaskPeekRule(): React.JSX.Element {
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
