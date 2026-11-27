import { SERVER_EVENT_TYPE } from "../../common/event-types.js"
import { Schema } from "effect"
import {
  ConnectionActionSchema,
  ConnectionStateSchema,
  event,
  sessionEvent
} from "../../common/schema.js"
import { ApprovalActionsDescriptorSchema } from "../approvals.js"
import {
  ApprovalAskedSchema,
  ApprovalAskerSchema,
  ApprovalCardSchema,
  ApprovalDiffSchema,
  ApprovalGrantFolderSchema,
  ApprovalPreviewSchema,
  ConnectionAccountSchema
} from "../approval-fields-schema.js"
import { RuleSavedInSchema } from "../../runs/questions.js"

export const DECISION_ROUTE_SOURCE = { run: "run", deferred: "deferred" } as const
export type DecisionRouteSource = (typeof DECISION_ROUTE_SOURCE)[keyof typeof DECISION_ROUTE_SOURCE]

const DecisionRouteSchema = Schema.Struct({
  source_kind: Schema.Literals(Object.values(DECISION_ROUTE_SOURCE)),
  source_session_id: Schema.String,
  basis: Schema.Literals([
    "source_v1",
    "agent_delegation_v1",
    "side_outcome_recovery_v1",
    "automation_creator_v1",
    "destination_v1"
  ] as const)
})

export const ApprovalNeededEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.approvalNeeded,
  Schema.String,
  {
    tool_id: Schema.String,
    asked: ApprovalAskedSchema,
    name: Schema.String,
    preview: ApprovalPreviewSchema,
    diff: ApprovalDiffSchema,
    run_id: Schema.String,
    action: Schema.String,
    rule_places: Schema.Array(RuleSavedInSchema),
    can_attach_folder_to_space: Schema.Boolean,
    grant_folder: ApprovalGrantFolderSchema,
    card: ApprovalCardSchema,
    decision_route: DecisionRouteSchema,
    asker: ApprovalAskerSchema,
    actions: ApprovalActionsDescriptorSchema
  }
)

export const ApprovalResolvedEventSchema = event(SERVER_EVENT_TYPE.approvalResolved, {
  run_id: Schema.String,
  tool_id: Schema.String,
  approved: Schema.Boolean,
  decision_route: DecisionRouteSchema
})

export const ConnectionNeededEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.connectionNeeded,
  Schema.String,
  {
    run_id: Schema.String,
    tool_id: Schema.String,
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
    account: ConnectionAccountSchema,
    decision_route: DecisionRouteSchema
  }
)

export const ConnectionResolvedEventSchema = event(SERVER_EVENT_TYPE.connectionResolved, {
  run_id: Schema.String,
  tool_id: Schema.String,
  connection_id: Schema.String,
  approved: Schema.Boolean,
  decision_route: DecisionRouteSchema
})

export const approvalEventSchemas = [
  ApprovalNeededEventSchema,
  ApprovalResolvedEventSchema,
  ConnectionNeededEventSchema,
  ConnectionResolvedEventSchema
] as const

export type DecisionRoute = typeof DecisionRouteSchema.Type
export type ApprovalNeededEvent = typeof ApprovalNeededEventSchema.Type
export type ApprovalResolvedEvent = typeof ApprovalResolvedEventSchema.Type
export type ConnectionNeededEvent = typeof ConnectionNeededEventSchema.Type
export type ConnectionResolvedEvent = typeof ConnectionResolvedEventSchema.Type
export type ApprovalEvent = (typeof approvalEventSchemas)[number]["Type"]
