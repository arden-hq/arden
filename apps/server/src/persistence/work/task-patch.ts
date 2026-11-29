import { IsoDateTimeStringSchema, PositiveIntSchema } from "@arden-hq/protocol/effect/common"
import {
  DueAtSchema,
  SpaceTaskStatusSchema,
  TaskBodyInputSchema,
  TaskOwnerSchema,
  TaskRunsInSchema,
  TaskTextInputSchema,
  TaskWaitingOnSchema
} from "@arden-hq/protocol/effect/spaces/work"
import { TOKEN_CAP } from "@arden-hq/protocol/settings"
import {
  BLOCK_REASON,
  COMPLETION_NOTE,
  JOB_HANDLE,
  STATE_RECORD_CHANGE,
  STATE_SECTION,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CHANGE,
  TASK_DUE,
  TASK_NEXT_ATTEMPT,
  TASK_STATE_LINE_MAX_CHARS,
  TASK_STATE_SECTION_MAX_LINES,
  TASK_STATUS,
  type TaskChange,
  type TaskStateSection
} from "@arden-hq/protocol/spaces/work"
import { Effect, Schema } from "effect"

const S = Schema
const Opt = S.optionalKey
const Null = S.NullOr
const bnd = (max: number) => S.Trim.check(S.isMinLength(1), S.isMaxLength(max))
const line = bnd(TASK_STATE_LINE_MAX_CHARS)
const sec = <T extends Schema.Top>(item: T) =>
  Opt(S.Array(item).check(S.isMaxLength(TASK_STATE_SECTION_MAX_LINES)))

const TaskStateRecordPatchSchema = S.Struct({
  done: sec(line),
  in_progress: sec(S.Struct({ what: line, handle: Opt(line) })),
  decided: sec(line),
  rejected: sec(S.Struct({ option: line, why: line })),
  next: sec(line)
}).check(
  S.makeFilter((p) =>
    Object.keys(p).length > 0 ? undefined : "a state record change needs at least one section"
  )
)

const savedFileEvidence = {
  kind: S.Literal("attachment").annotate({
    description: "Evidence saved as a Task attachment."
  }),
  name: bnd(255).pipe(
    S.annotateEncoded({
      description:
        "Name of the saved Task file, or its ref when several saved files share the name."
    })
  ),
  description: bnd(500).pipe(
    S.annotateEncoded({ description: "The requirement this saved result fulfills." })
  )
}

const writeEvidence = S.Struct({
  kind: S.Literal("tool").annotate({
    description: "Evidence from a confirmed write in the current Run."
  }),
  tool_call_id: bnd(512).pipe(
    S.annotateEncoded({
      description: "Exact tool_call_id of the successful current-run write."
    })
  ),
  description: bnd(500).pipe(
    S.annotateEncoded({ description: "The requirement this confirmed write fulfills." })
  )
})

const evidenceList = <T extends Schema.Top>(evidence: T) =>
  S.Array(evidence).check(S.isMinLength(1), S.isMaxLength(20))

export const ModelCompletionEvidenceSchema = evidenceList(
  S.Union([S.Struct(savedFileEvidence), writeEvidence])
)

const patchFields = {
  continuation_context: Opt(Null(TaskStateRecordPatchSchema)),
  completion_result: Opt(bnd(500)),
  completion_evidence: Opt(
    evidenceList(
      S.Union([
        S.Struct({
          ...savedFileEvidence,
          name: Opt(savedFileEvidence.name),
          attachment_id: Opt(PositiveIntSchema)
        }),
        writeEvidence
      ]).check(
        S.makeFilter((evidence) =>
          evidence.kind === "attachment" &&
          (evidence.name === undefined) === (evidence.attachment_id === undefined)
            ? "a saved file is cited by its name"
            : undefined
        )
      )
    )
  ),
  completion_note: Opt(bnd(1_000)),
  text: Opt(TaskTextInputSchema),
  body: Opt(Null(TaskBodyInputSchema)),
  status: Opt(SpaceTaskStatusSchema),
  owner: Opt(TaskOwnerSchema),
  runs_in: Opt(TaskRunsInSchema),
  token_budget: Opt(Null(PositiveIntSchema)),
  blocked: Opt(S.Boolean),
  waiting_on: Opt(Null(TaskWaitingOnSchema)),
  block_reason: Opt(bnd(200)),
  due_at: Opt(Null(DueAtSchema)),
  next_attempt_at: Opt(Null(IsoDateTimeStringSchema))
} as const

