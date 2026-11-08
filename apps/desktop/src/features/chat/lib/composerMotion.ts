import {
  DISSOLVE_OUT,
  EASE_OUT,
  MOTION,
  REDUCED_SETTLED,
  RISE_IN,
  RISE_SETTLED
} from "@/lib/motion/tokens";

export const SECTION_ENTER = { duration: MOTION.snap, ease: EASE_OUT };
const SECTION_EXIT = {
  ...DISSOLVE_OUT,
  transition: { duration: MOTION.snap, ease: EASE_OUT }
};

const SECTION_SETTLED = { ...RISE_SETTLED, scale: 1 };

export function composerSectionMotion(reducedMotion: boolean | null) {
  return reducedMotion
    ? {
        initial: { opacity: 0 },
        animate: REDUCED_SETTLED,
        exit: { opacity: 0, transition: { duration: MOTION.reduced } },
        transition: { duration: MOTION.reduced }
      }
    : {
        initial: RISE_IN,
        animate: SECTION_SETTLED,
        exit: SECTION_EXIT,
        transition: SECTION_ENTER
      };
}
