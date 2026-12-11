import { useRef, type ReactNode } from "react";
import { animate, motion, useMotionValue, useReducedMotionConfig } from "motion/react";
import { FURNITURE_TRANSITION } from "@/lib/motion/tokens";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";

export function WorkspaceStage({
  geometryKey,
  routeKey,
  children
}: {
  geometryKey: string;
  routeKey: string;
  children: ReactNode;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const previousCenter = useRef<number | null>(null);
  const previousRoute = useRef(routeKey);
  const running = useRef<ReturnType<typeof animate> | null>(null);
  const x = useMotionValue(0);
  const reducedMotion = useReducedMotionConfig();

  const center = () => {
    const node = ref.current;
    if (!node) return null;
    const anchor = node.querySelector<HTMLElement>(".board-chat__lane") ?? node;
    const rect = anchor.getBoundingClientRect();
    return rect.left + rect.width / 2 - x.get();
  };

  useResizeObserver(ref, () => {
    previousCenter.current = center();
  }, []);

  useAfterLayout(() => {
    const nextCenter = center();
    if (nextCenter === null) return;
    const currentX = x.get();
    const before = previousCenter.current;
    previousCenter.current = nextCenter;
    running.current?.stop();
    const routeChanged = previousRoute.current !== routeKey;
    previousRoute.current = routeKey;
    if (before === null || reducedMotion || routeChanged) {
      x.set(0);
      return;
    }
    const offset = before + currentX - nextCenter;
    if (Math.abs(offset) < 0.5) {
      x.set(0);
      return;
    }
    x.set(offset);
    running.current = animate(x, 0, FURNITURE_TRANSITION);
    return () => running.current?.stop();
  }, [geometryKey, reducedMotion, routeKey, x]);

  useEventListener(window, "resize", () => {
    previousCenter.current = null;
    running.current?.stop();
    x.jump(0);
  });

  return (
    <motion.div
      ref={ref}
      style={{ x }}
      className="workspace-stage absolute inset-0 z-[var(--z-raised)] overflow-hidden"
    >
      {children}
    </motion.div>
  );
}