export const TaskPatchSchema = S.Struct(patchFields).check(
  S.makeFilter((p) =>
    Object.keys(p).length > 0 ? undefined : "an update requires at least one field"
  ),
  S.makeFilter((p) =>
    p.completion_result !== undefined && p.status !== TASK_STATUS.done
      ? { path: ["completion_result"], issue: "requires an explicit Done transition" }
      : undefined
  ),
  S.makeFilter((p) =>
    (p.completion_evidence !== undefined || p.completion_note !== undefined) &&
    (p.status !== TASK_STATUS.done || p.completion_result === undefined)
      ? "Completion evidence and notes require a completion_result and explicit Done transition"
      : undefined
  )
)

const InternalUpdateSpaceTaskRequestSchema = S.Struct({
  expected_updated_at: IsoDateTimeStringSchema,
  ...patchFields
})
export type TaskPatch = typeof TaskPatchSchema.Type
export type TaskStateRecordPatch = NonNullable<TaskPatch["continuation_context"]>

export const decodeUpdateSpaceTaskPatchEffect = (
  value: unknown
): Effect.Effect<TaskPatch, Schema.SchemaError> =>
  S.decodeUnknownEffect(TaskPatchSchema)(value, { onExcessProperty: "error" }).pipe(
    Effect.map((p) =>
      typeof p.body === "string" && p.body.trim().length === 0 ? { ...p, body: null } : p
    )
  )

const withSection = (p: TaskStateRecordPatch, s: TaskStateSection): TaskStateRecordPatch => {
  switch (s.section) {
    case STATE_SECTION.done:
    case STATE_SECTION.decided:
    case STATE_SECTION.next:
      return { ...p, [s.section]: s.lines }
    case STATE_SECTION.in_progress:
      return {
        ...p,
        in_progress: s.jobs.map((j) =>
          j.handle.kind === JOB_HANDLE.tracked
            ? { what: j.what, handle: j.handle.handle }
            : { what: j.what }
        )
      }
    case STATE_SECTION.rejected:
      return { ...p, rejected: s.options }
  }
}

const applyChange = (p: TaskPatch, c: TaskChange): TaskPatch => {
  switch (c.kind) {
    case TASK_CHANGE.state_record:
      return {
        ...p,
        continuation_context:
          c.record.kind === STATE_RECORD_CHANGE.cleared
            ? null
            : c.record.sections.reduce<TaskStateRecordPatch>(withSection, {})
      }
    case TASK_CHANGE.status:
      return { ...p, status: c.status }
    case TASK_CHANGE.text:
      return { ...p, text: c.text }
    case TASK_CHANGE.owner:
      return { ...p, owner: c.owner }
    case TASK_CHANGE.runs_in:
      return { ...p, runs_in: c.runs_in }
    case TASK_CHANGE.complete:
      return {
        ...p,
        status: TASK_STATUS.done,
        completion_result: c.result,
        ...(c.evidence.length === 0 ? {} : { completion_evidence: c.evidence }),
        ...(c.note.kind === COMPLETION_NOTE.note ? { completion_note: c.note.text } : {})
      }
    case TASK_CHANGE.body:
      return {
        ...p,
        body:
          c.body.kind === TASK_BODY.detailed && c.body.text.trim().length > 0 ? c.body.text : null
      }
    case TASK_CHANGE.token_budget:
      return {
        ...p,
        token_budget: c.token_budget.kind === TOKEN_CAP.capped ? c.token_budget.tokens : null
      }
    case TASK_CHANGE.block:
      return c.block.kind === TASK_BLOCK.unblocked
        ? { ...p, blocked: false }
        : {
            ...p,
            blocked: true,
            waiting_on: c.block.waiting_on,
            ...(c.block.reason.kind === BLOCK_REASON.stated
              ? { block_reason: c.block.reason.text }
              : {})
          }
    case TASK_CHANGE.due:
      return { ...p, due_at: c.due.kind === TASK_DUE.due ? c.due.at : null }
    case TASK_CHANGE.next_attempt:
      return {
        ...p,
        next_attempt_at: c.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? c.next_attempt.at : null
      }
  }
}

export const taskPatchOf = (changes: ReadonlyArray<TaskChange>): TaskPatch =>
  changes.reduce(applyChange, {})

export const decodeTaskUpdateRequestEffect = (
  expected_updated_at: string,
  patch: TaskPatch
): Effect.Effect<typeof InternalUpdateSpaceTaskRequestSchema.Type, Schema.SchemaError> =>
  S.decodeUnknownEffect(InternalUpdateSpaceTaskRequestSchema)({ expected_updated_at, ...patch })
