import { Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  AppSettingsTabIdSchema,
  AppSettingsTargetIdSchema,
  RuntimeRunStatusSchema,
  TodoStatusSchema
} from "../common/schema.js"
import { ComputerStepSchema } from "../computer/schema.js"
import {
  ScriptAgentAttemptSchema,
  ScriptAgentModeSchema,
  ScriptAgentStatusSchema
} from "../workflows/schema.js"
import { WorkflowStatusSchema } from "../workflows/schema.js"
import { CapabilityProposalSchema } from "./capability-proposal.js"
import { ChangeEvidenceSchema } from "./change-evidence.js"
import { AgentModeSchema } from "./child-agent.js"
import { ChatUpdateSchema, CommunicationEnvelopeSchema } from "./communication-schema.js"
import { GmailSendReceiptSchema } from "./gmail-receipt.js"
import {
  ChatSentFromSchema,
  ConnectionArrivalSchema,
  TEXT_PHASE
} from "./history-message-schema.js"
import { TurnToolCallCountSchema } from "./history-page-schema.js"
import { AgentResultSchema, InteractionSenderSchema } from "./interaction.js"
import { MessageReactionSchema } from "./reactions.js"

export const TRANSCRIPT_ROLE = {
  user: "user",
  automation: "automation",
  assistant: "assistant",
  reasoning: "reasoning",
  activity: "activity",
  todo: "todo",
  status: "status",
  error: "error"
} as const

export type TranscriptRole = (typeof TRANSCRIPT_ROLE)[keyof typeof TRANSCRIPT_ROLE]

const nullable = <S extends Schema.Top>(schema: S) => Schema.Union([schema, Schema.Null])

const NullableString = nullable(Schema.String)
const NullableBoolean = nullable(Schema.Boolean)

export const TranscriptWorkAuthoritySchema = Schema.Union([
  Schema.Struct({ known: Schema.Literal(false) }),
  Schema.Struct({ known: Schema.Literal(true), before: NullableString })
])
export type TranscriptWorkAuthority = typeof TranscriptWorkAuthoritySchema.Type

export const TranscriptTurnMetaSchema = Schema.Struct({
  startedAt: Schema.Number,
  endedAt: nullable(Schema.Number),
  durationMs: nullable(Schema.Number),
  hasWork: Schema.Boolean,
  hasToolWork: Schema.Boolean,
  toolCalls: Schema.Array(TurnToolCallCountSchema),
  workBefore: TranscriptWorkAuthoritySchema
})
export type TranscriptTurnMeta = typeof TranscriptTurnMetaSchema.Type

export const TranscriptUiImageSchema = Schema.Struct({
  mediaType: Schema.Literals(["image/png", "image/jpeg"] as const),
  data: Schema.String
})
export type TranscriptUiImage = typeof TranscriptUiImageSchema.Type

export const TranscriptReplyContextSchema = Schema.Struct({
  messageId: Schema.String,
  role: Schema.Literals([ROLE.user, ROLE.assistant] as const),
  content: Schema.String
})
export type TranscriptReplyContext = typeof TranscriptReplyContextSchema.Type

const TranscriptSourceSchema = Schema.Struct({
  turnId: NullableString,
  sourceIndex: nullable(Schema.Number),
  sourcePartIndex: nullable(Schema.Number),
  sourceMessageId: NullableString,
  suppressEntryMotion: Schema.Boolean
})
export type TranscriptSource = typeof TranscriptSourceSchema.Type

export const TranscriptTodoListSchema = Schema.Struct({
  items: Schema.Array(Schema.Struct({ content: Schema.String, status: TodoStatusSchema })),
  explanation: NullableString
})
export type TranscriptTodoList = typeof TranscriptTodoListSchema.Type

