import { decoderFor, routeFor } from "../common/boundary.js"
import { appendSearch, encodeSegment } from "../common/routes.js"
import { ScriptDetailSchema, WorkflowRouteTargetSchema } from "./schema.js"

export * from "./schema.js"
export * from "./status.js"

const scriptRoute = (action: "" | "/retry" | "/cancel", message: string) =>
  routeFor(
    WorkflowRouteTargetSchema,
    ({ workflowRef, sessionId }) =>
      appendSearch(`/scripts/${encodeSegment(workflowRef)}${action}`, [["session_id", sessionId]]),
    message
  )

export const scriptRoutes = {
  item: scriptRoute("", "Invalid script route"),
  retry: scriptRoute("/retry", "Invalid script-retry route"),
  cancel: scriptRoute("/cancel", "Invalid script-cancel route")
} as const

export const workflowDecoders = {
  script: decoderFor(ScriptDetailSchema, "Invalid script detail")
} as const
