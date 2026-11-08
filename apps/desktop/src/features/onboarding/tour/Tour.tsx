import { TourPanel, TourText } from "@/components/layout/OnboardingLayout";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { animate, type AnimationPlaybackControls, useReducedMotionConfig } from "motion/react";
import "@/features/onboarding/onboarding.css";
import { onTourRequest } from "@/actions/tour";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { useLatest } from "@/lib/react/useLatest";
import { isTextEntry } from "@/lib/dom/keyboard";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import { findPlace, ringPlace } from "@/lib/dom/placeTargets";
import { BLUR, DISTANCE, EASE_OUT, HOLD, MOTION } from "@/lib/motion/tokens";
import {
  collapsedAt,
  mixGeometry,
  openedOut,
  spotGeometry,
  type SpotGeometry
} from "@/features/onboarding/tour/placement";
import {
  buildTourStops,
  reduceTour,
  TOUR_CLOSED,
  tourNextLabel,
  type TourAction,
  type TourAnchor,
  type TourState,
  type TourStop,
  type TourTargets
} from "@/features/onboarding/tour/tourMachine";
import type { TourRequest } from "@/actions/tour";

type OpenTour = Extract<TourState, { kind: "open" }>;

const RINGED_ON_END: ReadonlySet<TourAnchor> = new Set([
  "spaces",
  "automations",
  "memory",
  "create",
  "home",
  "settings"
]);

const domTargets: TourTargets = (anchor) => {
  const element = findPlace(anchor);
  return element ? { name: element.dataset.tourName } : undefined;
};

export function TourHost() {
  const [tour, setTour] = useState<TourState>(TOUR_CLOSED);
  const [request, setRequest] = useState<TourRequest>("all");
  const [leaving, setLeaving] = useState<OpenTour | null>(null);
  const tourRef = useRef(tour);

  const act = useCallback((action: TourAction) => {
    const current = tourRef.current;
    const next = reduceTour(current, action);
    if (current.kind === "open" && next.kind === "closed") {
      setLeaving(current);
      const last = current.stops[current.index];
      if (last && RINGED_ON_END.has(last.anchor)) ringPlace(last.anchor, MOTION.tourEndRing);
    }
    tourRef.current = next;
    setTour(next);
  }, []);

  useEffect(
    () =>
      onTourRequest((next) => {
        setRequest(next);
        setLeaving(null);
        act({ type: "start", stops: buildTourStops(next, domTargets) });
      }),
    [act]
  );

  const shown = tour.kind === "open" ? tour : leaving;
  if (shown === null) return null;
  return (
    <Spotlight
      tour={shown}
      leaving={tour.kind !== "open"}
      act={act}
      retarget={() => act({ type: "retarget", stops: buildTourStops(request, domTargets) })}
      onGone={() => setLeaving(null)}
    />
  );
}

