import type { ReactNode } from "react";
import { MotionConfig } from "motion/react";
import { useReduceMotion } from "@/hooks/useReduceMotion";

export function MotionPolicy({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <MotionConfig reducedMotion={useReduceMotion() ? "always" : "user"}>{children}</MotionConfig>
  );
}
