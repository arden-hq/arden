import { KEY } from "@/lib/dom/keys";
export const COMMAND_HOLD = {
  idle: "idle",
  arming: "arming",
  held: "held",
  blocked: "blocked"
} as const;
export type CommandHold = (typeof COMMAND_HOLD)[keyof typeof COMMAND_HOLD];

const COMMAND_HOLD_EVENT_KIND = {
  blur: "blur",
  pointer: "pointer",
  keyDown: "key-down",
  keyUp: "key-up",
  beat: "beat"
} as const;

export type CommandHoldEvent =
  | {
      readonly kind: typeof COMMAND_HOLD_EVENT_KIND.keyDown;
      readonly key: string;
      readonly passes: boolean;
    }
  | { readonly kind: typeof COMMAND_HOLD_EVENT_KIND.keyUp; readonly key: string }
  | { readonly kind: typeof COMMAND_HOLD_EVENT_KIND.pointer; readonly passes: boolean }
  | { readonly kind: typeof COMMAND_HOLD_EVENT_KIND.beat }
  | { readonly kind: typeof COMMAND_HOLD_EVENT_KIND.blur };

export function reduceCommandHold(state: CommandHold, event: CommandHoldEvent): CommandHold {
  switch (event.kind) {
    case COMMAND_HOLD_EVENT_KIND.keyDown:
      if (event.key === KEY.meta) return state === COMMAND_HOLD.idle ? "arming" : state;
      if (event.passes) return state;
      return state === COMMAND_HOLD.arming || state === COMMAND_HOLD.held ? "blocked" : state;
    case COMMAND_HOLD_EVENT_KIND.pointer:
      if (event.passes) return state;
      return state === COMMAND_HOLD.arming || state === COMMAND_HOLD.held ? "blocked" : state;
    case COMMAND_HOLD_EVENT_KIND.keyUp:
      return event.key === KEY.meta ? "idle" : state;
    case COMMAND_HOLD_EVENT_KIND.beat:
      return state === COMMAND_HOLD.arming ? "held" : state;
    case COMMAND_HOLD_EVENT_KIND.blur:
      return "idle";
  }
}
