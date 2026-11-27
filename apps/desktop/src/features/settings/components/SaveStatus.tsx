import { AnimatePresence, motion } from "motion/react";
import { Stack } from "@/components/layout/Layout";
import { Check } from "@/components/icons";
import { Spinner } from "@/components/ui/Spinner";
import clsx from "clsx";
import { ICON } from "@/lib/theme/icons";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";

type SaveState = "idle" | "saving" | "saved";
type ShownSaveState = Exclude<SaveState, "idle">;

const WIDTH_SIZER_STATES: readonly ShownSaveState[] = ["saving", "saved"];

const label = (state: ShownSaveState) =>
  state === "saving" ? (
    <Stack row nowrap gap="xs">
      <Spinner size={ICON.XS} />
      Saving…
    </Stack>
  ) : (
    <Stack row nowrap gap="xs">
      <Check size={ICON.XS} className="text-ok" />
      Saved
    </Stack>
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
  const settledState: SaveState = saved ? "saved" : "idle";
  const state: SaveState = busy ? "saving" : settledState;
  const CELL = "col-start-1 row-start-1 inline-flex items-center whitespace-nowrap";
  return (
    <div
      aria-live="polite"
      className={clsx("grid h-5 items-center justify-items-end text-xs text-muted", className)}
    >
      {WIDTH_SIZER_STATES.map((s) => (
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
