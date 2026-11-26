import { AnimatePresence, motion } from "motion/react";
import { Stack } from "@/components/layout/Layout";
import { Check } from "@/components/icons";
import { Spinner } from "@/components/ui/Spinner";
import clsx from "clsx";
import { ICON } from "@/lib/theme/icons";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";

const SAVE_STATE = { idle: "idle", saving: "saving", saved: "saved" } as const;
type SaveState = (typeof SAVE_STATE)[keyof typeof SAVE_STATE];
type ShownSaveState = Exclude<SaveState, typeof SAVE_STATE.idle>;

const WIDTH_SIZER_STATES: readonly ShownSaveState[] = [SAVE_STATE.saving, SAVE_STATE.saved];

const label = (state: ShownSaveState) =>
  state === SAVE_STATE.saving ? (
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
  const settledState: SaveState = saved ? SAVE_STATE.saved : SAVE_STATE.idle;
  const state: SaveState = busy ? SAVE_STATE.saving : settledState;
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
        {state !== SAVE_STATE.idle && (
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
