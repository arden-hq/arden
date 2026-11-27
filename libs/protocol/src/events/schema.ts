import { Schema } from "effect"
import { AUTOMATION_RUN_OUTCOMES } from "../automations/outcome.js"
import { ChatServerEventSchema, StreamKeepaliveEventSchema } from "../chat/schema.js"
import type { EventFrame, Framed } from "../common/event-fields.js"
import { SERVER_EVENT_TYPE, eventTypeLiterals } from "../common/event-types.js"
import { ENTITY_TARGET, LINK, TASK_SPACE } from "../common/links.js"
import { NAVIGATION_ASKED_BY } from "../common/navigation.js"
import {
  AppDestinationSchema,
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  event,
  isEventFrame,
  sessionEvent
} from "../common/schema.js"
import { ACTIVE_RUN_STATUSES } from "../runs/status.js"
import { SessionListItemSchema } from "../sessions/state-schema.js"

export * from "../common/links.js"

export const RECORD_TOLD_STATUS = {
  finished: "finished",
  blocked: "blocked",
  failed: "failed",
  cancelled: "cancelled",
  silent: "silent",
  waiting: "waiting",
  done: "done",
  paused: "paused",
  posted: "posted"
} as const

export const StreamResetEventSchema = event(SERVER_EVENT_TYPE.streamReset, {
  session_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  reason: Schema.Literals(["future_cursor", "replay_gap"] as const)
})

export const AutomationProgressEventSchema = event(SERVER_EVENT_TYPE.automationProgress, {
  task_id: Schema.String,
  status: Schema.String
})

const LinkedChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LINK.none) }),
  Schema.Struct({ kind: Schema.Literal(LINK.chat), session_id: Schema.NonEmptyString })
])

const LinkedTaskSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LINK.none) }),
  Schema.Struct({ kind: Schema.Literal(LINK.task), item_id: Schema.NonEmptyString })
])

const TaskSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_SPACE.none) }),
  Schema.Struct({ kind: Schema.Literal(TASK_SPACE.space), space_id: Schema.NonEmptyString })
])

export const AutomationFinishedEventSchema = event(SERVER_EVENT_TYPE.automationFinished, {
  task_id: Schema.String,
  outcome: Schema.Literals([...AUTOMATION_RUN_OUTCOMES, "completed"] as const),
  run_chat: LinkedChatSchema
})

const RecordToldStatusSchema = Schema.Literals(Object.values(RECORD_TOLD_STATUS))

export const RecordToldEventSchema = event(SERVER_EVENT_TYPE.recordTold, {
  key: Schema.NonEmptyString,
  record: Schema.Literals(["ending", "entity"] as const),
  status: RecordToldStatusSchema,
  shown: Schema.Boolean,
  unread: Schema.Boolean,
  title: Schema.String,
  text: Schema.String,
  chat: LinkedChatSchema,
  automation: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(LINK.none) }),
    Schema.Struct({ kind: Schema.Literal(LINK.automation), automation_id: Schema.NonEmptyString })
  ]),
  task: LinkedTaskSchema
})

export const SessionCreatedEventSchema = event(SERVER_EVENT_TYPE.sessionCreated, {
  session: SessionListItemSchema
})

export const SessionActivityEventSchema = event(SERVER_EVENT_TYPE.sessionActivity, {
  session: SessionListItemSchema
})

export const ChatInputCommittedEventSchema = event(SERVER_EVENT_TYPE.chatInputCommitted, {
  chat_session_id: Schema.NonEmptyString,
  run_id: Schema.NonEmptyString
})

export const SessionBlockingWorkEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.sessionBlockingWork,
  Schema.NonEmptyString,
  { blocking_work: Schema.Boolean }
)

const NavigationModeSchema = Schema.Literals(["offer", "open"] as const)

export const NavigationRequestedEventSchema = event(SERVER_EVENT_TYPE.navigationRequested, {
  origin_session_id: Schema.NonEmptyString,
  destination: AppDestinationSchema,
  label: Schema.NonEmptyString,
  mode: NavigationModeSchema,
  asked_by: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(NAVIGATION_ASKED_BY.untracked) }),
    Schema.Struct({
      kind: Schema.Literal(NAVIGATION_ASKED_BY.tool_call),
      tool_call_id: Schema.NonEmptyString
    })
  ])
})

export const McpServerChangedEventSchema = event(SERVER_EVENT_TYPE.mcpServerChanged, {
  server: Schema.NonEmptyString
})

const EntityKindSchema = Schema.Literals([
  "session",
  "space",
  "automation",
  "permission",
  "task",
  "proposal"
] as const)

export const EntityChangedEventSchema = event(SERVER_EVENT_TYPE.entityChanged, {
  kind: EntityKindSchema,
  target: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(ENTITY_TARGET.many) }),
    Schema.Struct({ kind: Schema.Literal(ENTITY_TARGET.one), id: Schema.NonEmptyString })
  ])
})

export const QuestionChangedEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.questionChanged,
  Schema.NonEmptyString,
  {
    question_id: Schema.NonEmptyString,
    run_id: Schema.NonEmptyString,
    task: LinkedTaskSchema
  }
)

export const TaskVisibilityChangedEventSchema = event(SERVER_EVENT_TYPE.taskVisibilityChanged, {
  space: TaskSpaceSchema,
  item_id: Schema.NonEmptyString
})

export const WorkChangedEventSchema = event(SERVER_EVENT_TYPE.workChanged, {
  space: TaskSpaceSchema,
  item_id: Schema.NonEmptyString,
  change: Schema.Literals(["comment", "status"] as const)
})

