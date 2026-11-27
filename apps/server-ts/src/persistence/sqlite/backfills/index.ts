import { DECISION_ROUTE_SOURCE } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Exit, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { SqlClient } from "effect/unstable/sql"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonText, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"

import {
  APPROVAL_DELIVERY_MODE,
  APPROVAL_STATUS,
  fullResultJson,
  PersistedToolResultSchema,
  publishLargeToolResult,
  STORED_RESULT_INLINE_BYTES,
  storedResultJson
} from "../tool-rows.js"
import { JsonObjectSchema } from "../../json.js"
import { MESSAGE_AUTHOR, messageAuthor } from "../../transcript/model.js"
import { SessionForkOriginSchema } from "../../sessions/fork-origin.js"
import { SessionLifecycleEvents } from "../../sessions/events.js"
import { TOOL_STATUS } from "../status-sets.js"
import { ToolResultObjects } from "../../managed-output/tool-result-objects.js"
import { chatUploadMessagesBackfill } from "../chat-transcript.js"
import { decisionLineageSql } from "../../schema/decision-visibility.js"
import { decodeJson } from "../json.js"
import { deleteSessionTree, SESSION_TREE_DELETION } from "../session-tree-deletion.js"
import { inOwnSavepoint } from "../own-savepoint.js"
import {
  instructionDestination,
  instructionHash,
  type InstructionRow,
  instructionSnapshot,
  matchesInstructionReceipt
} from "../automation-update.js"
import { messageTurnIdsBackfill } from "../turns.js"
import { runOutcomeBackfill } from "../automation-run-outcome.js"
import { scriptProgressBackfill } from "../script-store.js"
import { spaceValue } from "../../space-words-released.js"
import {
  type AnyBackfill,
  type Backfill,
  type BackfillContext,
  checkBackfills,
  type PreparedBackfill
} from "./backfill.js"
import { userAutomationSql } from "../authority-sql.js"

const NAME = "automation_instruction_provenance"

