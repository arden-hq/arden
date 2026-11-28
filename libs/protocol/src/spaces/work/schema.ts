import { Effect, Schema, SchemaTransformation } from "effect"
import { strict } from "../../common/boundary.js"
import { IsoDateTimeStringSchema, withExtras } from "../../common/schema.js"
import { checkRunApprovalConnection, runApprovalFields } from "../../runs/approval-schema.js"
import { WikiPageIdSchema } from "../../wiki/schema/shared.js"

export const WORK_TASK_KEY_MAX_CHARS = 80
export const WORK_TASK_TEXT_MAX_CHARS = 280
export const WORK_TASK_BODY_MAX_CHARS = 8_000
export const WORK_COMMENT_BODY_MAX_CHARS = 2_000
export const WORK_ATTACHMENT_NAME_MAX_CHARS = 200
export const WORK_ATTACHMENT_MEDIA_TYPE_MAX_CHARS = 100
export const WORK_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
export const WORK_PAGE_DEFAULT_LIMIT = 50
export const WORK_PAGE_MAX_LIMIT = 100
export const TASK_STATE_SECTION_MAX_LINES = 8
export const TASK_STATE_LINE_MAX_CHARS = 240

export const TASK_STATUS = {
  open: "open",
  deferred: "deferred",
  done: "done",
  cancelled: "cancelled"
} as const
export const SPACE_TASK_EVENT_TYPE = {
  created: "created",
  updated: "updated",
  scheduled: "scheduled",
  blocked: "blocked",
  unblocked: "unblocked",
  done: "done",
  cancelled: "cancelled",
  reopened: "reopened",
  on_hold: "on_hold",
  block_loop: "block_loop",
  reported: "reported",
  failed: "failed",
  retry_scheduled: "retry_scheduled",
  stalled: "stalled",
  progress: "progress",
  completed: "completed",
  inference_undone: "inference_undone",
  owner_changed: "owner_changed"
} as const
export const SPACE_TASK_CREATED_BY = { user: "user", worker: "worker" } as const
export const TASK_ACTIVITY = {
  idle: "idle",
  working: "working",
  needs_you: "needs_you",
  waiting: "waiting",
  on_hold: "on_hold",
  stopped: "stopped"
} as const
export const EVIDENCE_KIND = {
  tool_call: "tool_call",
  file: "file",
  attachment: "attachment",
  url: "url"
} as const
export const CONTRACT_LINE = { rule: "rule", criterion: "criterion", decision: "decision" } as const
export const RESULT_SOURCE = { event: "event", attempt: "attempt" } as const
export const EVENT_CONTENT = { summary: "summary", result: "result" } as const
export const SPACE_TASK_WAITING_ON = { you: "you", external: "external" } as const
export const SPACE_TASK_OWNER = { worker: "worker", user: "user", external: "external" } as const
export const SPACE_TASK_RUNS_IN = { chat: "chat", background: "background" } as const
export const SPACE_TASK_CAPTURE_BASIS = {
  explicit: "explicit",
  long_horizon: "long_horizon",
  inferred: "inferred",
  unrecorded: "unrecorded"
} as const
export const SOURCE_KIND = {
  chat: "chat",
  memory: "memory",
  task: "task",
  space: "space",
  connection_item: "connection_item"
} as const
export const SOURCE_REVISION = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const SOURCE_TURN = { whole_chat: "whole_chat", turn: "turn" } as const
export const TASK_HISTORY = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const TASK_SPACE = { loose: "loose", space: "space" } as const
export const HOME_CHAT = { none: "none", chat: "chat" } as const
export const TASK_HOLD = { none: "none", held: "held" } as const
export const TASK_STOP = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const TASK_STATE = { unwritten: "unwritten", written: "written" } as const
export const TASK_CREATOR = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const TASK_SEQ = { unnumbered: "unnumbered", numbered: "numbered" } as const
export const TOOL_EXIT = { unknown: "unknown", exited: "exited" } as const
export const CRITERION_MET = { unmet: "unmet", met: "met" } as const
export const DECISION_REJECTED = { none: "none", rejected: "rejected" } as const
export const EVENT_ITEM = { space_wide: "space_wide", item: "item" } as const
export const EVENT_RUN = { none: "none", run: "run" } as const
export const RUN_REF = { none: "none", run: "run" } as const
export const RESULT_SUMMARY = { none: "none", summary: "summary" } as const
export const TASK_RUN = { none: "none", running: "running", ended: "ended" } as const
export const RUN_RESULT = { none: "none", result: "result" } as const
export const PAGE_NEXT = { end: "end", more: "more" } as const
export const TASK_BODY = { plain: "plain", detailed: "detailed" } as const
export const JOB_HANDLE = { untracked: "untracked", tracked: "tracked" } as const
export const TASK_BLOCK = { unblocked: "unblocked", blocked: "blocked" } as const
export const TASK_DUE = { none: "none", due: "due" } as const
export const TASK_NEXT_ATTEMPT = { none: "none", at: "at" } as const

