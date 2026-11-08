import { bootBridge } from "@/lib/desktop/bridge";

type BootPhase = "first_paint" | "app_mounted";

const reported = new Set<BootPhase>();

export function markBoot(
  phase: BootPhase,
  at: number = performance.timeOrigin + performance.now()
): void {
  if (reported.has(phase)) return;
  reported.add(phase);
  bootBridge()?.mark({ phase, at });
}

export function reportFirstPaint(): void {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes.includes("paint")
  )
    return;
  const observer = new PerformanceObserver((list) => {
    const entry = list.getEntriesByName("first-contentful-paint")[0];
    if (entry === undefined) return;
    observer.disconnect();
    markBoot("first_paint", performance.timeOrigin + entry.startTime);
  });
  observer.observe({ type: "paint", buffered: true });
}