export const automationInstructionBackfill: Backfill = {
  name: NAME,
  landed: "2026-11-09",
  chunk: Effect.fn("AutomationInstruction.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    if (cursor === undefined || cursor.startsWith("calls:")) {
      const after = cursor === undefined ? 0 : Number(cursor.slice(6))
      if (!Number.isSafeInteger(after) || after < 0)
        throw new Error("Invalid Automation receipt cursor")
      const window = yield* sql<{ readonly id: number }>`
        SELECT rowid AS id FROM tool_calls WHERE rowid > ${after}
        ORDER BY rowid LIMIT ${limit}`
      const last = window.at(-1)
      if (last === undefined) return { converted: 0, next: "autos:" }
      const receipts = yield* sql<{
        readonly call_rowid: number
        readonly run_id: string
        readonly tool_call_id: string
        readonly automation_ref: string
      }>`SELECT call.rowid AS call_rowid, call.run_id, call.tool_call_id,
          CASE WHEN json_valid(call.result_json)
            THEN json_extract(call.result_json, '$.data.automation_ref') END AS automation_ref
        FROM tool_calls AS call
        WHERE call.rowid BETWEEN ${window[0]?.id ?? last.id} AND ${last.id}
          AND call.tool_name IN ('automation_create', 'automation_update')
          AND call.status = 'completed'
          AND CASE WHEN json_valid(call.result_json)
            THEN COALESCE(json_extract(call.result_json, '$.is_error'), 0) = 0
              AND json_extract(call.result_json, '$.host.mutation_receipt.outcome') = 'applied'
              AND json_type(call.result_json, '$.data.automation_ref') = 'text'
            ELSE 0 END`
      for (const receipt of receipts) {
        yield* sql`INSERT INTO automation_instruction_candidates (
            automation_ref, call_rowid, source_run_id, source_tool_call_id
          ) SELECT ${receipt.automation_ref}, ${receipt.call_rowid},
              ${receipt.run_id}, ${receipt.tool_call_id}
            WHERE EXISTS (SELECT 1 FROM scheduled_tasks
              WHERE automation_ref = ${receipt.automation_ref} AND ${userAutomationSql()})
          ON CONFLICT(automation_ref) DO UPDATE SET
            call_rowid = excluded.call_rowid,
            source_run_id = excluded.source_run_id,
            source_tool_call_id = excluded.source_tool_call_id
          WHERE excluded.call_rowid > automation_instruction_candidates.call_rowid`
      }
      return {
        converted: receipts.length,
        next: window.length < limit ? "autos:" : `calls:${last.id}`
      }
    }
    if (!cursor.startsWith("autos:")) throw new Error("Invalid Automation revision cursor")
    const after = cursor.slice(6)
    const rows = yield* sql<
      InstructionRow & {
        readonly task_id: string
        readonly automation_ref: string
        readonly created_at: string
      }
    >`SELECT task_id, automation_ref, created_at, name, description, prompt,
        model, context_mode, triggers, thread_id, cooldown_minutes,
        prompt_author, instruction_revision_id
      FROM scheduled_tasks WHERE task_id > ${after} AND ${userAutomationSql()}
      ORDER BY task_id LIMIT ${limit}`
    let converted = 0
    for (const row of rows) {
      if (row.instruction_revision_id !== null) continue
      const snapshot = yield* Effect.try(() => instructionSnapshot(row)).pipe(Effect.option)
      if (Option.isNone(snapshot)) continue
      const payload = JSON.stringify(snapshot.value)
      const [candidate] = yield* sql<{
        readonly source_run_id: string
        readonly source_tool_call_id: string
        readonly tool_name: string
        readonly status: string
        readonly arguments_json: string
        readonly result_json: string | null
        readonly ended_at: string | null
      }>`SELECT candidate.source_run_id, candidate.source_tool_call_id,
          call.tool_name, call.status, call.arguments_json, call.result_json, call.ended_at
        FROM automation_instruction_candidates AS candidate
        JOIN tool_calls AS call ON call.run_id = candidate.source_run_id
          AND call.tool_call_id = candidate.source_tool_call_id
        WHERE candidate.automation_ref = ${row.automation_ref} LIMIT 1`
      const destination = yield* instructionDestination(sql, row.task_id, row.thread_id)
      const storedJson = candidate?.result_json
      const resultJson =
        storedJson === null || storedJson === undefined
          ? storedJson
          : yield* fullResultJson(storedJson).pipe(Effect.orElseSucceed(() => storedJson))
      const sourceMatches =
        candidate !== undefined &&
        candidate.status === TOOL_STATUS.completed &&
        resultJson !== null &&
        resultJson !== undefined &&
        (yield* Effect.try(() =>
          matchesInstructionReceipt({
            result: parseJsonText(resultJson),
            args: parseJsonText(candidate.arguments_json),
            toolName: candidate.tool_name,
            automationRef: row.automation_ref,
            destination,
            instruction: snapshot.value
          })
        ).pipe(Effect.orElseSucceed(() => false)))
      const source = sourceMatches ? candidate : undefined
      const [revision] = yield* sql<{ readonly revision_id: number }>`
        INSERT INTO automation_instruction_revisions (
          task_id, instruction_json, instruction_hash,
          prompt_author, source_run_id, source_tool_call_id, written_at
        ) VALUES (
          ${row.task_id}, ${payload}, ${instructionHash(payload)},
          ${row.prompt_author}, ${source?.source_run_id ?? null},
          ${source?.source_tool_call_id ?? null},
          ${source?.ended_at ?? row.created_at}
        ) RETURNING revision_id`
      if (revision === undefined) throw new Error("Automation backfill revision was not saved")
      yield* sql`UPDATE scheduled_tasks SET instruction_revision_id = ${revision.revision_id}
        WHERE task_id = ${row.task_id} AND instruction_revision_id IS NULL`
      converted += 1
    }
    const last = rows.at(-1)
    return {
      converted,
      next: last === undefined || rows.length < limit ? undefined : `autos:${last.task_id}`
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${NAME} LIMIT 1`
    if (state?.finished_at !== null && state?.finished_at !== undefined) return 0
    if (state?.cursor?.startsWith("autos:")) {
      const [row] = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM scheduled_tasks
        WHERE ${userAutomationSql()} AND instruction_revision_id IS NULL`
      return row?.n ?? 0
    }
    const after = state?.cursor?.startsWith("calls:") ? Number(state.cursor.slice(6)) : 0
    const [row] = yield* sql<{ readonly n: number }>`SELECT max(0,
      COALESCE((SELECT max(rowid) FROM tool_calls), 0) - ${after}) AS n`
    return row?.n ?? 0
  })
}

const MESSAGE_AUTHORS_BACKFILL = "message_authors"

