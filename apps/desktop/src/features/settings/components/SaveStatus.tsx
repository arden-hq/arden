import { AnimatePresence, motion } from "motion/react";
import { Check } from "@/components/icons";
import { Spinner } from "@/components/ui/Spinner";
import clsx from "clsx";
import { ICON } from "@/lib/theme/icons";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";

const label = (state: "saving" | "saved") =>
  state === "saving" ? (
    <>
      <Spinner size={ICON.XS} />
      Saving…
    </>
  ) : (
    <>
      <Check size={ICON.XS} className="text-ok" />
      Saved
    </>
  );

export function SaveStatus({
  busy,
  saved,
  className
}: {
  busy: boolean;
  saved: boolean;
  className?: string;
}): React.JSX.Element {
  const settledState = saved ? "saved" : "idle";
  const state = busy ? "saving" : settledState;
  const CELL = "col-start-1 row-start-1 inline-flex items-center gap-1 whitespace-nowrap";
  return (
    <div
      aria-live="polite"
      className={clsx("grid h-5 items-center justify-items-end text-xs text-muted", className)}
    >
      {/* Sizers, not decoration: they hold the slot open at max width and
          cannot drift from the real labels, which are rendered from the same
          `label()` below. */}
      {(["saving", "saved"] as const).map((s) => (
        <span key={s} aria-hidden className={clsx(CELL, "invisible")}>
          {label(s)}
        </span>
      ))}
      <AnimatePresence mode="wait" initial={false}>
        {state !== "idle" && (
          <motion.span
            key={state}
            className={clsx(CELL, "tabular-nums")}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: MOTION.snap, ease: EASE_OUT }}
          >
            {label(state)}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}
