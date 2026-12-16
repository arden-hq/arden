import { Context, Effect, Schema } from "effect"
import type {
  EffectiveSessionTodoResponse,
  SetTodoOverrideRequest,
  TodoSnapshot
} from "@arden-hq/protocol/sessions/todos"
import { storeErrorFields } from "../errors.js"

export class TodoStoreError extends Schema.TaggedError<TodoStoreError>()("TodoStoreError", {
  ...storeErrorFields({
    operations: ["get", "set_agent"],
    reasons: ["invalid", "not_found", "conflict", "storage"]
  }),
  sessionId: Schema.optionalKey(Schema.NonEmptyString)
}) {}

export class TodoStore extends Context.Service<
  TodoStore,
  {
    readonly get: (sessionId: string) => Effect.Effect<EffectiveSessionTodoResponse, TodoStoreError>
    readonly getOverride: (sessionId: string) => Effect.Effect<TodoSnapshot | null, TodoStoreError>
    readonly setAgent: (
      sessionId: string,
      runId: string,
      toolCallId: string,
      request: SetTodoOverrideRequest
    ) => Effect.Effect<TodoSnapshot, TodoStoreError>
  }
>()("@arden-hq/server/persistence/todos/TodoStore") {}
