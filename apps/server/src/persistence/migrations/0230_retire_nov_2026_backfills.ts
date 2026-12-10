import type { DatabaseSync } from "node:sqlite"
import { parseJsonText, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { uploadIdsIn } from "../sessions/chat-uploads.js"
import { retireBackfills } from "./retire-backfill.js"

const OLD_WORD = /(?:(?<![a-z])desk|Desk|(?<![A-Z])DESK)(?!top|Top|TOP)/
const OLD_WORDS = /(?:(?<![a-z])desk|Desk|(?<![A-Z])DESK)(?!top|Top|TOP)/g
const APP_WRITTEN_NAME = /^[A-Za-z][A-Za-z0-9_:.~-]*$/
const NEW_WORD: Readonly<Record<string, string>> = { desk: "space", Desk: "Space", DESK: "SPACE" }
const JSON_CONTAINER_OPENERS: ReadonlySet<string> = new Set(["{", "["])
const JSON_QUOTE = '"'
const JSON_ESCAPE = "\\"

const spaceText = (text: string): string =>
  text.replace(OLD_WORDS, (word) => NEW_WORD[word] ?? word)

const hasOldWord = (text: string): boolean => OLD_WORD.test(text)

const looksLikeJson = (text: string): boolean => {
  const start = text.trimStart()[0]
  return start !== undefined && JSON_CONTAINER_OPENERS.has(start)
}

const parsesAsJson = (text: string): boolean => parseJsonTextOrUndefined(text) !== undefined

const convertString = (text: string): string => {
  if (!hasOldWord(text)) return text
  if (APP_WRITTEN_NAME.test(text)) return spaceText(text)
  if (looksLikeJson(text) && parsesAsJson(text)) return rewriteJsonStringTokensInPlace(text)
  return text
}

const rewriteJsonStringTokensInPlace = (text: string): string => {
  let out = ""
  let index = 0
  while (index < text.length) {
    const quote = text.indexOf(JSON_QUOTE, index)
    if (quote === -1) break
    let end = quote + 1
    while (text[end] !== JSON_QUOTE) end += text[end] === JSON_ESCAPE ? 2 : 1
    const token = text.slice(quote, end + 1)
    const decoded: unknown = parseJsonText(token)
    const converted = typeof decoded === "string" ? convertString(decoded) : decoded
    out += text.slice(index, quote) + (converted === decoded ? token : JSON.stringify(converted))
    index = end + 1
  }
  return out + text.slice(index)
}

const spaceValue = <A>(value: A): A | string =>
  typeof value === "string" ? convertString(value) : value

const SPACE_WORDS_TABLES: ReadonlyArray<{
  readonly table: string
  readonly columns: ReadonlyArray<string>
  readonly extraWhere?: string
}> = [
  {
    table: "tool_calls",
    columns: ["tool_name", "arguments_json", "result_json"],
    extraWhere: "AND json_type(result_json, '$.stored_result') IS NULL"
  },
  {
    table: "session_messages",
    columns: ["message_json"],
    extraWhere: `AND NOT (
      role = 'tool'
      AND EXISTS (
        SELECT 1 FROM tool_calls AS call
        WHERE call.session_id = session_messages.session_id
          AND call.tool_call_id = json_extract(session_messages.message_json, '$.tool_call_id')
          AND json_type(call.result_json, '$.stored_result') IS NOT NULL
      )
    )`
  },
  { table: "chat_idempotency_keys", columns: ["message_json"] },
  { table: "run_model_usage", columns: ["usage_json"] },
  { table: "journal_records", columns: ["event_type", "data_json", "attributes_json"] }
]

const oldWordFilter = (columns: ReadonlyArray<string>): string =>
  columns
    .flatMap((c) => ["desk", "Desk", "DESK"].map((w) => `instr(${c}, '${w}') > 0`))
    .join(" OR ")

const isBackfillFinished = (database: DatabaseSync, name: string): boolean => {
  const row = database
    .prepare(
      "SELECT EXISTS (SELECT 1 FROM data_backfills WHERE name = ? AND finished_at IS NOT NULL) AS done"
    )
    .get(name)
  return row?.done === 1
}

const hasRemainingSpaceWords = (database: DatabaseSync): boolean => {
  if (isBackfillFinished(database, "space_words")) return false
  for (const entry of SPACE_WORDS_TABLES) {
    const rows = database
      .prepare(
        `SELECT ${entry.columns.join(", ")} FROM ${entry.table}
         WHERE (${oldWordFilter(entry.columns)}) ${entry.extraWhere ?? ""}`
      )
      .all()
    for (const row of rows) {
      if (entry.columns.some((column) => spaceValue(row[column]) !== row[column])) return true
    }
  }
  return false
}

const repairLeftoverSpaceWords = (database: DatabaseSync): void => {
  for (const entry of SPACE_WORDS_TABLES) {
    const rows = database
      .prepare(
        `SELECT rowid AS row_key, ${entry.columns.join(", ")} FROM ${entry.table}
         WHERE (${oldWordFilter(entry.columns)}) ${entry.extraWhere ?? ""}`
      )
      .all()
    for (const row of rows) {
      const updates: Array<{ readonly column: string; readonly value: string }> = []
      for (const column of entry.columns) {
        const current = row[column]
        if (typeof current !== "string") continue
        const next = convertString(current)
        if (next !== current) updates.push({ column, value: next })
      }
      if (updates.length === 0) continue
      const setClause = updates.map(({ column }) => `${column} = ?`).join(", ")
      const values = updates.map(({ value }) => value)
      database
        .prepare(`UPDATE ${entry.table} SET ${setClause} WHERE rowid = ?`)
        .run(...values, Number(row["row_key"]))
    }
  }
}

const hasRemainingChatUploadMessages = (database: DatabaseSync): boolean => {
  const rows = database
    .prepare(
      `SELECT m.message_json FROM session_messages AS m
       WHERE m.role IN ('user', 'interaction') AND instr(m.message_json, '/uploads/') > 0
         AND NOT EXISTS (SELECT 1 FROM chat_upload_unlisted WHERE message_rowid = m.message_rowid)
         AND NOT EXISTS (SELECT 1 FROM chat_upload_refs WHERE message_rowid = m.message_rowid)`
    )
    .all()
  return rows.some(
    (row) => typeof row["message_json"] === "string" && uploadIdsIn(row["message_json"]).length > 0
  )
}

const NOT_FINISHED = (name: string): string =>
  `NOT EXISTS (SELECT 1 FROM data_backfills WHERE name = '${name}' AND finished_at IS NOT NULL)`

export const retireNov2026Backfills = retireBackfills({
  version: 230,
  name: "retire_nov_2026_backfills",
  backfills: [
    {
      backfill: "session_fork_origin",
      remaining: `SELECT 1 FROM sessions
        WHERE ${NOT_FINISHED("session_fork_origin")}
          AND CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
            AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
            AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
            AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
            AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1 ELSE 0 END`
    },
    {
      backfill: "pending_decision_visibility_v2",
      remaining: `SELECT 1 FROM pending_approvals AS source
        WHERE ${NOT_FINISHED("pending_decision_visibility_v2")}
          AND source.status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS v
            WHERE v.viewer_session_id = source.session_id
              AND v.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
              AND v.run_id = source.run_id AND v.tool_call_id = source.tool_call_id)
          AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility_unresolved AS u
            WHERE u.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
              AND u.run_id = source.run_id AND u.tool_call_id = source.tool_call_id)`
    },
    {
      backfill: "chat_upload_messages",
      hasRemaining: hasRemainingChatUploadMessages
    },
    {
      backfill: "script_execution_progress",
      remaining: `SELECT 1 FROM code_mode_scripts
        WHERE ${NOT_FINISHED("script_execution_progress")}
          AND progress_json IS NULL`
    },
    {
      backfill: "message_turn_ids",
      remaining: `SELECT 1 FROM session_messages AS m
        WHERE NOT EXISTS (SELECT 1 FROM message_turns AS mt WHERE mt.message_rowid = m.message_rowid)`
    },
    {
      backfill: "run_outcome",
      remaining: `SELECT 1 FROM automation_runs AS run
        WHERE run.outcome IS NULL AND run.status <> 'running'
          AND (CASE
            WHEN run.skip_json IS NOT NULL THEN CASE json_extract(run.skip_json, '$.reason')
              WHEN 'prefilter' THEN 'skipped:prefilter' END
            WHEN run.disposition = 'superseded' THEN 'superseded'
            WHEN run.status IN ('failed', 'cancelled', 'interrupted') THEN run.status
            WHEN run.disposition = 'needs_you' THEN 'needs_you'
            WHEN EXISTS (SELECT 1 FROM run_sidecars AS sidecar WHERE sidecar.run_id = run.chat_run_id
              AND json_extract(sidecar.evidence_json, '$.automation_outcome') IS NOT NULL) THEN 'blocked'
            WHEN run.disposition IN ('no_change', 'skipped_no_input') THEN 'no_change'
            ELSE 'finished' END) IS NOT NULL`
    },
    {
      backfill: "automation_instruction_provenance",
      remaining: `SELECT 1 FROM scheduled_tasks
        WHERE ${NOT_FINISHED("automation_instruction_provenance")}
          AND purpose = 'user_automation' AND instruction_revision_id IS NULL`
    },
    {
      backfill: "space_task_revisions_baseline",
      remaining: `SELECT 1 FROM space_tasks AS entity
        WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id)`
    },
    {
      backfill: "space_revisions_baseline_v2",
      remaining: `SELECT 1 FROM spaces AS entity
        WHERE NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = entity.space_id)`
    },
    {
      backfill: "session_revisions_baseline_v2",
      remaining: `SELECT 1 FROM sessions AS entity
        WHERE NOT EXISTS (SELECT 1 FROM session_revisions WHERE session_id = entity.session_id)`
    },
    {
      backfill: "automation_configuration_revisions_baseline",
      remaining: `SELECT 1 FROM scheduled_tasks AS entity
        WHERE entity.purpose = 'user_automation' AND entity.builtin = 0
          AND NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = entity.task_id)`
    },
    {
      backfill: "orphan_agent_sessions",
      remaining: `SELECT 1 FROM sessions
        WHERE ${NOT_FINISHED("orphan_agent_sessions")}
          AND session_type = 'agent' AND NOT EXISTS (
            SELECT 1 FROM sessions AS parent WHERE parent.session_id = sessions.parent_session_id)`
    },
    {
      backfill: "space_words",
      hasRemaining: hasRemainingSpaceWords,
      repair: repairLeftoverSpaceWords
    }
  ],
  after: (database) => {
    database.exec("DROP INDEX IF EXISTS idx_sessions_fork_origin_backfill")
  }
})
