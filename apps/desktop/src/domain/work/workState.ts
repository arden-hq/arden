import {
  TASK_BLOCK,
  TASK_CHANGE,
  type SpaceTaskStopKind,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import type { SpaceTask, SpaceTaskStatus, SpaceTaskWaitingOn } from "@/api/spaces";
import {
  SPACE_TASK_ACTIVITY,
  SPACE_TASK_STATUS,
  SPACE_TASK_STOP_KIND
} from "@/lib/protocolValues/spaces";

export const WORK_STATE = {
  needsYou: "needs_you",
  onHold: "on_hold",
  waiting: "waiting",
  working: "working",
  stopped: "stopped",
  open: "open",
  deferred: "deferred",
  done: "done",
  cancelled: "cancelled"
} as const;

export type WorkState = (typeof WORK_STATE)[keyof typeof WORK_STATE];

const STATE_ORDER: WorkState[] = [
  WORK_STATE.needsYou,
  WORK_STATE.stopped,
  WORK_STATE.working,
  WORK_STATE.waiting,
  WORK_STATE.onHold,
  WORK_STATE.open,
  WORK_STATE.deferred,
  WORK_STATE.done,
  WORK_STATE.cancelled
];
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
  open: [{ kind: TASK_CHANGE.status, status: SPACE_TASK_STATUS.open }],
  deferred: [{ kind: TASK_CHANGE.status, status: SPACE_TASK_STATUS.deferred }],
  done: [{ kind: TASK_CHANGE.status, status: SPACE_TASK_STATUS.done }, unblocked],
  cancelled: [{ kind: TASK_CHANGE.status, status: SPACE_TASK_STATUS.cancelled }, unblocked]
};

export function stateOf(item: SpaceTask): WorkState {
  if (item.status !== SPACE_TASK_STATUS.open) return item.status;
  return item.activity.kind === SPACE_TASK_ACTIVITY.idle ? WORK_STATE.open : item.activity.kind;
}

export function byState(a: SpaceTask, b: SpaceTask): number {
  return (
    STATE_ORDER.indexOf(stateOf(a)) - STATE_ORDER.indexOf(stateOf(b)) ||
    b.updated_at.localeCompare(a.updated_at)
  );
}

export function waitOf(item: SpaceTask): SpaceTaskWaitingOn | null {
  return item.block.kind === TASK_BLOCK.blocked && stateOf(item) !== WORK_STATE.onHold
    ? item.block.waiting_on
    : null;
}

export function stateTone(
  state: WorkState,
  stopKind: SpaceTaskStopKind | null
): "neutral" | "accent" | "ok" | "bad" {
  if (state === WORK_STATE.working) return "accent";
  if (state === WORK_STATE.done) return "ok";
  if (
    state === WORK_STATE.stopped &&
    stopKind !== SPACE_TASK_STOP_KIND.restart &&
    stopKind !== SPACE_TASK_STOP_KIND.cancelled
  )
    return "bad";
  return "neutral";
}

export const WAIT_TITLE: Record<SpaceTaskWaitingOn, string> = {
  you: "Blocked on you",
  external: "Waiting on someone else"
};
