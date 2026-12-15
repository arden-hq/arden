import {
  Spotlight,
  SpotlightBody,
  SpotlightCount,
  SpotlightFoot,
  SpotlightPanel
} from "@/components/layout/Spotlight";
import { Text } from "@/components/layout/Text";
import { useCallback, useRef, useState, type RefObject } from "react";
import { animate, type AnimationPlaybackControls, useReducedMotionConfig } from "motion/react";
import { onTourRequest, type TourRequest } from "@/actions/tour";
import { AnimatedNumber } from "@/components/ui/AnimatedNumber";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { useLatest } from "@/lib/react/useLatest";
import { isTextEntry } from "@/lib/dom/keyboard";
import { OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import { findPlace, ringPlace } from "@/lib/dom/placeTargets";
import { afterFrames, type Cancel } from "@/lib/dom/schedule";
import { BLUR, DISTANCE, EASE_OUT, HOLD, MOTION } from "@/lib/motion/tokens";
import { showNotice } from "@/lib/toast/toast";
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
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { useSubscription } from "@/lib/react/useSubscription";
import { useOnMount } from "@/lib/react/useOnMount";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

type OpenTour = Extract<TourState, { kind: "open" }>;

const RINGED_ON_END: ReadonlySet<TourAnchor> = new Set([
  "spaces",
  "create",
  "search",
  "space-pill",
  "tasks-pill",
  "app-menu"
]);

const domTargets: TourTargets = (anchor) => {
  const element = findPlace(anchor);
  return element ? { name: element.dataset.tourName } : undefined;
};

export function TourHost(): React.JSX.Element | null {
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

  useSubscription(() => {
    let cancelFrames: Cancel | null = null;
    const cancel = () => {
      cancelFrames?.();
      cancelFrames = null;
    };
    const unsubscribe = onTourRequest((next) => {
      cancel();
      cancelFrames = afterFrames(2, () => {
        cancelFrames = null;
        const stops = buildTourStops(next, domTargets);
        if (stops.length === 0) {
          showNotice(
            {
              title: "Walkthrough unavailable here",
              detail: "Open a Space and try Show me around again."
            },
            "tour-unavailable"
          );
          return;
        }
        setRequest(next);
        setLeaving(null);
        act({ type: "start", stops });
      });
    });
    return () => {
      cancel();
      unsubscribe();
    };
  }, [act]);

  const shown = tour.kind === "open" ? tour : leaving;
  if (shown === null) return null;
  return (
    <TourStep
      tour={shown}
      leaving={tour.kind !== "open"}
      act={act}
      retarget={() => act({ type: "retarget", stops: buildTourStops(request, domTargets) })}
      onGone={() => setLeaving(null)}
    />
  );
}

function TourStep({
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
      target.closest(".workspace-rail")?.getBoundingClientRect().right
    );
  }, [stop]);

  useAfterLayout(() => {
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

  useEventListener(
    window,
    "resize",
    () => {
      const to = measure();
      if (to === undefined) lost.current();
      else paint(to);
    },
    { enabled: !leaving }
  );

  useEventListener(
    window,
    "scroll",
    () => {
      const to = measure();
      if (to !== undefined) paint(to);
    },
    { enabled: !leaving, capture: true, passive: true }
  );

  useFocusWhen(true, () => {
    const before = document.activeElement;
    next.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement && before.isConnected)
        before.focus({ preventScroll: true });
    };
  });

  useFocusWhen(
    true,
    () => {
      const focused = document.activeElement;
      if (
        !pop.current?.contains(focused) ||
        (focused instanceof HTMLButtonElement && focused.disabled)
      )
        next.current?.focus({ preventScroll: true });
    },
    { restartOn: [tour.index] }
  );

  useEventListener(
    window,
    "keydown",
    (event) => {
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
    },
    { enabled: !leaving }
  );

  useOnMount(() => () => tween.current?.stop());

  const shown = stop !== undefined;
  useResizeObserver(content, () => resizeTo(size, content, reduced), [reduced, shown]);

  if (!stop) return null;
  return (
    <OverlayLayerScope layer={overlayLayer}>
      <Spotlight ref={root} cutRef={cut}>
        <SpotlightPanel ref={pop} leaving={leaving} labelledBy="tour-title" describedBy="tour-body">
          <SpotlightBody ref={size} contentRef={content}>
            <StopText stop={stop} />
          </SpotlightBody>
          <SpotlightFoot
            start={
              <Button variant="ghost" size="sm" onClick={() => act({ type: "skip" })}>
                Skip
              </Button>
            }
          >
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
          </SpotlightFoot>
        </SpotlightPanel>
      </Spotlight>
    </OverlayLayerScope>
  );
}

function StopText({ stop }: { readonly stop: TourStop }) {
  return (
    <>
      <SpotlightCount
        lead="Step"
        roll={<AnimatedNumber value={stop.n} />}
        tail={`of ${stop.total}`}
      />
      <BlurSwap swapKey={stop.key} variant="block">
        <Text as="h3" id="tour-title" size="title" tone="ink">
          {stop.title}
        </Text>
        <Text id="tour-body" size="label" tone="muted" wrap="pretty">
          {stop.body}
        </Text>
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
