import { setRootSwitch } from "@/lib/dom/rootRules";

export const REDUCE_MOTION_PREF = { system: "system", reduce: "reduce" } as const;
export type ReduceMotionPref = (typeof REDUCE_MOTION_PREF)[keyof typeof REDUCE_MOTION_PREF];

const OS_QUERY = "(prefers-reduced-motion: reduce)";

function isMotionReduced(pref: ReduceMotionPref, systemReduces: boolean): boolean {
  return pref === REDUCE_MOTION_PREF.reduce || systemReduces;
}

let pref: ReduceMotionPref = REDUCE_MOTION_PREF.system;
const listeners = new Set<() => void>();

const systemReduces = (): boolean =>
  typeof matchMedia === "function" && matchMedia(OS_QUERY).matches;

export const reduceMotion = (): boolean => isMotionReduced(pref, systemReduces());

function publish(): void {
  setRootSwitch("reduceMotion", String(reduceMotion()));
  for (const listener of listeners) listener();
}

export function setReduceMotionPref(next: ReduceMotionPref): void {
  if (next === pref) return;
  pref = next;
  publish();
}

export function subscribeReduceMotion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function startReduceMotion(stored: ReduceMotionPref): void {
  pref = stored;
  publish();
  if (typeof matchMedia === "function") matchMedia(OS_QUERY).addEventListener("change", publish);
}
