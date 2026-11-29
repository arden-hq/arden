import { decoderFor, routeFor } from "../../common/boundary.js"
import { EffectiveSessionTodoResponseSchema } from "./schema.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"

export { SESSION_TODO, TODO_EXPLANATION, TODO_REASON, TODO_STATUS } from "./schema.js"
export type * from "./schema.js"

const todoPath = (sessionId: string): string => `/sessions/${encodeSegment(sessionId)}/todo`

export const todoRoutes = {
  item: routeFor(routeSegment(), todoPath, "Invalid session-todo route"),
  override: routeFor(
    routeSegment(),
    (sessionId) => `${todoPath(sessionId)}/override`,
    "Invalid todo-override route"
  )
} as const

export const todoDecoders = {
  item: decoderFor(EffectiveSessionTodoResponseSchema, "Invalid session todo")
} as const
