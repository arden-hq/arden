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

export type ComposerSectionMotionResult =
  | {
      initial: { opacity: number };
      animate: {
        opacity: (number | null)[];
        y: number[];
        scale: number[];
        filter: string;
        transitionEnd: { filter: string };
      };
      exit: { opacity: number; transition: { duration: 0.001 } };
      transition: { duration: 0.001 };
    }
  | {
      initial: typeof RISE_IN;
      animate: typeof SECTION_SETTLED;
      exit: typeof SECTION_EXIT;
      transition: typeof SECTION_ENTER;
    };

export function composerSectionMotion(reducedMotion: boolean | null): ComposerSectionMotionResult {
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