const NonEmptyStringSchema = Schema.String.check(Schema.isMinLength(1))
const TrimmedTextSchema = Schema.Trim.check(Schema.isMinLength(1))
const WorkTimestampSchema = IsoDateTimeStringSchema
export const DueAtSchema = Schema.String.check(Schema.isMaxLength(512))

const boundedTrimmed = (maximum: number) => TrimmedTextSchema.check(Schema.isMaxLength(maximum))
const noLineBreaks = Schema.makeFilter((value: string) =>
  value.includes("\r") || value.includes("\n") ? "must be a single line" : undefined
)

export const WorkTaskKeySchema = boundedTrimmed(WORK_TASK_KEY_MAX_CHARS).check(
  Schema.makeFilter((value) =>
    /^[a-z0-9][a-z0-9_-]*$/.test(value)
      ? undefined
      : "must start with a lowercase letter or number and contain only lowercase letters, numbers, '-' or '_'"
  )
)

export const TaskTextInputSchema = boundedTrimmed(WORK_TASK_TEXT_MAX_CHARS).check(noLineBreaks)
export const TaskBodyInputSchema = Schema.String.check(Schema.isMaxLength(WORK_TASK_BODY_MAX_CHARS))
const commentBodyInputSchema = boundedTrimmed(WORK_COMMENT_BODY_MAX_CHARS)
export const SpaceTaskStatusSchema = Schema.Literals(Object.values(TASK_STATUS))
export const SpaceTaskActivitySchema = Schema.Literals(Object.values(TASK_ACTIVITY))
export const TaskWaitingOnSchema = Schema.Literals(Object.values(SPACE_TASK_WAITING_ON))
export const TaskOwnerSchema = Schema.Literals(Object.values(SPACE_TASK_OWNER))
export const TaskRunsInSchema = Schema.Literals(Object.values(SPACE_TASK_RUNS_IN))
export const SpaceTaskEventTypeSchema = Schema.Literals(Object.values(SPACE_TASK_EVENT_TYPE))
export const isSpaceTaskEventType = Schema.is(SpaceTaskEventTypeSchema)
export const SpaceTaskEventContentKindSchema = Schema.Literals(Object.values(EVENT_CONTENT))
export const SpaceTaskCreatedBySchema = Schema.Union([
  Schema.Literals(Object.values(SPACE_TASK_CREATED_BY)),
  Schema.TemplateLiteral(["automation:", Schema.String])
])
export const TaskCommentKindSchema = Schema.Literals(["note", "ask"] as const)
const SpaceTaskStopKindSchema = Schema.Literals([
  "restart",
  "cancelled",
  "stalled",
  "failed"
] as const)

const mediaTypeInputSchema = boundedTrimmed(WORK_ATTACHMENT_MEDIA_TYPE_MAX_CHARS).check(
  Schema.makeFilter((value) =>
    /^[a-z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(value)
      ? undefined
      : "must be a valid media type"
  )
)

const attachmentBytesSchema = Schema.Uint8Array.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(WORK_ATTACHMENT_MAX_BYTES)
)

const attachmentBase64Schema = Schema.toEncoded(Schema.Uint8ArrayFromBase64).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(Math.ceil(WORK_ATTACHMENT_MAX_BYTES / 3) * 4)
)

const attachmentBytesFromBase64Schema = attachmentBase64Schema.pipe(
  Schema.decodeTo(attachmentBytesSchema, SchemaTransformation.uint8ArrayFromBase64String)
)

