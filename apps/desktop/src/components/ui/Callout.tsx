import { motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import type { ArdenIcon } from "@/components/icons";
import type { ReactNode } from "react";
import {
  RISE_IN,
  RISE_SETTLED,
  DISSOLVE_OUT,
  MOTION,
  REDUCED_SETTLED,
  EASE_OUT,
  EASE_DECELERATE
} from "@/lib/motion/tokens";
import { ICON } from "@/lib/theme/icons";

type CalloutTone = "bad" | "warn" | "ok" | "neutral";

const TONE: Record<CalloutTone, { box: string; fg: string }> = {
  bad: { box: "bg-bad-soft border-bad-line", fg: "text-bad" },
  warn: { box: "bg-warn-soft border-warn-line", fg: "text-warn" },
  ok: { box: "bg-ok-soft border-ok-line", fg: "text-ok" },
  neutral: { box: "bg-surface-soft border-line", fg: "text-muted" }
};

// Errors/warnings are assertive (interrupt the screen reader); ok/neutral are
// passive info and must NOT announce as "alert" — they're a polite status region.
const TONE_ROLE: Record<CalloutTone, "alert" | "status"> = {
  bad: "alert",
  warn: "alert",
  ok: "status",
  neutral: "status"
};

interface CalloutProps {
  tone?: CalloutTone;
  icon?: ArdenIcon;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function Callout({
  tone = "neutral",
  icon: Icon,
  title,
  children,
  action,
  className
}: CalloutProps): React.JSX.Element {
  const t = TONE[tone];
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div
      role={TONE_ROLE[tone]}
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
      className={clsx(
        "arden-callout flex items-start gap-2 rounded-card border py-2.5",
        t.box,
        className
      )}
    >
      {Icon && <Icon size={ICON.SM} className={clsx("shrink-0", t.fg)} />}
      <div className="grid min-w-0 flex-1 gap-0.5">
        {title && <strong className={clsx("text-sm font-semibold", t.fg)}>{title}</strong>}
        {children && (
          <span className={clsx("text-sm leading-[var(--leading-body)]", t.fg)}>{children}</span>
        )}
      </div>
      {action}
    </motion.div>
  );
}
