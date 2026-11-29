import type { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"

import { managedShortRef } from "../managed-output/ref.js"
import { namedPublicRef } from "../public-ref.js"
import { questionIds, withQuestionWords } from "../work/question-words.js"
import type { Migration } from "./index.js"

const ARTIFACT_PATH = /\/artifacts\/(file-[0-9a-f]{32})\/([^/"'\\\s)`;,]+)/gu
const ARTIFACT_REF = /(?<![A-Za-z0-9/_-])file-[0-9a-f]{32}(?![0-9a-f])/gu
const MANAGED_REF = /arden:managed-output\/[0-9a-f]{64}\/([0-9a-f]{64})\/(text|json)/gu
const PROCEDURE_ID = /^bp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const UNKNOWN_FILE = "an earlier file"
const BATCH = 200

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))
const parseObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

const MODE = { words: "words", arguments: "arguments" } as const
type Mode = (typeof MODE)[keyof typeof MODE]

interface Target {
  readonly table: string
  readonly column: string
  readonly mode: Mode
  readonly managed: boolean
}

const TARGETS: ReadonlyArray<Target> = [
  { table: "session_messages", column: "message_json", mode: MODE.words, managed: true },
  { table: "session_messages", column: "search_text", mode: MODE.words, managed: true },
  { table: "tool_calls", column: "arguments_json", mode: MODE.arguments, managed: true },
  { table: "pending_approvals", column: "arguments_json", mode: MODE.arguments, managed: true },
  { table: "pending_approvals", column: "payload_json", mode: MODE.arguments, managed: true },
  { table: "space_tasks", column: "body", mode: MODE.words, managed: false },
  { table: "space_tasks", column: "original_body", mode: MODE.words, managed: false },
  { table: "space_tasks", column: "continuation_context", mode: MODE.words, managed: false },
  { table: "space_task_comments", column: "body", mode: MODE.words, managed: false },
  { table: "space_task_events", column: "summary", mode: MODE.words, managed: false },
  { table: "space_task_events", column: "result_summary", mode: MODE.words, managed: false }
]

const EVIDENCE: ReadonlyArray<Pick<Target, "table" | "column">> = [
  { table: "session_messages", column: "message_json" },
  { table: "tool_calls", column: "result_json" }
]

const batches = (
  database: DatabaseSync,
  table: string,
  column: string,
  where: string,
  visit: (row: { readonly id: number; readonly text: string }) => void
): void => {
  const next = database.prepare(
    `SELECT rowid AS id, ${column} AS text FROM ${table}
     WHERE rowid > ? AND ${column} IS NOT NULL AND (${where}) ORDER BY rowid LIMIT ${BATCH}`
  )
  let cursor = 0
  for (;;) {
    const rows = next.all(cursor).map((row) => ({ id: Number(row.id), text: String(row.text) }))
    if (rows.length === 0) return
    for (const row of rows) visit(row)
    cursor = rows.at(-1)?.id ?? cursor
  }
}

const artifactNames = (database: DatabaseSync): ReadonlyMap<string, string> => {
  const seen = new Map<string, Map<string, number>>()
  for (const { table, column } of EVIDENCE)
    batches(database, table, column, `instr(${column}, '/artifacts/file-') > 0`, ({ text }) => {
      for (const match of text.matchAll(ARTIFACT_PATH)) {
        const ref = match[1]
        const name = match[2]?.replace(/\.+$/u, "")
        if (ref === undefined || name === undefined || name.length === 0) continue
        const counts = seen.get(ref) ?? new Map<string, number>()
        counts.set(name, (counts.get(name) ?? 0) + 1)
        seen.set(ref, counts)
      }
    })
  const names = new Map<string, string>()
  for (const [ref, counts] of seen) {
    const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    if (best !== undefined) names.set(ref, best[0])
  }
  return names
}

const procedureHandles = (database: DatabaseSync): ReadonlyMap<string, string> =>
  new Map(
    database
      .prepare("SELECT id, name FROM browser_procedures")
      .all()
      .map((row) => [String(row.id), namedPublicRef(String(row.name), String(row.id))])
  )

const rewriteText = (text: string, target: Target, names: ReadonlyMap<string, string>): string => {
  const managed = target.managed
    ? text.replace(MANAGED_REF, (_, digest: string, format: "text" | "json") =>
        managedShortRef({ digest, format })
      )
    : text
  return managed.replace(ARTIFACT_REF, (ref) => {
    const name = names.get(ref)
    if (name !== undefined) return namedPublicRef(name, ref)
    return target.mode === MODE.words ? UNKNOWN_FILE : ref
  })
}

const rewriteProcedure = (
  database: DatabaseSync,
  table: "tool_calls" | "pending_approvals",
  handles: ReadonlyMap<string, string>
): void => {
  const update = database.prepare(`UPDATE ${table} SET arguments_json = ? WHERE rowid = ?`)
  batches(
    database,
    table,
    "arguments_json",
    "tool_name = 'browser_procedure' AND instr(arguments_json, 'bp-') > 0",
    ({ id, text }) => {
      const saved = parseObject(text)
      const given = saved["procedure"] ?? saved["procedure_id"]
      if (typeof given !== "string" || !PROCEDURE_ID.test(given)) return
      const handle = handles.get(given)
      if (handle === undefined) return
      const { procedure_id: _removed, ...rest } = saved
      update.run(JSON.stringify({ ...rest, procedure: handle }), id)
    }
  )
}

const withQuestionWordsDeep = (value: unknown, prompts: ReadonlyMap<string, string>): unknown => {
  if (typeof value === "string") return withQuestionWords(value, prompts)
  if (Array.isArray(value)) return value.map((entry) => withQuestionWordsDeep(entry, prompts))
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, withQuestionWordsDeep(entry, prompts)])
    )
  return value
}