const evidenceKindSchema = boundedTrimmed(64).check(
  Schema.makeFilter((value) =>
    /^[a-z0-9][a-z0-9_-]*$/.test(value) ? undefined : "must be a lowercase provider kind"
  )
)
const evidenceRefSchema = boundedTrimmed(4096).check(noLineBreaks)
const evidenceTitleSchema = boundedTrimmed(256).check(noLineBreaks)
const ardenPublicRefSchema = evidenceRefSchema.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*~[a-z0-9]{6}$/)
)

const ardenEvidenceSourceRefSchema = withExtras({
  provider: Schema.Literal("arden"),
  kind: evidenceKindSchema,
  ref: ardenPublicRefSchema,
  title: evidenceTitleSchema
})

const providerEvidenceSourceRefSchema = withExtras({
  provider: boundedTrimmed(64).check(
    Schema.makeFilter((value) =>
      /^[a-z0-9][a-z0-9_-]*$/.test(value) && value !== "arden"
        ? undefined
        : "must be a lowercase non-Arden provider"
    )
  ),
  kind: evidenceKindSchema,
  ref: evidenceRefSchema,
  title: evidenceTitleSchema
})

export const EvidenceSourceRefSchema = Schema.Union([
  ardenEvidenceSourceRefSchema,
  providerEvidenceSourceRefSchema
])

const sourceIdentitySchema = boundedTrimmed(4096)
export const SpaceTaskCaptureInputSchema = Schema.Struct({
  basis: Schema.Literals([
    SPACE_TASK_CAPTURE_BASIS.explicit,
    SPACE_TASK_CAPTURE_BASIS.long_horizon,
    SPACE_TASK_CAPTURE_BASIS.inferred
  ]).annotate({
    description:
      "explicit: requested tracking; long_horizon: ongoing ownership or later follow-up; inferred: agent capture under the Space inference policy."
  }),
  reason: boundedTrimmed(2000).pipe(
    Schema.annotateEncoded({
      description:
        "One concrete evidence-based sentence explaining why this outcome needs tracking."
    })
  )
})

export const SpaceTaskCaptureSchema = Schema.Union([
  SpaceTaskCaptureInputSchema,
  Schema.Struct({ basis: Schema.Literal(SPACE_TASK_CAPTURE_BASIS.unrecorded), reason: Schema.Null })
])

const SourceRevisionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SOURCE_REVISION.unrecorded) }),
  Schema.Struct({ kind: Schema.Literal(SOURCE_REVISION.recorded), revision: sourceIdentitySchema })
]).pipe(Schema.toTaggedUnion("kind"))

const SourceTurnSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SOURCE_TURN.whole_chat) }),
  Schema.Struct({ kind: Schema.Literal(SOURCE_TURN.turn), turn_id: sourceIdentitySchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceTaskSourceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SOURCE_KIND.chat),
    session_id: sourceIdentitySchema,
    turn: SourceTurnSchema,
    revision: SourceRevisionSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SOURCE_KIND.memory),
    page_ref: WikiPageIdSchema,
    revision: sourceIdentitySchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SOURCE_KIND.task),
    item_id: sourceIdentitySchema,
    revision: SourceRevisionSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SOURCE_KIND.space),
    space_id: sourceIdentitySchema,
    revision: SourceRevisionSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SOURCE_KIND.connection_item),
    item_id: sourceIdentitySchema,
    revision: sourceIdentitySchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export type SpaceTaskEvidence =
  | {
      readonly kind: typeof EVIDENCE_KIND.tool_call
      readonly tool_call_id: string
      readonly tool_name: string
      readonly exit:
        | { readonly kind: typeof TOOL_EXIT.unknown }
        | { readonly kind: typeof TOOL_EXIT.exited; readonly code: number }
    }
  | {
      readonly kind: typeof EVIDENCE_KIND.file
      readonly path: string
      readonly size: number
      readonly modified_at: string
    }
  | {
      readonly kind: typeof EVIDENCE_KIND.attachment
      readonly attachment_id: number
      readonly name: string
    }
  | {
      readonly kind: typeof EVIDENCE_KIND.url
      readonly url: string
      readonly tool_call_id: string
    }

