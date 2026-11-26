import type { FocusDecision } from "@/stores/focusChoices";

export const FOCUS_DECISION = {
  continueHere: "continue_here",
  openTarget: "open_target"
} as const satisfies Record<string, FocusDecision>;