export const TranscriptChildAgentRefSchema = Schema.Struct({
  sessionRef: Schema.String,
  mode: AgentModeSchema,
  childRunId: Schema.String,
  childSessionId: Schema.String,
  status: Schema.String
})
export type TranscriptChildAgentRef = typeof TranscriptChildAgentRefSchema.Type

export const TranscriptSourceRefSchema = Schema.Struct({
  provider: Schema.String,
  kind: Schema.String,
  ref: Schema.String,
  title: Schema.String
})
export type TranscriptSourceRef = typeof TranscriptSourceRefSchema.Type

export const TranscriptHistoryAddressSchema = Schema.Struct({
  sessionId: Schema.String,
  turnId: Schema.String,
  toolCallId: Schema.String
})
export type TranscriptHistoryAddress = typeof TranscriptHistoryAddressSchema.Type

export const TranscriptApprovalEditSchema = Schema.Struct({
  field: Schema.String,
  label: Schema.String,
  from: Schema.String,
  to: Schema.String
})
export type TranscriptApprovalEdit = typeof TranscriptApprovalEditSchema.Type

const ApprovalDecisionSchema = Schema.Literals(["approved", "rejected"] as const)

export const TranscriptToolApprovalFactSchema = Schema.Union([
  Schema.Struct({
    by: Schema.Literal("user"),
    decision: ApprovalDecisionSchema,
    feedback: NullableString,
    edits: Schema.Array(TranscriptApprovalEditSchema)
  }),
  Schema.Struct({
    by: Schema.Literals(["mode", "helper"] as const),
    decision: ApprovalDecisionSchema
  })
])
export type TranscriptToolApprovalFact = typeof TranscriptToolApprovalFactSchema.Type

export const TranscriptMailSendProofSchema = Schema.Struct({
  receipt: GmailSendReceiptSchema,
  accountRef: NullableString
})
export type TranscriptMailSendProof = typeof TranscriptMailSendProofSchema.Type

export const TranscriptMailDraftSavedSchema = Schema.Struct({ account: Schema.String })
export type TranscriptMailDraftSaved = typeof TranscriptMailDraftSavedSchema.Type

export const TranscriptAutomationCreatedSchema = Schema.Struct({
  automationRef: Schema.String,
  name: Schema.String,
  nextRunAt: NullableString
})
export type TranscriptAutomationCreated = typeof TranscriptAutomationCreatedSchema.Type

export const TranscriptCardPaymentSchema = Schema.Struct({
  card: Schema.String,
  amount: Schema.String,
  shop: Schema.String
})
export type TranscriptCardPayment = typeof TranscriptCardPaymentSchema.Type

export const TranscriptChatSentSchema = Schema.Struct({
  sessionRef: Schema.String,
  name: Schema.String
})
export type TranscriptChatSent = typeof TranscriptChatSentSchema.Type

export const TranscriptDestinationRefSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("home") }),
  Schema.Struct({ kind: Schema.Literal("space"), space_id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("automation"), automation_ref: NullableString }),
  Schema.Struct({ kind: Schema.Literal("task"), item_id: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("task_file"),
    item_id: Schema.String,
    attachment_id: Schema.Number
  }),
  Schema.Struct({
    kind: Schema.Literal("session"),
    session_ref: Schema.String,
    turn_id: NullableString
  }),
  Schema.Struct({ kind: Schema.Literal("memory"), path: NullableString }),
  Schema.Struct({
    kind: Schema.Literal("settings"),
    tab: AppSettingsTabIdSchema,
    target: AppSettingsTargetIdSchema
  }),
  Schema.Struct({
    kind: Schema.Literal("settings"),
    tab: nullable(AppSettingsTabIdSchema)
  })
])
export type TranscriptDestinationRef = typeof TranscriptDestinationRefSchema.Type

export const TranscriptNavigationRequestSchema = Schema.Struct({
  destination: TranscriptDestinationRefSchema,
  label: Schema.String
})
export type TranscriptNavigationRequest = typeof TranscriptNavigationRequestSchema.Type

