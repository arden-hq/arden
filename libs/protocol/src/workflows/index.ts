import { decoderFor, routeFor } from "../common/boundary.js"
import { appendSearch, encodeSegment } from "../common/routes.js"
import { ScriptDetailSchema, WorkflowRouteTargetSchema } from "./schema.js"

export * from "./schema.js"
export * from "./status.js"

export const scriptRoutes = {
  item: routeFor(
    WorkflowRouteTargetSchema,
    ({ workflowRef, sessionId }) =>
      appendSearch(`/scripts/${encodeSegment(workflowRef)}`, [["session_id", sessionId]]),
    "Invalid script route"
  )
} as const

export const workflowDecoders = {
  script: decoderFor(ScriptDetailSchema, "Invalid script detail")
} as const
