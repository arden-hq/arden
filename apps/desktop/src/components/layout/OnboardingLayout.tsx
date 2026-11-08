import { useRef, type ReactElement, type ReactNode, type Ref } from "react";
import { useScrollFade } from "@/components/ui/scrollFade";
import { motion } from "motion/react";
import { DISTANCE, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import "./onboarding-layout.css";

export function FirstRunColumn({ children }: { children: ReactNode }): ReactElement {
  return (
    <motion.div
      className="first-run-column"
      initial={{ opacity: 0, y: DISTANCE.subtle }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION.sheet, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  );
}

export function TourPanel({
  ref,
  leaving,
  children
}: {
  ref: Ref<HTMLDivElement>;
  leaving: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      ref={ref}
      className="tour__pop tour-panel-layout surface-panel surface-popover"
      data-column="pop"
      role="dialog"
      aria-labelledby="tour-title"
      aria-describedby="tour-body"
      inert={leaving}
    >
      {children}
    </div>
  );
}

export function TourText({
  ref,
  children
}: {
  ref: Ref<HTMLDivElement>;
  children: ReactNode;
}): ReactElement {
  return (
    <div ref={ref} className="tour-text-layout">
      {children}
    </div>
  );
}

export function FirstRunPage({
  known,
  children
}: {
  known: boolean;
  children: ReactNode;
}): ReactElement {
  const page = useRef<HTMLElement>(null);
  useScrollFade(page, true);
  return (
    <main
      ref={page}
      className="first-run__page scroll-frame__body"
      aria-busy={known ? undefined : true}
      aria-label={known ? "Welcome to Arden" : undefined}
    >
      {children}
    </main>
  );
}
