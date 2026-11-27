import { Schema } from "effect"
import { decoderFor, projectedDecoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../common/routes.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../common/schema.js"
import {
  AutomationListResponseSchema,
  AutomationSchema,
  toAutomation,
  toAutomationList
} from "./projection-schema.js"
import { AutomationRunsResponseSchema } from "./run-schema.js"
import {
  AutomationEventCatalogResponseSchema,
  CreateAutomationInputSchema,
  DeleteAutomationResponseSchema,
  InternalCreateAutomationRequestSchema,
  ResetAutomationSettingInputSchema,
  RunAutomationResponseSchema,
  ToggleAutomationResponseSchema,
  UpdateAutomationInputSchema
} from "./schema.js"

export { parseIntervalMinutes } from "./interval.js"
export * from "./occurrence.js"
export * from "./trigger-schema.js"
export * from "./schema.js"
export * from "./projection-schema.js"
export * from "./run-schema.js"
export * from "./outcome.js"
export * from "./state.js"
export * from "./triggers.js"
export * from "./schedule.js"
export * from "./trigger-merge.js"

const AutomationEventRouteOptionsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("live") }),
  Schema.Struct({ kind: Schema.Literal("after"), afterSeq: NonNegativeIntSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationRunsRouteOptionsSchema = Schema.Struct({
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(200))
})

export type AutomationEventRouteOptions = typeof AutomationEventRouteOptionsSchema.Type
export type AutomationRunsRouteOptions = typeof AutomationRunsRouteOptionsSchema.Type

export const automationDecoders = {
  automation: projectedDecoderFor(AutomationSchema, toAutomation, "Invalid automation response"),
  list: projectedDecoderFor(
    AutomationListResponseSchema,
    toAutomationList,
    "Invalid automation-list response"
  ),
  runs: decoderFor(AutomationRunsResponseSchema, "Invalid automation-runs response"),
  eventCatalog: decoderFor(
    AutomationEventCatalogResponseSchema,
    "Invalid automation event catalog"
  ),
  toggle: decoderFor(ToggleAutomationResponseSchema, "Invalid automation-toggle response"),
  run: decoderFor(RunAutomationResponseSchema, "Invalid automation-run response"),
  deleted: decoderFor(DeleteAutomationResponseSchema, "Invalid automation-delete response")
} as const

const encodeCreateWire = strictEncoderFor(
  InternalCreateAutomationRequestSchema,
  "Invalid create-automation request"
)

export const automationRequests = {
  create: routeFor(
    CreateAutomationInputSchema,
    (input) =>
      encodeCreateWire({
        ...input,
        idempotency_key: globalThis.crypto.randomUUID(),
        idempotency_scope: "global" as const
      }),
    "Invalid create-automation request"
  ),
  update: strictEncoderFor(UpdateAutomationInputSchema, "Invalid update-automation request"),
  reset: strictEncoderFor(ResetAutomationSettingInputSchema, "Invalid reset-automation request")
} as const

const itemRoute = (suffix: string, message: string) =>
  routeFor(routeSegment(), (taskId) => `/automations/${encodeSegment(taskId)}${suffix}`, message)

const runsRoute = routeFor(
  Schema.Struct({ taskId: routeSegment(), options: AutomationRunsRouteOptionsSchema }),
  ({ taskId, options }) =>
    appendSearch(`/automations/${encodeSegment(taskId)}/runs`, [["limit", options.limit]]),
  "Invalid automation-runs route"
)

const runWithEventRoute = routeFor(
  Schema.Struct({ taskId: routeSegment(), runId: PositiveIntSchema }),
  ({ taskId, runId }) => `/automations/${encodeSegment(taskId)}/runs/${runId}/run-with-event`,
  "Invalid automation run-with-event route"
)

export const automationRoutes = {
  collection: "/automations",
  eventCatalog: "/automations/event-catalog",
  events: routeFor(
    AutomationEventRouteOptionsSchema,
    (options) =>
      AutomationEventRouteOptionsSchema.match(options, {
        live: () => "/automations/events",
        after: ({ afterSeq }) => appendSearch("/automations/events", [["after_seq", afterSeq]])
      }),
    "Invalid automation-events route"
  ),
  item: itemRoute("", "Invalid automation route"),
  description: itemRoute("/description/generate", "Invalid automation-description route"),
  runs: (taskId: string, options: AutomationRunsRouteOptions): string =>
    runsRoute({ taskId, options }),
  toggle: itemRoute("/toggle", "Invalid automation-toggle route"),
  run: itemRoute("/run", "Invalid automation-run route"),
  runWithEvent: (taskId: string, runId: number): string => runWithEventRoute({ taskId, runId }),
  reset: itemRoute("/reset", "Invalid automation-reset route")
} as const
