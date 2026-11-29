import { Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"

import { ArtifactNameIndex } from "../../artifact-names.js"
import { managedShortRef } from "../../managed-output/ref.js"
import { namedPublicRef } from "../../public-ref.js"
import { questionIds, withQuestionWords } from "../../work/question-words.js"
import type { PreparedBackfill } from "./backfill.js"

const STORED_REF_FORMS_BACKFILL = "stored_ref_forms"
const UNKNOWN_FILE_WORDS = "an earlier file"

const ARTIFACT_REF = /(?<![A-Za-z0-9/_-])file-[0-9a-f]{32}(?![0-9a-f])/gu
const MANAGED_FILE_REF = /arden:managed-output\/(file-[0-9a-f]{32})(?![0-9a-f])/gu
const SOURCE_LABEL =
  /(Automation|Task worker) source: [^;\]\\"]+; occurrence [^;\]\\"]+; (not a human assertion)/gu
const MANAGED_REF = /arden:managed-output\/[0-9a-f]{64}\/([0-9a-f]{64})\/(text|json)/gu

const FORM = { json: "json", text: "text" } as const
type Form = (typeof FORM)[keyof typeof FORM]

interface Target {
  readonly table: string
  readonly column: string
  readonly form: Form
  readonly questions: boolean
  readonly managed: boolean
}

const place = (
  table: string,
  column: string,
  form: Form,
  questions: boolean,
  managed: boolean
): Target => ({ table, column, form, questions, managed })

const TARGETS: ReadonlyArray<Target> = [
  place("session_messages", "message_json", FORM.json, true, true),
  place("session_messages", "search_text", FORM.text, true, true),
  place("tool_calls", "arguments_json", FORM.json, true, true),
  place("tool_calls", "result_json", FORM.json, true, false),
  place("pending_approvals", "arguments_json", FORM.json, false, true),
  place("pending_approvals", "payload_json", FORM.json, false, true),
  place("pending_approvals", "result_json", FORM.json, false, false),
  place("space_tasks", "body", FORM.text, false, false),
  place("space_tasks", "original_body", FORM.text, false, false),
  place("space_tasks", "continuation_context", FORM.text, false, false),
  place("space_task_comments", "body", FORM.text, false, false),
  place("space_task_events", "summary", FORM.text, false, false),
  place("space_task_events", "result_summary", FORM.text, false, false),
  place("automation_deliveries", "body", FORM.text, true, true),
  place("automation_runs", "result", FORM.text, false, true),
  place("run_endings", "text", FORM.text, false, true),
  place("tool_call_targets", "title", FORM.text, false, false)
]

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const PromptContent = Schema.fromJsonString(Schema.Struct({ prompt: Schema.String }))
const decodePrompt = Schema.decodeUnknownOption(PromptContent)

const artifactWords = (ref: string, names: ReadonlyMap<string, string>): string => {
  const name = names.get(ref)
  return name === undefined ? UNKNOWN_FILE_WORDS : namedPublicRef(name, ref)
}

const withStoredRefNames = (
  text: string,
  names: ReadonlyMap<string, string>,
  managed: boolean
): string =>
  text
    .replace(SOURCE_LABEL, "$1 source; $2")
    .replace(MANAGED_FILE_REF, (_, ref: string) => artifactWords(ref, names))
    .replace(MANAGED_REF, (whole, digest: string, format: "text" | "json") =>
      managed ? managedShortRef({ digest, format }) : whole
    )
    .replace(ARTIFACT_REF, (ref) => artifactWords(ref, names))

const rewriteJsonValue = (
  value: unknown,
  target: Target,
  names: ReadonlyMap<string, string>,
  prompts: ReadonlyMap<string, string>
): unknown => {
  if (typeof value === "string") {
    const named = withStoredRefNames(value, names, target.managed)
    return target.questions ? withQuestionWords(named, prompts) : named
  }
  if (Array.isArray(value))
    return value.map((entry) => rewriteJsonValue(entry, target, names, prompts))
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>
    const isPreparedSnapshot =
      record["kind"] === "snapshot" && typeof record["artifact_ref"] === "string"
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [
        key,
        isPreparedSnapshot && key === "artifact_ref"
          ? entry
          : rewriteJsonValue(entry, target, names, prompts)
      ])
    )
  }
  return value
}

