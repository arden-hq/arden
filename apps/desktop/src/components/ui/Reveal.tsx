import { motion, useReducedMotionConfig } from "motion/react";
import type { ReactNode, Ref } from "react";
import {
  RISE_IN,
  RISE_SETTLED,
  DISSOLVE_OUT,
  MOTION,
  REDUCED_SETTLED,
  EASE_OUT,
  EASE_DECELERATE
} from "@/lib/motion/tokens";

export function Reveal({
  children,
  className,
  ref
}: {
  children: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement> | undefined;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div
      ref={ref}
      className={className}
      initial={reducedMotion ? { opacity: 0 } : RISE_IN}
      animate={reducedMotion ? REDUCED_SETTLED : { ...RISE_SETTLED, scale: 1 }}
      exit={
        reducedMotion
          ? { opacity: 0, transition: { duration: MOTION.reduced } }
          : { ...DISSOLVE_OUT, transition: { duration: MOTION.snap, ease: EASE_OUT } }
      }
      transition={
        reducedMotion
          ? { duration: MOTION.reduced }
          : { duration: MOTION.base, ease: EASE_DECELERATE }
      }
    >
      {children}
    </motion.div>
  );
}
