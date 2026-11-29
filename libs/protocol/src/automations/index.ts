import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../common/routes.js"
import { AutomationListSchema, AutomationSchema } from "./projection-schema.js"
import { AutomationRunListSchema } from "./run-schema.js"
import {
  AutomationEventCatalogSchema,
  DeleteAutomationResponseSchema,
  RunAutomationResponseSchema,
  ToggleAutomationResponseSchema,
  type CreateAutomationInput,
  InternalCreateAutomationRequestSchema,
  ResetAutomationSettingInputSchema,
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

type AutomationEventRouteOptions =
  | { readonly kind: "live" }
  | { readonly kind: "after"; readonly afterSeq: number }

export interface AutomationRunsRouteOptions {
  readonly limit: number
}

export const automationDecoders = {
  automation: decoderFor(AutomationSchema, "Invalid automation"),
  list: decoderFor(AutomationListSchema, "Invalid automation list"),
  runs: decoderFor(AutomationRunListSchema, "Invalid automation runs"),
  eventCatalog: decoderFor(AutomationEventCatalogSchema, "Invalid automation event catalog"),
  toggled: decoderFor(ToggleAutomationResponseSchema, "Invalid automation toggle"),
  started: decoderFor(RunAutomationResponseSchema, "Invalid automation run"),
  deleted: decoderFor(DeleteAutomationResponseSchema, "Invalid automation deletion")
} as const

const encodeCreateWire = strictEncoderFor(
  InternalCreateAutomationRequestSchema,
  "Invalid create-automation request"
)

export const automationRequests = {
  create: (input: CreateAutomationInput): string =>
    encodeCreateWire({
      ...input,
      idempotency_key: globalThis.crypto.randomUUID(),
      idempotency_scope: "global"
    }),
  update: strictEncoderFor(UpdateAutomationInputSchema, "Invalid update-automation request"),
  reset: strictEncoderFor(ResetAutomationSettingInputSchema, "Invalid reset-automation request")
} as const

const itemPath = routeFor(
  routeSegment(),
  (taskId) => `/automations/${encodeSegment(taskId)}`,
  "Invalid automation route"
)

const itemRoute =
  (suffix: string) =>
  (taskId: string): string =>
    `${itemPath(taskId)}${suffix}`

export const automationRoutes = {
  collection: "/automations",
  eventCatalog: "/automations/event-catalog",
  events: (options: AutomationEventRouteOptions): string =>
    options.kind === "live"
      ? "/automations/events"
      : appendSearch("/automations/events", [["after_seq", options.afterSeq]]),
  item: itemRoute(""),
  description: itemRoute("/description/generate"),
  runs: (taskId: string, options: AutomationRunsRouteOptions): string =>
    appendSearch(`${itemPath(taskId)}/runs`, [["limit", options.limit]]),
  toggle: itemRoute("/toggle"),
  run: itemRoute("/run"),
  runWithEvent: (taskId: string, runId: number): string =>
    `${itemPath(taskId)}/runs/${runId}/run-with-event`,
  reset: itemRoute("/reset")
} as const
