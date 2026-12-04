import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  withExtras
} from "@arden-hq/protocol/effect/common"
import { ChatActionRetirementSourceSchema } from "@arden-hq/protocol/effect/proposals"
import {
  DueAtSchema,
  EvidenceSourceRefSchema,
  SpaceTaskActivitySchema,
  SpaceTaskCaptureSchema,
  SpaceTaskCreatedBySchema,
  SpaceTaskEventContentKindSchema,
  SpaceTaskEventTypeSchema,
  SpaceTaskStatusSchema,
  TaskApprovalSchema,
  TaskCommentKindSchema,
  TaskOwnerSchema,
  TaskRunsInSchema,
  TaskWaitingOnSchema
} from "@arden-hq/protocol/effect/spaces/work"
import { WikiPageIdSchema } from "@arden-hq/protocol/effect/wiki"
import {
  EVENT_CONTENT,
  TASK_STATUS,
  WORK_ATTACHMENT_MAX_BYTES
} from "@arden-hq/protocol/spaces/work"
import { Schema } from "effect"

const S = Schema
const Null = S.NullOr
const Opt = S.optionalKey
const Arr = S.Array
const Lit = S.Literal
const NE = S.String.check(S.isMinLength(1))
const NullNE = Null(NE)
const Ts = IsoDateTimeStringSchema
const NullTs = Null(Ts)
const Pos = PositiveIntSchema
const NonNeg = NonNegativeIntSchema
const SrcId = S.Trim.check(S.isMinLength(1), S.isMaxLength(4096))
const SrcRev = Null(SrcId)

const ConnectionItemDetailSchema = S.Struct({
  source: S.String,
  title: S.String,
  sender: Null(S.String),
  url: Null(S.String)
})

export const TaskSourceRecordSchema = S.Union([
  S.Struct({ kind: Lit("chat"), session_id: SrcId, turn_id: Null(SrcId), revision: SrcRev }),
  S.Struct({ kind: Lit("memory"), page_ref: WikiPageIdSchema, revision: SrcId }),
  S.Struct({ kind: Lit("task"), item_id: SrcId, revision: SrcRev }),
  S.Struct({ kind: Lit("space"), space_id: SrcId, revision: SrcRev }),
  S.Struct({
    kind: Lit("connection_item"),
    item_id: SrcId,
    revision: SrcId,
    item: Opt(ConnectionItemDetailSchema)
  })
])

const TaskEvidenceRecordSchema = S.Union([
  S.Struct({ kind: Lit("tool_call"), tool_call_id: NE, tool_name: NE, exit_code: Opt(S.Int) }),
  S.Struct({ kind: Lit("file"), path: NE, size: NonNeg, modified_at: S.String }),
  S.Struct({ kind: Lit("attachment"), attachment_id: Pos, name: NE }),
  S.Struct({ kind: Lit("url"), url: NE, tool_call_id: NE })
])

const TaskContractLineRecordSchema = S.Union([
  S.Struct({ line_id: Pos, kind: Lit("rule"), text: NE }),
  S.Struct({
    line_id: Pos,
    kind: Lit("criterion"),
    text: NE,
    met: Null(S.Struct({ evidence: TaskEvidenceRecordSchema, recorded_at: S.String }))
  }),
  S.Struct({ line_id: Pos, kind: Lit("decision"), text: NE, rejected: NullNE })
])

const TaskStateRecordSchema = S.Struct({
  done: Arr(S.String),
  in_progress: Arr(S.Struct({ what: S.String, handle: Opt(S.String) })),
  decided: Arr(S.String),
  rejected: Arr(S.Struct({ option: S.String, why: S.String })),
  next: Arr(S.String),
  written_at: S.String
})

export const TaskRecordSchema = withExtras({
  history_revision: NullNE,
  item_id: NE,
  task_ref: NE,
  space_id: NullNE,
  home_session_id: NullNE,
  stable_key: NE,
  text: NE,
  body: Null(S.String),
  status: SpaceTaskStatusSchema,
  activity: SpaceTaskActivitySchema,
  hold: Null(S.Struct({ question_id: NE, acknowledged_at: Ts })),
  stop_reason: Null(S.String),
  stop_kind: Null(S.Literals(["restart", "cancelled", "stalled", "failed"])),
  owner: TaskOwnerSchema,
  runs_in: TaskRunsInSchema,
  token_budget: Null(Pos),
  blocked: S.Boolean,
  waiting_on: Null(TaskWaitingOnSchema),
  due_at: Null(DueAtSchema),
  next_attempt_at: NullTs,
  created_at: Ts,
  updated_at: Ts,
  completed_at: NullTs,
  created_by: Null(SpaceTaskCreatedBySchema),
  seq: Null(NonNeg),
  block_count: NonNeg,
  sources: Arr(TaskSourceRecordSchema),
  capture: SpaceTaskCaptureSchema,
  contract: Arr(TaskContractLineRecordSchema),
  state: Null(TaskStateRecordSchema)
}).check(
  S.makeFilter((t) =>
    t.blocked === (t.waiting_on !== null)
      ? undefined
      : {
          path: ["waiting_on"],
          issue: t.blocked ? "is required for a blocked task" : "must be null for an unblocked task"
        }
  ),
  S.makeFilter((t) => {
    const done = t.status === TASK_STATUS.done || t.status === TASK_STATUS.cancelled
    return done === (t.completed_at !== null)
      ? undefined
      : {
          path: ["completed_at"],
          issue: done
            ? "is required for a completed or cancelled task"
            : "must be null for an active task"
        }
  })
)

