import {
  TODO_REASON,
  TODO_STATUS,
  type TodoOverrideItemInput
} from "@arden-hq/protocol/sessions/todos"
import { Effect, Schema, SchemaTransformation } from "effect"
import { STORE_REASON } from "../persistence/errors.js"
import { explanationOf, explanationText } from "../persistence/todos/items.js"
import { TodoStore, type TodoStoreError } from "../persistence/todos/store.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFailure } from "./tool-failure.js"
import { applyTool, optDesc, optTrim, writeToolMeta } from "./tool-kit.js"

const TodoTextSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(500))
const TodoStatusSchema = Schema.Literals([
  "pending",
  "in_progress",
  "completed",
  "cancelled"
] as const).annotate({
  description:
    "Current state of this step; only one item may be in_progress. cancelled drops a step that will not be done, with its reason."
})
const TodoReasonSchema = optTrim(
  "Required with cancelled: why the step will not be done, up to 300 characters.",
  1,
  300
)
const TodoTextFieldSchema = optTrim("Concrete todo step, from 1 to 500 characters.", 1, 500)
const TodoItemSchema = Schema.Struct({
  content: TodoTextFieldSchema,
  step: TodoTextFieldSchema,
  text: TodoTextFieldSchema,
  status: TodoStatusSchema,
  reason: TodoReasonSchema
})
  .check(
    Schema.makeFilter((item) =>
      [item.content, item.step, item.text].filter((field) => field !== undefined).length === 1
        ? undefined
        : { path: ["content"], issue: "Give the step text once, as content" }
    )
  )
  .pipe(
    Schema.decodeTo(
      Schema.Struct({
        content: TodoTextSchema,
        status: TodoStatusSchema,
        reason: TodoReasonSchema
      }),
      SchemaTransformation.transform({
        decode: ({ content, step, text, ...rest }) => ({
          ...rest,
          content: content ?? step ?? text ?? ""
        }),
        encode: (item) => item
      })
    )
  )
  .check(
    Schema.makeFilter((item) => {
      if (item.status === TODO_STATUS.cancelled && item.reason === undefined)
        return { path: ["reason"], issue: "A cancelled item needs its reason" }
      if (item.status !== TODO_STATUS.cancelled && item.reason !== undefined)
        return { path: ["reason"], issue: "Only a cancelled item takes a reason" }
      return undefined
    })
  )

const overrideItem = ({
  content,
  status,
  reason
}: typeof TodoItemSchema.Type): TodoOverrideItemInput => {
  if (status !== TODO_STATUS.cancelled) return { content, status }
  return {
    content,
    status,
    reason:
      reason === undefined
        ? { kind: TODO_REASON.unstated }
        : { kind: TODO_REASON.stated, text: reason }
  }
}

const todoFailure = (error: TodoStoreError) =>
  toolFailure(error, error.reason === STORE_REASON.conflict ? "Todo changed" : "Todo update failed")

const makeTodoTool = ({ store }: { readonly store: TodoStore["Service"] }): ServerTool =>
  defineServerTool({
    name: "todo_update",
    summary: "Keeps a checklist of steps while it works.",
    discovery: { group: "todos" },
    description:
      "Replace the visible todo list for multi-step work. Keep at most one item in_progress and mark every item completed only after verification, or cancelled with a reason; only a list where every item is completed retires the sidebar state; a cancelled item keeps it shown.",
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        explanation: optDesc(
          Schema.NullOr(Schema.Trim.check(Schema.isMaxLength(2_000))),
          "Optional concise reason for replacing the list; null clears the prior explanation."
        ),
        items: Schema.Array(TodoItemSchema)
          .check(Schema.isMinLength(1), Schema.isMaxLength(50))
          .annotate({
            description: "Complete replacement list of 1 to 50 steps, in intended execution order."
          })
      }).check(
        Schema.makeFilter((input) =>
          input.items.filter((item) => item.status === TODO_STATUS.in_progress).length <= 1
            ? undefined
            : "At most one todo item can be in_progress"
        )
      )
    ),
    metadata: writeToolMeta({
      display: [{ fact: "trail", value: "plan" }],
      effect: "run_record",
      display_name: "Update Todos",
      kind: "todo",
      approval_preview: "Update this chat's checklist.",
      source: "_todos",
      concurrency_group: "session_todo",
      destructive: true,
      permissions: ["session"],
      idempotent: true
    }),
    execute: async (input, ctx, effects) => {
      const snapshot = await applyTool(
        effects,
        store.setAgent(ctx.run.sessionId, ctx.run.runId, ctx.toolCallId, {
          items: input.items.map(overrideItem),
          explanation: explanationOf(input.explanation ?? null)
        }),
        ctx.signal,
        todoFailure
      )
      const completed = snapshot.items.filter(
        (item) => item.status === TODO_STATUS.completed
      ).length
      return {
        result: "Todo list updated.",
        preview: `${completed}/${snapshot.items.length} done`,
        data: {
          items: snapshot.items,
          explanation: explanationText(snapshot.explanation),
          retired: completed === snapshot.items.length
        },
        host: appliedReceipt(ctx, {
          kind: "target",
          resourceRef: `todos:${ctx.run.sessionId}`,
          domain: "resource",
          title: "To-dos"
        })
      }
    }
  })

export const todoTools = Effect.gen(function* () {
  return [makeTodoTool({ store: yield* TodoStore })]
})
