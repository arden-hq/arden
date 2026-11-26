import { countOf } from "@arden-hq/std/count";

export const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export function snapSliderInput(raw: number, min: number, max: number, step: number): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const decimals = Math.max(
    (String(min).split(".")[1] ?? "").length,
    (String(safeStep).split(".")[1] ?? "").length
  );
  const snapped = Math.round((clamp(raw, min, max) - min) / safeStep) * safeStep + min;
  return clamp(Number(snapped.toFixed(decimals)), min, max);
}

export interface SliderMetrics {
  readonly width: number;
  readonly travelInset: number;
  readonly textInset: number;
  readonly textWidth: number;
  readonly clearance: number;
}

export function sliderMarkerCovered(ratio: number, metrics: SliderMetrics): boolean {
  if (metrics.width <= 0 || metrics.textWidth <= 0) return false;
  const textStart = metrics.width - metrics.textInset - metrics.textWidth - metrics.clearance;
  return sliderMarkerCenter(ratio, metrics.width, metrics.travelInset) > textStart;
}

function sliderMarkerCenter(ratio: number, width: number, travelInset: number): number {
  return travelInset + clamp(ratio, 0, 1) * Math.max(0, width - travelInset * 2);
}

export const SLIDER_UNIT = { count: "count", percent: "percent" } as const;

export type SliderUnit =
  | (typeof SLIDER_UNIT)[keyof typeof SLIDER_UNIT]
  | { readonly spelled: string; readonly one?: string };

export function formatSliderValue(value: number, unit: SliderUnit): string {
  if (unit === SLIDER_UNIT.count) return `${value}`;
  if (unit === SLIDER_UNIT.percent) return `${value}%`;
  return countOf(value, unit.one ?? unit.spelled, unit.spelled);
}

export function measureSlider(root: HTMLElement, readout: HTMLElement | null): SliderMetrics {
  const style = getComputedStyle(root);
  const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return {
    width: root.clientWidth,
    travelInset: readLength(style, "--slider-travel-inset", rootSize),
    textInset: readLength(style, "--slider-text-inset", rootSize),
    textWidth: readout?.offsetWidth ?? 0,
    clearance: readLength(style, "--slider-text-clearance", rootSize)
  };
}

function readLength(style: CSSStyleDeclaration, property: string, rootSize: number): number {
  const raw = style.getPropertyValue(property).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return 0;
  return raw.endsWith("rem") ? value * rootSize : value;
}
