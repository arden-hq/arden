import { Schema } from "effect"
import {
  ApprovalAskerSchema,
  ApprovalCardSchema,
  ApprovalDiffSchema,
  ApprovalGrantFolderSchema,
  ApprovalPreviewSchema
} from "../chat/approval-fields-schema.js"
import { ApprovalActionsDescriptorSchema } from "../chat/approvals.js"
import { RuntimeConnectionSnapshotSchema } from "../chat/schema.js"
import { IsoDateTimeStringSchema, withExtras } from "../common/schema.js"
import { RuleSavedInSchema } from "./questions.js"

export const APPROVAL_TEXT = { none: "none", text: "text" } as const
export const INTEGRATION_CONNECTION_APPROVAL = "integration_connection"
export const APPROVAL_CONNECTION = { none: "none", connection: "connection" } as const
export const DECISION_DELIVERY = { blocking: "blocking", deferred: "deferred" } as const

const ApprovalTextSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_TEXT.none) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_TEXT.text), text: Schema.String })
])

const DecisionDeliverySchema = Schema.Literals(Object.values(DECISION_DELIVERY))

const ApprovalConnectionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_CONNECTION.none) }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CONNECTION.connection),
    connection: RuntimeConnectionSnapshotSchema
  })
])

export const runApprovalFields = {
  at: IsoDateTimeStringSchema,
  run_id: Schema.String,
  session_id: Schema.String,
  destination_session_id: Schema.String,
  asker: ApprovalAskerSchema,
  tool_call_id: Schema.String,
  decision_delivery: DecisionDeliverySchema,
  kind: Schema.String,
  connection: ApprovalConnectionSchema,
  tool_name: Schema.String,
  action: Schema.String,
  preview: ApprovalPreviewSchema,
  description: ApprovalTextSchema,
  detail: ApprovalTextSchema,
  subject: ApprovalTextSchema,
  card: ApprovalCardSchema,
  diff: ApprovalDiffSchema,
  rule_places: Schema.Array(RuleSavedInSchema),
  can_attach_folder_to_space: Schema.Boolean,
  grant_folder: ApprovalGrantFolderSchema,
  actions: ApprovalActionsDescriptorSchema
} as const

const RunApprovalSchema = withExtras(runApprovalFields)

export type RunApprovalText = typeof ApprovalTextSchema.Type
export type DecisionDelivery = typeof DecisionDeliverySchema.Type
export type RunApprovalConnection = typeof ApprovalConnectionSchema.Type
export type RunApproval = typeof RunApprovalSchema.Type

export const isConnectionApproval = (approval: Pick<RunApproval, "kind">): boolean =>
  approval.kind === INTEGRATION_CONNECTION_APPROVAL

export const checkRunApprovalConnection = (
  approval: Pick<RunApproval, "kind" | "connection" | "run_id" | "tool_call_id">
): string | undefined => {
  const connection = approval.connection
  if (!isConnectionApproval(approval))
    return connection.kind === APPROVAL_CONNECTION.none
      ? undefined
      : "Only a connection decision may carry connection details"
  if (connection.kind === APPROVAL_CONNECTION.none) return "Connection details are required"
  return connection.connection.run_id === approval.run_id &&
    connection.connection.tool_id === approval.tool_call_id
    ? undefined
    : "Connection address must match its approval"
}
