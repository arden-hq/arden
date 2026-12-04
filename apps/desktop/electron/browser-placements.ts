import { fieldOf, isRecord } from "./unknown.cjs";

const PLACEMENT_SURFACE = { pane: "pane" } as const;
type PlacementSurface = (typeof PLACEMENT_SURFACE)[keyof typeof PLACEMENT_SURFACE];

export interface Placement {
  readonly surface: PlacementSurface;
  readonly tabRef: string;
  readonly rect: { x: number; y: number; width: number; height: number };
  readonly radius: number;
  readonly scale: number;
  readonly visible: boolean;
  readonly agentWorking?: boolean;
}

export interface ViewPlacement {
  readonly surface: PlacementSurface;
  readonly bounds: { x: number; y: number; width: number; height: number };
  readonly radius: number;
  readonly scale: number;
  readonly visible: boolean;
  readonly agentWorking?: boolean;
}

const MAX_PLACEMENTS = 16;
const MIN_SCALE = 0.05;
const MAX_SCALE = 1;
const MIN_FRAME = 1;

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function parsePlacements(value: unknown): Placement[] {
  if (!Array.isArray(value)) return [];
  const placements: Placement[] = [];
  for (const item of value.slice(0, MAX_PLACEMENTS)) {
    if (!isRecord(item)) continue;
    const {
      surface,
      tab_ref: tabRef,
      rect,
      radius,
      scale,
      visible,
      agent_working: agentWorking
    } = item;
    if (surface !== PLACEMENT_SURFACE.pane) continue;
    if (typeof tabRef !== "string" || tabRef.length === 0) continue;
    const x = finite(fieldOf(rect, "x"));
    const y = finite(fieldOf(rect, "y"));
    const width = finite(fieldOf(rect, "width"));
    const height = finite(fieldOf(rect, "height"));
    if (x === undefined || y === undefined || width === undefined || height === undefined) continue;
    placements.push({
      surface,
      tabRef,
      rect: { x, y, width, height },
      radius: Math.max(0, finite(radius) ?? 0),
      scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, finite(scale) ?? 1)),
      visible: visible === true,
      agentWorking: agentWorking === true
    });
  }
  return placements;
}

function beats(next: ViewPlacement, current: ViewPlacement): boolean {
  return next.visible && !current.visible;
}

export function resolvePlacements(
  placements: readonly Placement[],
  zoom: number
): Map<string, ViewPlacement> {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const views = new Map<string, ViewPlacement>();
  for (const placement of placements) {
    const next: ViewPlacement = {
      surface: placement.surface,
      bounds: {
        x: Math.round(placement.rect.x * factor),
        y: Math.round(placement.rect.y * factor),
        width: Math.max(MIN_FRAME, Math.round(placement.rect.width * factor)),
        height: Math.max(MIN_FRAME, Math.round(placement.rect.height * factor))
      },
      radius: Math.round(placement.radius * factor),
      scale: placement.scale,
      visible:
        placement.visible &&
        placement.rect.width >= MIN_FRAME &&
        placement.rect.height >= MIN_FRAME,
      agentWorking: placement.agentWorking === true
    };
    const current = views.get(placement.tabRef);
    if (!current || beats(next, current)) views.set(placement.tabRef, next);
  }
  return views;
}

export function layoutFor(
  bounds: { width: number; height: number },
  scale: number
): { width: number; height: number; scale: number } | null {
  if (scale >= MAX_SCALE) return null;
  return {
    width: Math.max(MIN_FRAME, Math.round(bounds.width / scale)),
    height: Math.max(MIN_FRAME, Math.round(bounds.height / scale)),
    scale
  };
}

export function* visiblePanes(
  placements: ReadonlyMap<string, ViewPlacement>
): Generator<[string, ViewPlacement]> {
  for (const entry of placements)
    if (entry[1].surface === PLACEMENT_SURFACE.pane && entry[1].visible) yield entry;
}
