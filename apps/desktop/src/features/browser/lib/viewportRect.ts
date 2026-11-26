import { useSyncExternalStore } from "react";

interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const VIEWPORT_SURFACE = { pane: "pane" } as const;
export type ViewportSurface = (typeof VIEWPORT_SURFACE)[keyof typeof VIEWPORT_SURFACE];

export interface Placement {
  tabRef: string;
  rect: ViewportRect;
  radius?: number;
  scale?: number;
}

export interface Placed {
  surface: ViewportSurface;
  tabRef: string;
  rect: ViewportRect;
  radius: number;
  scale: number;
}

const placements = new Map<ViewportSurface, Placement>();
const listeners = new Set<() => void>();
let snapshot: readonly Placed[] = [];

function sameRect(a: ViewportRect, b: ViewportRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function publish(): void {
  snapshot = [...placements].map(([surface, placement]) => ({
    surface,
    tabRef: placement.tabRef,
    rect: placement.rect,
    radius: placement.radius ?? 0,
    scale: placement.scale ?? 1
  }));
  for (const listener of listeners) listener();
}

export function publishViewportRect(surface: ViewportSurface, placement: Placement | null): void {
  const current = placements.get(surface) ?? null;
  if (placement === null) {
    if (current === null) return;
    placements.delete(surface);
    publish();
    return;
  }
  if (
    current &&
    current.tabRef === placement.tabRef &&
    (current.radius ?? 0) === (placement.radius ?? 0) &&
    (current.scale ?? 1) === (placement.scale ?? 1) &&
    sameRect(current.rect, placement.rect)
  ) {
    return;
  }
  placements.set(surface, placement);
  publish();
}

export function useViewportPlacements(): readonly Placed[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshot,
    () => snapshot
  );
}
