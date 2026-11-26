import { useMemo, useState, type RefObject } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useMirror } from "@/lib/react/useMirror";
import { useOverlapsRect, type OverlayRect } from "@/lib/dom/overlayFootprint";
import { setPaneFrozen, SETTLE_MS, STILL_RELEASE_MS } from "./paneFreeze";
import { refreshStill, useStill } from "./paneStillCache";
import { useViewportPlacements } from "./viewportRect";
import { useTimeout } from "@/lib/react/useTimeout";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { useEventListener } from "@/lib/react/useEventListener";

const REFRESH_MS = 4000;
const SETTLE_CAPTURE_MS = 250;
const GEOMETRY = new Set(["left", "right", "top", "bottom", "width", "height"]);

/**
 * True while the pane's own box glides (expand, the sidebar folding, a
 * keyboard resize step). The native view cannot follow a CSS transition, so a
 * still stands in until the box lands. A drag moves the box with no transition
 * (design/base.css), and the view follows it live, as a browser's page does.
 */
function useBoxGliding(box: RefObject<HTMLElement | null>, mounted: boolean): boolean {
  const [gliding, setGliding] = useState(false);
  const [running] = useState(() => new Set<string>());
  const onRun = (event: TransitionEvent) => {
    if (event.target !== box.current || !GEOMETRY.has(event.propertyName)) return;
    running.add(event.propertyName);
    setGliding(true);
  };
  const onEnd = (event: TransitionEvent) => {
    if (event.target !== box.current || !running.delete(event.propertyName)) return;
    if (running.size === 0) setGliding(false);
  };
  const track = { enabled: mounted, beforePaint: true };
  useEventListener(box, "transitionrun", onRun, track);
  useEventListener(box, "transitionend", onEnd, track);
  useEventListener(box, "transitioncancel", onEnd, track);
  useAfterLayout(
    () => () => {
      running.clear();
      setGliding(false);
    },
    [box, mounted, running]
  );
  return gliding;
}

export function usePaneStill({
  box,
  tabRef,
  hidden,
  loading,
  url
}: {
  box: RefObject<HTMLElement | null>;
  tabRef: string | null;
  hidden: boolean;
  loading: boolean;
  url: string;
}): string | null {
  const placed = useViewportPlacements().find((item) => item.surface === "pane");
  const rect = placed?.rect;
  const frameWidth = rect?.width;
  const frameHeight = rect?.height;
  const area = useMemo<OverlayRect | null>(
    () =>
      rect
        ? { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
        : null,
    [rect]
  );
  const overlapped = useOverlapsRect(hidden ? null : area);
  const gliding = useBoxGliding(box, tabRef !== null);
  const frozen = !hidden && tabRef !== null && (overlapped || gliding);

  useAfterLayout(() => {
    setPaneFrozen(frozen);
    return () => setPaneFrozen(false);
  }, [frozen]);

  const latest = useStill(tabRef);

  const refreshShown = () => {
    if (tabRef !== null) refreshStill(tabRef);
  };
  useTimeout(refreshShown, tabRef === null || loading ? null : SETTLE_CAPTURE_MS, {
    restartOn: [tabRef, url, hidden]
  });
  useTimeout(
    refreshShown,
    tabRef === null || hidden || frozen || frameWidth === undefined ? null : SETTLE_MS,
    { restartOn: [tabRef, frameWidth, frameHeight] }
  );
  useVisibilityPoll(refreshShown, tabRef === null || hidden || frozen ? null : REFRESH_MS, {
    runNow: false,
    restartOn: [tabRef]
  });
  useMirror(frozen ? tabRef : null, (stillRef) => {
    if (stillRef !== null) refreshStill(stillRef);
  });

  const [holding, setHolding] = useState(false);
  const [wasFrozen, setWasFrozen] = useState(false);
  if (frozen !== wasFrozen) {
    setWasFrozen(frozen);
    if (frozen) setHolding(true);
  }
  useTimeout(() => setHolding(false), frozen ? null : STILL_RELEASE_MS);

  if (tabRef === null || hidden || !(frozen || holding)) return null;
  return latest ?? null;
}
