import type { SpaceTask } from "@arden-hq/protocol/spaces/work";
import { stateOf, waitOf, type WorkState, WORK_STATE } from "@/domain/work/workState";
import {
  SPACE_TASK_OWNER,
  SPACE_TASK_STATUS,
  SPACE_TASK_WAITING_ON
} from "@/lib/protocolValues/spaces";
import { type RemotePhase } from "@/lib/data/remoteCollection";
import { LOAD_PHASE } from "@/lib/data/loadView";

type TaskActor = "Arden" | "You" | "Someone else" | "No one";

export const TASK_MEANING_KIND = {
  actionable: "actionable",
  informational: "informational"
} as const;

export type TaskMeaning =
  | {
      readonly kind: typeof TASK_MEANING_KIND.actionable;
      readonly state: typeof WORK_STATE.needsYou;
      readonly actor: "You";
      readonly action: string;
    }
  | {
      readonly kind: typeof TASK_MEANING_KIND.informational;
      readonly state: WorkState;
      readonly actor: TaskActor;
      readonly action: string;
    };

export interface TaskMeaningInput {
  readonly item: SpaceTask;
  readonly openQuestions: number;
  readonly pendingApprovals: number;
  readonly attempts: number;
  readonly activeRun: boolean;
}

export function taskMeaning(input: TaskMeaningInput): TaskMeaning {
  const state = stateOf(input.item);
  if (input.item.status !== SPACE_TASK_STATUS.open) {
    return input.activeRun
      ? lifecycleWithActiveRun(input.item.status)
      : lifecycleMeaning(input.item.status);
  }

  const requestCount = input.openQuestions + input.pendingApprovals;
  if (requestCount > 0) {
    if (input.openQuestions === 1 && input.pendingApprovals === 0) {
      return actionable("Answer it in the Space chat.");
    }
    if (input.openQuestions === 0 && input.pendingApprovals === 1) {
      return actionable("Review the approval below.");
    }
    return actionable(
      requestCount > 1 ? "Review the requests below." : "Review the pending request below."
    );
  }

  switch (state) {
    case WORK_STATE.working:
      return informational(state, "Arden", "Working now.");
    case WORK_STATE.waiting: {
      const wait = waitOf(input.item);
      if (wait === SPACE_TASK_WAITING_ON.external) {
        return informational(state, "Someone else", "Waiting on a response.");
      }
      if (wait === SPACE_TASK_WAITING_ON.you) {
        return informational(state, "No one", "Waiting; no question is available.");
      }
      return informational(state, "No one", "Waiting.");
    }
    case WORK_STATE.onHold:
      return informational(state, "You", "On hold; resume when ready.");
    case WORK_STATE.stopped:
      return informational(state, "No one", "Work stopped.");
    case WORK_STATE.open:
      if (input.item.owner === SPACE_TASK_OWNER.worker) {
        const action = input.attempts > 0 ? "Not working now." : "Saved; not started.";
        return informational(state, "Arden", action);
      }
      if (input.item.owner === SPACE_TASK_OWNER.user) {
        return informational(state, "You", "Saved; not started.");
      }
      return informational(state, "Someone else", "Owns this Task.");
    case WORK_STATE.needsYou:
      return informational("waiting", "No one", "Request details are unavailable.");
    case WORK_STATE.deferred:
    case WORK_STATE.done:
    case WORK_STATE.cancelled:
      return lifecycleMeaning(state);
  }
}

export const TASK_VIEW_TRUTH_KIND = {
  failed: "failed",
  unavailable: "unavailable",
  stale: "stale",
  loading: "loading",
  current: "current",
  refreshing: "refreshing"
} as const;

type TaskViewTruth =
  | {
      readonly kind: typeof TASK_VIEW_TRUTH_KIND.current;
      readonly mutable: true;
      readonly message: undefined;
    }
  | {
      readonly kind: typeof TASK_VIEW_TRUTH_KIND.refreshing | typeof TASK_VIEW_TRUTH_KIND.loading;
      readonly mutable: false;
      readonly message: undefined;
    }
  | {
      readonly kind:
        | typeof TASK_VIEW_TRUTH_KIND.stale
        | typeof TASK_VIEW_TRUTH_KIND.unavailable
        | typeof TASK_VIEW_TRUTH_KIND.failed;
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

function actionable(action: string): TaskMeaning {
  return { kind: "actionable", state: "needs_you", actor: "You", action };
}

function informational(state: WorkState, actor: TaskActor, action: string): TaskMeaning {
  return { kind: "informational", state, actor, action };
}

function lifecycleMeaning(
  state: Exclude<SpaceTask["status"], typeof SPACE_TASK_STATUS.open>
): TaskMeaning {
  switch (state) {
    case SPACE_TASK_STATUS.deferred:
      return informational(state, "You", "Deferred; reopen when ready.");
    case SPACE_TASK_STATUS.done:
      return informational(state, "No one", "Task done.");
    case SPACE_TASK_STATUS.cancelled:
      return informational(state, "No one", "Cancelled.");
  }
}

function lifecycleWithActiveRun(
  state: Exclude<SpaceTask["status"], typeof SPACE_TASK_STATUS.open>
): TaskMeaning {
  switch (state) {
    case SPACE_TASK_STATUS.deferred:
      return informational(state, "Arden", "Task deferred; waiting for the active run to stop.");
    case SPACE_TASK_STATUS.done:
      return informational(state, "Arden", "Task marked done; waiting for the active run to stop.");
    case SPACE_TASK_STATUS.cancelled:
      return informational(state, "Arden", "Task cancelled; waiting for the active run to stop.");
  }
}