const TraceStatusSchema = ScriptAgentStatusSchema
const TraceToolStatusSchema = Schema.Literals([
  "running",
  "waiting",
  "completed",
  "failed"
] as const)

export const TranscriptCodeModeTraceToolSchema = Schema.Struct({
  toolCallId: Schema.String,
  name: Schema.String,
  status: TraceToolStatusSchema,
  changesState: Schema.Boolean,
  args: Schema.Record(Schema.String, Schema.Unknown),
  preview: NullableString,
  changeEvidence: nullable(ChangeEvidenceSchema)
})
export type TranscriptCodeModeTraceTool = typeof TranscriptCodeModeTraceToolSchema.Type

export const TranscriptCodeModeDeliverableSchema = Schema.Struct({
  ref: Schema.String,
  title: Schema.String,
  preview: Schema.String,
  bytes: Schema.Number,
  lines: Schema.Number
})
export type TranscriptCodeModeDeliverable = typeof TranscriptCodeModeDeliverableSchema.Type

export const TranscriptCodeModeSubcallsSchema = Schema.Struct({
  active: Schema.Number,
  completed: Schema.Number,
  failed: Schema.Number
})
export type TranscriptCodeModeSubcalls = typeof TranscriptCodeModeSubcallsSchema.Type

export const TranscriptCodeModeTraceAgentSchema = Schema.Struct({
  key: NullableString,
  sessionRef: NullableString,
  runId: NullableString,
  reusedToolCallId: NullableString,
  attempts: Schema.Array(ScriptAgentAttemptSchema),
  executionStatus: nullable(
    Schema.Union([
      RuntimeRunStatusSchema,
      Schema.Literals(["invalid_output", "unavailable"] as const)
    ])
  ),
  index: Schema.Number,
  label: Schema.String,
  mode: ScriptAgentModeSchema,
  status: TraceStatusSchema
})
export type TranscriptCodeModeTraceAgent = typeof TranscriptCodeModeTraceAgentSchema.Type

export const TranscriptDetachedScriptSchema = Schema.Struct({
  workflowRef: Schema.String,
  version: Schema.Number,
  attempt: Schema.Number,
  status: WorkflowStatusSchema
})
export type TranscriptDetachedScript = typeof TranscriptDetachedScriptSchema.Type

export const TranscriptCodeModeTraceSchema = Schema.Struct({
  phases: Schema.Array(Schema.String),
  tools: Schema.Array(TranscriptCodeModeTraceToolSchema),
  agents: Schema.Array(TranscriptCodeModeTraceAgentSchema),
  detached: nullable(TranscriptDetachedScriptSchema),
  deliverables: Schema.Array(TranscriptCodeModeDeliverableSchema),
  subcalls: nullable(TranscriptCodeModeSubcallsSchema),
  replReset: NullableString
})
export type TranscriptCodeModeTrace = typeof TranscriptCodeModeTraceSchema.Type

export const TranscriptActivityItemStatusSchema = Schema.Literals(["ongoing", "executed"] as const)
export type TranscriptActivityItemStatus = typeof TranscriptActivityItemStatusSchema.Type
export const TranscriptActivityItemPresentationSchema = Schema.Literals([
  "work",
  "conversation",
  "status"
] as const)
export type TranscriptActivityItemPresentation =
  typeof TranscriptActivityItemPresentationSchema.Type
export const TranscriptActivityItemTaskStatusSchema = Schema.Literals([
  "running",
  "failed",
  "cancelled",
  "interrupted",
  "completed"
] as const)
export type TranscriptActivityItemTaskStatus = typeof TranscriptActivityItemTaskStatusSchema.Type
export const TranscriptActivityLabelSchema = Schema.Literals([
  "Calling",
  "Called",
  "Stopped"
] as const)
export type TranscriptActivityLabel = typeof TranscriptActivityLabelSchema.Type

