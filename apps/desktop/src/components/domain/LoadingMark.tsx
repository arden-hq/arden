import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { LoadingOrb } from "@/components/domain/space-mark/LoadingOrb";
import { LOADER_EXIT_TRANSITION, MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";

export function LoadingMark({
  shown,
  label,
  fill = false,
  block = false,
  spaceKey,
  className
}: {
  shown: boolean;
  label: string;
  spaceKey?: string | null | undefined;
  fill?: boolean;
  block?: boolean;
  className?: string;
}): React.JSX.Element {
  const reduced = useReducedMotionConfig() ?? false;
  return (
    <div
      role="status"
      aria-live="polite"
      className={clsx(
        "loading-mark",
        fill && "loading-mark--fill",
        block && "loading-mark--block",
        className
      )}
    >
      <AnimatePresence initial={false}>
        {shown && (
          <motion.div
            key="mark"
            className="loading-mark__pair"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{
              opacity: 0,
              transition: reduced ? { duration: MOTION.reduced } : LOADER_EXIT_TRANSITION
            }}
            transition={reduced ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
          >
            <LoadingOrb spaceKey={spaceKey} />
            <span className="loading-mark__label dp-running-text">{label}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function SuspenseLoadingMark({
  label,
  fill = false,
  block = false
}: {
  label: string;
  fill?: boolean;
  block?: boolean;
}): React.JSX.Element {
  const { shown } = useLoadingSlot(true);
  return <LoadingMark shown={shown} label={label} fill={fill} block={block} />;
}
