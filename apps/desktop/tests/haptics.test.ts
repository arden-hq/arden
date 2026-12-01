import { describe, expect, it } from "bun:test";
import { createHaptics } from "@/lib/desktop/haptics";

describe("trackpad haptics", () => {
  it("forwards all three Apple haptic patterns and drops repeats within 40ms", () => {
    const calls: string[] = [];
    let now = 1_000;
    const haptics = createHaptics({
      send: (pattern) => calls.push(pattern),
      isReduced: () => false,
      now: () => now
    });

    haptics.trigger("alignment");
    now += 20;
    haptics.trigger("generic");
    now += 25;
    haptics.trigger("levelChange");
    now += 40;
    haptics.trigger("generic");

    expect(calls).toEqual(["alignment", "levelChange", "generic"]);
  });

  it("stays silent when disabled in settings or when reduce motion is on", () => {
    const calls: string[] = [];
    let reduced = false;
    let now = 1_000;
    const haptics = createHaptics({
      send: (pattern) => calls.push(pattern),
      isReduced: () => reduced,
      now: () => now
    });

    haptics.setEnabled(false);
    haptics.trigger("generic");
    expect(calls).toEqual([]);

    haptics.setEnabled(true);
    reduced = true;
    now += 100;
    haptics.trigger("alignment");
    expect(calls).toEqual([]);

    reduced = false;
    now += 100;
    haptics.trigger("alignment");
    expect(calls).toEqual(["alignment"]);
  });
});
