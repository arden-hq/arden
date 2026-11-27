import { Schema } from "effect"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"
import {
  SOURCE_KIND,
  SpaceTaskCaptureInputSchema,
  SpaceTaskSchema,
  SpaceTaskSourceSchema,
  TaskOwnerSchema,
  WORK_TASK_BODY_MAX_CHARS,
  WORK_TASK_TEXT_MAX_CHARS,
  WorkTaskKeySchema
} from "../spaces/work/schema.js"

export const TASK_PROPOSAL_PLACEMENT = { space: "space", chat: "chat" } as const
export const TASK_PROPOSAL_RETIREMENT_EVIDENCE = {
  chat: "chat",
  memory: "memory",
  task: "task",
  connection_item: "connection_item"
} as const
export const TASK_PROPOSAL_ORIGIN = { router: "router", run: "run" } as const
export const TASK_PROPOSAL_TASK = { kept: "kept", gone: "gone" } as const
export const TASK_PROPOSAL_STATUS = {
  held: "held",
  offered: "offered",
  accepted: "accepted",
  rejected: "rejected",
  expired: "expired",
  retired: "retired"
} as const
export const TASK_PROPOSAL_START_SPACE = { proposed: "proposed", chosen: "chosen" } as const
export const TASK_PROPOSAL_ACCEPTED_IN = { elsewhere: "elsewhere", chat: "chat" } as const
export const TASK_PROPOSAL_DECISION = {
  accept: "accept",
  reject: "reject",
  later: "later"
} as const
export const RESOLVED_PROPOSAL_TASK = { started: "started", unstarted: "unstarted" } as const
export const TASK_PROPOSAL_RETIREMENT_SOURCE = {
  ...SOURCE_KIND,
  chat_action: "chat_action"
} as const

const identity = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1024))

const SignalSenderSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unnamed") }),
  Schema.Struct({ kind: Schema.Literal("named"), name: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskProposalSignalSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unsignalled") }),
  Schema.Struct({
    kind: Schema.Literal("signal"),
    source: Schema.NonEmptyString,
    title: Schema.String,
    from: SignalSenderSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskProposalRetirementEvidenceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(TASK_PROPOSAL_RETIREMENT_EVIDENCE.chat),
    session_id: identity,
    turn: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("whole_chat") }),
      Schema.Struct({ kind: Schema.Literal("turn"), turn_id: identity })
    ]),
    label: SignalSenderSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TASK_PROPOSAL_RETIREMENT_EVIDENCE.memory),
    page_ref: identity
  }),
  Schema.Struct({
    kind: Schema.Literal(TASK_PROPOSAL_RETIREMENT_EVIDENCE.task),
    item_id: identity,
    label: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(TASK_PROPOSAL_RETIREMENT_EVIDENCE.connection_item),
    item_id: identity,
    label: Schema.String,
    link: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unlinked") }),
      Schema.Struct({ kind: Schema.Literal("linked"), url: Schema.String })
    ])
  })
])

const TaskProposalRetirementSchema = withExtras({
  reason: Schema.String,
  evidence: Schema.Array(TaskProposalRetirementEvidenceSchema)
})

const TaskProposalPlacementSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_PLACEMENT.space), space_id: identity }),
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_PLACEMENT.chat), session_id: identity })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskProposalBodySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("plain") }),
  Schema.Struct({
    kind: Schema.Literal("detailed"),
    text: Schema.String.check(Schema.isMaxLength(WORK_TASK_BODY_MAX_CHARS))
  })
])

const TaskProposalOriginSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_ORIGIN.router) }),
  Schema.Struct({
    kind: Schema.Literal(TASK_PROPOSAL_ORIGIN.run),
    run_id: identity,
    session_id: identity,
    turn_id: identity,
    tool_call_id: identity
  })
])

const TaskProposalPutOffSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("in_view") }),
  Schema.Struct({ kind: Schema.Literal("put_off"), until: IsoDateTimeStringSchema })
])

const TaskProposalStartedTaskSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_TASK.kept), item_id: identity }),
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_TASK.gone) })
])

const taskProposalFields = {
  proposal_id: identity,
  placement: TaskProposalPlacementSchema,
  stable_key: WorkTaskKeySchema,
  text: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(WORK_TASK_TEXT_MAX_CHARS)),
  body: TaskProposalBodySchema,
  owner: TaskOwnerSchema,
  capture: SpaceTaskCaptureInputSchema,
  sources: Schema.Array(SpaceTaskSourceSchema),
  signal: TaskProposalSignalSchema,
  origin: TaskProposalOriginSchema,
  revision: NonNegativeIntSchema,
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema
} as const

const TaskProposalFieldsSchema = withExtras(taskProposalFields)

const TaskProposalStateSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal(TASK_PROPOSAL_STATUS.held) }),
  Schema.Struct({
    status: Schema.Literal(TASK_PROPOSAL_STATUS.offered),
    put_off: TaskProposalPutOffSchema
  }),
  Schema.Struct({
    status: Schema.Literal(TASK_PROPOSAL_STATUS.accepted),
    settled_at: IsoDateTimeStringSchema,
    task: TaskProposalStartedTaskSchema
  }),
  Schema.Struct({
    status: Schema.Literals([TASK_PROPOSAL_STATUS.rejected, TASK_PROPOSAL_STATUS.expired]),
    settled_at: IsoDateTimeStringSchema
  }),
  Schema.Struct({
    status: Schema.Literal(TASK_PROPOSAL_STATUS.retired),
    settled_at: IsoDateTimeStringSchema,
    retirement: TaskProposalRetirementSchema
  })
])

