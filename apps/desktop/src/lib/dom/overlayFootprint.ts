import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { overlayCount, overlayEntries, subscribeOverlays } from "@/lib/dom/overlayStack";

const WINDOW_AREA = "window";
const NO_AREA = "";
const SETTLE_WINDOW_MS = 350;

export interface OverlayRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

type OverlayArea = "window" | OverlayRect;

interface Footprint {
  measure: () => OverlayRect | undefined;
  element: () => Element | null;
}

const footprints = new Set<Footprint>();

const NO_AREAS: readonly OverlayArea[] = [];

let areas = NO_AREAS;

const areaListeners = new Set<() => void>();

let frame = 0;
let settleUntil = 0;
let resizeObserver: ResizeObserver | undefined;
let listeningViewport = false;

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function intersects(a: OverlayRect, b: OverlayRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapsRect(layers: readonly OverlayArea[], rect: OverlayRect): boolean {
  if (rect.right <= rect.left || rect.bottom <= rect.top) return false;
  return layers.some((area) => area === WINDOW_AREA || intersects(area, rect));
}

function boundsOf(element: Element | null | undefined): OverlayRect | undefined {
  if (!element?.isConnected) return undefined;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return right > left && bottom > top ? { left, top, right, bottom } : undefined;
}

function collectAreas(): readonly OverlayArea[] {
  const found: OverlayArea[] = [];
  for (const entry of overlayEntries()) {
    if (entry.blocksInput || entry.sharedScrim) {
      found.push("window");
      continue;
    }
    const rect = boundsOf(entry.element);
    if (rect) found.push(rect);
  }
  for (const footprint of footprints) {
    const rect = footprint.measure();
    if (rect) found.push(rect);
  }
  return found;
}

function sameArea(a: OverlayArea, b: OverlayArea | ""): boolean {
  if (a === WINDOW_AREA || b === WINDOW_AREA || b === NO_AREA) return a === b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function refreshAreas(): boolean {
  const next = collectAreas();
  const previous = areas;
  if (
    next.length === previous.length &&
    next.every((area, i) => sameArea(area, previous[i] ?? ""))
  ) {
    return false;
  }
  areas = next.length === 0 ? NO_AREAS : next;
  for (const listener of areaListeners) listener();
  return true;
}

function hasLayers(): boolean {
  return overlayCount() > 0 || footprints.size > 0;
}

function stopFrame(): void {
  if (frame === 0) return;
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
  frame = 0;
}

function tickSettle(): void {
  frame = 0;
  if (areaListeners.size === 0 || !hasLayers()) return;
  const changed = refreshAreas();
  const now = nowMs();
  if (changed) settleUntil = now + SETTLE_WINDOW_MS;
  if (now < settleUntil && typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(tickSettle);
  }
}

function kickSettleWindow(): void {
  if (areaListeners.size === 0 || !hasLayers()) {
    stopFrame();
    return;
  }
  settleUntil = nowMs() + SETTLE_WINDOW_MS;
  if (frame === 0 && typeof requestAnimationFrame === "function") {
    frame = requestAnimationFrame(tickSettle);
  }
}

function onViewportChange(): void {
  refreshAreas();
  kickSettleWindow();
}

function syncObservers(): void {
  const active = areaListeners.size > 0 && hasLayers();
  if (!active) {
    stopFrame();
    resizeObserver?.disconnect();
    if (listeningViewport && typeof window !== "undefined") {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
      listeningViewport = false;
    }
    return;
  }
  if (!listeningViewport && typeof window !== "undefined") {
    window.addEventListener("resize", onViewportChange, { passive: true });
    window.addEventListener("scroll", onViewportChange, { passive: true, capture: true });
    listeningViewport = true;
  }
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver ??= new ResizeObserver(onViewportChange);
    resizeObserver.disconnect();
    for (const entry of overlayEntries()) {
      if (!entry.blocksInput && !entry.sharedScrim && entry.element.isConnected) {
        resizeObserver.observe(entry.element);
      }
    }
    for (const footprint of footprints) {
      const node = footprint.element();
      if (node?.isConnected) resizeObserver.observe(node);
    }
  }
}

function subscribeAreas(listener: () => void): () => void {
  areaListeners.add(listener);
  refreshAreas();
  syncObservers();
  kickSettleWindow();
  return () => {
    areaListeners.delete(listener);
    if (areaListeners.size === 0) syncObservers();
  };
}

const subscribeNoAreas = (): (() => void) => () => {};

const readNoAreas = () => NO_AREAS;

const readAreas = () => areas;

export function useOverlapsRect(rect: OverlayRect | null): boolean {
  const current = useSyncExternalStore(
    rect === null ? subscribeNoAreas : subscribeAreas,
    rect === null ? readNoAreas : readAreas,
    readNoAreas
  );
  return rect !== null && overlapsRect(current, rect);
}

export function useOverlayFootprint(
  source: RefObject<HTMLElement | null> | (() => OverlayRect | undefined),
  active: boolean,
  version?: unknown
): void {
  const latest = useRef(source);
  useLayoutEffect(() => {
    latest.current = source;
  });
  useEffect(() => {
    if (!active) return;
    const footprint: Footprint = {
      measure: () => {
        const current = latest.current;
        return typeof current === "function" ? current() : boundsOf(current.current);
      },
      element: () => {
        const current = latest.current;
        return typeof current === "function" ? null : current.current;
      }
    };
    footprints.add(footprint);
    refreshAreas();
    syncObservers();
    kickSettleWindow();
    return () => {
      footprints.delete(footprint);
      refreshAreas();
      syncObservers();
    };
  }, [active]);
  useEffect(() => {
    if (!active || version === undefined) return;
    refreshAreas();
    syncObservers();
    kickSettleWindow();
  }, [active, version]);
}

subscribeOverlays(() => {
  refreshAreas();
  syncObservers();
  kickSettleWindow();
});