const messageAuthorsBackfill: Backfill = {
  name: MESSAGE_AUTHORS_BACKFILL,
  landed: "2026-11-16",
  chunk: Effect.fn("MessageAuthors.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = Number(cursor ?? 0)
    const window = yield* sql<{
      readonly last: number | null
      readonly rows: number
    }>`
      SELECT max(message_rowid) AS last, count(*) AS rows FROM (
        SELECT message_rowid FROM session_messages WHERE message_rowid > ${after}
        ORDER BY message_rowid LIMIT ${limit})`
    const last = window[0]?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const unset = yield* sql<{
      readonly message_rowid: number
      readonly session_id: string
      readonly message_id: string
      readonly message_json: string
    }>`
      SELECT message_rowid, session_id, message_id, message_json FROM session_messages
      WHERE message_rowid > ${after} AND message_rowid <= ${last}
        AND role = ${ROLE.user} AND author IS NULL`
    const proofs = new Map<string, ReadonlySet<string>>()
    for (const row of unset) {
      const message = parseJsonTextOrUndefined(row.message_json)
      const marked = (isRecord(message) ? messageAuthor(message) : null) ?? MESSAGE_AUTHOR.unknown
      let author = marked
      if (
        isRecord(message) &&
        (marked === MESSAGE_AUTHOR.owner || marked === MESSAGE_AUTHOR.answer)
      ) {
        const known = proofs.get(row.session_id) ?? (yield* ownerProofs(sql, row.session_id))
        proofs.set(row.session_id, known)
        if (!known.has(proofKey(marked, message, row.message_id))) author = MESSAGE_AUTHOR.unknown
      }
      yield* sql`UPDATE session_messages SET author = ${author}
        WHERE message_rowid = ${row.message_rowid}`
    }
    return {
      converted: unset.length,
      next: (window[0]?.rows ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly n: number }>`
      SELECT CASE
        WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0))
      END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state
        ON state.name = ${MESSAGE_AUTHORS_BACKFILL}`
    return rows[0]?.n ?? 0
  })
}

const proofKey = (
  author: typeof MESSAGE_AUTHOR.owner | typeof MESSAGE_AUTHOR.answer,
  message: Readonly<Record<string, unknown>>,
  messageId: string
): string => {
  if (author === MESSAGE_AUTHOR.owner)
    return `turn:${typeof message.turn_id === "string" ? message.turn_id : messageId}`
  const answer = message.question_answer
  return `question:${isRecord(answer) && typeof answer.question_id === "string" ? answer.question_id : ""}`
}

const ownerProofs = Effect.fn("MessageAuthors.ownerProofs")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<{ readonly proof: string }>`
    WITH RECURSIVE chats(chat) AS (
      SELECT ${sessionId}
      UNION SELECT json_extract(branch.metadata, '$.fork_origin.sourceSessionId')
      FROM chats JOIN sessions AS branch ON branch.session_id = chats.chat)
    SELECT 'turn:' || json_extract(run.metadata_json, '$.turn_id') AS proof
    FROM chats JOIN chat_runs AS run ON run.session_id = chats.chat
    WHERE json_extract(run.metadata_json, '$.run_context.origin.kind') = 'chat'
      AND json_extract(run.metadata_json, '$.turn_id') IS NOT NULL
    UNION SELECT 'question:' || question.question_id
    FROM chats JOIN chat_runs AS run ON run.session_id = chats.chat
    JOIN run_questions AS question ON question.run_id = run.run_id
    WHERE question.resolution IS NOT NULL`
  return new Set(rows.map((row) => row.proof))
})

interface SourceRow {
  readonly rowid: number
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly delivery_mode: string
  readonly status: string
}

interface LineageRow {
  readonly session_type: string
  readonly edge_valid: number
}

const validLineage = Effect.fn("PendingDecisionVisibility.validLineage")(function* (
  sql: SqlClient.SqlClient,
  sourceSessionId: string
) {
  const rows = yield* sql.unsafe<LineageRow>(decisionLineageSql("?"), [sourceSessionId])
  return (
    rows.length > 0 &&
    rows.some((row) => row.session_type !== SESSION_TYPE.agent) &&
    rows.every((row) => row.edge_valid === 1)
  )
})

const pendingDecisionVisibilityBackfillParseCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) return 0
  const raw = cursor.includes(":") ? cursor.slice(cursor.indexOf(":") + 1) : cursor
  const rowid = Number(raw)
  if (!Number.isSafeInteger(rowid) || rowid < 0)
    throw new Error(`Invalid decision visibility cursor ${cursor}`)
  return rowid
}

