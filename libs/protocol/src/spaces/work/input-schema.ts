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

export const LOOSE_TASK_HOME = { standalone: "standalone", chat: "chat" } as const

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

const LooseTaskHomeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LOOSE_TASK_HOME.standalone) }),
  Schema.Struct({ kind: Schema.Literal(LOOSE_TASK_HOME.chat), session_id: Schema.NonEmptyString })
]).pipe(Schema.toTaggedUnion("kind"))

export const CreateLooseTaskInputSchema = Schema.Struct({
  ...newTaskInputFields,
  home: LooseTaskHomeSchema
})

export type LooseTaskHome = typeof LooseTaskHomeSchema.Type
export type NewTaskInput = typeof NewTaskInputSchema.Type
export type CreateChatTaskInput = typeof CreateChatTaskInputSchema.Type
export type CreateLooseTaskInput = typeof CreateLooseTaskInputSchema.Type
