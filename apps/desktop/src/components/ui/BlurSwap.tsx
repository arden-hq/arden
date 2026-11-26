import { useRef, type ReactNode } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import "@/components/ui/blur-swap.css";
import {
  BLUR,
  DISTANCE,
  DRIFT_TRANSITION,
  EASE_MOVE,
  MOTION,
  TEXT_BLOCK_ENTER,
  TEXT_SWAP_ENTER,
  TEXT_SWAP_EXIT,
  TEXT_SWAP_TRANSITION
} from "@/lib/motion/tokens";

interface BlurSwapProps {
  swapKey: string;
  children: ReactNode;
  blur?: number;
  className?: string;
  variant?: BlurSwapPropsVariant;
  pace?: "quick" | "considered";
  column?: boolean;
}

const BLUR_SWAP_PROPS_VARIANT = {
  swap: "swap",
  roll: "roll",
  drift: "drift",
  block: "block"
} as const;
type BlurSwapPropsVariant = (typeof BLUR_SWAP_PROPS_VARIANT)[keyof typeof BLUR_SWAP_PROPS_VARIANT];

export function BlurSwap({
  swapKey,
  children,
  blur,
  className,
  variant = "swap",
  pace = "quick",
  column = false
}: BlurSwapProps): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  if (variant === BLUR_SWAP_PROPS_VARIANT.block) {
    const columnMark = column ? "" : undefined;
    if (reducedMotion)
      return (
        <div className={className} data-column={columnMark}>
          {children}
        </div>
      );
    return (
      <AnimatePresence initial={false}>
        <motion.div
          key={swapKey}
          className={className}
          data-column={columnMark}
          initial={{ ...TEXT_BLOCK_ENTER, filter: `blur(${blur ?? BLUR.textSwap}px)` }}
          animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
          transition={TEXT_SWAP_TRANSITION}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    );
  }
  const rolling = variant === BLUR_SWAP_PROPS_VARIANT.roll;
  const drifting = variant === BLUR_SWAP_PROPS_VARIANT.drift;
  const blurPx = blur ?? (drifting ? BLUR.drift : BLUR.textSwap);
  const enterY = rolling ? "100%" : `${drifting ? DISTANCE.drift : TEXT_SWAP_ENTER.y}px`;
  const exitY = rolling ? "-100%" : `${drifting ? -DISTANCE.drift : TEXT_SWAP_EXIT.y}px`;
  const enter = { opacity: 0, transform: `translateY(${enterY})`, filter: `blur(${blurPx}px)` };
  const exit = { opacity: 0, transform: `translateY(${exitY})`, filter: `blur(${blurPx}px)` };
  const transition = swapTransition(variant, pace);

  if (reducedMotion) return <span className={clsx("blur-swap", className)}>{children}</span>;

  return (
    <span className={clsx("blur-swap blur-swap--live", rolling && "blur-swap--roll", className)}>
      <AnimatePresence initial={false}>
        <SwapLayer
          key={swapKey}
          enter={enter}
          exit={exit}
          transition={transition}
          keepWidth={drifting}
        >
          {children}
        </SwapLayer>
      </AnimatePresence>
    </span>
  );
}

const PACE = { quick: "quick", considered: "considered" } as const;
type Pace = (typeof PACE)[keyof typeof PACE];

const VARIANT = { swap: "swap", roll: "roll", drift: "drift" } as const;
type Variant = (typeof VARIANT)[keyof typeof VARIANT];

function swapTransition(variant: Variant, pace: Pace): SwapTransition {
  switch (variant) {
    case VARIANT.roll:
      return { duration: MOTION.sheet, ease: EASE_MOVE };
    case VARIANT.drift:
      return DRIFT_TRANSITION;
    case VARIANT.swap:
      return pace === PACE.considered
        ? { duration: MOTION.sheet, ease: EASE_MOVE }
        : TEXT_SWAP_TRANSITION;
  }
}

interface SwapTransition {
  readonly duration: number;
  readonly ease: readonly [number, number, number, number];
}

function SwapLayer({
  children,
  enter,
  exit,
  transition,
  keepWidth
}: {
  children: ReactNode;
  enter: { filter: string; opacity: number; transform: string };
  exit: { filter: string; opacity: number; transform: string };
  transition: SwapTransition;
  keepWidth: boolean;
}) {
  const present = useIsPresent();
  const layer = useRef<HTMLSpanElement>(null);
  const width = useRef(0);
  useAfterLayout(() => {
    const element = layer.current;
    if (!keepWidth || !element) return;
    if (present) {
      width.current = element.offsetWidth;
      return;
    }
    element.style.width = `${width.current}px`;
    element.style.maxWidth = "none";
  });
  return (
    <motion.span
      ref={layer}
      className="inline-flex min-w-0 max-w-full items-center"
      aria-hidden={present ? undefined : true}
      data-leaving={present ? undefined : ""}
      style={{ position: present ? "relative" : "absolute", left: 0, top: 0 }}
      initial={enter}
      animate={{ opacity: 1, transform: "translateY(0%)", filter: "blur(0px)" }}
      exit={exit}
      transition={transition}
    >
      {children}
    </motion.span>
  );
}