const pendingDecisionVisibilityBackfill: Backfill = {
  name: "pending_decision_visibility_v2",
  landed: "2026-11-09",
  chunk: Effect.fn("PendingDecisionVisibility.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rowid = pendingDecisionVisibilityBackfillParseCursor(cursor)
    const rows = yield* sql<SourceRow>`SELECT rowid, run_id, session_id, tool_call_id,
        delivery_mode, status
      FROM pending_approvals WHERE status = 'pending' AND rowid > ${rowid}
      ORDER BY rowid LIMIT ${limit}`
    let converted = 0
    for (const source of rows) {
      if (source.status !== APPROVAL_STATUS.pending) continue
      const kind =
        source.delivery_mode === APPROVAL_DELIVERY_MODE.deferred
          ? DECISION_ROUTE_SOURCE.deferred
          : DECISION_ROUTE_SOURCE.run
      if (!(yield* validLineage(sql, source.session_id))) {
        yield* sql`INSERT OR IGNORE INTO pending_decision_visibility_unresolved (
          source_kind, run_id, tool_call_id)
          VALUES (${kind}, ${source.run_id}, ${source.tool_call_id})`
        continue
      }
      const existing = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM pending_decision_visibility
        WHERE viewer_session_id = ${source.session_id}
          AND source_kind = ${kind} AND run_id = ${source.run_id}
          AND tool_call_id = ${source.tool_call_id} LIMIT 1`
      if (existing.length > 0) continue
      yield* sql`UPDATE pending_approvals SET status = status
        WHERE rowid = ${source.rowid} AND status = 'pending'`
      converted += 1
    }
    const last = rows.at(-1)
    if (last !== undefined) return { converted, next: `p:${last.rowid}` }
    return { converted, next: undefined }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM pending_approvals AS source
      WHERE source.status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS visibility
          WHERE visibility.viewer_session_id = source.session_id
            AND visibility.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND visibility.run_id = source.run_id
            AND visibility.tool_call_id = source.tool_call_id)
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility_unresolved AS unresolved
          WHERE unresolved.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND unresolved.run_id = source.run_id
            AND unresolved.tool_call_id = source.tool_call_id)`
    return rows[0]?.count ?? 0
  })
}

const spaceHistoryBackfill: Backfill = {
  name: "space_revisions_baseline_v2",
  landed: "2026-11-09",
  chunk: Effect.fn("ContextHistory.spaceBaseline")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{
      readonly id: string
    }>`SELECT space_id AS id FROM spaces AS entity WHERE space_id > ${cursor ?? ""} AND 1 ORDER BY space_id LIMIT ${limit}`
    const inserted = yield* Effect.forEach(
      rows,
      (row) => sql`INSERT INTO space_revisions (space_id, version, kind, state_json, recorded_at)
      SELECT entity.space_id, 1, 'baseline', json_object('name', entity.name, 'instructions', entity.instructions, 'instructions_source', entity.instructions_source, 'page_path', entity.page_path, 'page_id', entity.page_id, 'inference_policy', entity.inference_policy, 'archived_at', entity.archived_at), ${now} FROM spaces AS entity
      WHERE entity.space_id = ${row.id} AND NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = entity.space_id) RETURNING version`
    )
    return {
      converted: inserted.reduce((total, rows) => total + rows.length, 0),
      next: rows.length < limit ? undefined : rows.at(-1)?.id
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      readonly count: number
    }>`SELECT COUNT(*) AS count FROM spaces AS entity WHERE 1 AND NOT EXISTS (SELECT 1 FROM space_revisions WHERE space_id = entity.space_id)`
    return row?.count ?? 0
  })
}

const sessionHistoryBackfill: Backfill = {
  name: "session_revisions_baseline_v2",
  landed: "2026-11-09",
  chunk: Effect.fn("ContextHistory.sessionBaseline")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{
      readonly id: string
    }>`SELECT session_id AS id FROM sessions AS entity WHERE session_id > ${cursor ?? ""} AND 1 ORDER BY session_id LIMIT ${limit}`
    const inserted = yield* Effect.forEach(
      rows,
      (
        row
      ) => sql`INSERT INTO session_revisions (session_id, version, kind, state_json, recorded_at)
      SELECT entity.session_id, 1, 'baseline', json_object('name', entity.name, 'archived_at', entity.archived_at, 'session_type', entity.session_type, 'origin_automation_id', entity.origin_automation_id, 'parent_session_id', entity.parent_session_id, 'parent_run_id', entity.parent_run_id, 'parent_tool_call_id', entity.parent_tool_call_id, 'parent_message_id', entity.parent_message_id, 'space_id', entity.space_id, 'chat_model', entity.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(entity.metadata) THEN entity.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (entity.metadata IS NULL OR json_valid(entity.metadata))), ${now} FROM sessions AS entity
      WHERE entity.session_id = ${row.id} AND NOT EXISTS (SELECT 1 FROM session_revisions WHERE session_id = entity.session_id) RETURNING version`
    )
    return {
      converted: inserted.reduce((total, rows) => total + rows.length, 0),
      next: rows.length < limit ? undefined : rows.at(-1)?.id
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      readonly count: number
    }>`SELECT COUNT(*) AS count FROM sessions AS entity WHERE 1 AND NOT EXISTS (SELECT 1 FROM session_revisions WHERE session_id = entity.session_id)`
    return row?.count ?? 0
  })
}

