import type { ReactNode, Ref } from "react";
import { motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { PopPresence } from "@/components/ui/PopPresence";
import { BLUR, EASE_MOVE, MOTION, SCALE } from "@/lib/motion/tokens";
import { ICON_SWAP_STATE, type IconSwapState } from "@/components/ui/IconSwapValues";

export function IconSwap({
  state,
  iconA,
  iconB,
  className
}: {
  state: IconSwapState;
  iconA: ReactNode;
  iconB: ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <span className={clsx("t-icon-swap", className)} data-state={state} aria-hidden>
      <span
        className="t-icon"
        data-icon="a"
        data-glyph-hidden={state !== ICON_SWAP_STATE.a ? "" : undefined}
      >
        {iconA}
      </span>
      <span
        className="t-icon"
        data-icon="b"
        data-glyph-hidden={state !== ICON_SWAP_STATE.b ? "" : undefined}
      >
        {iconB}
      </span>
    </span>
  );
}

export function DynamicIconSwap({
  swapKey,
  children,
  className
}: {
  swapKey: string;
  children: ReactNode;
  className?: string;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  if (reducedMotion) {
    return (
      <span className={clsx("inline-flex", className)} aria-hidden>
        {children}
      </span>
    );
  }

  return (
    <span
      className={clsx("relative inline-grid place-items-center leading-none", className)}
      aria-hidden
    >
      <PopPresence>
        <SwappingGlyph key={swapKey}>{children}</SwappingGlyph>
      </PopPresence>
    </span>
  );
}

function SwappingGlyph({
  ref,
  children
}: {
  ref?: Ref<HTMLSpanElement> | undefined;
  children: ReactNode;
}) {
  const present = useIsPresent();
  const hidden = {
    opacity: 0,
    filter: `blur(${BLUR.iconSwap}px)`,
    scale: SCALE.iconSwapStart
  } as const;

  return (
    <motion.span
      ref={ref}
      data-glyph-hidden={present ? undefined : ""}
      className="col-start-1 row-start-1 inline-flex"
      initial={hidden}
      animate={{ opacity: 1, filter: "blur(0px)", scale: 1 }}
      exit={hidden}
      transition={{ duration: MOTION.sheet, ease: EASE_MOVE }}
    >
      {children}
    </motion.span>
  );
}
