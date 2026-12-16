import { Effect, Schema, SchemaTransformation } from "effect"
import { LINK } from "../common/links.js"
import { ServiceTierSchema, type ServiceTier } from "../models/schema.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  RuntimeRunStatusSchema,
  SESSION_TYPE,
  SessionTypeSchema,
  withExtras
} from "../common/schema.js"
import {
  SESSION_EXECUTION_LABEL,
  SESSION_OWNER,
  SESSION_PRESENTATION,
  SESSION_PRESENTATION_ROLE
} from "./presentation.js"

export { SESSION_TYPE }

export const SESSION_NAME = { unnamed: "unnamed", named: "named" } as const
export const SESSION_SPACE = { none: "none", space: "space" } as const
export const SESSION_MODEL = { inherited: "inherited", pinned: "pinned" } as const
export const SESSION_SERVICE_TIER = { inherited: "inherited", pinned: "pinned" } as const
export const SESSION_ORIGIN = {
  ordinary: "ordinary",
  onboarding: "onboarding",
  aside: "aside"
} as const
export const SESSION_PARENT = { none: "none", agent: "agent", chat: "chat" } as const
export const PARENT_MESSAGE = { whole: "whole", message: "message" } as const
export const SESSION_PARENT_STEP = { none: "none", step: "step" } as const
export const SESSION_RUN = { none: "none", active: "active", settled: "settled" } as const
export const SESSION_FORK = { none: "none", fork: "fork" } as const
export const THREAD_SOURCE = { none: "none", thread: "thread", gone: "gone" } as const
export const SESSION_SUMMARY = { none: "none", summary: "summary" } as const
export const AGENT_WORKSPACE = { none: "none", workspace: "workspace" } as const
export const SESSION_ACTIVITY = { idle: "idle", running: "running" } as const
export const ACTIVITY_TEXT = { unstated: "unstated", stated: "stated" } as const
export const FIRST_LINE = { none: "none", line: "line" } as const
export const SESSION_TRIAGE_DECISION = {
  move: "move",
  create: "create",
  none: "none",
  moved: "moved"
} as const
export const SESSION_TRIAGE_STATE = { none: "none", decided: "decided" } as const

const tagged = <const Kind extends string>(kind: Kind) =>
  Schema.Struct({ kind: Schema.Literal(kind) })

const sessionNameSchema = <Name extends Schema.Top>(name: Name) =>
  Schema.Union([
    tagged(SESSION_NAME.unnamed),
    Schema.Struct({ kind: Schema.Literal(SESSION_NAME.named), name })
  ])

export const SessionNameSchema = sessionNameSchema(Schema.String)

const sessionSpaceSchema = <Id extends Schema.Top>(id: Id) =>
  Schema.Union([
    tagged(SESSION_SPACE.none),
    Schema.Struct({ kind: Schema.Literal(SESSION_SPACE.space), space_id: id })
  ])

export const SessionSpaceSchema = sessionSpaceSchema(Schema.String)

const sessionChatModelSchema = <Id extends Schema.Top>(id: Id) =>
  Schema.Union([
    tagged(SESSION_MODEL.inherited),
    Schema.Struct({ kind: Schema.Literal(SESSION_MODEL.pinned), model_id: id })
  ])

export const SessionChatModelSchema = sessionChatModelSchema(Schema.String)

export const SessionServiceTierSchema = Schema.Union([
  tagged(SESSION_SERVICE_TIER.inherited),
  Schema.Struct({
    kind: Schema.Literal(SESSION_SERVICE_TIER.pinned),
    service_tier: ServiceTierSchema
  })
])

const InputTextSchema = Schema.Trimmed.check(Schema.isMinLength(1))

export const SessionNameInputSchema = sessionNameSchema(InputTextSchema)
export const SessionSpaceInputSchema = sessionSpaceSchema(Schema.NonEmptyString)
export const SessionChatModelInputSchema = sessionChatModelSchema(InputTextSchema)

const StoredSessionOriginSchema = Schema.Literals([
  ...Object.values(SESSION_ORIGIN),
  "capture"
] as const)

export const SessionOriginSchema = StoredSessionOriginSchema.pipe(
  Schema.decodeTo(
    Schema.Literals(Object.values(SESSION_ORIGIN)),
    SchemaTransformation.transform({
      decode: (origin) => (origin === "capture" ? SESSION_ORIGIN.ordinary : origin),
      encode: (origin) => origin
    })
  )
)

export const ParentMessageSchema = Schema.Union([
  tagged(PARENT_MESSAGE.whole),
  Schema.Struct({
    kind: Schema.Literal(PARENT_MESSAGE.message),
    message_id: Schema.NonEmptyString
  })
])

export const LinkedAutomationSchema = Schema.Union([
  tagged(LINK.none),
  Schema.Struct({ kind: Schema.Literal(LINK.automation), automation_id: Schema.NonEmptyString })
])