const automationHistoryBackfill: Backfill = {
  name: "automation_configuration_revisions_baseline",
  landed: "2026-11-09",
  chunk: Effect.fn("ContextHistory.automationBaseline")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{
      readonly id: string
    }>`SELECT task_id AS id FROM scheduled_tasks AS entity WHERE task_id > ${cursor ?? ""} AND ${userAutomationSql("entity")} AND entity.builtin = 0 ORDER BY task_id LIMIT ${limit}`
    const inserted = yield* Effect.forEach(
      rows,
      (
        row
      ) => sql`INSERT INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at)
      SELECT entity.task_id, 1, 'baseline', json_object('name', entity.name, 'description', entity.description, 'description_source', entity.description_source, 'enabled', entity.enabled, 'auto_approve', entity.auto_approve, 'tool_scope', entity.tool_scope, 'purpose', entity.purpose, 'owner_space_id', entity.owner_space_id, 'owner_task_id', entity.owner_task_id, 'instruction_revision_id', entity.instruction_revision_id), ${now} FROM scheduled_tasks AS entity
      WHERE entity.task_id = ${row.id} AND NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = entity.task_id) RETURNING version`
    )
    return {
      converted: inserted.reduce((total, rows) => total + rows.length, 0),
      next: rows.length < limit ? undefined : rows.at(-1)?.id
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      readonly count: number
    }>`SELECT COUNT(*) AS count FROM scheduled_tasks AS entity WHERE ${userAutomationSql("entity")} AND entity.builtin = 0 AND NOT EXISTS (SELECT 1 FROM automation_configuration_revisions WHERE task_id = entity.task_id)`
    return row?.count ?? 0
  })
}

const SPACE_WORDS_BACKFILL = "space_words"

const TABLES: ReadonlyArray<{ readonly table: string; readonly columns: ReadonlyArray<string> }> = [
  { table: "tool_calls", columns: ["tool_name", "arguments_json", "result_json"] },
  { table: "session_messages", columns: ["message_json"] },
  { table: "chat_idempotency_keys", columns: ["message_json"] },
  { table: "run_model_usage", columns: ["usage_json"] },
  { table: "journal_records", columns: ["event_type", "data_json", "attributes_json"] }
]

const oldWordFilter = (columns: ReadonlyArray<string>): string =>
  columns
    .flatMap((column) => ["desk", "Desk", "DESK"].map((word) => `instr(${column}, '${word}') > 0`))
    .join(" OR ")

const parseCursor = (cursor: string | undefined) => {
  const [table, rowid] = (cursor ?? "0:0").split(":")
  return { table: Number(table ?? 0), rowid: Number(rowid ?? 0) }
}

