import { Effect, Schema, SchemaTransformation } from "effect"
import { strict } from "../../common/boundary.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  withExtras
} from "../../common/schema.js"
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

const SpaceTaskEvidenceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.tool_call),
    tool_call_id: NonEmptyStringSchema,
    tool_name: NonEmptyStringSchema,
    exit: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(TOOL_EXIT.unknown) }),
      Schema.Struct({ kind: Schema.Literal(TOOL_EXIT.exited), code: Schema.Int })
    ]).pipe(Schema.toTaggedUnion("kind"))
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.file),
    path: NonEmptyStringSchema,
    size: NonNegativeIntSchema,
    modified_at: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.attachment),
    attachment_id: PositiveIntSchema,
    name: NonEmptyStringSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(EVIDENCE_KIND.url),
    url: NonEmptyStringSchema,
    tool_call_id: NonEmptyStringSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceTaskContractLineSchema = Schema.Union([
  Schema.Struct({
    line_id: PositiveIntSchema,
    kind: Schema.Literal(CONTRACT_LINE.rule),
    text: NonEmptyStringSchema
  }),
  Schema.Struct({
    line_id: PositiveIntSchema,
    kind: Schema.Literal(CONTRACT_LINE.criterion),
    text: NonEmptyStringSchema,
    met: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(CRITERION_MET.unmet) }),
      Schema.Struct({
        kind: Schema.Literal(CRITERION_MET.met),
        evidence: SpaceTaskEvidenceSchema,
        recorded_at: Schema.String
      })
    ]).pipe(Schema.toTaggedUnion("kind"))
  }),
  Schema.Struct({
    line_id: PositiveIntSchema,
    kind: Schema.Literal(CONTRACT_LINE.decision),
    text: NonEmptyStringSchema,
    rejected: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(DECISION_REJECTED.none) }),
      Schema.Struct({
        kind: Schema.Literal(DECISION_REJECTED.rejected),
        option: NonEmptyStringSchema
      })
    ]).pipe(Schema.toTaggedUnion("kind"))
  })
])

const TaskBodyReadSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_BODY.plain) }),
  Schema.Struct({ kind: Schema.Literal(TASK_BODY.detailed), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const JobHandleSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(JOB_HANDLE.untracked) }),
  Schema.Struct({ kind: Schema.Literal(JOB_HANDLE.tracked), handle: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const TaskJobSchema = Schema.Struct({
  what: Schema.String,
  handle: JobHandleSchema
})

const TaskStateRejectedSchema = Schema.Struct({ option: Schema.String, why: Schema.String })

const SpaceTaskStateFields = {
  done: Schema.Array(Schema.String),
  in_progress: Schema.Array(TaskJobSchema),
  decided: Schema.Array(Schema.String),
  rejected: Schema.Array(TaskStateRejectedSchema),
  next: Schema.Array(Schema.String),
  written_at: Schema.String
} as const

const SpaceTaskStateSchema = Schema.Struct(SpaceTaskStateFields)

const TaskSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_SPACE.loose) }),
  Schema.Struct({ kind: Schema.Literal(TASK_SPACE.space), space_id: NonEmptyStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskStopSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_STOP.unrecorded) }),
  Schema.Struct({
    kind: Schema.Literal(TASK_STOP.recorded),
    stop_kind: SpaceTaskStopKindSchema,
    reason: Schema.String
  })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskActivityStateSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals([
      TASK_ACTIVITY.idle,
      TASK_ACTIVITY.working,
      TASK_ACTIVITY.needs_you,
      TASK_ACTIVITY.waiting,
      TASK_ACTIVITY.on_hold
    ])
  }),
  Schema.Struct({ kind: Schema.Literal(TASK_ACTIVITY.stopped), stop: TaskStopSchema })
])

const TaskBlockStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_BLOCK.unblocked) }),
  Schema.Struct({ kind: Schema.Literal(TASK_BLOCK.blocked), waiting_on: TaskWaitingOnSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskDueSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_DUE.none) }),
  Schema.Struct({ kind: Schema.Literal(TASK_DUE.due), at: DueAtSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskNextAttemptSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_NEXT_ATTEMPT.none) }),
  Schema.Struct({ kind: Schema.Literal(TASK_NEXT_ATTEMPT.at), at: WorkTimestampSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const spaceTaskFields = {
  history: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TASK_HISTORY.unrecorded) }),
    Schema.Struct({ kind: Schema.Literal(TASK_HISTORY.recorded), revision: NonEmptyStringSchema })
  ]).pipe(Schema.toTaggedUnion("kind")),
  item_id: NonEmptyStringSchema,
  space: TaskSpaceSchema,
  home_chat: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(HOME_CHAT.none) }),
    Schema.Struct({ kind: Schema.Literal(HOME_CHAT.chat), session_id: NonEmptyStringSchema })
  ]).pipe(Schema.toTaggedUnion("kind")),
  stable_key: NonEmptyStringSchema,
  text: NonEmptyStringSchema,
  body: TaskBodyReadSchema,
  activity: TaskActivityStateSchema,
  hold: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TASK_HOLD.none) }),
    Schema.Struct({
      kind: Schema.Literal(TASK_HOLD.held),
      question_id: NonEmptyStringSchema,
      acknowledged_at: WorkTimestampSchema
    })
  ]).pipe(Schema.toTaggedUnion("kind")),
  owner: TaskOwnerSchema,
  runs_in: TaskRunsInSchema,
  token_budget: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("uncapped") }),
    Schema.Struct({ kind: Schema.Literal("capped"), tokens: PositiveIntSchema })
  ]).pipe(Schema.toTaggedUnion("kind")),
  block: TaskBlockStateSchema,
  due: TaskDueSchema,
  next_attempt: TaskNextAttemptSchema,
  created_at: WorkTimestampSchema,
  updated_at: WorkTimestampSchema,
  created_by: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TASK_CREATOR.unrecorded) }),
    Schema.Struct({ kind: Schema.Literal(TASK_CREATOR.recorded), by: SpaceTaskCreatedBySchema })
  ]).pipe(Schema.toTaggedUnion("kind")),
  seq: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TASK_SEQ.unnumbered) }),
    Schema.Struct({ kind: Schema.Literal(TASK_SEQ.numbered), seq: NonNegativeIntSchema })
  ]).pipe(Schema.toTaggedUnion("kind")),
  block_count: NonNegativeIntSchema,
  sources: Schema.Array(SpaceTaskSourceSchema),
  capture: SpaceTaskCaptureSchema,
  contract: Schema.Array(SpaceTaskContractLineSchema),
  state: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TASK_STATE.unwritten) }),
    Schema.Struct({ kind: Schema.Literal(TASK_STATE.written), ...SpaceTaskStateFields })
  ]).pipe(Schema.toTaggedUnion("kind"))
} as const

const SpaceTaskFieldsSchema = withExtras(spaceTaskFields)

export const SpaceTaskSchema = Schema.Union([
  withExtras({
    ...spaceTaskFields,
    status: Schema.Literals([TASK_STATUS.open, TASK_STATUS.deferred])
  }),
  withExtras({
    ...spaceTaskFields,
    status: Schema.Literals([TASK_STATUS.done, TASK_STATUS.cancelled]),
    completed_at: WorkTimestampSchema
  })
])

export const SpaceTaskAttachmentSchema = withExtras({
  attachment_id: PositiveIntSchema,
  space: TaskSpaceSchema,
  item_id: NonEmptyStringSchema,
  name: NonEmptyStringSchema,
  media_type: NonEmptyStringSchema,
  size: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(WORK_ATTACHMENT_MAX_BYTES)),
  created_by: NonEmptyStringSchema,
  created_at: WorkTimestampSchema
}).check(
  Schema.makeFilter((attachment) =>
    Object.hasOwn(attachment, "path")
      ? { path: ["path"], issue: "is not part of the Work attachment API" }
      : undefined
  )
)

export const SpaceTaskCommentSchema = withExtras({
  comment_id: PositiveIntSchema,
  space: TaskSpaceSchema,
  item_id: NonEmptyStringSchema,
  author: NonEmptyStringSchema,
  body: NonEmptyStringSchema,
  created_at: WorkTimestampSchema,
  kind: TaskCommentKindSchema
})

export const SpaceTaskEventSchema = withExtras({
  event_id: PositiveIntSchema,
  space: TaskSpaceSchema,
  item: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(EVENT_ITEM.space_wide) }),
    Schema.Struct({ kind: Schema.Literal(EVENT_ITEM.item), item_id: Schema.String })
  ]).pipe(Schema.toTaggedUnion("kind")),
  run: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(EVENT_RUN.none) }),
    Schema.Struct({ kind: Schema.Literal(EVENT_RUN.run), run_ref: Schema.String })
  ]).pipe(Schema.toTaggedUnion("kind")),
  event_type: SpaceTaskEventTypeSchema,
  content: Schema.Struct({
    kind: SpaceTaskEventContentKindSchema,
    text: NonEmptyStringSchema
  }),
  source_refs: Schema.Array(EvidenceSourceRefSchema),
  created_at: WorkTimestampSchema
}).check(
  Schema.makeFilter((ev) =>
    ev.content.kind === EVENT_CONTENT.result && ev.event_type !== SPACE_TASK_EVENT_TYPE.done
      ? { path: ["content"], issue: "a completion result requires a Done event" }
      : undefined
  )
)

const RunRefSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_REF.none) }),
  Schema.Struct({ kind: Schema.Literal(RUN_REF.run), run_id: NonEmptyStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceTaskResultSchema = withExtras({
  result_key: NonEmptyStringSchema,
  summary: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RESULT_SUMMARY.none) }),
    Schema.Struct({ kind: Schema.Literal(RESULT_SUMMARY.summary), text: boundedTrimmed(500) })
  ]).pipe(Schema.toTaggedUnion("kind")),
  unseen: Schema.Boolean,
  item_id: NonEmptyStringSchema,
  text: NonEmptyStringSchema,
  created_at: WorkTimestampSchema,
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RESULT_SOURCE.event), event_id: PositiveIntSchema }),
    Schema.Struct({
      kind: Schema.Literal(RESULT_SOURCE.attempt),
      attempt_id: PositiveIntSchema,
      run: RunRefSchema
    })
  ]).pipe(Schema.toTaggedUnion("kind"))
})

export const SpaceSnapshotSchema = withExtras({
  results: Schema.Array(SpaceTaskResultSchema),
  work_items: Schema.Array(SpaceTaskSchema),
  events: Schema.Array(SpaceTaskEventSchema),
  comments: Schema.Array(SpaceTaskCommentSchema),
  attachments: Schema.Array(SpaceTaskAttachmentSchema)
})

const TaskRunStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_RUN.none) }),
  Schema.Struct({
    kind: Schema.Literal(TASK_RUN.running),
    run_id: PositiveIntSchema,
    chat_run: RunRefSchema,
    started_at: WorkTimestampSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TASK_RUN.ended),
    run_id: PositiveIntSchema,
    chat_run: RunRefSchema,
    started_at: WorkTimestampSchema,
    ended_at: WorkTimestampSchema,
    result: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(RUN_RESULT.none) }),
      Schema.Struct({ kind: Schema.Literal(RUN_RESULT.result), text: Schema.String })
    ]).pipe(Schema.toTaggedUnion("kind"))
  })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceTaskRunSchema = withExtras({
  attempt_count: NonNegativeIntSchema,
  item_id: NonEmptyStringSchema,
  session_id: NonEmptyStringSchema,
  run: TaskRunStateSchema
})

export const MoveTaskToChatInputSchema = Schema.Struct({ session_id: NonEmptyStringSchema })
export const AcknowledgeTaskResultInputSchema = Schema.Struct({ result_key: NonEmptyStringSchema })
export const StopSpaceTaskInputSchema = Schema.Struct({ expected_updated_at: WorkTimestampSchema })
const StopSpaceTaskRunResultSchema = Schema.Struct({
  run_id: NonEmptyStringSchema,
  outcome: Schema.Literals(["acknowledged", "finished", "failed"] as const)
})
export const StopSpaceTaskResponseSchema = withExtras({
  task: SpaceTaskSchema,
  authority: Schema.Literal("revoked"),
  state: Schema.Literals(["acknowledged", "finished", "partial"] as const),
  runs: Schema.Array(StopSpaceTaskRunResultSchema)
})

export const TaskApprovalSchema = withExtras({
  ...runApprovalFields,
  item_id: Schema.String
}).check(Schema.makeFilter(checkRunApprovalConnection))

export const WorkOkResponseSchema = Schema.Struct({ ok: Schema.Literal(true) })