export const TaskAttachmentRecordSchema = withExtras({
  attachment_id: Pos,
  space_id: NullNE,
  item_id: NE,
  name: NE,
  media_type: NE,
  size: Pos.check(S.isLessThanOrEqualTo(WORK_ATTACHMENT_MAX_BYTES)),
  created_by: NE,
  created_at: Ts
}).check(
  S.makeFilter((a) =>
    Object.hasOwn(a, "path")
      ? { path: ["path"], issue: "is not part of the Work attachment API" }
      : undefined
  )
)

export const TaskCommentRecordSchema = withExtras({
  comment_id: Pos,
  space_id: NullNE,
  item_id: NE,
  author: NE,
  body: NE,
  created_at: Ts,
  kind: TaskCommentKindSchema
})

export const TaskEventRecordSchema = withExtras({
  event_id: Pos,
  space_id: NullNE,
  item_id: Null(S.String),
  run_ref: Null(S.String),
  event_type: SpaceTaskEventTypeSchema,
  content: S.Struct({ kind: SpaceTaskEventContentKindSchema, text: NE }),
  source_refs: Arr(EvidenceSourceRefSchema),
  created_at: Ts
}).check(
  S.makeFilter((e) =>
    e.content.kind === EVENT_CONTENT.result && e.event_type !== TASK_STATUS.done
      ? { path: ["content"], issue: "a completion result requires a Done event" }
      : undefined
  )
)

export const TaskResultRecordSchema = withExtras({
  result_key: NE,
  summary: Null(S.Trim.check(S.isMinLength(1), S.isMaxLength(500))),
  unseen: S.Boolean,
  item_id: NE,
  text: NE,
  created_at: Ts,
  source: S.Union([
    S.Struct({ kind: Lit("event"), event_id: Pos }),
    S.Struct({ kind: Lit("attempt"), attempt_id: Pos, run_id: NullNE })
  ])
})

export const SnapshotRecordSchema = withExtras({
  results: Arr(TaskResultRecordSchema),
  work_items: Arr(TaskRecordSchema),
  events: Arr(TaskEventRecordSchema),
  comments: Arr(TaskCommentRecordSchema),
  attachments: Arr(TaskAttachmentRecordSchema)
})

const TaskRunRecordSchema = withExtras({
  attempt_count: NonNeg,
  item_id: NE,
  session_id: NE,
  running: S.Boolean,
  run_id: Null(Pos),
  chat_run_id: NullNE,
  started_at: NullTs,
  ended_at: NullTs,
  result: Null(S.String)
}).check(
  S.makeFilter((r) => {
    if (r.run_id === null) {
      return r.started_at === null && r.ended_at === null && r.result === null && !r.running
        ? undefined
        : { path: ["run_id"], issue: "must identify a run when run data is present" }
    }
    if (r.started_at === null)
      return { path: ["started_at"], issue: "is required for an identified run" }
    if (r.running && r.ended_at !== null)
      return { path: ["ended_at"], issue: "must be null while the run is active" }
    if (!r.running && r.ended_at === null)
      return { path: ["ended_at"], issue: "is required after the run settles" }
    return undefined
  })
)

export const StopTaskRecordSchema = withExtras({
  task: TaskRecordSchema,
  authority: Lit("revoked"),
  state: S.Literals(["acknowledged", "finished", "partial"] as const),
  runs: Arr(
    S.Struct({ run_id: NE, outcome: S.Literals(["acknowledged", "finished", "failed"] as const) })
  )
})

export const WorkPageRecordSchema = withExtras({
  items: Arr(TaskRecordSchema),
  events: Arr(TaskEventRecordSchema),
  comments: Arr(TaskCommentRecordSchema),
  attachments: Arr(TaskAttachmentRecordSchema),
  runs: Arr(TaskRunRecordSchema),
  results: Arr(TaskResultRecordSchema),
  approvals: Arr(TaskApprovalSchema),
  next_cursor: Null(S.String.check(S.isMinLength(1), S.isMaxLength(1_024)))
})

export const RetirementSourceRecordSchema = S.Union([
  TaskSourceRecordSchema,
  ChatActionRetirementSourceSchema
])

export type TaskSourceRecord = typeof TaskSourceRecordSchema.Type
export type TaskRecord = typeof TaskRecordSchema.Type
export type TaskAttachmentRecord = typeof TaskAttachmentRecordSchema.Type
export type TaskCommentRecord = typeof TaskCommentRecordSchema.Type
export type TaskEventRecord = typeof TaskEventRecordSchema.Type
export type TaskResultRecord = typeof TaskResultRecordSchema.Type
export type SnapshotRecord = typeof SnapshotRecordSchema.Type
export type TaskRunRecord = typeof TaskRunRecordSchema.Type
export type WorkPageRecord = typeof WorkPageRecordSchema.Type
export type StopTaskRecord = typeof StopTaskRecordSchema.Type
export type TaskContractLineRecord = typeof TaskContractLineRecordSchema.Type
export type TaskJobRecord = (typeof TaskStateRecordSchema.Type)["in_progress"][number]
export type RetirementSourceRecord = typeof RetirementSourceRecordSchema.Type
