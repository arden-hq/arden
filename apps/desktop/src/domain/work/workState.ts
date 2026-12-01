import { TASK_BLOCK, TASK_CHANGE, type TaskChange } from "@arden-hq/protocol/spaces/work";
import type { SpaceTask, SpaceTaskStatus, SpaceTaskWaitingOn } from "@/api/spaces";

export type WorkState =
  | "needs_you"
  | "on_hold"
  | "waiting"
  | "working"
  | "stopped"
  | "open"
  | "deferred"
  | "done"
  | "cancelled";

const STATE_ORDER: WorkState[] = [
  "needs_you",
  "stopped",
  "working",
  "waiting",
  "on_hold",
  "open",
  "deferred",
  "done",
  "cancelled"
];
export type TaskListGroup = "active" | "waiting" | "finished";

export const STATE_LABEL: Record<WorkState, string> = {
  on_hold: "On hold",
  needs_you: "Asking",
  waiting: "Waiting",
  working: "Working",
  stopped: "Stopped",
  open: "Open",
  deferred: "Deferred",
  done: "Done",
  cancelled: "Cancelled"
};

const unblocked: TaskChange = {
  kind: TASK_CHANGE.block,
  block: { kind: TASK_BLOCK.unblocked }
};

export const STATE_PATCH: Record<SpaceTaskStatus, ReadonlyArray<TaskChange>> = {
  open: [{ kind: TASK_CHANGE.status, status: "open" }],
  deferred: [{ kind: TASK_CHANGE.status, status: "deferred" }],
  done: [{ kind: TASK_CHANGE.status, status: "done" }, unblocked],
  cancelled: [{ kind: TASK_CHANGE.status, status: "cancelled" }, unblocked]
};

export function stateOf(item: SpaceTask): WorkState {
  if (item.status !== "open") return item.status;
  return item.activity.kind === "idle" ? "open" : item.activity.kind;
}

export function byState(a: SpaceTask, b: SpaceTask): number {
  return (
    STATE_ORDER.indexOf(stateOf(a)) - STATE_ORDER.indexOf(stateOf(b)) ||
    b.updated_at.localeCompare(a.updated_at)
  );
}

export function waitOf(item: SpaceTask): SpaceTaskWaitingOn | null {
  return item.block.kind === TASK_BLOCK.blocked && stateOf(item) !== "on_hold"
    ? item.block.waiting_on
    : null;
}

export function taskListGroup(state: WorkState): TaskListGroup {
  switch (state) {
    case "needs_you":
    case "working":
    case "stopped":
    case "open":
      return "active";
    case "waiting":
    case "on_hold":
    case "deferred":
      return "waiting";
    case "done":
    case "cancelled":
      return "finished";
  }
}

export function isHeaderActiveTaskState(state: WorkState): boolean {
  return state === "needs_you" || state === "working" || state === "stopped";
}

export const WAIT_TITLE: Record<SpaceTaskWaitingOn, string> = {
  you: "Blocked on you",
  external: "Waiting on someone else"
};