export const TaskProposalChangedEventSchema = event(SERVER_EVENT_TYPE.taskProposalChanged, {
  space_id: Schema.NonEmptyString,
  proposal_id: Schema.NonEmptyString,
  revision: NonNegativeIntSchema,
  status: Schema.Literals(["offered", "accepted", "rejected", "expired", "retired"] as const)
})

export const FocusChoiceChangedEventSchema = event(SERVER_EVENT_TYPE.focusChoiceChanged, {
  space_id: Schema.NonEmptyString,
  question_id: Schema.NonEmptyString,
  revision: NonNegativeIntSchema,
  status: Schema.Literals(["offered", "settled"] as const)
})

const taskWorkEventFields = {
  space: TaskSpaceSchema,
  item_id: Schema.NonEmptyString,
  task_name: Schema.NonEmptyString,
  run_session_id: Schema.NonEmptyString,
  chat_run_id: Schema.NonEmptyString,
  started_at: IsoDateTimeStringSchema
}

const TaskWorkRunningEventSchema = event(SERVER_EVENT_TYPE.taskWorkChanged, {
  ...taskWorkEventFields,
  state: Schema.Literal("running"),
  phase: Schema.Literals(ACTIVE_RUN_STATUSES),
  ended_at: Schema.Null,
  outcome: Schema.Null
})

const TaskWorkEndedEventSchema = event(SERVER_EVENT_TYPE.taskWorkChanged, {
  ...taskWorkEventFields,
  state: Schema.Literal("ended"),
  phase: Schema.Literal("ended"),
  ended_at: IsoDateTimeStringSchema,
  outcome: Schema.Literals(["finished", "failed", "stopped"] as const)
})

export const TaskWorkChangedEventSchema = Schema.Union([
  TaskWorkRunningEventSchema,
  TaskWorkEndedEventSchema
])

const lifecycleFeedSchemas = [
  AutomationProgressEventSchema,
  AutomationFinishedEventSchema,
  RecordToldEventSchema,
  SessionCreatedEventSchema,
  SessionActivityEventSchema,
  ChatInputCommittedEventSchema,
  SessionBlockingWorkEventSchema,
  NavigationRequestedEventSchema,
  McpServerChangedEventSchema,
  EntityChangedEventSchema,
  WorkChangedEventSchema,
  TaskProposalChangedEventSchema,
  FocusChoiceChangedEventSchema,
  TaskWorkChangedEventSchema,
  TaskVisibilityChangedEventSchema,
  QuestionChangedEventSchema
] as const

const LifecycleFeedBodySchema = Schema.Union(lifecycleFeedSchemas)
export type LifecycleFeedBody = typeof LifecycleFeedBodySchema.Type

const automationEventSchemas = [
  ...lifecycleFeedSchemas,
  StreamKeepaliveEventSchema,
  StreamResetEventSchema
] as const

export const AutomationEventSchema = Schema.Union(automationEventSchemas)

const FramedLifecycleFeedEventSchema = LifecycleFeedBodySchema.pipe(
  Schema.refine((ev): ev is Framed<LifecycleFeedBody, EventFrame> => isEventFrame(ev), {
    message: "lifecycle events must carry seq, timestamp and replay"
  })
)

const serverEventSchemas = [
  ChatServerEventSchema,
  FramedLifecycleFeedEventSchema,
  StreamResetEventSchema
] as const

export const ServerEventSchema = Schema.Union(serverEventSchemas)

export const SERVER_EVENT_TYPES: ReadonlySet<string> = eventTypeLiterals(serverEventSchemas)

export const isKnownServerEventType = (type: string): boolean => SERVER_EVENT_TYPES.has(type)

export type StreamResetEvent = typeof StreamResetEventSchema.Type
export type AutomationProgressEvent = typeof AutomationProgressEventSchema.Type
export type AutomationFinishedEvent = typeof AutomationFinishedEventSchema.Type
export type RecordToldStatus = typeof RecordToldStatusSchema.Type
export type RecordToldEvent = typeof RecordToldEventSchema.Type
export type SessionCreatedEvent = typeof SessionCreatedEventSchema.Type
export type SessionActivityEvent = typeof SessionActivityEventSchema.Type
export type ChatInputCommittedEvent = typeof ChatInputCommittedEventSchema.Type
export type SessionBlockingWorkEvent = typeof SessionBlockingWorkEventSchema.Type
export type NavigationMode = typeof NavigationModeSchema.Type
export type NavigationRequestedEvent = typeof NavigationRequestedEventSchema.Type
export type McpServerChangedEvent = typeof McpServerChangedEventSchema.Type
export type EntityKind = typeof EntityKindSchema.Type
export type EntityChangedEvent = typeof EntityChangedEventSchema.Type
export type QuestionChangedEvent = typeof QuestionChangedEventSchema.Type
export type TaskVisibilityChangedEvent = typeof TaskVisibilityChangedEventSchema.Type
export type WorkChangedEvent = typeof WorkChangedEventSchema.Type
export type TaskProposalChangedEvent = typeof TaskProposalChangedEventSchema.Type
export type FocusChoiceChangedEvent = typeof FocusChoiceChangedEventSchema.Type
export type TaskWorkRunningEvent = typeof TaskWorkRunningEventSchema.Type
export type TaskWorkEndedEvent = typeof TaskWorkEndedEventSchema.Type
export type TaskWorkChangedEvent = typeof TaskWorkChangedEventSchema.Type
export type AutomationEvent = typeof AutomationEventSchema.Type
export type ServerEvent = typeof ServerEventSchema.Type
