import { Schema } from "effect"
import { withExtras } from "../common/schema.js"
import { APPROVAL_MODES, type ApprovalMode } from "../permissions/modes.js"
import type { PERMISSION_RULE_LIST } from "../permissions/schema.js"
import {
  ChatCaptureViaSchema,
  ChatImageSchema,
  ReplyContextSchema,
  SentFromSchema
} from "./history-message-schema.js"
import { CHAT_REPLY_QUOTES_MAX } from "./schema-fields.js"

export type ChatApprovalMode = ApprovalMode
export type StandingRuleList =
  | typeof PERMISSION_RULE_LIST.space
  | typeof PERMISSION_RULE_LIST.global

export const APPROVAL_REPLY = { none: "none", deny: "deny" } as const
export const REQUESTED_MODE = { current: "current", mode: "mode" } as const
export const CHAT_CAPTURE = { none: "none", capture: "capture" } as const
export const ANSWER_SHAPE = { free: "free", schema: "schema" } as const
export const STANDING_GRANT = { once: "once", standing: "standing" } as const
export const GRANT_LIST = { cardDefault: "default", space: "space", global: "global" } as const
export const TOOL_DECISION = {
  unstated: "unstated",
  denied: "denied",
  approved: "approved"
} as const
export const FOLDER_ATTACH = { keep: "keep", attach: "attach" } as const
export const ARGUMENT_EDITS = { asAsked: "as_asked", edited: "edited" } as const
export const APPROVED_AS = { asAsked: "as_asked", draft: "draft" } as const
export const DECISION_ASKED = { unstated: "unstated", at: "at" } as const
export const RELAY_COMMAND = { none: "none", command: "command" } as const
export const CONNECTION_RESULT = { cardDefault: "default", stated: "stated" } as const
export const CANCEL_TARGET = { run: "run", session: "session" } as const
export const TOOL_APPROVAL_ALTERNATIVE = { draft: "draft" } as const
export type ToolApprovalAlternative =
  (typeof TOOL_APPROVAL_ALTERNATIVE)[keyof typeof TOOL_APPROVAL_ALTERNATIVE]

const JsonObject = Schema.Record(Schema.String, Schema.Json)

export const RequestedApprovalModeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(REQUESTED_MODE.current) }),
  Schema.Struct({
    kind: Schema.Literal(REQUESTED_MODE.mode),
    mode: Schema.Literals(APPROVAL_MODES)
  })
])

export const ChatCaptureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CHAT_CAPTURE.none) }),
  Schema.Struct({ kind: Schema.Literal(CHAT_CAPTURE.capture), via: ChatCaptureViaSchema })
])

export const AnswerShapeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(ANSWER_SHAPE.free) }),
  Schema.Struct({ kind: Schema.Literal(ANSWER_SHAPE.schema), schema: JsonObject })
])

const GrantListSchema = Schema.Literals(Object.values(GRANT_LIST))

const StandingGrantSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STANDING_GRANT.once) }),
  Schema.Struct({ kind: Schema.Literal(STANDING_GRANT.standing), list: GrantListSchema })
])

const ArgumentEditsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(ARGUMENT_EDITS.asAsked) }),
  Schema.Struct({ kind: Schema.Literal(ARGUMENT_EDITS.edited), arguments: JsonObject })
])

const ApprovedAsSchema = Schema.Literals(Object.values(APPROVED_AS))

export const ToolDecisionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOOL_DECISION.unstated), grant: StandingGrantSchema }),
  Schema.Struct({ kind: Schema.Literal(TOOL_DECISION.denied), grant: StandingGrantSchema }),
  Schema.Struct({
    kind: Schema.Literal(TOOL_DECISION.approved),
    grant: StandingGrantSchema,
    folder: Schema.Literals(Object.values(FOLDER_ATTACH)),
    edits: ArgumentEditsSchema,
    as: ApprovedAsSchema
  })
]).check(
  Schema.makeFilter((decision) =>
    decision.kind === TOOL_DECISION.approved &&
    decision.folder === FOLDER_ATTACH.attach &&
    decision.grant.kind === STANDING_GRANT.standing
      ? { path: ["folder"], issue: "cannot be combined with a standing grant" }
      : undefined
  )
)

export const DecisionAskedSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(DECISION_ASKED.unstated) }),
  Schema.Struct({ kind: Schema.Literal(DECISION_ASKED.at), at: Schema.NonEmptyString })
])

export const RelayCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RELAY_COMMAND.none) }),
  Schema.Struct({ kind: Schema.Literal(RELAY_COMMAND.command), id: Schema.NonEmptyString })
])

export const ConnectionResultTextSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONNECTION_RESULT.cardDefault) }),
  Schema.Struct({ kind: Schema.Literal(CONNECTION_RESULT.stated), text: Schema.String })
])

const hasContent = Schema.makeFilter(
  (request: { readonly message: string; readonly images: ReadonlyArray<unknown> }) =>
    request.message.trim().length > 0 || request.images.length > 0
      ? undefined
      : { path: ["message"], issue: "message or images must contain content" }
)

export const ChatRequestSchema = withExtras({
  session_id: Schema.NonEmptyString,
  client_id: Schema.NonEmptyString,
  message: Schema.String,
  images: Schema.Array(ChatImageSchema),
  reply_to: Schema.Array(ReplyContextSchema).check(Schema.isMaxLength(CHAT_REPLY_QUOTES_MAX)),
  approval_reply: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(APPROVAL_REPLY.none) }),
    Schema.Struct({
      kind: Schema.Literal(APPROVAL_REPLY.deny),
      run_id: Schema.NonEmptyString,
      tool_id: Schema.NonEmptyString
    })
  ]),
  approval_mode: RequestedApprovalModeSchema,
  sent_from: SentFromSchema,
  capture: ChatCaptureSchema,
  output_schema: AnswerShapeSchema
}).check(hasContent)

export const ToolResultRequestSchema = withExtras({
  run_id: Schema.String,
  tool_id: Schema.String,
  result: Schema.String,
  decision: ToolDecisionSchema,
  asked: DecisionAskedSchema,
  command: RelayCommandSchema
})

export const ConnectionResultRequestSchema = withExtras({
  run_id: Schema.String,
  tool_id: Schema.String,
  connection_id: Schema.String,
  result: ConnectionResultTextSchema,
  approved: Schema.Boolean
})

export const CancelRequestSchema = Schema.Union([
  withExtras({ kind: Schema.Literal(CANCEL_TARGET.run), run_id: Schema.NonEmptyString }),
  withExtras({
    kind: Schema.Literal(CANCEL_TARGET.session),
    session_id: Schema.NonEmptyString,
    hold_queue: Schema.Boolean
  })
])

export type RequestedApprovalMode = typeof RequestedApprovalModeSchema.Type
export type ChatCapture = typeof ChatCaptureSchema.Type
export type AnswerShape = typeof AnswerShapeSchema.Type
export type GrantList = typeof GrantListSchema.Type
export type StandingGrant = typeof StandingGrantSchema.Type
export type ArgumentEdits = typeof ArgumentEditsSchema.Type
export type ApprovedAs = typeof ApprovedAsSchema.Type
export type ToolDecision = typeof ToolDecisionSchema.Type
export type DecisionAsked = typeof DecisionAskedSchema.Type
export type RelayCommand = typeof RelayCommandSchema.Type
export type ConnectionResultText = typeof ConnectionResultTextSchema.Type