const spaceWordsBackfill: Backfill = {
  name: SPACE_WORDS_BACKFILL,
  landed: "2026-11-09",
  chunk: Effect.fn("SpaceWords.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const at = parseCursor(cursor)
    const entry = TABLES[at.table]
    if (entry === undefined) return { converted: 0, next: undefined }
    const rows = yield* sql<Record<string, unknown>>`
      SELECT rowid AS row_key, ${sql.literal(entry.columns.join(", "))}
      FROM ${sql.literal(entry.table)}
      WHERE rowid > ${at.rowid} AND (${sql.literal(oldWordFilter(entry.columns))})
      ORDER BY rowid LIMIT ${limit}
    `
    let converted = 0
    for (const row of rows) {
      const changed = entry.columns.filter((column) => spaceValue(row[column]) !== row[column])
      if (changed.length === 0) continue
      converted += 1
      const assignments = changed.map(
        (column) => sql`${sql.literal(column)} = ${spaceValue(row[column]) as string}`
      )
      yield* sql`UPDATE ${sql.literal(entry.table)} SET ${sql.csv(assignments)} WHERE rowid = ${Number(row["row_key"])}`
    }
    const last = rows.at(-1)
    if (rows.length === limit && last !== undefined)
      return { converted, next: `${at.table}:${Number(last["row_key"])}` }
    return { converted, next: at.table + 1 < TABLES.length ? `${at.table + 1}:0` : undefined }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const state = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${SPACE_WORDS_BACKFILL}
    `
    if (state[0]?.finished_at != null) return 0
    const at = parseCursor(state[0]?.cursor ?? undefined)
    let remaining = 0
    for (const [index, entry] of TABLES.entries()) {
      if (index < at.table) continue
      const rows = yield* sql<{ readonly top: number | null }>`
        SELECT max(rowid) AS top FROM ${sql.literal(entry.table)}
      `
      const top = rows[0]?.top ?? 0
      remaining += Math.max(0, top - (index === at.table ? at.rowid : 0))
    }
    return remaining
  })
}

const AFTER: ReadonlyArray<string> = [scriptProgressBackfill.name, spaceWordsBackfill.name]

const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(PersistedToolResultSchema))

interface LargeRow {
  readonly row_key: number
  readonly session_id: string
  readonly tool_name: string
  readonly tool_call_id: string
  readonly result_json: string
}

const swapRows = Effect.fn("ToolResults.slimBackfillSwap")(function* (
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = yield* sql`
      UPDATE tool_calls SET result_json = ${swap.to}
      WHERE rowid = ${swap.rowKey} AND result_json = ${swap.from}
      RETURNING rowid`
    converted += changed.length
  }
  return converted
})

const slimToolResultsBackfill: PreparedBackfill = {
  name: "slim_tool_results",
  landed: "2026-11-13",
  prepare: Effect.fn("ToolResults.slimBackfillPrepare")(function* ({ cursor, limit, reader }) {
    if ((yield* ToolResultObjects) === undefined)
      return Effect.succeed({ converted: 0, next: undefined })
    const finished = yield* reader<{ readonly name: string }>`
      SELECT name FROM data_backfills
      WHERE name IN ${reader.in(AFTER)} AND finished_at IS NOT NULL`
    if (finished.length < AFTER.length)
      return yield* Effect.fail(
        new Error(`Tool results are slimmed after the ${AFTER.join(" and ")} backfills`)
      )
    const after = cursor === undefined ? 0 : Number(cursor)
    const rows = yield* reader<LargeRow>`
      SELECT rowid AS row_key, session_id, tool_name, tool_call_id, result_json FROM tool_calls
      WHERE rowid > ${after} AND octet_length(result_json) > ${STORED_RESULT_INLINE_BYTES}
        AND json_type(result_json, '$.stored_result') IS NULL
      ORDER BY rowid LIMIT ${limit}`
    const swaps: Array<{ readonly rowKey: number; readonly from: string; readonly to: string }> = []
    for (const row of rows) {
      const result = Option.getOrUndefined(decodeResult(row.result_json))
      if (result === undefined) continue
      const published = yield* publishLargeToolResult(
        { sessionId: row.session_id, toolName: row.tool_name, toolCallId: row.tool_call_id },
        result
      )
      if (published === undefined) continue
      swaps.push({
        rowKey: row.row_key,
        from: row.result_json,
        to: yield* storedResultJson(result, published)
      })
    }
    const last = rows.at(-1)
    const next = rows.length < limit || last === undefined ? undefined : String(last.row_key)
    return swapRows(swaps).pipe(Effect.map((converted) => ({ converted, next })))
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const state = yield* sql<{ readonly cursor: string | null }>`
      SELECT cursor FROM data_backfills WHERE name = 'slim_tool_results'`
    const top = yield* sql<{
      readonly top: number | null
    }>`SELECT max(rowid) AS top FROM tool_calls`
    return Math.max(0, (top[0]?.top ?? 0) - Number(state[0]?.cursor ?? 0))
  })
}

const LegacyForkSchema = Schema.Struct({
  source_session_id: Schema.NonEmptyString,
  through_sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))
})

const sessionForkOriginBackfill: Backfill = {
  name: "session_fork_origin",
  landed: "2026-11-09",
  chunk: Effect.fn("SessionForkOrigin.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{
      readonly session_id: string
      readonly started_at: string
      readonly metadata: string | null
    }>`SELECT session_id, started_at, metadata FROM sessions
       WHERE session_id > ${cursor ?? ""}
         AND CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
           AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
           AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
           AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
           AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1
           ELSE 0 END
       ORDER BY session_id LIMIT ${limit}`
    let converted = 0
    for (const row of rows) {
      const decoded = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}").pipe(Effect.option)
      if (Option.isNone(decoded)) continue
      const current = Schema.decodeUnknownOption(SessionForkOriginSchema)(decoded.value.fork_origin)
      if (Option.isSome(current)) {
        yield* sql`UPDATE sessions SET metadata = json_remove(metadata, '$.fork_of')
          WHERE session_id = ${row.session_id}`
        converted += 1
        continue
      }
      const legacy = Schema.decodeUnknownOption(LegacyForkSchema)(decoded.value.fork_of)
      if (Option.isNone(legacy)) continue
      const source = yield* sql<{
        readonly public_ref: string | null
        readonly message_id: string | null
      }>`SELECT (SELECT public_ref FROM sessions WHERE session_id = ${legacy.value.source_session_id}) AS public_ref,
            (SELECT message_id FROM session_messages
              WHERE session_id = ${legacy.value.source_session_id}
                AND seq = ${legacy.value.through_sequence}) AS message_id`
      const origin = Schema.decodeUnknownOption(SessionForkOriginSchema)({
        sourceSessionId: legacy.value.source_session_id,
        sourceSessionRef: source[0]?.public_ref ?? null,
        throughSequence: legacy.value.through_sequence,
        sourceMessageId: source[0]?.message_id ?? null,
        createdAt: row.started_at
      })
      if (Option.isNone(origin)) continue
      yield* sql`UPDATE sessions
        SET metadata = json_set(json_remove(COALESCE(metadata, '{}'), '$.fork_of'),
          '$.fork_origin', json(${JSON.stringify(origin.value)}))
        WHERE session_id = ${row.session_id}
          AND CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object' ELSE 0 END`
      converted += 1
    }
    const last = rows.at(-1)
    return {
      converted,
      next: last === undefined ? undefined : String(last.session_id)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM sessions
      WHERE CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
        AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
        AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
        AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
        AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1
        ELSE 0 END`
    return rows[0]?.count ?? 0
  })
}

const taskHistoryBackfill: Backfill = {
  name: "space_task_revisions_baseline",
  landed: "2026-11-09",
  chunk: Effect.fn("WorkHistory.taskHistoryBackfill")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{
      readonly id: string
    }>`SELECT item_id AS id FROM space_tasks WHERE item_id > ${cursor ?? ""} ORDER BY item_id LIMIT ${limit}`
    const inserted = yield* Effect.forEach(
      rows,
      (row) =>
        sql`INSERT INTO space_task_revisions (item_id, version, kind, state_json, recorded_at) SELECT entity.item_id, 1, 'baseline', json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]'))), ${now} FROM space_tasks AS entity WHERE entity.item_id = ${row.id} AND NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id) RETURNING version`
    )
    return {
      converted: inserted.reduce((total, entries) => total + entries.length, 0),
      next: rows.length < limit ? undefined : rows.at(-1)?.id
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      readonly count: number
    }>`SELECT COUNT(*) AS count FROM space_tasks AS entity WHERE NOT EXISTS (SELECT 1 FROM space_task_revisions WHERE item_id = entity.item_id)`
    return row?.count ?? 0
  })
}

