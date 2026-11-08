import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { useOverlapsRect, type OverlayRect } from "@/lib/dom/overlayStack";
import { setPaneFrozen, SETTLE_MS, STILL_RELEASE_MS } from "./paneFreeze";
import { refreshStill, useStill } from "./paneStillCache";
import { useViewportPlacements } from "./viewportRect";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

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
  useLayoutEffect(() => {
    const node = box.current;
    if (!node || !mounted) return;
    const running = new Set<string>();
    const onRun = (event: TransitionEvent) => {
      if (event.target !== node || !GEOMETRY.has(event.propertyName)) return;
      running.add(event.propertyName);
      setGliding(true);
    };
    const onEnd = (event: TransitionEvent) => {
      if (event.target !== node || !running.delete(event.propertyName)) return;
      if (running.size === 0) setGliding(false);
    };
    node.addEventListener("transitionrun", onRun);
    node.addEventListener("transitionend", onEnd);
    node.addEventListener("transitioncancel", onEnd);
    return () => {
      node.removeEventListener("transitionrun", onRun);
      node.removeEventListener("transitionend", onEnd);
      node.removeEventListener("transitioncancel", onEnd);
      setGliding(false);
    };
  }, [box, mounted]);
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

  useLayoutEffect(() => {
    setPaneFrozen(frozen);
    return () => setPaneFrozen(false);
  }, [frozen]);

  const latest = useStill(tabRef);

  useEffect(() => {
    if (tabRef === null || loading) return;
    const soon = window.setTimeout(() => refreshStill(tabRef), SETTLE_CAPTURE_MS);
    return () => window.clearTimeout(soon);
  }, [tabRef, loading, url, hidden]);
  useEffect(() => {
    if (tabRef === null || hidden || frozen || frameWidth === undefined) return;
    const settled = window.setTimeout(() => refreshStill(tabRef), SETTLE_MS);
    return () => window.clearTimeout(settled);
  }, [tabRef, hidden, frozen, frameWidth, frameHeight]);
  useEffect(() => {
    if (tabRef === null || hidden || frozen) return;
    return startVisiblePoll({
      run: () => refreshStill(tabRef),
      everyMs: REFRESH_MS,
      runNow: false
    });
  }, [tabRef, hidden, frozen]);
  useEffect(() => {
    if (frozen && tabRef !== null) refreshStill(tabRef);
  }, [frozen, tabRef]);

  const [holding, setHolding] = useState(false);
  const [wasFrozen, setWasFrozen] = useState(false);
  if (frozen !== wasFrozen) {
    setWasFrozen(frozen);
    if (frozen) setHolding(true);
  }
  useEffect(() => {
    if (frozen) return;
    const timer = window.setTimeout(() => setHolding(false), STILL_RELEASE_MS);
    return () => window.clearTimeout(timer);
  }, [frozen]);

  if (tabRef === null || hidden || !(frozen || holding)) return null;
  return latest ?? null;
}
