import { after } from "@/lib/dom/schedule";
import { traceChatScrollWrite } from "@/lib/dom/chatOpenPerformance";
import { useRef, type ReactNode } from "react";
import { useReducedMotionConfig } from "motion/react";
import { cubicBezierCss, MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { CSS_OPACITY } from "@/lib/dom/cssValues";

type Ghost = { element: HTMLElement; place(stage: HTMLElement): void };

const EASE_CSS = cubicBezierCss(ROUTE_FADE_TRANSITION.ease);

export function WorkspaceRouteHost({
  routeKey,
  children
}: {
  routeKey: string;
  children: ReactNode;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  const stageRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const shownKey = useRef(routeKey);
  const ghost = useRef<Ghost | null>(null);

  // oxlint-disable-next-line react-hooks-js/refs -- the outgoing page's DOM snapshot must be taken in the render that changes routeKey; after commit the old page is gone
  if (shownKey.current !== routeKey && pageRef.current) ghost.current = snapshot(pageRef.current);

  useAfterLayout(() => {
    if (shownKey.current === routeKey) return;
    shownKey.current = routeKey;
    const stage = stageRef.current;
    const page = pageRef.current;
    const leaving = ghost.current;
    ghost.current = null;
    if (!stage || !page) return;
    const duration = (reducedMotion ? MOTION.reduced : MOTION.base) * 1_000;
    if (leaving) {
      stage.append(leaving.element);
      leaving.place(stage);
      fade(leaving.element, [leaving.element.style.opacity || "1", "0"], duration, () =>
        leaving.element.remove()
      );
    }
    fade(page, ["0", "1"], duration);
  }, [reducedMotion, routeKey]);

  return (
    <div ref={stageRef} className="workspace-route-host absolute inset-0 overflow-hidden">
      <div key={routeKey} ref={pageRef} className="absolute inset-0 overflow-hidden">
        {children}
      </div>
    </div>
  );
}

function fade(
  element: HTMLElement,
  [from, to]: [string, string],
  duration: number,
  done?: () => void
): void {
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    done?.();
  };
  if (typeof element.animate !== "function") {
    finish();
    return;
  }
  const animation = element.animate([{ opacity: from }, { opacity: to }], {
    duration,
    easing: EASE_CSS,
    fill: "forwards"
  });
  animation.finished.then(finish, finish);
  after(duration + 50, finish);
}

function snapshot(page: HTMLDivElement): Ghost {
  const clone = page.cloneNode(true) as HTMLElement;
  const sources = page.querySelectorAll<HTMLElement>("*");
  const copies = clone.querySelectorAll<HTMLElement>("*");
  const scrolls: Array<{ copy: HTMLElement; top: number; left: number }> = [];
  for (let i = 0; i < sources.length; i++) {
    const source = sources[i];
    const copy = copies[i];
    if (!source || !copy) continue;
    if (source.scrollTop || source.scrollLeft)
      scrolls.push({ copy, top: source.scrollTop, left: source.scrollLeft });
    if (source instanceof HTMLTextAreaElement || source instanceof HTMLInputElement) {
      (copy as HTMLTextAreaElement | HTMLInputElement).value = source.value;
    }
  }
  const box = page.getBoundingClientRect();
  const mid = getComputedStyle(page).opacity;
  if (mid !== CSS_OPACITY.one) clone.style.opacity = mid;
  clone.removeAttribute("id");
  clone.setAttribute("aria-hidden", "true");
  clone.setAttribute("inert", "");
  clone.setAttribute("data-route-ghost", "");
  clone.style.pointerEvents = "none";
  return {
    element: clone,
    place(stage) {
      const host = stage.getBoundingClientRect();
      Object.assign(clone.style, {
        left: `${box.left - host.left}px`,
        top: `${box.top - host.top}px`,
        width: `${box.width}px`,
        height: `${box.height}px`,
        right: "auto",
        bottom: "auto"
      });
      for (const { copy, top, left } of scrolls) {
        traceChatScrollWrite({ owner: "route:ghost", element: copy, top });
        copy.scrollTop = top;
        copy.scrollLeft = left;
      }
    }
  };
}
