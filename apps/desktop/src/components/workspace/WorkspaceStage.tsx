import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  animate,
  motion,
  useMotionValue,
  type Transition,
  useReducedMotionConfig
} from "motion/react";
import { FURNITURE_TRANSITION } from "@/lib/motion/tokens";

export function WorkspaceStage({
  geometryKey,
  routeKey,
  drawerKey,
  drawerTransition,
  children
}: {
  geometryKey: string;
  routeKey: string;
  drawerKey: string;
  drawerTransition: Transition;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const previousCenter = useRef<number | null>(null);
  const previousRoute = useRef(routeKey);
  const previousDrawer = useRef(drawerKey);
  const running = useRef<ReturnType<typeof animate> | null>(null);
  const x = useMotionValue(0);
  const reducedMotion = useReducedMotionConfig();

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const anchor = node.querySelector<HTMLElement>(".board-chat__lane") ?? node;
    const rect = anchor.getBoundingClientRect();
    const currentX = x.get();
    const nextCenter = rect.left + rect.width / 2 - currentX;
    const before = previousCenter.current;
    previousCenter.current = nextCenter;
    running.current?.stop();
    const routeChanged = previousRoute.current !== routeKey;
    previousRoute.current = routeKey;
    const drawerMoved = previousDrawer.current !== drawerKey;
    previousDrawer.current = drawerKey;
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
    running.current = animate(x, 0, drawerMoved ? drawerTransition : FURNITURE_TRANSITION);
    return () => running.current?.stop();
  }, [drawerKey, drawerTransition, geometryKey, reducedMotion, routeKey, x]);

  useEffect(() => {
    const onResize = () => {
      previousCenter.current = null;
      running.current?.stop();
      x.jump(0);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [x]);

  return (
    <motion.div
      ref={ref}
      style={{ x }}
      className="workspace-stage absolute inset-0 overflow-hidden"
    >
      {children}
    </motion.div>
  );
}
