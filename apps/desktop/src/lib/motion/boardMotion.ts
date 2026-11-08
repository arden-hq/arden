import { MOTION_CSS_VARIABLES } from "@/lib/motion/tokens";
import { startReduceMotion, type ReduceMotionPref } from "@/lib/motion/reduceMotion";

let rootFontSize = 0;
function getRootFontSize(): number {
  rootFontSize ||= parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return rootFontSize;
}

const cssLengthProbeCache = new Map<string, number>();

export function measureCssLength(name: string, element: Element): number {
  const raw = getComputedStyle(element).getPropertyValue(name).trim();
  if (/^-?\d*\.?\d+px$/.test(raw)) return parseFloat(raw);
  const rem = /^(-?\d*\.?\d+)rem$/.exec(raw)?.[1];
  if (rem !== undefined) return parseFloat(rem) * getRootFontSize();
  const cached = cssLengthProbeCache.get(raw);
  if (cached !== undefined) return cached;
  const host =
    element === document.documentElement ? (document.body ?? document.documentElement) : element;
  const probe = document.createElement("i");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = `display:block;position:absolute;visibility:hidden;pointer-events:none;width:var(${name});height:0;padding:0;border:0;`;
  host.append(probe);
  const value = probe.getBoundingClientRect().width;
  probe.remove();
  const result = Number.isFinite(value) ? value : 0;
  cssLengthProbeCache.set(raw, result);
  return result;
}

export function readCssLength(name: string): number {
  return measureCssLength(name, document.documentElement);
}

export function installBoardMotion(reduceMotionPref: ReduceMotionPref): void {
  const root = document.documentElement.style;
  for (const [name, value] of Object.entries(MOTION_CSS_VARIABLES)) root.setProperty(name, value);
  startReduceMotion(reduceMotionPref);
}