export const TaskProposalSchema = Schema.Union(
  TaskProposalStateSchema.members.map((state) =>
    withExtras({ ...taskProposalFields, ...state.fields })
  )
)

export const TaskProposalListSchema = withExtras({
  proposals: Schema.Array(TaskProposalSchema)
})

export const TaskProposalListQuerySchema = Schema.Union([
  Schema.Struct({ place: Schema.Literal(TASK_PROPOSAL_PLACEMENT.space), space_id: identity }),
  Schema.Struct({ place: Schema.Literal(TASK_PROPOSAL_PLACEMENT.chat), session_id: identity })
])

const TaskProposalStartSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_START_SPACE.proposed) }),
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_START_SPACE.chosen), space_id: identity })
])

const TaskProposalAcceptedInSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_ACCEPTED_IN.elsewhere) }),
  Schema.Struct({ kind: Schema.Literal(TASK_PROPOSAL_ACCEPTED_IN.chat), session_id: identity })
])

const resolveBase = {
  expected_revision: NonNegativeIntSchema,
  client_id: identity
} as const

export const ResolveTaskProposalInputSchema = Schema.Union([
  Schema.Struct({
    ...resolveBase,
    decision: Schema.Literal(TASK_PROPOSAL_DECISION.accept),
    space: TaskProposalStartSpaceSchema,
    accepted_in: TaskProposalAcceptedInSchema
  }),
  Schema.Struct({ ...resolveBase, decision: Schema.Literal(TASK_PROPOSAL_DECISION.reject) }),
  Schema.Struct({ ...resolveBase, decision: Schema.Literal(TASK_PROPOSAL_DECISION.later) })
])

const ResolveTaskProposalTaskSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(RESOLVED_PROPOSAL_TASK.started),
    task: SpaceTaskSchema
  }),
  Schema.Struct({ kind: Schema.Literal(RESOLVED_PROPOSAL_TASK.unstarted) })
])

export const ResolveTaskProposalResponseSchema = withExtras({
  proposal: TaskProposalSchema,
  task: ResolveTaskProposalTaskSchema
}).check(
  Schema.makeFilter((response) =>
    response.task.kind !== RESOLVED_PROPOSAL_TASK.started ||
    response.proposal.status === TASK_PROPOSAL_STATUS.accepted
      ? undefined
      : "only a started proposal returns a Task"
  )
)

export const ChatActionRetirementSourceSchema = Schema.Struct({
  kind: Schema.Literal(TASK_PROPOSAL_RETIREMENT_SOURCE.chat_action),
  session_id: identity,
  turn_id: identity,
  run_id: identity,
  tool_call_id: identity,
  revision: identity
})

export const TaskProposalRetirementSourceSchema = Schema.Union([
  SpaceTaskSourceSchema,
  ChatActionRetirementSourceSchema
])

export const TaskProposalConflictKindSchema = Schema.Literals([
  "proposal_changed",
  "source_changed",
  "source_unavailable",
  "space_unavailable",
  "settled",
  "not_offered"
] as const)

export const TaskProposalConflictSchema = Schema.Struct({
  kind: TaskProposalConflictKindSchema,
  message: Schema.String
})

export type TaskProposalPlace =
  (typeof TASK_PROPOSAL_PLACEMENT)[keyof typeof TASK_PROPOSAL_PLACEMENT]
export type TaskProposalSignalSender = typeof SignalSenderSchema.Type
export type TaskProposalRetirementEvidence = typeof TaskProposalRetirementEvidenceSchema.Type
export type TaskProposalRetirement = typeof TaskProposalRetirementSchema.Type
export type TaskProposalPlacement = typeof TaskProposalPlacementSchema.Type
export type TaskProposalBody = typeof TaskProposalBodySchema.Type
export type TaskProposalSignal = typeof TaskProposalSignalSchema.Type
export type TaskProposalOrigin = typeof TaskProposalOriginSchema.Type
export type TaskProposalPutOff = typeof TaskProposalPutOffSchema.Type
export type TaskProposalStartedTask = typeof TaskProposalStartedTaskSchema.Type
export type TaskProposalFields = typeof TaskProposalFieldsSchema.Type
export type TaskProposalState = typeof TaskProposalStateSchema.Type
export type TaskProposalStatus = (typeof TASK_PROPOSAL_STATUS)[keyof typeof TASK_PROPOSAL_STATUS]
export type TaskProposal = typeof TaskProposalSchema.Type
export type TaskProposalList = typeof TaskProposalListSchema.Type
export type TaskProposalScope =
  | { readonly place: typeof TASK_PROPOSAL_PLACEMENT.space; readonly spaceId: string }
  | { readonly place: typeof TASK_PROPOSAL_PLACEMENT.chat; readonly sessionId: string }
export type TaskProposalStartSpace = typeof TaskProposalStartSpaceSchema.Type
export type TaskProposalAcceptedIn = typeof TaskProposalAcceptedInSchema.Type
export type ResolveTaskProposalInput = typeof ResolveTaskProposalInputSchema.Type
export type ResolveTaskProposalTask = typeof ResolveTaskProposalTaskSchema.Type
export type ResolveTaskProposalResponse = typeof ResolveTaskProposalResponseSchema.Type
export type ChatActionRetirementSource = typeof ChatActionRetirementSourceSchema.Type
export type TaskProposalRetirementSource = typeof TaskProposalRetirementSourceSchema.Type
export type TaskProposalConflictKind = typeof TaskProposalConflictKindSchema.Type
export type TaskProposalConflict = typeof TaskProposalConflictSchema.Type