const proposalHistoryBackfill: Backfill = {
  name: "task_proposal_revisions_baseline",
  landed: "2026-11-09",
  chunk: Effect.fn("WorkHistory.proposalHistoryBackfill")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const now = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{
      readonly id: string
    }>`SELECT proposal_id AS id FROM task_proposals WHERE proposal_id > ${cursor ?? ""} ORDER BY proposal_id LIMIT ${limit}`
    const inserted = yield* Effect.forEach(
      rows,
      (row) =>
        sql`INSERT INTO task_proposal_revisions (proposal_id, version, kind, state_json, recorded_at) SELECT entity.proposal_id, 1, 'baseline', json_object('place', entity.place, 'space_id', entity.space_id, 'chat_session_id', entity.chat_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'owner', entity.owner, 'capture_json', entity.capture_json, 'sources_json', entity.sources_json, 'signal_json', entity.signal_json, 'evidence_revision_key', entity.evidence_revision_key, 'candidate_hash', entity.candidate_hash, 'source_run_id', entity.source_run_id, 'source_session_id', entity.source_session_id, 'source_turn_id', entity.source_turn_id, 'source_tool_call_id', entity.source_tool_call_id, 'capture_policy_json', entity.capture_policy_json, 'revision', entity.revision, 'status', entity.status, 'item_id', entity.item_id, 'settlement_client_id', entity.settlement_client_id, 'settlement_decision', entity.settlement_decision, 'settlement_task_json', entity.settlement_task_json, 'settled_at', entity.settled_at, 'retirement_json', entity.retirement_json), ${now} FROM task_proposals AS entity WHERE entity.proposal_id = ${row.id} AND NOT EXISTS (SELECT 1 FROM task_proposal_revisions WHERE proposal_id = entity.proposal_id) RETURNING version`
    )
    return {
      converted: inserted.reduce((total, entries) => total + entries.length, 0),
      next: rows.length < limit ? undefined : rows.at(-1)?.id
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{
      readonly count: number
    }>`SELECT COUNT(*) AS count FROM task_proposals AS entity WHERE NOT EXISTS (SELECT 1 FROM task_proposal_revisions WHERE proposal_id = entity.proposal_id)`
    return row?.count ?? 0
  })
}