export type SpaceTaskContractLine =
  | { readonly line_id: number; readonly kind: typeof CONTRACT_LINE.rule; readonly text: string }
  | {
      readonly line_id: number
      readonly kind: typeof CONTRACT_LINE.criterion
      readonly text: string
      readonly met:
        | { readonly kind: typeof CRITERION_MET.unmet }
        | {
            readonly kind: typeof CRITERION_MET.met
            readonly evidence: SpaceTaskEvidence
            readonly recorded_at: string
          }
    }
  | {
      readonly line_id: number
      readonly kind: typeof CONTRACT_LINE.decision
      readonly text: string
      readonly rejected:
        | { readonly kind: typeof DECISION_REJECTED.none }
        | { readonly kind: typeof DECISION_REJECTED.rejected; readonly option: string }
    }

export type TaskBody =
  | { readonly kind: typeof TASK_BODY.plain }
  | { readonly kind: typeof TASK_BODY.detailed; readonly text: string }

interface TaskJob {
  readonly what: string
  readonly handle:
    | { readonly kind: typeof JOB_HANDLE.untracked }
    | { readonly kind: typeof JOB_HANDLE.tracked; readonly handle: string }
}

export interface TaskStateRejected {
  readonly option: string
  readonly why: string
}

export interface SpaceTaskState {
  readonly done: ReadonlyArray<string>
  readonly in_progress: ReadonlyArray<TaskJob>
  readonly decided: ReadonlyArray<string>
  readonly rejected: ReadonlyArray<TaskStateRejected>
  readonly next: ReadonlyArray<string>
  readonly written_at: string
}

export type TaskSpace =
  | { readonly kind: typeof TASK_SPACE.loose }
  | { readonly kind: typeof TASK_SPACE.space; readonly space_id: string }

type TaskStop =
  | { readonly kind: typeof TASK_STOP.unrecorded }
  | {
      readonly kind: typeof TASK_STOP.recorded
      readonly stop_kind: SpaceTaskStopKind
      readonly reason: string
    }

type TaskActivityState =
  | {
      readonly kind:
        | typeof TASK_ACTIVITY.idle
        | typeof TASK_ACTIVITY.working
        | typeof TASK_ACTIVITY.needs_you
        | typeof TASK_ACTIVITY.waiting
        | typeof TASK_ACTIVITY.on_hold
    }
  | { readonly kind: typeof TASK_ACTIVITY.stopped; readonly stop: TaskStop }

type TaskBlockState =
  | { readonly kind: typeof TASK_BLOCK.unblocked }
  | { readonly kind: typeof TASK_BLOCK.blocked; readonly waiting_on: SpaceTaskWaitingOn }

type TaskDue =
  | { readonly kind: typeof TASK_DUE.none }
  | { readonly kind: typeof TASK_DUE.due; readonly at: string }

export type TaskNextAttempt =
  | { readonly kind: typeof TASK_NEXT_ATTEMPT.none }
  | { readonly kind: typeof TASK_NEXT_ATTEMPT.at; readonly at: string }

interface SpaceTaskBase {
  readonly history:
    | { readonly kind: typeof TASK_HISTORY.unrecorded }
    | { readonly kind: typeof TASK_HISTORY.recorded; readonly revision: string }
  readonly item_id: string
  readonly task_ref: string
  readonly space: TaskSpace
  readonly home_chat:
    | { readonly kind: typeof HOME_CHAT.none }
    | { readonly kind: typeof HOME_CHAT.chat; readonly session_id: string }
  readonly stable_key: string
  readonly text: string
  readonly body: TaskBody
  readonly activity: TaskActivityState
  readonly hold:
    | { readonly kind: typeof TASK_HOLD.none }
    | {
        readonly kind: typeof TASK_HOLD.held
        readonly question_id: string
        readonly acknowledged_at: string
      }
  readonly owner: typeof TaskOwnerSchema.Type
  readonly runs_in: SpaceTaskRunsIn
  readonly token_budget:
    | { readonly kind: "uncapped" }
    | { readonly kind: "capped"; readonly tokens: number }
  readonly block: TaskBlockState
  readonly due: TaskDue
  readonly next_attempt: TaskNextAttempt
  readonly created_at: string
  readonly updated_at: string
  readonly created_by:
    | { readonly kind: typeof TASK_CREATOR.unrecorded }
    | { readonly kind: typeof TASK_CREATOR.recorded; readonly by: SpaceTaskActor }
  readonly seq:
    | { readonly kind: typeof TASK_SEQ.unnumbered }
    | { readonly kind: typeof TASK_SEQ.numbered; readonly seq: number }
  readonly block_count: number
  readonly sources: ReadonlyArray<SpaceTaskSource>
  readonly capture: typeof SpaceTaskCaptureSchema.Type
  readonly contract: ReadonlyArray<SpaceTaskContractLine>
  readonly state:
    | { readonly kind: typeof TASK_STATE.unwritten }
    | ({ readonly kind: typeof TASK_STATE.written } & SpaceTaskState)
}

