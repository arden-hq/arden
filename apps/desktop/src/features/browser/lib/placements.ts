import type { Placed } from "./viewportRect";
import { VIEWPORT_SURFACE } from "@/features/browser/lib/viewportRect";

const AUTO_SCALE_TARGET_WIDTH = 960;
const AUTO_SCALE_MIN_FACTOR = 0.5;

function autoScaleFactor(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  return Math.min(1, Math.max(AUTO_SCALE_MIN_FACTOR, width / AUTO_SCALE_TARGET_WIDTH));
}

export function toBrowserPlacements(
  placed: readonly Placed[],
  { autoScale }: { autoScale: boolean }
): BrowserPlacement[] {
  return placed.map((item) => {
    const frame = {
      x: item.rect.x,
      y: item.rect.y,
      width: item.rect.width * item.scale,
      height: item.rect.height * item.scale
    };
    const fit =
      item.surface === VIEWPORT_SURFACE.pane && autoScale ? autoScaleFactor(frame.width) : 1;
    return {
      surface: item.surface,
      tab_ref: item.tabRef,
      rect: frame,
      radius: item.radius,
      scale: item.scale * fit,
      visible: true
    };
  });
}

export function hideSurface(
  placements: readonly BrowserPlacement[],
  surface: BrowserPlacement["surface"]
): BrowserPlacement[] {
  return placements.map((item) => (item.surface === surface ? { ...item, visible: false } : item));
}

export function chordEvent(chord: BrowserChord): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: chord.shift ? chord.key.toUpperCase() : chord.key,
    metaKey: true,
    shiftKey: chord.shift,
    bubbles: true,
    cancelable: true
  });
}
