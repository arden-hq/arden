import { hapticTickBridge } from "@/lib/desktop/bridge";
import { reduceMotion } from "@/lib/motion/reduceMotion";

type HapticPattern = "alignment" | "levelChange" | "generic";

const MIN_INTERVAL_MS = 40;

export function createHaptics(deps: {
  readonly send: (pattern: HapticPattern) => void;
  readonly isReduced: () => boolean;
  readonly now: () => number;
}): {
  readonly setEnabled: (next: boolean) => void;
  readonly trigger: (pattern?: HapticPattern) => void;
} {
  let enabled = true;
  let lastAt = -MIN_INTERVAL_MS;

  return {
    setEnabled(next: boolean): void {
      enabled = next;
    },
    trigger(pattern: HapticPattern = "alignment"): void {
      if (!enabled || deps.isReduced()) return;
      const at = deps.now();
      if (at - lastAt < MIN_INTERVAL_MS) return;
      lastAt = at;
      deps.send(pattern);
    }
  };
}

const appHaptics = createHaptics({
  send: (pattern) => hapticTickBridge()?.(pattern),
  isReduced: reduceMotion,
  now: () => performance.now()
});

export function setHapticsPref(enabled: boolean): void {
  appHaptics.setEnabled(enabled);
}

export function haptic(pattern: HapticPattern = "alignment"): void {
  appHaptics.trigger(pattern);
}
