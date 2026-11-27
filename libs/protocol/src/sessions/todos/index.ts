import { decoderFor, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import {
  EffectiveSessionTodoResponseSchema,
  SetTodoOverrideRequestSchema,
  TodoLifecycleResponseSchema,
  TodoSnapshotSchema
} from "./schema.js"

export { SESSION_TODO, TODO_EXPLANATION, TODO_REASON, TODO_STATUS } from "./schema.js"
export type * from "./schema.js"

const todoPath = (sessionId: string): string => `/sessions/${encodeSegment(sessionId)}/todo`

export const todoDecoders = {
  response: decoderFor(EffectiveSessionTodoResponseSchema, "Invalid session-todo response"),
  setResponse: decoderFor(TodoSnapshotSchema, "Invalid todo-override response"),
  lifecycleResponse: decoderFor(TodoLifecycleResponseSchema, "Invalid todo lifecycle response")
} as const

export const todoRequests = {
  setOverride: strictEncoderFor(SetTodoOverrideRequestSchema, "Invalid todo-override request")
} as const

export const todoRoutes = {
  item: routeFor(routeSegment(), todoPath, "Invalid session-todo route"),
  override: routeFor(
    routeSegment(),
    (sessionId) => `${todoPath(sessionId)}/override`,
    "Invalid todo-override route"
  )
} as const