export const SpaceWorkPageSchema = withExtras({
  items: Schema.Array(SpaceTaskSchema),
  events: Schema.Array(SpaceTaskEventSchema),
  comments: Schema.Array(SpaceTaskCommentSchema),
  attachments: Schema.Array(SpaceTaskAttachmentSchema),
  runs: Schema.Array(SpaceTaskRunSchema),
  results: Schema.Array(SpaceTaskResultSchema),
  approvals: Schema.Array(TaskApprovalSchema),
  next: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(PAGE_NEXT.end) }),
    Schema.Struct({
      kind: Schema.Literal(PAGE_NEXT.more),
      cursor: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024))
    })
  ]).pipe(Schema.toTaggedUnion("kind"))
})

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
export type UnfinishedTaskStatus = typeof TASK_STATUS.open | typeof TASK_STATUS.deferred
export type FinishedTaskStatus = typeof TASK_STATUS.done | typeof TASK_STATUS.cancelled
export type SpaceTaskEventType = typeof SpaceTaskEventTypeSchema.Type
export type SpaceTaskActor = (typeof SPACE_TASK_CREATED_BY)[keyof typeof SPACE_TASK_CREATED_BY]
export type SpaceTaskCreatedBy = typeof SpaceTaskCreatedBySchema.Type
export type SpaceTaskActivity = typeof SpaceTaskActivitySchema.Type
export type SpaceTaskEventContentKind = typeof SpaceTaskEventContentKindSchema.Type
export type SpaceTaskStopKind = typeof SpaceTaskStopKindSchema.Type
export type SpaceTaskWaitingOn = typeof TaskWaitingOnSchema.Type
export type SpaceTaskOwner = typeof TaskOwnerSchema.Type
export type SpaceTaskRunsIn = typeof TaskRunsInSchema.Type
export type SpaceTaskCommentKind = typeof TaskCommentKindSchema.Type
export type SpaceTaskCaptureBasis = Exclude<
  (typeof SPACE_TASK_CAPTURE_BASIS)[keyof typeof SPACE_TASK_CAPTURE_BASIS],
  typeof SPACE_TASK_CAPTURE_BASIS.unrecorded
>
export type SpaceTaskCaptureInput = typeof SpaceTaskCaptureInputSchema.Type
export type SourceRevision = typeof SourceRevisionSchema.Type
export type SourceTurn = typeof SourceTurnSchema.Type
export type SpaceTaskSource = typeof SpaceTaskSourceSchema.Type
export type TaskSpace = typeof TaskSpaceSchema.Type
export type TaskStop = typeof TaskStopSchema.Type
export type TaskActivityState = typeof TaskActivityStateSchema.Type
export type TaskBlockState = typeof TaskBlockStateSchema.Type
export type SpaceTaskFields = typeof SpaceTaskFieldsSchema.Type
export type SpaceTaskProgress =
  | { readonly status: UnfinishedTaskStatus }
  | { readonly status: FinishedTaskStatus; readonly completed_at: string }
export type SpaceTask = typeof SpaceTaskSchema.Type
export type SpaceTaskEvidence = typeof SpaceTaskEvidenceSchema.Type
export type SpaceTaskContractLine = typeof SpaceTaskContractLineSchema.Type
export type SpaceTaskState = typeof SpaceTaskStateSchema.Type
export type SpaceTaskAttachment = typeof SpaceTaskAttachmentSchema.Type
export type SpaceTaskComment = typeof SpaceTaskCommentSchema.Type
export type SpaceTaskEvent = typeof SpaceTaskEventSchema.Type
export type RunRef = typeof RunRefSchema.Type
export type SpaceTaskResult = typeof SpaceTaskResultSchema.Type
export type SpaceSnapshot = typeof SpaceSnapshotSchema.Type
export type TaskRunState = typeof TaskRunStateSchema.Type
export type SpaceTaskRun = typeof SpaceTaskRunSchema.Type
export type SpaceWorkPage = typeof SpaceWorkPageSchema.Type
export type TaskBody = typeof TaskBodyReadSchema.Type
export type TaskStateRejected = typeof TaskStateRejectedSchema.Type
export type JobHandle = typeof JobHandleSchema.Type
export type TaskJob = typeof TaskJobSchema.Type
export type TaskDue = typeof TaskDueSchema.Type
export type TaskNextAttempt = typeof TaskNextAttemptSchema.Type
export type CreateSpaceTaskCommentInput = typeof CreateSpaceTaskCommentInputSchema.Type
export type CreateSpaceTaskAttachmentRequest = typeof CreateSpaceTaskAttachmentInputSchema.Type
export type CreateSpaceTaskAttachmentInput =
  typeof CreateSpaceTaskAttachmentConsumerInputSchema.Type
export type MoveTaskToChatInput = typeof MoveTaskToChatInputSchema.Type
export type AcknowledgeTaskResultInput = typeof AcknowledgeTaskResultInputSchema.Type
export type StopSpaceTaskRunOutcome = (typeof StopSpaceTaskRunResultSchema.Type)["outcome"]
export type StopSpaceTaskState = (typeof StopSpaceTaskResponseSchema.Type)["state"]
export type StopSpaceTaskResponse = typeof StopSpaceTaskResponseSchema.Type

const FINISHED_TASK_STATUSES: ReadonlySet<SpaceTaskStatus> = new Set([
  TASK_STATUS.done,
  TASK_STATUS.cancelled
])

export const isFinishedTaskStatus = (status: SpaceTaskStatus): status is FinishedTaskStatus =>
  FINISHED_TASK_STATUSES.has(status)
