import type { ReactElement } from "react";
import { TextMorph } from "torph/react";
import { cubicBezierCss, EASE_MOVE, MOTION } from "@/lib/motion/tokens";

const EASE = cubicBezierCss(EASE_MOVE);

export function AnimatedValue({
  children,
  className
}: {
  children: string;
  className?: string;
}): ReactElement {
  return (
    <TextMorph
      duration={MOTION.sheet * 1000}
      ease={EASE}
      {...(className === undefined ? {} : { className })}
    >
      {children}
    </TextMorph>
  );
}
