const HOLD_THRESHOLD_MS = 260;

/**
 * @param {{
 *   onTap: () => void,
 *   onHoldStart: () => void,
 *   onHoldEnd: () => void,
 *   setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (handle: unknown) => void,
 *   holdMs?: number,
 * }} options
 */
function createAsideGestureEngine(options) {
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)));
  const holdMs = options.holdMs ?? HOLD_THRESHOLD_MS;

  /** @type {"idle" | "down" | "holding" | "tainted"} */
  let phase = "idle";
  /** @type {unknown} */
  let holdTimer = undefined;

  const stopHoldTimer = () => {
    if (holdTimer !== undefined) {
      clearTimer(holdTimer);
      holdTimer = undefined;
    }
  };

  /** @param {"down" | "up" | "cancel"} signal */
  const handle = (signal) => {
    if (signal === "down") {
      if (phase !== "idle") return;
      phase = "down";
      stopHoldTimer();
      holdTimer = setTimer(() => {
        holdTimer = undefined;
        if (phase !== "down") return;
        phase = "holding";
        options.onHoldStart();
      }, holdMs);
      return;
    }

    if (signal === "cancel") {
      stopHoldTimer();
      if (phase === "holding") {
        phase = "tainted";
        options.onHoldEnd();
      } else if (phase === "down") {
        phase = "tainted";
      }
      return;
    }

    if (signal === "up") {
      stopHoldTimer();
      if (phase === "holding") {
        phase = "idle";
        options.onHoldEnd();
        return;
      }
      if (phase === "tainted") {
        phase = "idle";
        return;
      }
      if (phase === "down") {
        phase = "idle";
        options.onTap();
      }
    }
  };

  return {
    handle,
    dispose() {
      stopHoldTimer();
      phase = "idle";
    }
  };
}

module.exports = {
  createAsideGestureEngine
};
