import { readStored, sessionArea, writeStored } from "@/lib/data/storage";
import { NAVIGATION_TIMING_TYPE } from "@/lib/desktop/bridgeValues";

const PLACE_KEY = "arden:reload-place";
const RESTORED_KEY = "arden:reload-place-restored-at";

const RESTORE_COOLDOWN_MS = 120_000;

export function rememberReloadPlace(sessionId: string | undefined): void {
  writeStored(PLACE_KEY, sessionId ?? null, sessionArea);
}

const placeAtLoad: string | undefined = isReload()
  ? readStored(
      PLACE_KEY,
      (value) => (typeof value === "string" && value.length > 0 ? value : undefined),
      sessionArea
    )
  : undefined;

let taken = false;

export function takeReloadPlace(now = Date.now()): string | undefined {
  if (placeAtLoad === undefined || taken) return undefined;
  taken = true;
  const restoredAt = readStored(
    RESTORED_KEY,
    (value) => (typeof value === "number" ? value : undefined),
    sessionArea
  );
  if (restoredAt !== undefined && now - restoredAt < RESTORE_COOLDOWN_MS) return undefined;
  writeStored(RESTORED_KEY, now, sessionArea);
  return placeAtLoad;
}

function isReload(): boolean {
  try {
    const [entry] = performance.getEntriesByType("navigation");
    return (
      entry instanceof PerformanceNavigationTiming && entry.type === NAVIGATION_TIMING_TYPE.reload
    );
  } catch {
    return false;
  }
}
