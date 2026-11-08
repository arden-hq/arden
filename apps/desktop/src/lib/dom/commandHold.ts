/** Blur resets: macOS drops the keyup when ⌘Tab leaves the app. */
export type CommandHold = "idle" | "arming" | "held" | "blocked";

export type CommandHoldEvent =
  | { readonly kind: "key-down"; readonly key: string; readonly passes: boolean }
  | { readonly kind: "key-up"; readonly key: string }
  | { readonly kind: "pointer"; readonly passes: boolean }
  | { readonly kind: "beat" }
  | { readonly kind: "blur" };

export function reduceCommandHold(state: CommandHold, event: CommandHoldEvent): CommandHold {
  switch (event.kind) {
    case "key-down":
      if (event.key === "Meta") return state === "idle" ? "arming" : state;
      if (event.passes) return state;
      return state === "arming" || state === "held" ? "blocked" : state;
    case "pointer":
      if (event.passes) return state;
      return state === "arming" || state === "held" ? "blocked" : state;
    case "key-up":
      return event.key === "Meta" ? "idle" : state;
    case "beat":
      return state === "arming" ? "held" : state;
    case "blur":
      return "idle";
  }
}