const rewrite = (
  target: Target,
  text: string,
  names: ReadonlyMap<string, string>,
  prompts: ReadonlyMap<string, string>
): string => {
  if (target.form === FORM.text)
    return withStoredRefNames(
      target.questions ? withQuestionWords(text, prompts) : text,
      names,
      target.managed
    )
  const parsed = parseJson(text)
  if (Option.isNone(parsed)) return text
  const next = rewriteJsonValue(parsed.value, target, names, prompts)
  const serialized = JSON.stringify(next)
  return serialized === JSON.stringify(parsed.value) ? text : serialized
}

const filter = (target: Target): string => {
  const column = target.column
  const forms = [
    `instr(${column}, 'file-') > 0`,
    `instr(${column}, 'arden:managed-output/') > 0`,
    `instr(${column}, ' source: ') > 0`
  ]
  return (target.questions ? [...forms, `instr(${column}, 'question:') > 0`] : forms).join(" OR ")
}

const parseCursor = (cursor: string | undefined) => {
  const [target, rowid] = (cursor ?? "0:0").split(":")
  return { target: Number(target ?? 0), rowid: Number(rowid ?? 0) }
}

const nextCursor = (target: number, lastKey: number | undefined): string | undefined => {
  if (lastKey !== undefined) return `${target}:${lastKey}`
  return target + 1 < TARGETS.length ? `${target + 1}:0` : undefined
}

const apply = Effect.fn("StoredRefForms.apply")(function* (
  target: Target,
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>,
  next: string | undefined
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = yield* sql`UPDATE ${sql.literal(target.table)}
      SET ${sql.literal(target.column)} = ${swap.to}
      WHERE rowid = ${swap.rowKey} AND ${sql.literal(target.column)} = ${swap.from}
      RETURNING rowid`
    converted += changed.length
  }
  return { converted, next }
})

export const storedRefFormsBackfill: PreparedBackfill = {
  name: STORED_REF_FORMS_BACKFILL,
  landed: "2026-11-29",
  prepare: Effect.fn("StoredRefForms.prepare")(function* ({ cursor, limit, reader }) {
    const at = parseCursor(cursor)
    const target = TARGETS[at.target]
    if (target === undefined) return Effect.succeed({ converted: 0, next: undefined })
    const rows = yield* reader<{ readonly row_key: number; readonly text: string }>`
      SELECT rowid AS row_key, ${reader.literal(target.column)} AS text
      FROM ${reader.literal(target.table)}
      WHERE rowid > ${at.rowid} AND ${reader.literal(target.column)} IS NOT NULL
        AND (${reader.literal(filter(target))})
      ORDER BY rowid LIMIT ${limit}`
    const index = yield* ArtifactNameIndex
    const names =
      index === undefined ? new Map<string, string>() : yield* Effect.promise(index.names)
    const asked = questionIds(rows.map((row) => row.text).join("\n"))
    const found =
      asked.length === 0
        ? []
        : yield* reader<{ readonly question_id: string; readonly content: string }>`
            SELECT question_id, content FROM run_questions WHERE question_id IN ${reader.in(asked)}`
    const prompts = new Map(
      found.flatMap((question) => {
        const decoded = decodePrompt(question.content)
        return decoded._tag === "Some"
          ? [[question.question_id, decoded.value.prompt] as const]
          : []
      })
    )
    const swaps = rows.flatMap((row) => {
      const to = rewrite(target, row.text, names, prompts)
      return to === row.text ? [] : [{ rowKey: row.row_key, from: row.text, to }]
    })
    const last = rows.at(-1)
    const next = nextCursor(at.target, rows.length === limit ? last?.row_key : undefined)
    return apply(target, swaps, next)
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`SELECT cursor, finished_at FROM data_backfills WHERE name = ${STORED_REF_FORMS_BACKFILL}`
    if (state?.finished_at != null) return 0
    const at = parseCursor(state?.cursor ?? undefined)
    let remaining = 0
    for (const [index, target] of TARGETS.entries()) {
      if (index < at.target) continue
      const [row] = yield* sql<{ readonly top: number | null }>`
        SELECT max(rowid) AS top FROM ${sql.literal(target.table)}`
      remaining += Math.max(0, (row?.top ?? 0) - (index === at.target ? at.rowid : 0))
    }
    return remaining
  })
}
