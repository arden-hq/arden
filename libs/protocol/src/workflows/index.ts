import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment } from "../common/routes.js"
import {
  ScriptDetailSchema,
  ScriptRetryRequestSchema,
  ScriptSummarySchema,
  WorkflowRouteTargetSchema
} from "./schema.js"

export * from "./schema.js"
export * from "./status.js"

const scriptRoute = (action: "" | "/retry" | "/cancel", message: string) =>
  routeFor(
    WorkflowRouteTargetSchema,
    ({ workflowRef, sessionId }) =>
      appendSearch(`/scripts/${encodeSegment(workflowRef)}${action}`, [["session_id", sessionId]]),
    message
  )

export const scriptDecoders = {
  detail: decoderFor(ScriptDetailSchema, "Invalid script-detail response"),
  summary: decoderFor(ScriptSummarySchema, "Invalid script response")
} as const

export const scriptRequests = {
  retry: strictEncoderFor(ScriptRetryRequestSchema, "Invalid script-retry request")
} as const

export const scriptRoutes = {
  item: scriptRoute("", "Invalid script route"),
  retry: scriptRoute("/retry", "Invalid script-retry route"),
  cancel: scriptRoute("/cancel", "Invalid script-cancel route")
} as const