const KEY_MESSAGE_COPIES_BACKFILL = "key_message_copies"

const keyMessageCopiesBackfill: Backfill = {
  name: KEY_MESSAGE_COPIES_BACKFILL,
  landed: "2026-11-13",
  chunk: Effect.fn("KeyMessageCopies.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = cursor === undefined ? 0 : Number(cursor)
    const window = yield* sql<{ readonly last: number | null; readonly keys: number }>`
      SELECT max(rowid) AS last, count(*) AS keys FROM (
        SELECT rowid FROM chat_idempotency_keys WHERE rowid > ${after} ORDER BY rowid LIMIT ${limit}
      )
    `
    const last = window[0]?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const released = yield* sql<{ readonly rowid: number }>`
      UPDATE chat_idempotency_keys SET message_json = NULL
      WHERE rowid > ${after} AND rowid <= ${last} AND message_json IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM session_messages AS transcript
          WHERE transcript.session_id = chat_idempotency_keys.session_id
            AND transcript.message_id = chat_idempotency_keys.message_id
        )
      RETURNING rowid
    `
    return {
      converted: released.length,
      next: (window[0]?.keys ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const state = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${KEY_MESSAGE_COPIES_BACKFILL}
    `
    if (state[0]?.finished_at != null) return 0
    const rows = yield* sql<{ readonly top: number | null }>`
      SELECT max(rowid) AS top FROM chat_idempotency_keys
    `
    return Math.max(0, (rows[0]?.top ?? 0) - Number(state[0]?.cursor ?? 0))
  })
}

const TREES_PER_CHUNK = 20

const orphanAgent = `session_type = 'agent' AND NOT EXISTS (
  SELECT 1 FROM sessions AS parent WHERE parent.session_id = sessions.parent_session_id)`

const orphanAgentSessionsBackfill: Backfill<unknown, BackfillContext> = {
  name: "orphan_agent_sessions",
  landed: "2026-11-09",
  chunk: Effect.fn("OrphanAgentSessions.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const sessionEvents = yield* SessionLifecycleEvents
    const orphans = yield* sql<{ readonly session_id: string }>`SELECT session_id FROM sessions
      WHERE session_id > ${cursor ?? ""} AND ${sql.literal(orphanAgent)}
      ORDER BY session_id LIMIT ${Math.min(limit, TREES_PER_CHUNK)}`
    let converted = 0
    for (const orphan of orphans) {
      const deleted = yield* inOwnSavepoint(
        sql,
        deleteSessionTree(
          sql,
          sessionEvents,
          sql`session_id = ${orphan.session_id} AND ${sql.literal(orphanAgent)}`
        )
      )
      if (Exit.isFailure(deleted))
        yield* Effect.logWarning("Could not delete an orphaned agent", {
          sessionId: orphan.session_id,
          cause: deleted.cause
        })
      else if (deleted.value.kind === SESSION_TREE_DELETION.deleted)
        converted += deleted.value.sessions
    }
    return { converted, next: orphans.at(-1)?.session_id }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count FROM sessions
      WHERE ${sql.literal(orphanAgent)}`
    return rows[0]?.count ?? 0
  })
}

export const backfills: ReadonlyArray<AnyBackfill> = checkBackfills([
  pendingDecisionVisibilityBackfill,
  chatUploadMessagesBackfill,
  scriptProgressBackfill,
  messageTurnIdsBackfill,
  runOutcomeBackfill,
  sessionForkOriginBackfill,
  automationInstructionBackfill,
  taskHistoryBackfill,
  proposalHistoryBackfill,
  spaceHistoryBackfill,
  sessionHistoryBackfill,
  automationHistoryBackfill,
  orphanAgentSessionsBackfill,
  spaceWordsBackfill,
  keyMessageCopiesBackfill,
  slimToolResultsBackfill,
  messageAuthorsBackfill
])
