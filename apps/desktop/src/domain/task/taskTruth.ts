import type { SpaceTask } from "@arden-hq/protocol/spaces/work";
import { stateOf, type WorkState } from "@/domain/work/workState";
import { LOAD_PHASE, type RemotePhase } from "@/lib/data/loadView";

export interface TaskEffectiveStateInput {
  readonly item: SpaceTask;
  readonly openQuestions: number;
  readonly pendingApprovals: number;
}

export function taskEffectiveState(input: TaskEffectiveStateInput): {
  readonly state: WorkState;
  readonly asking: boolean;
} {
  const base = stateOf(input.item);
  if (
    input.item.status === "open" &&
    base !== "stopped" &&
    input.openQuestions + input.pendingApprovals > 0
  ) {
    return { state: "needs_you", asking: true };
  }
  return { state: base, asking: false };
}

type TaskViewTruth =
  | {
      readonly kind: "current";
      readonly mutable: true;
      readonly message: undefined;
    }
  | {
      readonly kind: "refreshing" | "loading";
      readonly mutable: false;
      readonly message: undefined;
    }
  | {
      readonly kind: "stale" | "unavailable" | "failed";
      readonly mutable: false;
      readonly message: string;
    };

export function taskViewTruth(input: {
  readonly phase: RemotePhase;
  readonly hasItem: boolean;
}): TaskViewTruth {
  if (input.hasItem && input.phase === LOAD_PHASE.ready) {
    return { kind: "current", mutable: true, message: undefined };
  }
  if (input.hasItem && input.phase === LOAD_PHASE.loading) {
    return {
      kind: "refreshing",
      mutable: false,
      message: undefined
    };
  }
  if (input.hasItem) {
    return {
      kind: "stale",
      mutable: false,
      message: "Couldn’t refresh this Task. Showing saved details."
    };
  }
  if (input.phase === LOAD_PHASE.ready) {
    return {
      kind: "unavailable",
      mutable: false,
      message: "This Task is no longer available."
    };
  }
  if (input.phase === LOAD_PHASE.loading) {
    return { kind: "loading", mutable: false, message: undefined };
  }
  return { kind: "failed", mutable: false, message: "Couldn’t load this Task." };
}
