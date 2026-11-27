export interface DictationClip {
  readonly blob: Blob;
  readonly durationMs: number;
}

type DictationBlock = "denied" | "unavailable" | "speechDenied" | "noSpeechModel";

export type DictationState =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | { readonly kind: "recording"; readonly startedAt: number }
  | { readonly kind: "transcribing"; readonly clip: DictationClip }
  | { readonly kind: "failed"; readonly clip: DictationClip; readonly told: boolean }
  | { readonly kind: "blocked"; readonly reason: DictationBlock; readonly told: boolean };

export type DictationEvent =
  | { readonly type: "start" }
  | { readonly type: "opened"; readonly at: number }
  | { readonly type: "refused"; readonly reason: DictationBlock }
  | { readonly type: "stopped"; readonly clip: DictationClip }
  | { readonly type: "transcribed" }
  | {
      readonly type: "unusable";
      readonly reason: "speechDenied" | "noSpeechModel";
    }
  | { readonly type: "failed" }
  | { readonly type: "retry" }
  | { readonly type: "quiet" }
  | { readonly type: "cancel" };

export const DICTATION_IDLE: DictationState = { kind: "idle" };

export function reduceDictation(state: DictationState, event: DictationEvent): DictationState {
  switch (event.type) {
    case "start":
      return state.kind === "idle" || state.kind === "blocked" ? { kind: "starting" } : state;
    case "opened":
      return state.kind === "starting" ? { kind: "recording", startedAt: event.at } : state;
    case "refused":
      return state.kind === "starting"
        ? { kind: "blocked", reason: event.reason, told: true }
        : state;
    case "stopped":
      return state.kind === "recording" ? { kind: "transcribing", clip: event.clip } : state;
    case "transcribed":
      return state.kind === "transcribing" ? DICTATION_IDLE : state;
    case "unusable":
      return state.kind === "transcribing"
        ? { kind: "blocked", reason: event.reason, told: true }
        : state;
    case "failed":
      return state.kind === "transcribing"
        ? { kind: "failed", clip: state.clip, told: true }
        : state;
    case "retry":
      return state.kind === "failed" ? { kind: "transcribing", clip: state.clip } : state;
    case "quiet":
      return dictationTold(state) ? { ...state, told: false } : state;
    case "cancel":
      return state.kind === "idle" || state.kind === "blocked" ? state : DICTATION_IDLE;
  }
}

export function dictationTold(
  state: DictationState
): state is Extract<DictationState, { readonly told: boolean }> {
  return "told" in state && state.told;
}

export function dictationTakesEscape(state: DictationState): boolean {
  return state.kind !== "idle" && state.kind !== "blocked";
}
