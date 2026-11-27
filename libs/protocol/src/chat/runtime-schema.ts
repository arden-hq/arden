import { Schema } from "effect"
import { RuleSavedInSchema } from "../runs/questions.js"
import { ConnectionActionSchema, ConnectionStateSchema, withExtras } from "../common/schema.js"
import { ApprovalActionsDescriptorSchema } from "./approvals.js"
import {
  ApprovalAskerSchema,
  ApprovalCardSchema,
  ApprovalDiffSchema,
  ApprovalGrantFolderSchema,
  ApprovalPreviewSchema,
  ConnectionAccountSchema
} from "./approval-fields-schema.js"

export const RUNTIME_RUN = { idle: "idle", active: "active" } as const

export const RuntimeApprovalSnapshotSchema = withExtras({
  tool_id: Schema.String,
  source: Schema.Literals(["run", "deferred"] as const),
  tool_name: Schema.String,
  preview: ApprovalPreviewSchema,
  diff: ApprovalDiffSchema,
  status: Schema.Literal("pending"),
  requested_at: Schema.String,
  run_id: Schema.String,
  session_id: Schema.String,
  action: Schema.String,
  rule_places: Schema.Array(RuleSavedInSchema),
  can_attach_folder_to_space: Schema.Boolean,
  grant_folder: ApprovalGrantFolderSchema,
  card: ApprovalCardSchema,
  asker: ApprovalAskerSchema,
  actions: ApprovalActionsDescriptorSchema
})

export const RuntimeConnectionSnapshotSchema = withExtras({
  tool_id: Schema.String,
  run_id: Schema.String,
  session_id: Schema.String,
  integration_id: Schema.String,
  connection_id: Schema.String,
  label: Schema.String,
  reason: ConnectionStateSchema,
  detail: Schema.String,
  capability: Schema.String,
  action: ConnectionActionSchema,
  settings_tab: Schema.String,
  required_scopes: Schema.Array(Schema.String),
  source: Schema.Literals(["recovery", "suggestion"] as const),
  decision_delivery: Schema.Literals(["blocking", "deferred"] as const),
  account: ConnectionAccountSchema
})

export const ActiveRunSnapshotSchema = withExtras({
  run_id: Schema.String,
  turn_id: Schema.NonEmptyString,
  status: Schema.String,
  started_at: Schema.String,
  updated_at: Schema.String,
  checkpoint_seq: Schema.Int,
  latest_event_seq: Schema.Int,
  pending_approvals: Schema.Array(RuntimeApprovalSnapshotSchema),
  pending_connections: Schema.Array(RuntimeConnectionSnapshotSchema),
  waiting_tool_call_ids: Schema.Array(Schema.String)
})

const RuntimeRunSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUNTIME_RUN.idle) }),
  Schema.Struct({ kind: Schema.Literal(RUNTIME_RUN.active), run: ActiveRunSnapshotSchema })
])

export const SessionRuntimeSnapshotSchema = withExtras({
  session_id: Schema.String,
  latest_event_seq: Schema.Int,
  checkpoint_seq: Schema.Int,
  active_run: RuntimeRunSchema,
  blocking_work: Schema.Boolean,
  pending_approvals: Schema.Array(RuntimeApprovalSnapshotSchema),
  pending_connections: Schema.Array(RuntimeConnectionSnapshotSchema)
})

export type RuntimeApprovalSnapshot = typeof RuntimeApprovalSnapshotSchema.Type
export type RuntimeConnectionSnapshot = typeof RuntimeConnectionSnapshotSchema.Type
export type ActiveRunSnapshot = typeof ActiveRunSnapshotSchema.Type
export type RuntimeRun = typeof RuntimeRunSchema.Type
export type SessionRuntimeSnapshot = typeof SessionRuntimeSnapshotSchema.Type

export * from "./approval-fields-schema.js"
