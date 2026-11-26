import { useReducer } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { reduceCommandHold, COMMAND_HOLD } from "@/lib/dom/commandHold";
import { HOLD } from "@/lib/motion/tokens";
import { useEventListener } from "@/lib/react/useEventListener";
import { KEY } from "@/lib/dom/keys";
import { DOM_EVENT_TYPE } from "@/lib/dom/eventTypes";

interface CommandHoldOptions {
  readonly starts?: (event: KeyboardEvent) => boolean;
  readonly wait: number;
  readonly passes: (event: KeyboardEvent | PointerEvent | WheelEvent) => boolean;
}

export const COMPOSER_HOLD: CommandHoldOptions = {
  wait: HOLD.beat,
  passes: (event) =>
    event.type !== DOM_EVENT_TYPE.keydown || ("key" in event && event.key === KEY.enter)
};

export function useCommandHold({ starts, wait, passes }: CommandHoldOptions): boolean {
  const [state, dispatch] = useReducer(reduceCommandHold, "idle");
  const pointer = (event: PointerEvent | WheelEvent) => {
    if (event.metaKey) dispatch({ kind: "pointer", passes: passes(event) });
  };
  useEventListener(
    window,
    "keydown",
    (event) => {
      if (event.key === KEY.meta && starts !== undefined && !starts(event)) return;
      dispatch({ kind: "key-down", key: event.key, passes: passes(event) });
    },
    { capture: true }
  );
  useEventListener(window, "keyup", (event) => dispatch({ kind: "key-up", key: event.key }), {
    capture: true
  });
  useEventListener(window, "pointerdown", pointer, { capture: true });
  useEventListener(window, "wheel", pointer, { capture: true, passive: true });
  useEventListener(window, "blur", () => dispatch({ kind: "blur" }));
  useTimeout(
    () => dispatch({ kind: "beat" }),
    state === COMMAND_HOLD.arming ? Math.round(wait * 1000) : null
  );
  return state === COMMAND_HOLD.held;
}
