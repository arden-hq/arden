import { Schema } from "effect"
import { PositiveIntSchema } from "../../common/schema.js"
import {
  TASK_BODY,
  TaskBodyInputSchema,
  TaskOwnerSchema,
  TaskRunsInSchema,
  TaskTextInputSchema,
  WORK_TASK_BODY_MAX_CHARS
} from "./schema.js"

const boundedTrimmed = (maximum: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

export const TaskBodySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_BODY.plain) }),
  Schema.Struct({ kind: Schema.Literal(TASK_BODY.detailed), text: TaskBodyInputSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const TaskTokenCapSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("uncapped") }),
  Schema.Struct({ kind: Schema.Literal("capped"), tokens: PositiveIntSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const newTaskInputFields = {
  text: TaskTextInputSchema,
  body: TaskBodySchema,
  owner: TaskOwnerSchema,
  runs_in: TaskRunsInSchema,
  token_budget: TaskTokenCapSchema
} as const

export const NewTaskInputSchema = Schema.Struct(newTaskInputFields)

export const CreateChatTaskInputSchema = Schema.Struct({
  request: boundedTrimmed(WORK_TASK_BODY_MAX_CHARS),
  token_budget: TaskTokenCapSchema
})

export type NewTaskInput = typeof NewTaskInputSchema.Type
export type CreateChatTaskInput = typeof CreateChatTaskInputSchema.Type
