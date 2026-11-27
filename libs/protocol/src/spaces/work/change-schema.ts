import { Schema } from "effect"
import { IsoDateTimeStringSchema, PositiveIntSchema } from "../../common/schema.js"
import { TaskBodySchema, TaskTokenCapSchema } from "./input-schema.js"
import {
  DueAtSchema,
  JOB_HANDLE,
  SpaceTaskStatusSchema,
  TASK_BLOCK,
  TASK_DUE,
  TASK_NEXT_ATTEMPT,
  TASK_STATE_LINE_MAX_CHARS,
  TASK_STATE_SECTION_MAX_LINES,
  TaskOwnerSchema,
  TaskRunsInSchema,
  TaskTextInputSchema,
  TaskWaitingOnSchema
} from "./schema.js"

export const STATE_SECTION = {
  done: "done",
  in_progress: "in_progress",
  decided: "decided",
  rejected: "rejected",
  next: "next"
} as const
export const STATE_RECORD_CHANGE = { cleared: "cleared", rewritten: "rewritten" } as const
export const COMPLETION_NOTE = { none: "none", note: "note" } as const
export const BLOCK_REASON = { unstated: "unstated", stated: "stated" } as const
export const TASK_CHANGE = {
  state_record: "state_record",
  status: "status",
  complete: "complete",
  text: "text",
  body: "body",
  owner: "owner",
  runs_in: "runs_in",
  token_budget: "token_budget",
  block: "block",
  due: "due",
  next_attempt: "next_attempt"
} as const

const boundedTrimmed = (maximum: number) =>
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const stateLine = boundedTrimmed(TASK_STATE_LINE_MAX_CHARS)
const stateLines = <S extends Schema.Top>(line: S) =>
  Schema.Array(line).check(Schema.isMaxLength(TASK_STATE_SECTION_MAX_LINES))

const TaskStateSectionSchema = Schema.Union([
  Schema.Struct({ section: Schema.Literal(STATE_SECTION.done), lines: stateLines(stateLine) }),
  Schema.Struct({
    section: Schema.Literal(STATE_SECTION.in_progress),
    jobs: stateLines(
      Schema.Struct({
        what: stateLine,
        handle: Schema.Union([
          Schema.Struct({ kind: Schema.Literal(JOB_HANDLE.untracked) }),
          Schema.Struct({ kind: Schema.Literal(JOB_HANDLE.tracked), handle: stateLine })
        ]).pipe(Schema.toTaggedUnion("kind"))
      })
    )
  }),
  Schema.Struct({ section: Schema.Literal(STATE_SECTION.decided), lines: stateLines(stateLine) }),
  Schema.Struct({
    section: Schema.Literal(STATE_SECTION.rejected),
    options: stateLines(Schema.Struct({ option: stateLine, why: stateLine }))
  }),
  Schema.Struct({ section: Schema.Literal(STATE_SECTION.next), lines: stateLines(stateLine) })
]).pipe(Schema.toTaggedUnion("section"))

const TaskStateRecordChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STATE_RECORD_CHANGE.cleared) }),
  Schema.Struct({
    kind: Schema.Literal(STATE_RECORD_CHANGE.rewritten),
    sections: Schema.Array(TaskStateSectionSchema).check(Schema.isMinLength(1))
  })
]).pipe(Schema.toTaggedUnion("kind"))

const CompletionEvidenceSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("attachment"),
    attachment_id: PositiveIntSchema,
    description: boundedTrimmed(500)
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    tool_call_id: boundedTrimmed(512),
    description: boundedTrimmed(500)
  })
]).pipe(Schema.toTaggedUnion("kind"))

const CompletionNoteSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(COMPLETION_NOTE.none) }),
  Schema.Struct({ kind: Schema.Literal(COMPLETION_NOTE.note), text: boundedTrimmed(1_000) })
]).pipe(Schema.toTaggedUnion("kind"))

const BlockReasonSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(BLOCK_REASON.unstated) }),
  Schema.Struct({ kind: Schema.Literal(BLOCK_REASON.stated), text: boundedTrimmed(200) })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskBlockSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TASK_BLOCK.unblocked) }),
  Schema.Struct({
    kind: Schema.Literal(TASK_BLOCK.blocked),
    waiting_on: TaskWaitingOnSchema,
    reason: BlockReasonSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

const TaskChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(TASK_CHANGE.state_record),
    record: TaskStateRecordChangeSchema
  }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.status), status: SpaceTaskStatusSchema }),
  Schema.Struct({
    kind: Schema.Literal(TASK_CHANGE.complete),
    result: boundedTrimmed(500),
    evidence: Schema.Array(CompletionEvidenceSchema).check(Schema.isMaxLength(20)),
    note: CompletionNoteSchema
  }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.text), text: TaskTextInputSchema }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.body), body: TaskBodySchema }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.owner), owner: TaskOwnerSchema }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.runs_in), runs_in: TaskRunsInSchema }),
  Schema.Struct({
    kind: Schema.Literal(TASK_CHANGE.token_budget),
    token_budget: TaskTokenCapSchema
  }),
  Schema.Struct({ kind: Schema.Literal(TASK_CHANGE.block), block: TaskBlockSchema }),
  Schema.Struct({
    kind: Schema.Literal(TASK_CHANGE.due),
    due: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(TASK_DUE.none) }),
      Schema.Struct({ kind: Schema.Literal(TASK_DUE.due), at: DueAtSchema })
    ]).pipe(Schema.toTaggedUnion("kind"))
  }),
  Schema.Struct({
    kind: Schema.Literal(TASK_CHANGE.next_attempt),
    next_attempt: Schema.Union([
      Schema.Struct({ kind: Schema.Literal(TASK_NEXT_ATTEMPT.none) }),
      Schema.Struct({ kind: Schema.Literal(TASK_NEXT_ATTEMPT.at), at: IsoDateTimeStringSchema })
    ]).pipe(Schema.toTaggedUnion("kind"))
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const UpdateSpaceTaskRequestSchema = Schema.Struct({
  expected_updated_at: IsoDateTimeStringSchema,
  changes: Schema.Array(TaskChangeSchema).check(
    Schema.makeFilter((changes) =>
      changes.length > 0 ? undefined : "an update requires at least one field"
    )
  )
})

export type TaskCompletionEvidence = typeof CompletionEvidenceSchema.Type
export type TaskStateSection = typeof TaskStateSectionSchema.Type
export type TaskStateRecordChange = typeof TaskStateRecordChangeSchema.Type
export type CompletionNote = typeof CompletionNoteSchema.Type
export type BlockReason = typeof BlockReasonSchema.Type
export type TaskBlock = typeof TaskBlockSchema.Type
export type TaskChange = typeof TaskChangeSchema.Type
export type UpdateSpaceTaskRequest = typeof UpdateSpaceTaskRequestSchema.Type
