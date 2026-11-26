import { framesPassed } from "@/lib/dom/schedule";
import { sleep } from "@arden-hq/std/sleep";
import { REGION_KIND, type Region } from "./model";
import type { AnnotationSide } from "@/components/layout/annotationPlacement";
import { ANIMATION_PLAY_STATE } from "@/lib/desktop/bridgeValues";

const SETTLE_LIMIT_MS = 600;

export async function settledScreen(): Promise<void> {
  await framesPassed(2);
  const running = document
    .getAnimations()
    .filter(
      (animation) =>
        animation.playState === ANIMATION_PLAY_STATE.running &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity)
    )
    .map((animation) =>
      animation.finished.then(
        () => {},
        () => {}
      )
    );
  if (running.length === 0) return;
  await Promise.race([Promise.all(running), sleep(SETTLE_LIMIT_MS)]);
  await framesPassed(2);
}

export async function prepareCapture(image: string): Promise<string> {
  if (image.startsWith("data:image/jpeg;base64,") && image.length <= 1_330_000) return image;
  const source = new window.Image();
  source.src = image;
  await source.decode();
  const canvas = document.createElement("canvas");
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare capture");
  context.drawImage(source, 0, 0);
  return encodeAttachment(canvas);
}

function encodeAttachment(canvas: HTMLCanvasElement): string {
  for (;;) {
    const image = canvas.toDataURL("image/jpeg", 0.9);
    if (image.length <= 1_330_000) return image;
    const smaller = document.createElement("canvas");
    smaller.width = Math.max(1, Math.floor(canvas.width * 0.8));
    smaller.height = Math.max(1, Math.floor(canvas.height * 0.8));
    const context = smaller.getContext("2d");
    if (!context) throw new Error("Could not prepare screenshot");
    context.drawImage(canvas, 0, 0, smaller.width, smaller.height);
    canvas = smaller;
  }
}

export interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp = (value: number, low = 0, high = 1): number => Math.max(low, Math.min(high, value));

export function fractionOf(
  frame: Frame,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  return {
    x: clamp((clientX - frame.left) / frame.width),
    y: clamp((clientY - frame.top) / frame.height)
  };
}

export function regionBetween(
  origin: { x: number; y: number },
  end: { x: number; y: number }
): Region {
  return {
    kind: "area",
    x: Math.min(origin.x, end.x),
    y: Math.min(origin.y, end.y),
    width: Math.abs(end.x - origin.x),
    height: Math.abs(end.y - origin.y)
  };
}

function pointSide(region: Extract<Region, { kind: typeof REGION_KIND.point }>): AnnotationSide {
  const left = region.x > 0.62;
  const up = region.y > 0.6;
  if (left) return up ? "left-up" : "left";
  return up ? "right-up" : "right";
}

function areaSide(region: Region, above: boolean): AnnotationSide {
  const end = region.x > 0.72;
  if (above) return end ? "above-end" : "above";
  return end ? "below-end" : "below";
}

export function placementOf(region: Region): { x: number; y: number; where: AnnotationSide } {
  if (region.kind === REGION_KIND.point)
    return { x: region.x, y: region.y, where: pointSide(region) };
  const above = region.y > 0.3;
  return {
    x: region.x,
    y: above ? region.y : region.y + region.height,
    where: areaSide(region, above)
  };
}

export function moveRegion(region: Region, dx: number, dy: number): Region {
  if (region.kind === REGION_KIND.point)
    return { ...region, x: clamp(region.x + dx), y: clamp(region.y + dy) };
  return {
    ...region,
    x: clamp(region.x + dx, 0, 1 - region.width),
    y: clamp(region.y + dy, 0, 1 - region.height)
  };
}

export type Handle = "nw" | "ne" | "sw" | "se";

export function resizeRegion(
  region: Region,
  handle: Handle,
  dx: number,
  dy: number,
  minimum: number
): Region {
  if (region.kind === REGION_KIND.point) return region;
  const west = handle.endsWith("w");
  const north = handle.startsWith("n");
  const left = west ? clamp(region.x + dx, 0, region.x + region.width - minimum) : region.x;
  const top = north ? clamp(region.y + dy, 0, region.y + region.height - minimum) : region.y;
  const right = west
    ? region.x + region.width
    : clamp(region.x + region.width + dx, left + minimum, 1);
  const bottom = north
    ? region.y + region.height
    : clamp(region.y + region.height + dy, top + minimum, 1);
  return { kind: "area", x: left, y: top, width: right - left, height: bottom - top };
}