const SessionParentStepSchema = Schema.Union([
  tagged(SESSION_PARENT_STEP.none),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PARENT_STEP.step),
    tool_call_id: Schema.NonEmptyString
  })
])

export const SessionParentSchema = Schema.Union([
  tagged(SESSION_PARENT.none),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PARENT.agent),
    session_id: Schema.NonEmptyString,
    run_id: Schema.NonEmptyString,
    parent_turn_id: Schema.Union([Schema.NonEmptyString, Schema.Null]).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(null))
    ),
    tool_call_id: Schema.NonEmptyString,
    step: SessionParentStepSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PARENT.chat),
    session_id: Schema.NonEmptyString,
    message: ParentMessageSchema
  })
])

const SessionRunSchema = Schema.Union([
  tagged(SESSION_RUN.none),
  Schema.Struct({
    kind: Schema.Literal(SESSION_RUN.active),
    run_id: Schema.NonEmptyString,
    turn_id: Schema.NonEmptyString,
    status: RuntimeRunStatusSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_RUN.settled),
    run_id: Schema.NonEmptyString,
    status: RuntimeRunStatusSchema
  })
])

export const SessionPresentationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SESSION_PRESENTATION.conversation),
    role: Schema.Literals(Object.values(SESSION_PRESENTATION_ROLE))
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PRESENTATION.execution),
    label: Schema.Literals(Object.values(SESSION_EXECUTION_LABEL)),
    title: Schema.NonEmptyString,
    owner: Schema.Union([
      tagged(SESSION_OWNER.none),
      Schema.Struct({
        kind: Schema.Literals([
          SESSION_OWNER.space,
          SESSION_OWNER.task,
          SESSION_OWNER.automation,
          SESSION_OWNER.session
        ]),
        id: Schema.NonEmptyString,
        name: Schema.NonEmptyString
      })
    ])
  })
])

const SessionTriageTargetSchema = Schema.Struct({
  space_id: Schema.NonEmptyString,
  title: Schema.String
})

const MoveSessionTriageDecisionSchema = Schema.Struct({
  decision: Schema.Literal(SESSION_TRIAGE_DECISION.move),
  target: SessionTriageTargetSchema,
  new_title: Schema.Null,
  rationale: Schema.String
})

const CreateSessionTriageDecisionSchema = Schema.Struct({
  decision: Schema.Literal(SESSION_TRIAGE_DECISION.create),
  target: Schema.Null,
  new_title: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  rationale: Schema.String
})

const NoSessionTriageDecisionSchema = Schema.Struct({
  decision: Schema.Literal(SESSION_TRIAGE_DECISION.none),
  target: Schema.Null,
  new_title: Schema.Null,
  rationale: Schema.String
})

const MovedSessionTriageDecisionSchema = Schema.Struct({
  decision: Schema.Literal(SESSION_TRIAGE_DECISION.moved),
  target: SessionTriageTargetSchema,
  new_title: Schema.Null,
  rationale: Schema.String
})

export const SessionTriageDecisionSchema = Schema.Union([
  MoveSessionTriageDecisionSchema,
  CreateSessionTriageDecisionSchema,
  NoSessionTriageDecisionSchema,
  MovedSessionTriageDecisionSchema
])

const SessionTriageStateSchema = Schema.Union([
  tagged(SESSION_TRIAGE_STATE.none),
  Schema.Struct({
    kind: Schema.Literal(SESSION_TRIAGE_STATE.decided),
    decision: SessionTriageDecisionSchema
  })
])

const SessionForkSchema = Schema.Union([
  tagged(SESSION_FORK.none),
  Schema.Struct({
    kind: Schema.Literal(SESSION_FORK.fork),
    at: IsoDateTimeStringSchema,
    turn_id: Schema.NonEmptyString
  })
])

const SessionThreadSourceSchema = Schema.Union([
  tagged(THREAD_SOURCE.none),
  Schema.Struct({
    kind: Schema.Literal(THREAD_SOURCE.thread),
    session_id: Schema.NonEmptyString,
    session_ref: Schema.NonEmptyString
  }),
  Schema.Struct({ kind: Schema.Literal(THREAD_SOURCE.gone), session_id: Schema.NonEmptyString })
])

const ActivityTextSchema = Schema.Union([
  tagged(ACTIVITY_TEXT.unstated),
  Schema.Struct({ kind: Schema.Literal(ACTIVITY_TEXT.stated), text: Schema.String })
])

const RunningSessionActivitySchema = Schema.Struct({
  kind: Schema.Literal(SESSION_ACTIVITY.running),
  run_id: Schema.String,
  sequence: NonNegativeIntSchema,
  purpose: ActivityTextSchema,
  run_purpose: ActivityTextSchema,
  operations: Schema.Array(Schema.Struct({ id: Schema.String, text: ActivityTextSchema }))
})

