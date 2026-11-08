import type { SpaceTask } from "@arden-hq/protocol/spaces/work";
import { stateOf, waitOf, type WorkState } from "@/domain/work/workState";

type TaskActor = "Arden" | "You" | "Someone else" | "No one";

export type TaskMeaning =
  | {
      readonly kind: "actionable";
      readonly state: "needs_you";
      readonly actor: "You";
      readonly action: string;
    }
  | {
      readonly kind: "informational";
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
  if (input.item.status !== "open") {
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
    case "working":
      return informational(state, "Arden", "Working now.");
    case "waiting": {
      const wait = waitOf(input.item);
      if (wait === "external") {
        return informational(state, "Someone else", "Waiting on a response.");
      }
      if (wait === "you") {
        return informational(state, "No one", "Waiting; no question is available.");
      }
      return informational(state, "No one", "Waiting.");
    }
    case "on_hold":
      return informational(state, "You", "On hold; resume when ready.");
    case "stopped":
      return informational(state, "No one", "Work stopped.");
    case "open":
      if (input.item.owner === "worker") {
        const action = input.attempts > 0 ? "Not working now." : "Saved; not started.";
        return informational(state, "Arden", action);
      }
      if (input.item.owner === "user") {
        return informational(state, "You", "Saved; not started.");
      }
      return informational(state, "Someone else", "Owns this Task.");
    case "needs_you":
      return informational("waiting", "No one", "Request details are unavailable.");
    case "deferred":
    case "done":
    case "cancelled":
      return lifecycleMeaning(state);
  }
}

export type TaskViewTruth =
  | { readonly kind: "current"; readonly mutable: true; readonly message: undefined }
  | { readonly kind: "refreshing"; readonly mutable: false; readonly message: undefined }
  | { readonly kind: "stale"; readonly mutable: false; readonly message: string }
  | { readonly kind: "unavailable"; readonly mutable: false; readonly message: string }
  | { readonly kind: "loading"; readonly mutable: false; readonly message: undefined }
  | { readonly kind: "failed"; readonly mutable: false; readonly message: string };

export function taskViewTruth(input: {
  readonly phase: "loading" | "ready" | "error";
  readonly hasItem: boolean;
}): TaskViewTruth {
  if (input.hasItem && input.phase === "ready") {
    return { kind: "current", mutable: true, message: undefined };
  }
  if (input.hasItem && input.phase === "loading") {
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
  if (input.phase === "ready") {
    return {
      kind: "unavailable",
      mutable: false,
      message: "This Task is no longer available."
    };
  }
  if (input.phase === "loading") {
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

function lifecycleMeaning(state: Exclude<SpaceTask["status"], "open">): TaskMeaning {
  switch (state) {
    case "deferred":
      return informational(state, "You", "Deferred; reopen when ready.");
    case "done":
      return informational(state, "No one", "Task done.");
    case "cancelled":
      return informational(state, "No one", "Cancelled.");
  }
}

function lifecycleWithActiveRun(state: Exclude<SpaceTask["status"], "open">): TaskMeaning {
  switch (state) {
    case "deferred":
      return informational(state, "Arden", "Task deferred; waiting for the active run to stop.");
    case "done":
      return informational(state, "Arden", "Task marked done; waiting for the active run to stop.");
    case "cancelled":
      return informational(state, "Arden", "Task cancelled; waiting for the active run to stop.");
  }
}
