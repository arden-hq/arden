import {
  isValidElement,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ElementType,
  type ReactElement,
  type Ref,
  type ReactNode
} from "react";
import { createPortal } from "react-dom";
import {
  AnimatePresence,
  motion,
  useReducedMotionConfig,
  useIsPresent,
  type HTMLMotionProps
} from "motion/react";
import clsx from "clsx";
import { useMergedRef } from "@/hooks/useMergedRef";
import { Kbd } from "@/components/ui/Kbd";
import {
  EXIT_FAST,
  HOLD,
  MOTION,
  POPOVER_ENTER_TRANSITION,
  POSE_TOOLTIP_HIDDEN,
  POSE_TOOLTIP_VISIBLE
} from "@/lib/motion/tokens";
import {
  calculateTooltipPlacement,
  type TooltipAlign,
  type TooltipPlacement,
  type TooltipSide
} from "@/components/ui/tooltipPlacement";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useClientRender } from "@/hooks/useClientRender";
import { useCloseWhenAnchorUnreachable, useOverlayFootprint } from "@/lib/dom/overlayStack";

const GAP = 6;
const SAFE_MARGIN = 8;
const OPEN_DELAY_MS = MOTION.tooltipDelay * 1_000;
const INSTANT_GRACE_MS = HOLD.grace * 1_000;
let warmUntil = 0;

interface TooltipProps {
  label: ReactNode;
  shortcut?: string | readonly string[] | undefined;
  children: ReactElement;
  side?: TooltipSide | undefined;
  align?: TooltipAlign | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  forceOpen?: boolean | undefined;
}

export function Tooltip({
  label,
  shortcut,
  children,
  side = "bottom",
  align = "center",
  className,
  disabled = false,
  forceOpen = false
}: TooltipProps) {
  const triggerRef = useRef<HTMLElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const showTimer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [warm, setWarm] = useState(false);
  const [placement, setPlacement] = useState<TooltipPlacement | null>(null);
  const client = useClientRender();
  const tipId = useId();

  const clear = useCallback(() => {
    if (showTimer.current !== null) window.clearTimeout(showTimer.current);
    showTimer.current = null;
  }, []);
  const show = useCallback(() => {
    clear();
    if (disabled) return;
    setPlacement(null);
    if (performance.now() < warmUntil) {
      setWarm(true);
      setOpen(true);
    } else {
      setWarm(false);
      showTimer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS);
    }
  }, [clear, disabled]);
  const hide = useCallback(() => {
    clear();
    setOpen(false);
    if (open) warmUntil = performance.now() + INSTANT_GRACE_MS;
  }, [clear, open]);
  useLayoutEffect(() => clear, [clear]);
  useCloseWhenAnchorUnreachable(triggerRef, open, hide);
  const disabledChanged = useDepsChanged([disabled]);
  if (disabledChanged && disabled) setOpen(false);
  const forceChanged = useDepsChanged([forceOpen]);
  if (forceChanged && !forceOpen) setOpen(false);

  const up = open || forceOpen;
  useLayoutEffect(() => {
    if (!up) return;
    const reposition = () => {
      const t = triggerRef.current;
      const tooltip = tipRef.current?.getBoundingClientRect();
      if (!t || !tooltip) return;
      setPlacement(
        calculateTooltipPlacement({
          preferredSide: side,
          trigger: t.getBoundingClientRect(),
          tooltip,
          viewport: { width: window.innerWidth, height: window.innerHeight },
          gap: GAP,
          safeMargin: SAFE_MARGIN,
          align
        })
      );
    };
    const dismissOnScroll = () => hide();
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", dismissOnScroll, true);
    const observer =
      tipRef.current && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(reposition)
        : null;
    if (tipRef.current) observer?.observe(tipRef.current);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", dismissOnScroll, true);
      observer?.disconnect();
    };
  }, [align, hide, up, side]);

  const shown = up && !disabled;
  useOverlayFootprint(tipRef, shown);

  const childProps = children.props as Record<string, unknown>;
  const call = (orig: unknown, e: unknown) => {
    if (typeof orig === "function") (orig as (ev: unknown) => void)(e);
  };
  const showFromFocus = (event: unknown) => {
    const trigger = (event as { currentTarget?: unknown }).currentTarget;
    if (disabled || !(trigger instanceof HTMLElement) || !trigger.matches(":focus-visible")) return;
    clear();
    setPlacement(null);
    setWarm(false);
    setOpen(true);
  };
  useLayoutEffect(() => {
    const node = triggerRef.current;
    if (!node) return;
    node.addEventListener("mouseenter", show);
    node.addEventListener("mouseleave", hide);
    return () => {
      node.removeEventListener("mouseenter", show);
      node.removeEventListener("mouseleave", hide);
    };
  });
  const setRef = useMergedRef(triggerRef, childProps.ref as Ref<HTMLElement> | undefined);
  const Trigger = children.type as ElementType;
  const trigger = isValidElement(children) ? (
    <Trigger
      {...childProps}
      ref={setRef}
      onFocus={(e: unknown) => {
        call(childProps.onFocus, e);
        showFromFocus(e);
      }}
      onBlur={(e: unknown) => {
        call(childProps.onBlur, e);
        hide();
      }}
      onKeyDown={(e: unknown) => {
        call(childProps.onKeyDown, e);
        if ((e as { key?: unknown }).key === "Escape") hide();
      }}
      aria-describedby={shown ? tipId : childProps["aria-describedby"]}
    />
  ) : (
    children
  );

  return (
    <>
      {trigger}
      {client &&
        createPortal(
          <AnimatePresence>
            {shown && (
              <TooltipBubble
                ref={tipRef}
                id={tipId}
                instant={warm}
                style={{
                  top: placement?.top ?? 0,
                  left: placement?.left ?? 0,
                  visibility: placement ? undefined : "hidden"
                }}
                className={className}
              >
                {label}
                {shortcut !== undefined && <Kbd keys={shortcut} />}
              </TooltipBubble>
            )}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}

type TooltipBubbleProps = Omit<
  HTMLMotionProps<"div">,
  "role" | "initial" | "animate" | "exit" | "transition"
> & {
  instant?: boolean | undefined;
};

function TooltipBubble({ instant = false, className, ...props }: TooltipBubbleProps) {
  const present = useIsPresent();
  const reducedMotion = useReducedMotionConfig() ?? false;
  const pose = reducedMotion
    ? {
        initial: instant ? false : { opacity: 0 },
        animate: { opacity: 1 },
        exit: { opacity: 0 },
        transition: { duration: MOTION.reduced }
      }
    : {
        initial: instant ? false : POSE_TOOLTIP_HIDDEN,
        animate: POSE_TOOLTIP_VISIBLE,
        exit: { ...POSE_TOOLTIP_HIDDEN, transition: EXIT_FAST },
        transition: POPOVER_ENTER_TRANSITION
      };
  return (
    <motion.div
      {...props}
      {...pose}
      role="tooltip"
      data-leaving={!present || undefined}
      className={clsx("arden-tooltip", className)}
    />
  );
}
