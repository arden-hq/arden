import type {
  SpaceTaskContractLine,
  SpaceTaskOwner,
  SpaceTaskStatus,
  SpaceTaskWaitingOn
} from "@arden-hq/protocol/spaces/work";
import type { RenderedContinuityRecord } from "@arden-hq/protocol/spaces/continuity";
import type { SpaceKind } from "@arden-hq/protocol/spaces";
import type { SpaceTaskSource, StopSpaceTaskResponse } from "@arden-hq/protocol/spaces/work";
import type { SpaceMarkColour, SpaceMarkMedium } from "@arden-hq/protocol/spaces";
import type { SpaceTaskEvidence, SpaceWorkPage } from "@arden-hq/protocol/spaces/work";
import type { SpaceTaskEvent } from "@arden-hq/protocol/spaces/work";

export const SPACE_TASK_STATUS = {
  cancelled: "cancelled",
  open: "open",
  deferred: "deferred",
  done: "done"
} as const satisfies Record<string, SpaceTaskStatus>;

export const SPACE_TASK_ACTIVITY = {
  idle: "idle",
  needsYou: "needs_you",
  waiting: "waiting",
  working: "working",
  onHold: "on_hold",
  stopped: "stopped"
} as const;

export const SPACE_TASK_STOP_KIND = {
  failed: "failed",
  cancelled: "cancelled",
  restart: "restart",
  stalled: "stalled"
} as const;

export const RENDERED_CONTINUITY_RECORD_KIND = {
  question: "question",
  arrival: "arrival"
} as const satisfies Record<string, RenderedContinuityRecord["kind"]>;

export const SPACE_KIND = { ordinary: "ordinary", main: "main" } as const satisfies Record<
  string,
  SpaceKind
>;

export const SPACE_TASK_WAITING_ON = { you: "you", external: "external" } as const satisfies Record<
  string,
  SpaceTaskWaitingOn
>;

export const SPACE_TASK_OWNER = {
  user: "user",
  external: "external",
  worker: "worker"
} as const satisfies Record<string, SpaceTaskOwner>;

export const SPACE_TASK_CONTRACT_LINE_KIND = {
  decision: "decision",
  criterion: "criterion",
  rule: "rule"
} as const satisfies Record<string, SpaceTaskContractLine["kind"]>;

export const SPACE_TASK_SOURCE_KIND = {
  task: "task",
  space: "space",
  memory: "memory",
  chat: "chat",
  connectionItem: "connection_item"
} as const satisfies Record<string, SpaceTaskSource["kind"]>;

export const STOP_SPACE_TASK_RUN_RESULT_OUTCOME = {
  failed: "failed",
  finished: "finished",
  acknowledged: "acknowledged"
} as const;

export const STOP_SPACE_TASK_RESPONSE_STATE = {
  finished: "finished",
  acknowledged: "acknowledged",
  partial: "partial"
} as const satisfies Record<string, StopSpaceTaskResponse["state"]>;

export const SPACE_TASK_RUNS_IN = { chat: "chat", background: "background" } as const;

export const SPACE_MARK_MEDIUM = { pool: "pool", swell: "swell" } as const satisfies Record<
  string,
  SpaceMarkMedium
>;

export const SPACE_MARK_COLOUR = {
  peach: "peach",
  butter: "butter",
  mint: "mint",
  aqua: "aqua",
  sky: "sky",
  lavender: "lavender",
  orchid: "orchid",
  mono: "mono"
} as const satisfies Record<string, SpaceMarkColour>;

export const SPACE_TASK_RESULT_KIND = { event: "event", attempt: "attempt" } as const;

export const SPACE_TASK_CAPTURE_BASIS = {
  unrecorded: "unrecorded",
  explicit: "explicit",
  longHorizon: "long_horizon",
  inferred: "inferred"
} as const;

export const SPACE_TASK_EVIDENCE_KIND = {
  file: "file",
  url: "url",
  attachment: "attachment",
  toolCall: "tool_call"
} as const satisfies Record<string, SpaceTaskEvidence["kind"]>;

export const SPACE_TASK_COMMENT_KIND = { note: "note", ask: "ask" } as const satisfies Record<
  string,
  SpaceWorkPage["comments"][number]["kind"]
>;

export const SPACE_TASK_EVENT_TYPE = {
  created: "created",
  scheduled: "scheduled",
  updated: "updated"
} as const;

export const SPACE_TASK_EVENT_CONTENT_KIND = {
  summary: "summary",
  result: "result"
} as const satisfies Record<string, SpaceTaskEvent["content"]["kind"]>;

export const SPACE_TASK_CREATED_BY = { user: "user" } as const;

export const SPACE_INSTRUCTIONS_SOURCE = { manual: "manual", generated: "generated" } as const;