const rewriteQuestions = (database: DatabaseSync): void => {
  const asked = database.prepare("SELECT content FROM run_questions WHERE question_id = ?")
  const promptsIn = (text: string): ReadonlyMap<string, string> =>
    new Map(
      questionIds(text).flatMap((id) => {
        const row = asked.get(id)
        if (row === undefined) return []
        const content = parseJson(String(row.content))
        const prompt =
          typeof content === "object" && content !== null && "prompt" in content
            ? content.prompt
            : undefined
        return typeof prompt === "string" ? [[id, prompt] as const] : []
      })
    )
  const messages = database.prepare("UPDATE session_messages SET message_json = ? WHERE rowid = ?")
  batches(
    database,
    "session_messages",
    "message_json",
    "instr(message_json, 'question:') > 0",
    ({ id, text }) => {
      const rewritten = JSON.stringify(withQuestionWordsDeep(parseJson(text), promptsIn(text)))
      if (rewritten !== text) messages.run(rewritten, id)
    }
  )
  const search = database.prepare("UPDATE session_messages SET search_text = ? WHERE rowid = ?")
  batches(
    database,
    "session_messages",
    "search_text",
    "instr(search_text, 'question:') > 0",
    ({ id, text }) => {
      const rewritten = withQuestionWords(text, promptsIn(text))
      if (rewritten !== text) search.run(rewritten, id)
    }
  )
}

export const storedRefForms: Migration = {
  version: 214,
  name: "stored_ref_forms",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    rewriteQuestions(database)
    const names = artifactNames(database)
    for (const target of TARGETS) {
      const update = database.prepare(
        `UPDATE ${target.table} SET ${target.column} = ? WHERE rowid = ?`
      )
      const where = target.managed
        ? `instr(${target.column}, 'file-') > 0 OR instr(${target.column}, 'arden:managed-output/') > 0`
        : `instr(${target.column}, 'file-') > 0`
      batches(database, target.table, target.column, where, ({ id, text }) => {
        const rewritten = rewriteText(text, target, names)
        if (rewritten !== text) update.run(rewritten, id)
      })
    }
    const handles = procedureHandles(database)
    rewriteProcedure(database, "tool_calls", handles)
    rewriteProcedure(database, "pending_approvals", handles)
    database.exec(`UPDATE pending_approvals
      SET payload_json = replace(payload_json, '"grant_principal":"command:global"', '"grant_principal":"global"')
      WHERE instr(payload_json, '"grant_principal":"command:global"') > 0`)
  }
}
