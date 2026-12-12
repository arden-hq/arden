import type { Ref } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import { Tooltip } from "@/components/ui/Tooltip";
import { DISTANCE, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import "@/components/layout/reaction.css";

const PILL_HIDDEN = { opacity: 0, scale: 0.72, y: -DISTANCE.dissolve } as const;
const PILL_SHOWN = { opacity: 1, scale: 1, y: 0 } as const;
const FACE_HIDDEN = { opacity: 0, scale: 0.6 } as const;
const FACE_SHOWN = { opacity: 1, scale: 1 } as const;
const PILL_TRANSITION = { duration: MOTION.base, ease: EASE_OUT } as const;
const FACE_TRANSITION = { duration: MOTION.snap, ease: EASE_OUT } as const;
const REDUCED_TRANSITION = { duration: MOTION.reduced } as const;

export function ReactionPill({
  ref,
  emoji,
  label,
  mine = false,
  expanded,
  onPress
}: {
  readonly ref?: Ref<HTMLButtonElement>;
  readonly emoji: string;
  readonly label: string;
  readonly mine?: boolean;
  readonly expanded?: boolean;
  readonly onPress?: (() => void) | undefined;
}): React.JSX.Element {
  const present = useIsPresent();
  const reducedMotion = useReducedMotionConfig() === true;
  const face = (
    <AnimatePresence initial={false}>
      <motion.span
        key={emoji}
        className="reaction-pill__emoji"
        aria-hidden
        initial={FACE_HIDDEN}
        animate={FACE_SHOWN}
        exit={FACE_HIDDEN}
        transition={reducedMotion ? REDUCED_TRANSITION : FACE_TRANSITION}
      >
        {emoji}
      </motion.span>
    </AnimatePresence>
  );
  return (
    <motion.span
      className="reaction-pill-slot"
      data-present={present || undefined}
      initial={PILL_HIDDEN}
      animate={PILL_SHOWN}
      exit={PILL_HIDDEN}
      transition={reducedMotion ? REDUCED_TRANSITION : PILL_TRANSITION}
    >
      <Tooltip label={label} side="top" disabled={expanded === true}>
        {onPress === undefined ? (
          <span
            role="img"
            aria-label={label}
            className="reaction-pill"
            data-mine={mine || undefined}
          >
            {face}
          </span>
        ) : (
          <button
            ref={ref}
            type="button"
            className="reaction-pill"
            data-mine={mine || undefined}
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={expanded}
            onClick={onPress}
          >
            {face}
          </button>
        )}
      </Tooltip>
    </motion.span>
  );
}