export type SpaceTask =
  | (SpaceTaskBase & {
      readonly status: typeof TASK_STATUS.open | typeof TASK_STATUS.deferred
    })
  | (SpaceTaskBase & {
      readonly status: typeof TASK_STATUS.done | typeof TASK_STATUS.cancelled
      readonly completed_at: string
    })

export interface SpaceTaskAttachment {
  readonly attachment_id: number
  readonly space: TaskSpace
  readonly item_id: string
  readonly name: string
  readonly media_type: string
  readonly size: number
  readonly created_by: string
  readonly created_at: string
}

export interface SpaceTaskComment {
  readonly comment_id: number
  readonly space: TaskSpace
  readonly item_id: string
  readonly author: string
  readonly body: string
  readonly created_at: string
  readonly kind: typeof TaskCommentKindSchema.Type
}

export interface SpaceTaskEvent {
  readonly event_id: number
  readonly space: TaskSpace
  readonly item:
    | { readonly kind: typeof EVENT_ITEM.space_wide }
    | { readonly kind: typeof EVENT_ITEM.item; readonly item_id: string }
  readonly run:
    | { readonly kind: typeof EVENT_RUN.none }
    | { readonly kind: typeof EVENT_RUN.run; readonly run_ref: string }
  readonly event_type: SpaceTaskEventType
  readonly content: {
    readonly kind: typeof SpaceTaskEventContentKindSchema.Type
    readonly text: string
  }
  readonly source_refs: ReadonlyArray<typeof EvidenceSourceRefSchema.Type>
  readonly created_at: string
}

export type RunRef =
  | { readonly kind: typeof RUN_REF.none }
  | { readonly kind: typeof RUN_REF.run; readonly run_id: string }

export interface SpaceTaskResult {
  readonly result_key: string
  readonly summary:
    | { readonly kind: typeof RESULT_SUMMARY.none }
    | { readonly kind: typeof RESULT_SUMMARY.summary; readonly text: string }
  readonly unseen: boolean
  readonly item_id: string
  readonly text: string
  readonly created_at: string
  readonly source:
    | { readonly kind: typeof RESULT_SOURCE.event; readonly event_id: number }
    | {
        readonly kind: typeof RESULT_SOURCE.attempt
        readonly attempt_id: number
        readonly run: RunRef
      }
}

export interface SpaceSnapshot {
  readonly results: ReadonlyArray<SpaceTaskResult>
  readonly work_items: ReadonlyArray<SpaceTask>
  readonly events: ReadonlyArray<SpaceTaskEvent>
  readonly comments: ReadonlyArray<SpaceTaskComment>
  readonly attachments: ReadonlyArray<SpaceTaskAttachment>
}

type TaskRunState =
  | { readonly kind: typeof TASK_RUN.none }
  | {
      readonly kind: typeof TASK_RUN.running
      readonly run_id: number
      readonly chat_run: RunRef
      readonly started_at: string
    }
  | {
      readonly kind: typeof TASK_RUN.ended
      readonly run_id: number
      readonly chat_run: RunRef
      readonly started_at: string
      readonly ended_at: string
      readonly result:
        | { readonly kind: typeof RUN_RESULT.none }
        | { readonly kind: typeof RUN_RESULT.result; readonly text: string }
    }

export interface SpaceTaskRun {
  readonly attempt_count: number
  readonly item_id: string
  readonly session_id: string
  readonly run: TaskRunState
}

