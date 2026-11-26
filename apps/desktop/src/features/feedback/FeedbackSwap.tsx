import { type ReactNode } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { usePresenceInert } from "@/lib/motion/presence";
import { ROUTE_FADE_TRANSITION, CONTENT_SWAP_VARIANTS, MOTION } from "@/lib/motion/tokens";
import "@/features/feedback/feedback.css";

const FEEDBACK_SWAP_VARIANTS = {
  enter: CONTENT_SWAP_VARIANTS.enter,
  center: { ...CONTENT_SWAP_VARIANTS.center, transition: ROUTE_FADE_TRANSITION },
  exit: (direction: number) => ({
    ...CONTENT_SWAP_VARIANTS.exit(direction),
    transition: ROUTE_FADE_TRANSITION
  })
};

export function SwapBranch({
  form = false,
  className,
  children,
  onSubmit
}: {
  form?: boolean;
  className?: string;
  children: ReactNode;
  onSubmit?: (event: React.FormEvent) => void;
}): React.JSX.Element {
  const presence = usePresenceInert();
  const reducedMotion = useReducedMotionConfig();
  const Element = form ? motion.form : motion.div;
  return (
    <Element
      className={className}
      {...presence}
      custom={1}
      {...(reducedMotion
        ? { transition: { duration: MOTION.reduced } }
        : { variants: FEEDBACK_SWAP_VARIANTS })}
      initial={reducedMotion ? { opacity: 0 } : "enter"}
      animate={reducedMotion ? { opacity: 1 } : "center"}
      exit={reducedMotion ? { opacity: 0, transition: { duration: MOTION.reduced } } : "exit"}
      {...(onSubmit === undefined ? {} : { onSubmit })}
    >
      {children}
    </Element>
  );
}
