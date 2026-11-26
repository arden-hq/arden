import type {
  SpaceTask,
  SpaceTaskStatus,
  SpaceTaskWaitingOn,
  UpdateSpaceTaskPatch
} from "@/api/spaces";
import type { SpaceTaskOwner } from "@arden-hq/protocol/spaces/work";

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
export const TASK_OWNER = {
  worker: "worker",
  user: "user",
  external: "external"
} as const satisfies Record<SpaceTaskOwner, SpaceTaskOwner>;
export const TASK_STATUS = {
  open: "open",
  deferred: "deferred",
  done: "done",
  cancelled: "cancelled"
} as const satisfies Record<SpaceTaskStatus, SpaceTaskStatus>;

export type WorkState = (typeof WORK_STATE)[keyof typeof WORK_STATE];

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

export const STATE_PATCH: Record<SpaceTaskStatus, UpdateSpaceTaskPatch> = {
  open: { status: "open" },
  deferred: { status: "deferred" },
  done: { status: "done", blocked: false },
  cancelled: { status: "cancelled", blocked: false }
};

export function stateOf(item: SpaceTask): WorkState {
  if (item.status !== "open") return item.status;
  return item.activity === "idle" ? "open" : item.activity;
}

export function byState(a: SpaceTask, b: SpaceTask): number {
  return (
    STATE_ORDER.indexOf(stateOf(a)) - STATE_ORDER.indexOf(stateOf(b)) ||
    b.updated_at.localeCompare(a.updated_at)
  );
}

export function waitOf(item: SpaceTask): SpaceTaskWaitingOn | null {
  return item.blocked && stateOf(item) !== "on_hold" ? item.waiting_on : null;
}

export function stateTone(
  state: WorkState,
  stopKind: SpaceTask["stop_kind"]
): "neutral" | "accent" | "ok" | "bad" {
  if (state === "working") return "accent";
  if (state === "done") return "ok";
  if (state === "stopped" && stopKind !== "restart" && stopKind !== "cancelled") return "bad";
  return "neutral";
}

export const WAIT_TITLE: Record<SpaceTaskWaitingOn, string> = {
  you: "Blocked on you",
  external: "Waiting on someone else"
};