export const MoveTaskToChatInputSchema = Schema.Struct({ session_id: NonEmptyStringSchema })
export const AcknowledgeTaskResultInputSchema = Schema.Struct({ result_key: NonEmptyStringSchema })
export const StopSpaceTaskInputSchema = Schema.Struct({ expected_updated_at: WorkTimestampSchema })

export interface StopSpaceTaskResponse {
  readonly task: SpaceTask
  readonly authority: "revoked"
  readonly state: "acknowledged" | "finished" | "partial"
  readonly runs: ReadonlyArray<{
    readonly run_id: string
    readonly outcome: "acknowledged" | "finished" | "failed"
  }>
}

export const TaskApprovalSchema = withExtras({
  ...runApprovalFields,
  item_id: Schema.String
}).check(Schema.makeFilter(checkRunApprovalConnection))

export interface SpaceWorkPage {
  readonly items: ReadonlyArray<SpaceTask>
  readonly events: ReadonlyArray<SpaceTaskEvent>
  readonly comments: ReadonlyArray<SpaceTaskComment>
  readonly attachments: ReadonlyArray<SpaceTaskAttachment>
  readonly runs: ReadonlyArray<SpaceTaskRun>
  readonly results: ReadonlyArray<SpaceTaskResult>
  readonly approvals: ReadonlyArray<typeof TaskApprovalSchema.Type>
  readonly next:
    | { readonly kind: typeof PAGE_NEXT.end }
    | { readonly kind: typeof PAGE_NEXT.more; readonly cursor: string }
}

export const CreateSpaceTaskCommentInputSchema = Schema.Struct({
  body: commentBodyInputSchema
})

export const CreateSpaceTaskAttachmentInputSchema = Schema.Struct({
  name: boundedTrimmed(WORK_ATTACHMENT_NAME_MAX_CHARS),
  media_type: mediaTypeInputSchema,
  data: attachmentBytesFromBase64Schema
})

const CreateSpaceTaskAttachmentConsumerInputSchema = Schema.Struct({
  name: boundedTrimmed(WORK_ATTACHMENT_NAME_MAX_CHARS),
  mediaType: mediaTypeInputSchema,
  bytes: attachmentBytesSchema
})

export const decodeCreateSpaceTaskCommentInputEffect = (
  value: unknown
): Effect.Effect<typeof CreateSpaceTaskCommentInputSchema.Type, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(CreateSpaceTaskCommentInputSchema)(value, strict)

export const encodeCreateSpaceTaskAttachmentRequestEffect = (
  value: unknown
): Effect.Effect<string, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(CreateSpaceTaskAttachmentConsumerInputSchema)(value, strict).pipe(
    Effect.flatMap((input) =>
      Schema.encodeEffect(CreateSpaceTaskAttachmentInputSchema)({
        name: input.name,
        media_type: input.mediaType,
        data: input.bytes
      })
    ),
    Effect.map(JSON.stringify)
  )

export type SpaceTaskStatus = typeof SpaceTaskStatusSchema.Type
export type SpaceTaskActivity = typeof SpaceTaskActivitySchema.Type
export type UnfinishedTaskStatus = typeof TASK_STATUS.open | typeof TASK_STATUS.deferred
export type SpaceTaskEventType = typeof SpaceTaskEventTypeSchema.Type
export type SpaceTaskActor = typeof SpaceTaskCreatedBySchema.Type
export type SpaceTaskStopKind = typeof SpaceTaskStopKindSchema.Type
export type SpaceTaskWaitingOn = typeof TaskWaitingOnSchema.Type
export type SpaceTaskRunsIn = typeof TaskRunsInSchema.Type
export type SpaceTaskCaptureInput = typeof SpaceTaskCaptureInputSchema.Type
export type SourceRevision = typeof SourceRevisionSchema.Type
export type SpaceTaskSource = typeof SpaceTaskSourceSchema.Type
export type CreateSpaceTaskCommentInput = typeof CreateSpaceTaskCommentInputSchema.Type
export type CreateSpaceTaskAttachmentRequest = typeof CreateSpaceTaskAttachmentInputSchema.Type
export type CreateSpaceTaskAttachmentInput =
  typeof CreateSpaceTaskAttachmentConsumerInputSchema.Type