const activityItemFields = {
  id: Schema.String,
  presentation: nullable(TranscriptActivityItemPresentationSchema),
  toolCallId: NullableString,
  toolExecution: nullable(Schema.Literals(["runtime", "provider"] as const)),
  kind: Schema.String,
  displayName: NullableString,
  displayTitle: NullableString,
  icon: NullableString,
  noun: NullableString,
  source: NullableString,
  target: Schema.String,
  args: NullableString,
  result: NullableString,
  preview: NullableString,
  compact: NullableBoolean,
  historyAddress: nullable(TranscriptHistoryAddressSchema),
  liveOutput: NullableString,
  liveOutputTruncated: NullableBoolean,
  status: TranscriptActivityItemStatusSchema,
  waiting: NullableBoolean,
  startedAt: nullable(Schema.Number),
  runId: NullableString,
  parentToolId: NullableString,
  error: NullableBoolean,
  retryable: NullableBoolean,
  durationMs: nullable(Schema.Number),
  sourceRefs: Schema.Array(TranscriptSourceRefSchema),
  capabilityProposal: nullable(CapabilityProposalSchema),
  navigationRequest: nullable(TranscriptNavigationRequestSchema),
  chatSent: nullable(TranscriptChatSentSchema),
  changeEvidence: nullable(ChangeEvidenceSchema),
  approval: nullable(TranscriptToolApprovalFactSchema),
  mailSent: nullable(TranscriptMailSendProofSchema),
  mailDraft: nullable(TranscriptMailDraftSavedSchema),
  computerStep: nullable(ComputerStepSchema),
  automationCreated: nullable(TranscriptAutomationCreatedSchema),
  cardPayment: nullable(TranscriptCardPaymentSchema),
  codeModeCalls: nullable(Schema.Array(Schema.String)),
  codeModeTrace: nullable(TranscriptCodeModeTraceSchema)
}

export const TranscriptToolCallItemSchema = Schema.Struct({
  ...activityItemFields,
  semanticKind: Schema.Null
})
export type TranscriptToolCallItem = typeof TranscriptToolCallItemSchema.Type
export const TranscriptAgentCallItemSchema = Schema.Struct({
  ...activityItemFields,
  semanticKind: Schema.Literal("agent"),
  childAgent: nullable(TranscriptChildAgentRefSchema),
  taskStatus: nullable(TranscriptActivityItemTaskStatusSchema)
})
export type TranscriptAgentCallItem = typeof TranscriptAgentCallItemSchema.Type
export const TranscriptScriptCallItemSchema = Schema.Struct({
  ...activityItemFields,
  semanticKind: Schema.Literal("code")
})
export type TranscriptScriptCallItem = typeof TranscriptScriptCallItemSchema.Type
export const TranscriptActivityItemSchema = Schema.Union([
  TranscriptToolCallItemSchema,
  TranscriptAgentCallItemSchema,
  TranscriptScriptCallItemSchema
])
export type TranscriptActivityItem = typeof TranscriptActivityItemSchema.Type

export const TranscriptActivityStateSchema = Schema.Struct({
  items: Schema.Array(TranscriptActivityItemSchema),
  label: TranscriptActivityLabelSchema,
  done: Schema.Boolean
})
export type TranscriptActivityState = typeof TranscriptActivityStateSchema.Type

const rowBaseFields = {
  ...TranscriptSourceSchema.fields,
  id: Schema.String,
  content: Schema.String,
  turn: nullable(TranscriptTurnMetaSchema)
}
const promptFields = {
  replyTo: nullable(Schema.Array(TranscriptReplyContextSchema)),
  sentFrom: nullable(ChatSentFromSchema),
  images: Schema.Array(TranscriptUiImageSchema),
  sender: nullable(InteractionSenderSchema),
  startsTurn: Schema.Boolean
}

