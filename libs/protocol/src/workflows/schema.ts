import { Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  PositiveIntSchema,
  RuntimeRunStatusSchema,
  withExtras
} from "../common/schema.js"
import { routeSegment } from "../common/routes.js"
import { WORKFLOW_STATUS } from "./status.js"

export const WORKFLOW_EFFECT = {
  none: "none",
  no_op: "no_op",
  applied: "applied",
  unknown: "unknown"
} as const

export const WORKFLOW_ERROR_CODE = {
  coordinator_failed: "coordinator_failed",
  agent_failed: "agent_failed",
  schema_invalid: "schema_invalid",
  interrupted: "interrupted",
  cancelled: "cancelled",
  timed_out: "timed_out",
  budget_exhausted: "budget_exhausted",
  conflict: "conflict",
  uncertain_effect: "uncertain_effect",
  storage: "storage",
  internal: "internal"
} as const

export const WORKFLOW_RECOVERY = { none: "none", action: "action" } as const
export const WORKFLOW_PREVIEW = { message: "message", line: "line" } as const
export const SCRIPT_END = { open: "open", ended: "ended" } as const
export const SCRIPT_FAILURE = { none: "none", failed: "failed" } as const
export const AGENT_RUN = { none: "none", run: "run" } as const

const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const SourceRefSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(8_192))

export const WorkflowStatusSchema = Schema.Literals(Object.values(WORKFLOW_STATUS))
const WorkflowEffectDispositionSchema = Schema.Literals(Object.values(WORKFLOW_EFFECT))
const WorkflowErrorCodeSchema = Schema.Literals(Object.values(WORKFLOW_ERROR_CODE))

export const WorkflowSourceRefSchema = withExtras({
  provider: IdentifierSchema,
  kind: IdentifierSchema,
  ref: SourceRefSchema,
  title: Schema.String
})

const WorkflowRecoverySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WORKFLOW_RECOVERY.none) }),
  Schema.Struct({ kind: Schema.Literal(WORKFLOW_RECOVERY.action), text: Schema.String })
])

const WorkflowPreviewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WORKFLOW_PREVIEW.message) }),
  Schema.Struct({ kind: Schema.Literal(WORKFLOW_PREVIEW.line), text: Schema.String })
])

export const WorkflowErrorSchema = withExtras({
  code: WorkflowErrorCodeSchema,
  message: Schema.String,
  retryable: Schema.Boolean,
  recovery: WorkflowRecoverySchema,
  preview: WorkflowPreviewSchema
})

const ScriptEndSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SCRIPT_END.open) }),
  Schema.Struct({ kind: Schema.Literal(SCRIPT_END.ended), at: IsoDateTimeStringSchema })
])

const ScriptFailureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SCRIPT_FAILURE.none) }),
  Schema.Struct({ kind: Schema.Literal(SCRIPT_FAILURE.failed), error: WorkflowErrorSchema })
])

export const ScriptSummarySchema = withExtras({
  workflow_ref: IdentifierSchema,
  version: PositiveIntSchema,
  status: WorkflowStatusSchema,
  attempt: PositiveIntSchema,
  origin_session_ref: IdentifierSchema,
  origin_run_id: IdentifierSchema,
  origin_tool_call_id: IdentifierSchema,
  failure: ScriptFailureSchema,
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema,
  end: ScriptEndSchema
})

const ScriptAgentAttemptSchema = withExtras({
  session_ref: IdentifierSchema,
  tool_call_id: IdentifierSchema,
  run: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(AGENT_RUN.none) }),
    Schema.Struct({
      kind: Schema.Literal(AGENT_RUN.run),
      run_id: IdentifierSchema,
      status: RuntimeRunStatusSchema
    })
  ])
})

const ScriptAgentSchema = withExtras({
  key: IdentifierSchema,
  attempts: Schema.Array(ScriptAgentAttemptSchema),
  label: Schema.String,
  mode: Schema.Literals(["research", "code", "work", "unrecorded"] as const),
  status: Schema.Literals(["running", "completed", "failed"] as const),
  session_ref: IdentifierSchema
})

const ScriptExecutionSchema = withExtras({
  attempt: PositiveIntSchema,
  data: Schema.Record(Schema.String, Schema.Unknown)
})

export const ScriptDetailSchema = withExtras({
  script: ScriptSummarySchema,
  agents: Schema.Array(ScriptAgentSchema),
  executions: Schema.Array(ScriptExecutionSchema)
})

export const WorkflowRefSchema = routeSegment()

export const ScriptOwnerQuerySchema = Schema.Struct({
  session_id: Schema.NonEmptyString.check(Schema.isMaxLength(512))
})

export const ScriptRetryRequestSchema = Schema.Struct({
  expected_version: PositiveIntSchema
})

export const WorkflowRouteTargetSchema = Schema.Struct({
  workflowRef: WorkflowRefSchema,
  sessionId: routeSegment()
})

export type WorkflowEffectDisposition = typeof WorkflowEffectDispositionSchema.Type
export type WorkflowErrorCode = typeof WorkflowErrorCodeSchema.Type
export type WorkflowSourceRef = typeof WorkflowSourceRefSchema.Type
export type WorkflowRecovery = typeof WorkflowRecoverySchema.Type
export type WorkflowPreview = typeof WorkflowPreviewSchema.Type
export type WorkflowError = typeof WorkflowErrorSchema.Type
export type ScriptEnd = typeof ScriptEndSchema.Type
export type ScriptFailure = typeof ScriptFailureSchema.Type
export type ScriptSummary = typeof ScriptSummarySchema.Type
export type ScriptAgentAttempt = typeof ScriptAgentAttemptSchema.Type
export type ScriptAgent = typeof ScriptAgentSchema.Type
export type ScriptExecution = typeof ScriptExecutionSchema.Type
export type ScriptDetail = typeof ScriptDetailSchema.Type
export type WorkflowRouteTarget = typeof WorkflowRouteTargetSchema.Type
export type ScriptRetryRequest = typeof ScriptRetryRequestSchema.Type

export const NO_RECOVERY: WorkflowRecovery = { kind: WORKFLOW_RECOVERY.none }
export const MESSAGE_PREVIEW: WorkflowPreview = { kind: WORKFLOW_PREVIEW.message }
export const recoverBy = (text: string): WorkflowRecovery => ({
  kind: WORKFLOW_RECOVERY.action,
  text
})
