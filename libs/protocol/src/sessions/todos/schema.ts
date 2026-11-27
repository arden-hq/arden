import { Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  PlannedTodoStatusSchema,
  TODO_REASON,
  TODO_STATUS,
  TodoListItemSchema,
  withExtras,
  type CancelledTodoItem,
  type PlannedTodoItem,
  type PlannedTodoStatus,
  type TodoCancelReason,
  type TodoListItem,
  type TodoStatus
} from "../../common/schema.js"

export {
  TODO_REASON,
  TODO_STATUS,
  type CancelledTodoItem,
  type PlannedTodoItem,
  type PlannedTodoStatus,
  type TodoCancelReason,
  type TodoListItem,
  type TodoStatus
}

export const TODO_EXPLANATION = { none: "none", given: "given" } as const
export const SESSION_TODO = { none: "none", list: "list" } as const

const TodoContentSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))

const explanationSchema = <Text extends Schema.Top>(text: Text) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TODO_EXPLANATION.none) }),
    Schema.Struct({ kind: Schema.Literal(TODO_EXPLANATION.given), text })
  ])

const TodoExplanationSchema = explanationSchema(Schema.String)

const PlannedTodoInputSchema = Schema.Struct({
  content: TodoContentSchema,
  status: PlannedTodoStatusSchema
})

const CancelledTodoInputSchema = Schema.Struct({
  content: TodoContentSchema,
  status: Schema.Literal(TODO_STATUS.cancelled),
  reason: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TODO_REASON.unstated) }),
    Schema.Struct({
      kind: Schema.Literal(TODO_REASON.stated),
      text: Schema.String.check(Schema.isMaxLength(300))
    })
  ])
})

const TodoOverrideItemInputSchema = Schema.Union([PlannedTodoInputSchema, CancelledTodoInputSchema])

export const SetTodoOverrideRequestSchema = Schema.Struct({
  items: Schema.Array(TodoOverrideItemInputSchema).check(Schema.isMaxLength(50)),
  explanation: explanationSchema(Schema.String.check(Schema.isMaxLength(2_000)))
})

const todoFields = {
  items: Schema.Array(TodoListItemSchema),
  explanation: TodoExplanationSchema,
  updated_at: IsoDateTimeStringSchema
}

export const TodoSnapshotSchema = withExtras(todoFields)

const EffectiveSessionTodoSchema = withExtras({ ...todoFields, edited: Schema.Boolean })

export const EffectiveSessionTodoResponseSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_TODO.none) }),
  withExtras({ ...todoFields, kind: Schema.Literal(SESSION_TODO.list), edited: Schema.Boolean })
])

export const TodoLifecycleResponseSchema = withExtras({
  status: Schema.Literals(["cleared", "noop"] as const),
  session_id: Schema.NonEmptyString
})

export type TodoExplanation = typeof TodoExplanationSchema.Type
export type PlannedTodoInput = typeof PlannedTodoInputSchema.Type
export type CancelledTodoInput = typeof CancelledTodoInputSchema.Type
export type TodoOverrideItemInput = typeof TodoOverrideItemInputSchema.Type
export type SetTodoOverrideRequest = typeof SetTodoOverrideRequestSchema.Type
export type TodoSnapshot = typeof TodoSnapshotSchema.Type
export type EffectiveSessionTodo = typeof EffectiveSessionTodoSchema.Type
export type EffectiveSessionTodoResponse = typeof EffectiveSessionTodoResponseSchema.Type
export type TodoLifecycleResponse = typeof TodoLifecycleResponseSchema.Type
