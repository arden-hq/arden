import type { ValueTable } from "@/lib/valueTable";
export interface DictationClip {
  readonly blob: Blob;
  readonly durationMs: number;
}

export const DICTATION_BLOCK = {
  denied: "denied",
  unavailable: "unavailable",
  speechDenied: "speechDenied",
  noSpeechModel: "noSpeechModel"
} as const;
type DictationBlock = (typeof DICTATION_BLOCK)[keyof typeof DICTATION_BLOCK];

export type DictationState =
  | { readonly kind: "idle" }
  | { readonly kind: "starting" }
  | { readonly kind: "recording"; readonly startedAt: number }
  | { readonly kind: "transcribing"; readonly clip: DictationClip }
  | { readonly kind: "failed"; readonly clip: DictationClip; readonly told: boolean }
  | { readonly kind: "blocked"; readonly reason: DictationBlock; readonly told: boolean };

export const DICTATION_STATE_KIND: ValueTable<DictationState["kind"]> = {
  failed: "failed",
  blocked: "blocked",
  idle: "idle",
  starting: "starting",
  recording: "recording",
  transcribing: "transcribing"
};

export type DictationEvent =
  | { readonly type: "start" }
  | { readonly type: "opened"; readonly at: number }
  | { readonly type: "refused"; readonly reason: DictationBlock }
  | { readonly type: "stopped"; readonly clip: DictationClip }
  | { readonly type: "transcribed" }
  | {
      readonly type: "unusable";
      readonly reason: typeof DICTATION_BLOCK.speechDenied | typeof DICTATION_BLOCK.noSpeechModel;
    }
  | { readonly type: "failed" }
  | { readonly type: "retry" }
  | { readonly type: "quiet" }
  | { readonly type: "cancel" };

const DICTATION_EVENT_TYPE: ValueTable<DictationEvent["type"]> = {
  failed: "failed",
  stopped: "stopped",
  start: "start",
  quiet: "quiet",
  opened: "opened",
  retry: "retry",
  cancel: "cancel",
  refused: "refused",
  transcribed: "transcribed",
  unusable: "unusable"
};

export const DICTATION_IDLE: DictationState = { kind: "idle" };

export function reduceDictation(state: DictationState, event: DictationEvent): DictationState {
  switch (event.type) {
    case DICTATION_EVENT_TYPE.start:
      return state.kind === DICTATION_STATE_KIND.idle || state.kind === DICTATION_STATE_KIND.blocked
        ? { kind: "starting" }
        : state;
    case DICTATION_EVENT_TYPE.opened:
      return state.kind === DICTATION_STATE_KIND.starting
        ? { kind: "recording", startedAt: event.at }
        : state;
    case DICTATION_EVENT_TYPE.refused:
      return state.kind === DICTATION_STATE_KIND.starting
        ? { kind: "blocked", reason: event.reason, told: true }
        : state;
    case DICTATION_EVENT_TYPE.stopped:
      return state.kind === DICTATION_STATE_KIND.recording
        ? { kind: "transcribing", clip: event.clip }
        : state;
    case DICTATION_EVENT_TYPE.transcribed:
      return state.kind === DICTATION_STATE_KIND.transcribing ? DICTATION_IDLE : state;
    case DICTATION_EVENT_TYPE.unusable:
      return state.kind === DICTATION_STATE_KIND.transcribing
        ? { kind: "blocked", reason: event.reason, told: true }
        : state;
    case DICTATION_EVENT_TYPE.failed:
      return state.kind === DICTATION_STATE_KIND.transcribing
        ? { kind: "failed", clip: state.clip, told: true }
        : state;
    case DICTATION_EVENT_TYPE.retry:
      return state.kind === DICTATION_STATE_KIND.failed
        ? { kind: "transcribing", clip: state.clip }
        : state;
    case DICTATION_EVENT_TYPE.quiet:
      return dictationTold(state) ? { ...state, told: false } : state;
    case DICTATION_EVENT_TYPE.cancel:
      return state.kind === DICTATION_STATE_KIND.idle || state.kind === DICTATION_STATE_KIND.blocked
        ? state
        : DICTATION_IDLE;
  }
}

export function dictationTold(
  state: DictationState
): state is Extract<DictationState, { readonly told: boolean }> {
  return "told" in state && state.told;
}

export function dictationTakesEscape(state: DictationState): boolean {
  return state.kind !== DICTATION_STATE_KIND.idle && state.kind !== DICTATION_STATE_KIND.blocked;
}
