import { useEffect, useReducer } from "react";
import { reduceCommandHold } from "@/lib/dom/commandHold";
import { HOLD } from "@/lib/motion/tokens";

interface CommandHoldOptions {
  readonly starts?: (event: KeyboardEvent) => boolean;
  readonly wait: number;
  readonly passes: (event: KeyboardEvent | PointerEvent | WheelEvent) => boolean;
}

export const COMPOSER_HOLD: CommandHoldOptions = {
  wait: HOLD.beat,
  passes: (event) => event.type !== "keydown" || ("key" in event && event.key === "Enter")
};

export function useCommandHold({ starts, wait, passes }: CommandHoldOptions): boolean {
  const [state, dispatch] = useReducer(reduceCommandHold, "idle");
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key === "Meta" && starts !== undefined && !starts(event)) return;
      dispatch({ kind: "key-down", key: event.key, passes: passes(event) });
    };
    const up = (event: KeyboardEvent) => dispatch({ kind: "key-up", key: event.key });
    const pointer = (event: PointerEvent | WheelEvent) => {
      if (event.metaKey) dispatch({ kind: "pointer", passes: passes(event) });
    };
    const blur = () => dispatch({ kind: "blur" });
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("wheel", pointer, { capture: true, passive: true });
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("wheel", pointer, { capture: true });
      window.removeEventListener("blur", blur);
    };
  }, [starts, passes]);
  useEffect(() => {
    if (state !== "arming") return;
    const timer = window.setTimeout(() => dispatch({ kind: "beat" }), Math.round(wait * 1000));
    return () => window.clearTimeout(timer);
  }, [state, wait]);
  return state === "held";
}