export const SessionActivitySchema = Schema.Union([
  tagged(SESSION_ACTIVITY.idle),
  RunningSessionActivitySchema
])

export const SessionRunActivityUpdateSchema = Schema.Union([
  RunningSessionActivitySchema,
  Schema.Struct({
    kind: Schema.Literal(SESSION_ACTIVITY.idle),
    run_id: Schema.NonEmptyString,
    sequence: NonNegativeIntSchema
  })
])

export const FirstLineSchema = Schema.Union([
  tagged(FIRST_LINE.none),
  Schema.Struct({ kind: Schema.Literal(FIRST_LINE.line), text: Schema.String })
])

const SessionSummarySchema = Schema.Union([
  tagged(SESSION_SUMMARY.none),
  Schema.Struct({ kind: Schema.Literal(SESSION_SUMMARY.summary), text: Schema.String })
])

const AgentWorkspaceSchema = Schema.Union([
  tagged(AGENT_WORKSPACE.none),
  Schema.Struct({ kind: Schema.Literal(AGENT_WORKSPACE.workspace), path: Schema.String })
])

const sessionListFields = {
  session_id: Schema.String,
  public_ref: Schema.String,
  presentation: SessionPresentationSchema,
  name: SessionNameSchema,
  started_at: IsoDateTimeStringSchema,
  last_activity: IsoDateTimeStringSchema,
  has_unread: Schema.Boolean,
  message_count: NonNegativeIntSchema,
  space: SessionSpaceSchema,
  chat_model: SessionChatModelSchema,
  service_tier: SessionServiceTierSchema.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed({ kind: SESSION_SERVICE_TIER.inherited } as const))
  ),
  session_type: SessionTypeSchema,
  origin_automation: LinkedAutomationSchema,
  parent: SessionParentSchema,
  run: SessionRunSchema,
  checkpoint_seq: NonNegativeIntSchema,
  latest_event_seq: NonNegativeIntSchema,
  pending_approvals_count: NonNegativeIntSchema,
  pending_connections_count: NonNegativeIntSchema,
  triage: SessionTriageStateSchema,
  fork: SessionForkSchema,
  thread_source: SessionThreadSourceSchema,
  origin: SessionOriginSchema,
  current_activity: SessionActivitySchema
}

export const SessionListItemSchema = withExtras(sessionListFields)

export const ListedSessionSchema = withExtras({
  ...sessionListFields,
  summary: SessionSummarySchema,
  agent_workspace: AgentWorkspaceSchema
})

export type SessionType = typeof SessionTypeSchema.Type
export type SessionName = typeof SessionNameSchema.Type
export type SessionSpace = typeof SessionSpaceSchema.Type
export type SessionChatModel = typeof SessionChatModelSchema.Type
export type SessionServiceTier = typeof SessionServiceTierSchema.Type
export type SessionOrigin = typeof SessionOriginSchema.Type
export type SessionParentStep = typeof SessionParentStepSchema.Type
export type SessionParent = typeof SessionParentSchema.Type
export type SessionRun = typeof SessionRunSchema.Type
export type SessionFork = typeof SessionForkSchema.Type
export type SessionThreadSource = typeof SessionThreadSourceSchema.Type
export type SessionSummary = typeof SessionSummarySchema.Type
export type AgentWorkspace = typeof AgentWorkspaceSchema.Type
export type ActivityText = typeof ActivityTextSchema.Type
export type SessionActivity = typeof SessionActivitySchema.Type
export type FirstLine = typeof FirstLineSchema.Type
export type SessionTriageTarget = typeof SessionTriageTargetSchema.Type
export type SessionTriageDecision = typeof SessionTriageDecisionSchema.Type
export type SessionTriageState = typeof SessionTriageStateSchema.Type
export type SessionListItem = typeof SessionListItemSchema.Type
export type ListedSession = typeof ListedSessionSchema.Type

export const nameText = (name: SessionName): string | null =>
  name.kind === SESSION_NAME.named ? name.name : null

export const spaceIdOf = (space: SessionSpace): string | null =>
  space.kind === SESSION_SPACE.space ? space.space_id : null

export const modelIdOf = (model: SessionChatModel): string | null =>
  model.kind === SESSION_MODEL.pinned ? model.model_id : null

export const serviceTierIdOf = (tier: SessionServiceTier): ServiceTier | null =>
  tier.kind === SESSION_SERVICE_TIER.pinned ? tier.service_tier : null

export const runIsActive = (run: SessionRun): boolean => run.kind === SESSION_RUN.active

export const activeRunId = (run: SessionRun): string | null =>
  run.kind === SESSION_RUN.active ? run.run_id : null
