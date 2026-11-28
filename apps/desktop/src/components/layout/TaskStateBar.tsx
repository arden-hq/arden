import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { ROUTE_FADE_TRANSITION, EXIT_FAST, MOTION } from "@/lib/motion/tokens";
import { type WorkState } from "@/domain/work/workState";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { CONTENT_LINE } from "@/components/ui/ListRow";

const TASK_ACTIONS_CLASS = String.raw`flex items-center flex-none gap-1 pt-3 [&>.arden-button]:text-ink-soft [&>.task-peek\_\_stop]:text-ink [&>.arden-icon-button]:text-muted`;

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
        className={clsx(TASK_ACTIONS_CLASS, live ? "pb-0.5" : "pb-3.5", CONTENT_LINE)}
        data-line=""
        data-state={state}
        data-stop={stop}
        data-live={live ? "" : undefined}
      >
        {badge}
        <span className="flex-1" />
        {children}
      </div>
      {live && <div className={clsx("flex-none mb-3", CONTENT_LINE)}>{live}</div>}
      <AnimatePresence initial={false}>{rule && <TaskRule key="rule" />}</AnimatePresence>
    </>
  );
}

export function TaskStateMark({ state }: { readonly state?: WorkState }): React.JSX.Element {
  return (
    <span
      className="inline-grid place-items-center"
      data-working={state === "working" ? "true" : undefined}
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
      className="flex-none h-px mx-4 bg-line"
      aria-hidden
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: reducedMotion ? { duration: MOTION.reduced } : EXIT_FAST }}
      transition={reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
    />
  );
}