function Spotlight({
  tour,
  leaving,
  act,
  retarget,
  onGone
}: {
  readonly tour: OpenTour;
  readonly leaving: boolean;
  readonly act: (action: TourAction) => void;
  readonly retarget: () => void;
  readonly onGone: () => void;
}) {
  const reduced = useReducedMotionConfig() ?? false;
  const root = useRef<HTMLDivElement>(null);
  const cut = useRef<SVGRectElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const size = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const current = useRef<SpotGeometry | null>(null);
  const tween = useRef<AnimationPlaybackControls | null>(null);
  const stop = tour.stops[tour.index];
  const gone = useLatest(onGone);
  const lost = useLatest(retarget);

  const overlayLayer = useOverlayLayer(root, !leaving, () => act({ type: "skip" }), {
    blocksInput: false
  });

  const paint = useCallback((geometry: SpotGeometry) => {
    current.current = geometry;
    const rect = cut.current;
    if (rect) {
      rect.setAttribute("x", String(geometry.x));
      rect.setAttribute("y", String(geometry.y));
      rect.setAttribute("width", String(Math.max(0, geometry.w)));
      rect.setAttribute("height", String(Math.max(0, geometry.h)));
      rect.setAttribute("rx", String(Math.max(0, geometry.r)));
    }
    if (pop.current) pop.current.style.transform = `translate(${geometry.px}px, ${geometry.py}px)`;
  }, []);

  const travel = useCallback(
    (to: SpotGeometry, duration: number, done?: () => void) => {
      tween.current?.stop();
      const from = current.current ?? to;
      if (reduced) {
        paint(to);
        done?.();
        return;
      }
      tween.current = animate(0, 1, {
        duration,
        ease: EASE_OUT,
        onUpdate: (k: number) => paint(mixGeometry(from, to, k)),
        onComplete: () => done?.()
      });
    },
    [paint, reduced]
  );

  const measure = useCallback((): SpotGeometry | undefined => {
    const target = stop ? findPlace(stop.anchor) : undefined;
    if (!target || !pop.current || !size.current || !content.current) return undefined;
    const chrome = pop.current.offsetHeight - size.current.offsetHeight;
    return spotGeometry(
      target.getBoundingClientRect(),
      Number.parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0,
      { width: pop.current.offsetWidth, height: chrome + content.current.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      target.closest(".workspace-rail, .sidebar-card")?.getBoundingClientRect().right
    );
  }, [stop]);

  useLayoutEffect(() => {
    if (leaving) {
      const from = current.current;
      if (reduced || from === null || !root.current) {
        gone.current();
        return undefined;
      }
      travel(
        openedOut(from, { width: window.innerWidth, height: window.innerHeight }),
        MOTION.sheet
      );
      const fade = animate(root.current, { opacity: 0 }, { duration: MOTION.base, ease: EASE_OUT });
      void fade.finished.then(() => gone.current());
      return () => fade.stop();
    }
    const to = measure();
    if (to === undefined) {
      lost.current();
      return undefined;
    }
    if (root.current) root.current.style.opacity = "";
    resizeTo(size, content, reduced);
    if (current.current === null) {
      paint(collapsedAt(to));
      if (!reduced && root.current && pop.current) {
        animate(root.current, { opacity: [0, 1] }, { duration: MOTION.base, ease: EASE_OUT });
        animate(
          pop.current,
          {
            opacity: [0, 1],
            filter: [`blur(${BLUR.subtle}px)`, "blur(0px)"],
            translate: [`0 ${DISTANCE.popover}px`, "0 0"]
          },
          { duration: MOTION.sheet, ease: EASE_OUT, delay: HOLD.tourDelay }
        );
      }
      travel(to, MOTION.slow);
      return undefined;
    }
    if (reduced && pop.current)
      animate(pop.current, { opacity: [0.4, 1] }, { duration: MOTION.snap });
    travel(to, MOTION.slow);
    return undefined;
  }, [gone, leaving, lost, measure, paint, reduced, stop?.key, travel]);

  useEffect(() => {
    if (leaving) return;
    const follow = () => {
      const to = measure();
      if (to === undefined) lost.current();
      else paint(to);
    };
    window.addEventListener("resize", follow);
    return () => window.removeEventListener("resize", follow);
  }, [leaving, lost, measure, paint]);

  useEffect(() => {
    const before = document.activeElement;
    next.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const focused = document.activeElement;
    if (
      !pop.current?.contains(focused) ||
      (focused instanceof HTMLButtonElement && focused.disabled)
    )
      next.current?.focus({ preventScroll: true });
  }, [tour.index]);

  useEffect(() => {
    if (leaving) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTextEntry(event.target)) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        act({ type: "next" });
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        act({ type: "back" });
      } else if (event.key === "Tab" && pop.current) {
        const buttons = [...pop.current.querySelectorAll<HTMLButtonElement>("button")].filter(
          (button) => !button.disabled
        );
        const at = buttons.findIndex((button) => button === document.activeElement);
        const step = event.shiftKey ? -1 : 1;
        buttons[(at + step + buttons.length) % buttons.length]?.focus();
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, leaving]);

  useEffect(() => () => tween.current?.stop(), []);

  const shown = stop !== undefined;
  useEffect(() => {
    const inner = content.current;
    if (!inner) return undefined;
    const observer = new ResizeObserver(() => resizeTo(size, content, reduced));
    observer.observe(inner);
    return () => observer.disconnect();
  }, [reduced, shown]);

  if (!stop) return null;
  return (
    <OverlayLayerScope layer={overlayLayer}>
      <div ref={root} className="tour">
        <svg className="tour__scrim" aria-hidden>
          <defs>
            <mask id="tour-mask" maskUnits="userSpaceOnUse">
              <rect x="0" y="0" width="100%" height="100%" fill="white" />
              <rect ref={cut} fill="black" />
            </mask>
          </defs>
          <rect
            className="tour__dim"
            x="0"
            y="0"
            width="100%"
            height="100%"
            mask="url(#tour-mask)"
          />
        </svg>
        <TourPanel ref={pop} leaving={leaving}>
          <div ref={size} className="tour__size">
            <TourText ref={content}>
              <StopText stop={stop} />
            </TourText>
          </div>
          <div className="tour__foot" data-line="">
            <Button
              variant="ghost"
              size="sm"
              className="tour__skip"
              onClick={() => act({ type: "skip" })}
            >
              Skip
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={tour.index === 0}
              onClick={() => act({ type: "back" })}
            >
              Back
            </Button>
            <Button ref={next} variant="primary" size="sm" onClick={() => act({ type: "next" })}>
              {tourNextLabel(tour)}
            </Button>
          </div>
        </TourPanel>
      </div>
    </OverlayLayerScope>
  );
}

function StopText({ stop }: { readonly stop: TourStop }) {
  return (
    <>
      <p className="tour__count">
        <BlurSwap swapKey={stop.group}>{`${stop.groupName},`}</BlurSwap>
        <span className="tour__roll">
          <AnimatedNumber key={stop.group} value={stop.n} />
        </span>
        <span>of {stop.total}</span>
      </p>
      <BlurSwap swapKey={stop.key} variant="block">
        <h3 id="tour-title" className="tour__title">
          {stop.title}
        </h3>
        <p id="tour-body" className="tour__body">
          {stop.body}
        </p>
      </BlurSwap>
    </>
  );
}

function resizeTo(
  size: RefObject<HTMLDivElement | null>,
  content: RefObject<HTMLDivElement | null>,
  reduced: boolean
): void {
  const outer = size.current;
  const inner = content.current;
  if (!outer || !inner) return;
  const before = outer.offsetHeight;
  const after = inner.offsetHeight;
  if (reduced || before === 0 || before === after) {
    outer.style.height = `${after}px`;
    return;
  }
  animate(
    outer,
    { height: [`${before}px`, `${after}px`] },
    { duration: MOTION.slow, ease: EASE_OUT }
  );
}
