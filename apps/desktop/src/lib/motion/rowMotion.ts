import { EASE_OUT, MOTION } from "@/lib/motion/tokens";

export const arrivingRowMotion = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: MOTION.snap, ease: EASE_OUT }
} as const;

export const reducedRowMotion = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  transition: { duration: MOTION.reduced }
} as const;
