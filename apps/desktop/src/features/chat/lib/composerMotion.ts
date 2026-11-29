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
      initial: { readonly opacity: 0; readonly y: 6; readonly filter: "blur(3px)" };
      animate: { scale: number; opacity: 1; y: 0; filter: "blur(0px)" };
      exit: {
        transition: { duration: 0.12; ease: readonly [0.22, 1, 0.36, 1] };
        opacity: 0;
        scale: 0.97;
        filter: "blur(3px)";
      };
      transition: { duration: 0.12; ease: readonly [0.22, 1, 0.36, 1] };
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