export const TranscriptUserRowSchema = Schema.Struct({
  ...rowBaseFields,
  ...promptFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.user),
  agentResult: nullable(AgentResultSchema),
  communication: nullable(CommunicationEnvelopeSchema),
  update: nullable(ChatUpdateSchema),
  questionAnswerId: NullableString,
  continuesWork: Schema.Boolean,
  connection: nullable(ConnectionArrivalSchema),
  fromChat: nullable(Schema.Struct({ sessionId: Schema.String, sessionRef: Schema.String })),
  forwardedFrom: nullable(
    Schema.Struct({
      sessionId: Schema.String,
      sessionRef: Schema.String,
      messageId: Schema.String
    })
  ),
  turnShell: Schema.Boolean,
  reactions: Schema.Array(MessageReactionSchema)
})
export type TranscriptUserRow = typeof TranscriptUserRowSchema.Type

export const TranscriptAutomationRowSchema = Schema.Struct({
  ...rowBaseFields,
  ...promptFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.automation),
  automation: Schema.Struct({
    taskId: Schema.String,
    name: Schema.String,
    prompt: Schema.String,
    contextMode: Schema.Literals(["fresh", "continue", "fork"] as const)
  })
})
export type TranscriptAutomationRow = typeof TranscriptAutomationRowSchema.Type

export const TranscriptAssistantRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.assistant),
  replyTo: nullable(Schema.Array(TranscriptReplyContextSchema)),
  assistantPhase: nullable(
    Schema.Literals([TEXT_PHASE.commentary, TEXT_PHASE.finalAnswer] as const)
  ),
  replacesAnswer: Schema.Boolean,
  beingFixed: Schema.Boolean,
  reactionMessageId: NullableString,
  reactions: Schema.Array(MessageReactionSchema),
  singleBubble: Schema.Boolean
})
export type TranscriptAssistantRow = typeof TranscriptAssistantRowSchema.Type

export const TranscriptReasoningRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.reasoning)
})
export type TranscriptReasoningRow = typeof TranscriptReasoningRowSchema.Type

export const TranscriptActivityRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.activity),
  activity: TranscriptActivityStateSchema
})
export type TranscriptActivityRow = typeof TranscriptActivityRowSchema.Type

export const TranscriptTodoRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.todo),
  todo: TranscriptTodoListSchema
})
export type TranscriptTodoRow = typeof TranscriptTodoRowSchema.Type

export const TranscriptStatusRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.status)
})
export type TranscriptStatusRow = typeof TranscriptStatusRowSchema.Type

export const TranscriptErrorRowSchema = Schema.Struct({
  ...rowBaseFields,
  role: Schema.Literal(TRANSCRIPT_ROLE.error),
  detail: NullableString,
  retryable: Schema.Boolean
})
export type TranscriptErrorRow = typeof TranscriptErrorRowSchema.Type

export const TranscriptRowSchema = Schema.Union([
  TranscriptUserRowSchema,
  TranscriptAutomationRowSchema,
  TranscriptAssistantRowSchema,
  TranscriptReasoningRowSchema,
  TranscriptActivityRowSchema,
  TranscriptTodoRowSchema,
  TranscriptStatusRowSchema,
  TranscriptErrorRowSchema
])
export type TranscriptRow = typeof TranscriptRowSchema.Type

export const CanonicalTranscriptSchema = Schema.Struct({
  rows: Schema.Array(TranscriptRowSchema),
  active_activity_id: NullableString
})
export type CanonicalTranscript = typeof CanonicalTranscriptSchema.Type

export const CANONICAL_TURN_WORK = { none: "none", projected: "projected" } as const
export const CanonicalTurnWorkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CANONICAL_TURN_WORK.none) }),
  Schema.Struct({
    kind: Schema.Literal(CANONICAL_TURN_WORK.projected),
    rows: Schema.Array(TranscriptRowSchema)
  })
])
export type CanonicalTurnWork = typeof CanonicalTurnWorkSchema.Type
