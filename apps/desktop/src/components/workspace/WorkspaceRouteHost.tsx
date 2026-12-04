import { useRef, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import { cubicBezierCss, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";

const EASE_CSS = cubicBezierCss(ROUTE_FADE_TRANSITION.ease);

export function WorkspaceRouteHost({
  routeKey,
  children
}: {
  routeKey: string;
  children: ReactNode;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  const pageRef = useRef<HTMLDivElement>(null);
  const shownKey = useRef(routeKey);

  useAfterLayout(() => {
    if (shownKey.current === routeKey) return;
    shownKey.current = routeKey;
    const page = pageRef.current;
    if (!page || reducedMotion || typeof page.animate !== "function") return;
    const animation = page.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: ROUTE_FADE_TRANSITION.duration * 1_000,
      easing: EASE_CSS
    });
    const cancel = () => {
      animation.cancel();
    };
    animation.finished.then(cancel, cancel);
    return cancel;
  }, [reducedMotion, routeKey]);

  return (
    <div className="workspace-route-host absolute inset-0 overflow-hidden">
      <div key={routeKey} ref={pageRef} className="absolute inset-0 overflow-hidden">
        {children}
      </div>
    </div>
  );
}
