import type { Transition } from "motion/react";
import { DISTANCE, EASE_OUT, EXIT_FAST, HOLD, MOTION, SPRING_LAYOUT } from "@/lib/motion/tokens";

const RAIL_WIDTH = 220;

export const STAGE_ENTER: Transition = {
  duration: MOTION.base,
  ease: EASE_OUT
};
export const STAGE_EXIT: Transition = EXIT_FAST;

export const STEP_ENTER: Transition = {
  duration: MOTION.base,
  ease: EASE_OUT
};
export const STEP_EXIT: Transition = EXIT_FAST;

export const INTRO_RISE: Transition = {
  duration: MOTION.sheet,
  ease: EASE_OUT
};
export const RAIL_PILL: Transition = SPRING_LAYOUT;
export const INSTANT: Transition = { duration: 0 };

export const BEAT = {
  mark: MOTION.fast,
  title: HOLD.tourDelay,
  subtitle: MOTION.snap,
  action: HOLD.aim
} as const;

export const STEP_TRAVEL = DISTANCE.contentSwap;

export const RAIL_SURFACE = {
  width: RAIL_WIDTH
};

export const SERIF_HERO = {
  fontFamily: "var(--serif)",
  fontWeight: 400,
  fontSize: 40,
  lineHeight: 1.04,
  letterSpacing: "-0.024em"
};

export const SERIF_STEP = {
  fontFamily: "var(--serif)",
  fontWeight: 400,
  fontSize: 24,
  lineHeight: 1.15,
  letterSpacing: "-0.018em"
};

export const USER_BUBBLE = {
  background: "var(--user-bubble-bg)",
  boxShadow: "var(--shadow-user-bubble)",
  borderRadius: "var(--r-bubble)"
};

export const ASSISTANT_BUBBLE = {
  background: "var(--bubble-fill)",
  boxShadow: "var(--shadow-bubble)",
  borderRadius: "var(--r-bubble)"
};
