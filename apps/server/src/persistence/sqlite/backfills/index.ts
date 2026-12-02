import { DECISION_ROUTE_SOURCE } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Exit, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { SqlClient, type Statement } from "effect/unstable/sql"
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
import { activeRunStatusList, TOOL_STATUS } from "../status-sets.js"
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
import { questionIds, withQuestionWords } from "../../work/question-words.js"
import { storedReadFormsBackfill } from "./stored-read-forms.js"
import { storedRefFormsBackfill } from "./stored-ref-forms.js"

const baselineHistoryBackfill = (config: {
  readonly name: string
  readonly span: string
  readonly table: string
  readonly revTable: string
  readonly idCol: string
  readonly extraWhere?: (sql: SqlClient.SqlClient) => Statement.Fragment
  readonly stateExpr: string
}): Backfill => {
  return {
    name: config.name,
    landed: "2026-11-09",
    chunk: Effect.fn(config.span)(function* ({ cursor, limit }) {
      const sql = yield* SqlClient.SqlClient
      const now = DateTime.formatIso(yield* DateTime.now)
      const extraWhere = config.extraWhere === undefined ? sql`1` : config.extraWhere(sql)
      const rows = yield* sql<{ readonly id: string }>`
        SELECT ${sql.literal(config.idCol)} AS id FROM ${sql.literal(config.table)} AS entity
        WHERE ${sql.literal(config.idCol)} > ${cursor ?? ""} AND ${extraWhere}
        ORDER BY ${sql.literal(config.idCol)} LIMIT ${limit}`
      const inserted = yield* Effect.forEach(
        rows,
        (
          row
        ) => sql`INSERT INTO ${sql.literal(config.revTable)} (${sql.literal(config.idCol)}, version, kind, state_json, recorded_at)
          SELECT entity.${sql.literal(config.idCol)}, 1, 'baseline', ${sql.literal(config.stateExpr)}, ${now}
          FROM ${sql.literal(config.table)} AS entity
          WHERE entity.${sql.literal(config.idCol)} = ${row.id}
            AND NOT EXISTS (SELECT 1 FROM ${sql.literal(config.revTable)} WHERE ${sql.literal(config.idCol)} = entity.${sql.literal(config.idCol)})
          RETURNING version`
      )
      return {
        converted: inserted.reduce((total, entries) => total + entries.length, 0),
        next: rows.length < limit ? undefined : rows.at(-1)?.id
      }
    }),
    remaining: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const extraWhere = config.extraWhere === undefined ? sql`1` : config.extraWhere(sql)
      const [row] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM ${sql.literal(config.table)} AS entity
        WHERE ${extraWhere}
          AND NOT EXISTS (SELECT 1 FROM ${sql.literal(config.revTable)} WHERE ${sql.literal(config.idCol)} = entity.${sql.literal(config.idCol)})`
      return row?.count ?? 0
    })
  }
}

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
        SELECT rowid AS id FROM tool_calls WHERE rowid > ${after} ORDER BY rowid LIMIT ${limit}`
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
            call_rowid = excluded.call_rowid, source_run_id = excluded.source_run_id,
            source_tool_call_id = excluded.source_tool_call_id
          WHERE excluded.call_rowid > automation_instruction_candidates.call_rowid`
      }
      return {
        converted: receipts.length,
        next: window.length < limit ? "autos:" : `calls:${last.id}`
      }
    }
    if (!cursor.startsWith("autos:")) throw new Error("Invalid Automation revision cursor")
    const rows = yield* sql<
      InstructionRow & {
        readonly task_id: string
        readonly automation_ref: string
        readonly created_at: string
      }
    >`SELECT task_id, automation_ref, created_at, name, description, prompt,
        model, context_mode, triggers, thread_id, cooldown_minutes,
        prompt_author, instruction_revision_id
      FROM scheduled_tasks WHERE task_id > ${cursor.slice(6)} AND ${userAutomationSql()}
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
        storedJson == null
          ? storedJson
          : yield* fullResultJson(storedJson).pipe(Effect.orElseSucceed(() => storedJson))
      const sourceMatches =
        candidate !== undefined &&
        candidate.status === TOOL_STATUS.completed &&
        resultJson != null &&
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
          ${source?.source_tool_call_id ?? null}, ${source?.ended_at ?? row.created_at}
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
    if (state?.finished_at != null) return 0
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

const messageAuthorsBackfill: Backfill = {
  name: MESSAGE_AUTHORS_BACKFILL,
  landed: "2026-11-16",
  chunk: Effect.fn("MessageAuthors.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = Number(cursor ?? 0)
    const [window] = yield* sql<{ readonly last: number | null; readonly rows: number }>`
      SELECT max(message_rowid) AS last, count(*) AS rows FROM (
        SELECT message_rowid FROM session_messages WHERE message_rowid > ${after}
        ORDER BY message_rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const unset = yield* sql<{
      readonly message_rowid: number
      readonly session_id: string
      readonly message_id: string
      readonly message_json: string
    }>`SELECT message_rowid, session_id, message_id, message_json FROM session_messages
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
      yield* sql`UPDATE session_messages SET author = ${author} WHERE message_rowid = ${row.message_rowid}`
    }
    return { converted: unset.length, next: (window?.rows ?? 0) < limit ? undefined : String(last) }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly n: number }>`
      SELECT CASE WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0)) END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state ON state.name = ${MESSAGE_AUTHORS_BACKFILL}`
    return row?.n ?? 0
  })
}

const pendingDecisionVisibilityBackfill: Backfill = {
  name: "pending_decision_visibility_v2",
  landed: "2026-11-09",
  chunk: Effect.fn("PendingDecisionVisibility.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    let rowid = 0
    if (cursor !== undefined) {
      rowid = Number(cursor.includes(":") ? cursor.slice(cursor.indexOf(":") + 1) : cursor)
      if (!Number.isSafeInteger(rowid) || rowid < 0)
        throw new Error(`Invalid decision visibility cursor ${cursor}`)
    }
    const rows = yield* sql<{
      readonly rowid: number
      readonly run_id: string
      readonly session_id: string
      readonly tool_call_id: string
      readonly delivery_mode: string
      readonly status: string
    }>`SELECT rowid, run_id, session_id, tool_call_id, delivery_mode, status
      FROM pending_approvals WHERE status = 'pending' AND rowid > ${rowid}
      ORDER BY rowid LIMIT ${limit}`
    let converted = 0
    for (const source of rows) {
      if (source.status !== APPROVAL_STATUS.pending) continue
      const kind =
        source.delivery_mode === APPROVAL_DELIVERY_MODE.deferred
          ? DECISION_ROUTE_SOURCE.deferred
          : DECISION_ROUTE_SOURCE.run
      const lineage = yield* sql.unsafe<{
        readonly session_type: string
        readonly edge_valid: number
      }>(decisionLineageSql("?"), [source.session_id])
      const valid =
        lineage.length > 0 &&
        lineage.some((r) => r.session_type !== SESSION_TYPE.agent) &&
        lineage.every((r) => r.edge_valid === 1)
      if (!valid) {
        yield* sql`INSERT OR IGNORE INTO pending_decision_visibility_unresolved (source_kind, run_id, tool_call_id)
          VALUES (${kind}, ${source.run_id}, ${source.tool_call_id})`
        continue
      }
      const existing = yield* sql`SELECT 1 FROM pending_decision_visibility
        WHERE viewer_session_id = ${source.session_id} AND source_kind = ${kind}
          AND run_id = ${source.run_id} AND tool_call_id = ${source.tool_call_id} LIMIT 1`
      if (existing.length > 0) continue
      yield* sql`UPDATE pending_approvals SET status = status WHERE rowid = ${source.rowid} AND status = 'pending'`
      converted += 1
    }
    const last = rows.at(-1)
    return { converted, next: last === undefined ? undefined : `p:${last.rowid}` }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM pending_approvals AS source
      WHERE source.status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS v
          WHERE v.viewer_session_id = source.session_id
            AND v.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND v.run_id = source.run_id AND v.tool_call_id = source.tool_call_id)
        AND NOT EXISTS (SELECT 1 FROM pending_decision_visibility_unresolved AS u
          WHERE u.source_kind = CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END
            AND u.run_id = source.run_id AND u.tool_call_id = source.tool_call_id)`
    return row?.count ?? 0
  })
}

const spaceHistoryBackfill = baselineHistoryBackfill({
  name: "space_revisions_baseline_v2",
  span: "ContextHistory.spaceBaseline",
  table: "spaces",
  revTable: "space_revisions",
  idCol: "space_id",
  stateExpr:
    "json_object('name', entity.name, 'instructions', entity.instructions, 'instructions_source', entity.instructions_source, 'page_path', entity.page_path, 'page_id', entity.page_id, 'inference_policy', entity.inference_policy, 'archived_at', entity.archived_at)"
})

const sessionHistoryBackfill = baselineHistoryBackfill({
  name: "session_revisions_baseline_v2",
  span: "ContextHistory.sessionBaseline",
  table: "sessions",
  revTable: "session_revisions",
  idCol: "session_id",
  stateExpr:
    "json_object('name', entity.name, 'archived_at', entity.archived_at, 'session_type', entity.session_type, 'origin_automation_id', entity.origin_automation_id, 'parent_session_id', entity.parent_session_id, 'parent_run_id', entity.parent_run_id, 'parent_tool_call_id', entity.parent_tool_call_id, 'parent_message_id', entity.parent_message_id, 'space_id', entity.space_id, 'chat_model', entity.chat_model, 'approval_mode', json_extract(CASE WHEN json_valid(entity.metadata) THEN entity.metadata ELSE '{}' END, '$.approval_mode'), 'metadata_valid', (entity.metadata IS NULL OR json_valid(entity.metadata)))"
})

const automationHistoryBackfill = baselineHistoryBackfill({
  name: "automation_configuration_revisions_baseline",
  span: "ContextHistory.automationBaseline",
  table: "scheduled_tasks",
  revTable: "automation_configuration_revisions",
  idCol: "task_id",
  extraWhere: (sql) => sql`${userAutomationSql("entity")} AND entity.builtin = 0`,
  stateExpr:
    "json_object('name', entity.name, 'description', entity.description, 'description_source', entity.description_source, 'enabled', entity.enabled, 'auto_approve', entity.auto_approve, 'tool_scope', entity.tool_scope, 'purpose', entity.purpose, 'owner_space_id', entity.owner_space_id, 'owner_task_id', entity.owner_task_id, 'instruction_revision_id', entity.instruction_revision_id)"
})

const taskHistoryBackfill = baselineHistoryBackfill({
  name: "space_task_revisions_baseline",
  span: "WorkHistory.taskHistoryBackfill",
  table: "space_tasks",
  revTable: "space_task_revisions",
  idCol: "item_id",
  stateExpr:
    "json_object('space_id', entity.space_id, 'home_session_id', entity.home_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'status', entity.status, 'owner', entity.owner, 'runs_in', entity.runs_in, 'token_budget', entity.token_budget, 'blocked', entity.blocked, 'waiting_on', entity.waiting_on, 'due_at', entity.due_at, 'next_attempt_at', entity.next_attempt_at, 'completed_at', entity.completed_at, 'created_by', entity.created_by, 'capture', entity.capture, 'continuation_context', entity.continuation_context, 'origin_message_id', entity.origin_message_id, 'original_body', entity.original_body, 'sources', json(COALESCE((SELECT json_group_array(json(source)) FROM (SELECT source FROM space_task_sources WHERE item_id = entity.item_id ORDER BY source_key)), '[]')))"
})

const proposalHistoryBackfill = baselineHistoryBackfill({
  name: "task_proposal_revisions_baseline",
  span: "WorkHistory.proposalHistoryBackfill",
  table: "task_proposals",
  revTable: "task_proposal_revisions",
  idCol: "proposal_id",
  stateExpr:
    "json_object('place', entity.place, 'space_id', entity.space_id, 'chat_session_id', entity.chat_session_id, 'stable_key', entity.stable_key, 'text', entity.text, 'body', entity.body, 'owner', entity.owner, 'capture_json', entity.capture_json, 'sources_json', entity.sources_json, 'signal_json', entity.signal_json, 'evidence_revision_key', entity.evidence_revision_key, 'candidate_hash', entity.candidate_hash, 'source_run_id', entity.source_run_id, 'source_session_id', entity.source_session_id, 'source_turn_id', entity.source_turn_id, 'source_tool_call_id', entity.source_tool_call_id, 'capture_policy_json', entity.capture_policy_json, 'revision', entity.revision, 'status', entity.status, 'item_id', entity.item_id, 'settlement_client_id', entity.settlement_client_id, 'settlement_decision', entity.settlement_decision, 'settlement_task_json', entity.settlement_task_json, 'settled_at', entity.settled_at, 'retirement_json', entity.retirement_json)"
})

const SPACE_WORDS_BACKFILL = "space_words"
const TABLES: ReadonlyArray<{
  readonly table: string
  readonly columns: ReadonlyArray<string>
  readonly extraWhere?: (sql: SqlClient.SqlClient) => Statement.Fragment
}> = [
  {
    table: "tool_calls",
    columns: ["tool_name", "arguments_json", "result_json"],
    extraWhere: (sql) => sql`
      AND json_type(result_json, '$.stored_result') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM chat_runs AS run
        WHERE run.run_id = tool_calls.run_id AND run.status IN ${activeRunStatusList}
      )`
  },
  {
    table: "session_messages",
    columns: ["message_json"],
    extraWhere: (sql) => sql`
      AND NOT EXISTS (
        SELECT 1 FROM chat_runs AS run
        WHERE run.session_id = session_messages.session_id AND run.status IN ${activeRunStatusList}
      )
      AND NOT (
        role = ${ROLE.tool}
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
        ${entry.extraWhere === undefined ? sql`` : entry.extraWhere(sql)}
      ORDER BY rowid LIMIT ${limit}`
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
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${SPACE_WORDS_BACKFILL}`
    if (state?.finished_at != null) return 0
    const at = parseCursor(state?.cursor ?? undefined)
    let remaining = 0
    for (const [index, entry] of TABLES.entries()) {
      if (index < at.table) continue
      const [row] = yield* sql<{ readonly top: number | null }>`
        SELECT max(rowid) AS top FROM ${sql.literal(entry.table)}`
      remaining += Math.max(0, (row?.top ?? 0) - (index === at.table ? at.rowid : 0))
    }
    return remaining
  })
}

const AFTER: ReadonlyArray<string> = [scriptProgressBackfill.name, spaceWordsBackfill.name]
const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(PersistedToolResultSchema))

const swapRows = Effect.fn("ToolResults.slimBackfillSwap")(function* (
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = yield* sql`UPDATE tool_calls SET result_json = ${swap.to}
      WHERE rowid = ${swap.rowKey} AND result_json = ${swap.from} RETURNING rowid`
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
      SELECT name FROM data_backfills WHERE name IN ${reader.in(AFTER)} AND finished_at IS NOT NULL`
    if (finished.length < AFTER.length)
      return yield* Effect.fail(
        new Error(`Tool results are slimmed after the ${AFTER.join(" and ")} backfills`)
      )
    const after = cursor === undefined ? 0 : Number(cursor)
    const rows = yield* reader<{
      readonly row_key: number
      readonly session_id: string
      readonly tool_name: string
      readonly tool_call_id: string
      readonly result_json: string
    }>`SELECT rowid AS row_key, session_id, tool_name, tool_call_id, result_json FROM tool_calls
      WHERE rowid > ${after} AND octet_length(result_json) > ${STORED_RESULT_INLINE_BYTES}
        AND json_type(result_json, '$.stored_result') IS NULL ORDER BY rowid LIMIT ${limit}`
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
    const [state] = yield* sql<{ readonly cursor: string | null }>`
      SELECT cursor FROM data_backfills WHERE name = 'slim_tool_results'`
    const [top] = yield* sql<{
      readonly top: number | null
    }>`SELECT max(rowid) AS top FROM tool_calls`
    return Math.max(0, (top?.top ?? 0) - Number(state?.cursor ?? 0))
  })
}

const LegacyForkSchema = Schema.Struct({
  source_session_id: Schema.NonEmptyString,
  through_sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))
})

const LEGACY_FORK_PREDICATE = `CASE WHEN json_valid(metadata) THEN json_type(metadata, '$.fork_of') = 'object'
  AND json_type(metadata, '$.fork_of.source_session_id') = 'text'
  AND length(json_extract(metadata, '$.fork_of.source_session_id')) > 0
  AND json_type(metadata, '$.fork_of.through_sequence') = 'integer'
  AND CAST(json_extract(metadata, '$.fork_of.through_sequence') AS INTEGER) >= -1 ELSE 0 END`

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
       WHERE session_id > ${cursor ?? ""} AND ${sql.literal(LEGACY_FORK_PREDICATE)}
       ORDER BY session_id LIMIT ${limit}`
    let converted = 0
    for (const row of rows) {
      const decoded = yield* decodeJson(JsonObjectSchema, row.metadata ?? "{}").pipe(Effect.option)
      if (Option.isNone(decoded)) continue
      if (
        Option.isSome(
          Schema.decodeUnknownOption(SessionForkOriginSchema)(decoded.value.fork_origin)
        )
      ) {
        yield* sql`UPDATE sessions SET metadata = json_remove(metadata, '$.fork_of')
          WHERE session_id = ${row.session_id}`
        converted += 1
        continue
      }
      const legacy = Schema.decodeUnknownOption(LegacyForkSchema)(decoded.value.fork_of)
      if (Option.isNone(legacy)) continue
      const [source] = yield* sql<{
        readonly public_ref: string | null
        readonly message_id: string | null
      }>`
        SELECT (SELECT public_ref FROM sessions WHERE session_id = ${legacy.value.source_session_id}) AS public_ref,
          (SELECT message_id FROM session_messages
            WHERE session_id = ${legacy.value.source_session_id}
              AND seq = ${legacy.value.through_sequence}) AS message_id`
      const origin = Schema.decodeUnknownOption(SessionForkOriginSchema)({
        sourceSessionId: legacy.value.source_session_id,
        sourceSessionRef: source?.public_ref ?? null,
        throughSequence: legacy.value.through_sequence,
        sourceMessageId: source?.message_id ?? null,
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
    return { converted, next: last === undefined ? undefined : String(last.session_id) }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM sessions WHERE ${sql.literal(LEGACY_FORK_PREDICATE)}`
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
    const [window] = yield* sql<{ readonly last: number | null; readonly keys: number }>`
      SELECT max(rowid) AS last, count(*) AS keys FROM (
        SELECT rowid FROM chat_idempotency_keys WHERE rowid > ${after} ORDER BY rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const released = yield* sql<{ readonly rowid: number }>`
      UPDATE chat_idempotency_keys SET message_json = NULL
      WHERE rowid > ${after} AND rowid <= ${last} AND message_json IS NOT NULL
        AND EXISTS (SELECT 1 FROM session_messages AS transcript
          WHERE transcript.session_id = chat_idempotency_keys.session_id
            AND transcript.message_id = chat_idempotency_keys.message_id)
      RETURNING rowid`
    return {
      converted: released.length,
      next: (window?.keys ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${KEY_MESSAGE_COPIES_BACKFILL}`
    if (state?.finished_at != null) return 0
    const [row] = yield* sql<{ readonly top: number | null }>`
      SELECT max(rowid) AS top FROM chat_idempotency_keys`
    return Math.max(0, (row?.top ?? 0) - Number(state?.cursor ?? 0))
  })
}

const ORPHAN_AGENT = `session_type = 'agent' AND NOT EXISTS (
  SELECT 1 FROM sessions AS parent WHERE parent.session_id = sessions.parent_session_id)`

const orphanAgentSessionsBackfill: Backfill<unknown, BackfillContext> = {
  name: "orphan_agent_sessions",
  landed: "2026-11-09",
  chunk: Effect.fn("OrphanAgentSessions.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const sessionEvents = yield* SessionLifecycleEvents
    const orphans = yield* sql<{ readonly session_id: string }>`SELECT session_id FROM sessions
      WHERE session_id > ${cursor ?? ""} AND ${sql.literal(ORPHAN_AGENT)}
      ORDER BY session_id LIMIT ${Math.min(limit, 20)}`
    let converted = 0
    for (const orphan of orphans) {
      const deleted = yield* inOwnSavepoint(
        sql,
        deleteSessionTree(
          sql,
          sessionEvents,
          sql`session_id = ${orphan.session_id} AND ${sql.literal(ORPHAN_AGENT)}`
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
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM sessions WHERE ${sql.literal(ORPHAN_AGENT)}`
    return row?.count ?? 0
  })
}

const RAW_QUESTION_ID_BACKFILL = "task_text_question_ids"

const withQuestionWordsDeep = (value: unknown, prompts: ReadonlyMap<string, string>): unknown => {
  if (typeof value === "string") return withQuestionWords(value, prompts)
  if (Array.isArray(value)) return value.map((entry) => withQuestionWordsDeep(entry, prompts))
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, withQuestionWordsDeep(entry, prompts)])
    )
  return value
}

const TASK_TEXT_QUESTION_ID = "%question:%"

const questionPrompts = Effect.fn("TaskTextQuestionIds.prompts")(function* (
  sql: SqlClient.SqlClient,
  ids: ReadonlyArray<string>
) {
  if (ids.length === 0) return new Map<string, string>()
  const found = yield* sql<{ readonly question_id: string; readonly content: string }>`
    SELECT question_id, content FROM run_questions WHERE question_id IN ${sql.in(ids)}`
  return new Map(
    found.flatMap((question) => {
      const content = parseJsonTextOrUndefined(question.content)
      return isRecord(content) && typeof content["prompt"] === "string"
        ? [[question.question_id, content["prompt"]] as const]
        : []
    })
  )
})

const taskTextQuestionIdsBackfill: Backfill = {
  name: RAW_QUESTION_ID_BACKFILL,
  landed: "2026-11-28",
  chunk: Effect.fn("TaskTextQuestionIds.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly item_id: string }>`
      SELECT item_id FROM space_tasks
      WHERE item_id > ${cursor ?? ""} AND (
        continuation_context LIKE ${TASK_TEXT_QUESTION_ID} OR body LIKE ${TASK_TEXT_QUESTION_ID}
        OR EXISTS (SELECT 1 FROM space_task_comments AS comment
          WHERE comment.item_id = space_tasks.item_id AND comment.body LIKE ${TASK_TEXT_QUESTION_ID})
        OR EXISTS (SELECT 1 FROM space_task_events AS event
          WHERE event.item_id = space_tasks.item_id
            AND (event.summary LIKE ${TASK_TEXT_QUESTION_ID}
              OR event.result_summary LIKE ${TASK_TEXT_QUESTION_ID})))
      ORDER BY item_id LIMIT ${limit}`
    let converted = 0
    for (const row of rows) {
      const [task] = yield* sql<{
        readonly body: string | null
        readonly state: string | null
      }>`SELECT body, continuation_context AS state FROM space_tasks WHERE item_id = ${row.item_id}`
      const comments = yield* sql<{ readonly comment_id: number; readonly body: string }>`
        SELECT comment_id, body FROM space_task_comments
        WHERE item_id = ${row.item_id} AND body LIKE ${TASK_TEXT_QUESTION_ID}`
      const events = yield* sql<{
        readonly event_id: number
        readonly summary: string
        readonly result_summary: string | null
      }>`SELECT event_id, summary, result_summary FROM space_task_events
        WHERE item_id = ${row.item_id}
          AND (summary LIKE ${TASK_TEXT_QUESTION_ID} OR result_summary LIKE ${TASK_TEXT_QUESTION_ID})`
      const prompts = yield* questionPrompts(
        sql,
        questionIds(
          [
            task?.body ?? "",
            task?.state ?? "",
            ...comments.map((comment) => comment.body),
            ...events.flatMap((event) => [event.summary, event.result_summary ?? ""])
          ].join("\n")
        )
      )
      const state = task?.state == null ? undefined : parseJsonTextOrUndefined(task.state)
      const nextState =
        state === undefined ? undefined : JSON.stringify(withQuestionWordsDeep(state, prompts))
      if (task?.body != null && task.body.includes("question:"))
        yield* sql`UPDATE space_tasks SET body = ${withQuestionWords(task.body, prompts)}
          WHERE item_id = ${row.item_id}`
      if (nextState !== undefined && nextState !== task?.state)
        yield* sql`UPDATE space_tasks SET continuation_context = ${nextState}
          WHERE item_id = ${row.item_id}`
      for (const comment of comments)
        yield* sql`UPDATE space_task_comments SET body = ${withQuestionWords(comment.body, prompts)}
          WHERE comment_id = ${comment.comment_id}`
      for (const event of events)
        yield* sql`UPDATE space_task_events SET summary = ${withQuestionWords(event.summary, prompts)},
            result_summary = ${event.result_summary === null ? null : withQuestionWords(event.result_summary, prompts).slice(0, 500)}
          WHERE event_id = ${event.event_id}`
      converted += 1
    }
    return { converted, next: rows.length < limit ? undefined : rows.at(-1)?.item_id }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{ readonly finished_at: string | null }>`
      SELECT finished_at FROM data_backfills WHERE name = ${RAW_QUESTION_ID_BACKFILL}`
    if (state?.finished_at != null) return 0
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT (SELECT COUNT(*) FROM space_tasks
          WHERE continuation_context LIKE ${TASK_TEXT_QUESTION_ID} OR body LIKE ${TASK_TEXT_QUESTION_ID})
        + (SELECT COUNT(*) FROM space_task_comments WHERE body LIKE ${TASK_TEXT_QUESTION_ID})
        + (SELECT COUNT(*) FROM space_task_events
          WHERE summary LIKE ${TASK_TEXT_QUESTION_ID} OR result_summary LIKE ${TASK_TEXT_QUESTION_ID}) AS count`
    return row?.count ?? 0
  })
}

const HANDOFF_ROLE_BACKFILL = "handoff_role"

const handoffRoleBackfill: Backfill = {
  name: HANDOFF_ROLE_BACKFILL,
  landed: "2026-11-30",
  chunk: Effect.fn("HandoffRole.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = Number(cursor ?? 0)
    const [window] = yield* sql<{ readonly last: number | null; readonly rows: number }>`
      SELECT max(message_rowid) AS last, count(*) AS rows FROM (
        SELECT message_rowid FROM session_messages WHERE message_rowid > ${after}
        ORDER BY message_rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const changed = yield* sql<{ readonly session_id: string }>`
      UPDATE session_messages
      SET role = ${ROLE.handoff},
          message_json = json_set(message_json, '$.role', ${ROLE.handoff}),
          search_text = NULL
      WHERE message_rowid > ${after} AND message_rowid <= ${last}
        AND role = ${ROLE.assistant}
        AND instr(message_json, '"session_handoff"') > 0
        AND json_valid(message_json)
        AND json_extract(message_json, '$.compaction.kind') = 'session_handoff'
      RETURNING session_id`
    const sessionIds = [...new Set(changed.map((row) => row.session_id))]
    if (sessionIds.length > 0) {
      yield* sql`
        UPDATE sessions
        SET visible_message_count = (
          SELECT COUNT(*) FROM session_messages AS m
          WHERE m.session_id = sessions.session_id
            AND (m.seq >= sessions.context_from_seq OR m.seq = sessions.context_head_seq)
            AND NOT EXISTS (
              SELECT 1 FROM session_context_hidden AS h
              WHERE h.session_id = m.session_id AND h.seq = m.seq
            )
            AND m.role NOT IN (${ROLE.system}, ${ROLE.developer}, ${ROLE.handoff})
            AND json_type(m.message_json, '$.forked_from') IS NOT 'text'
        )
        WHERE session_id IN ${sql.in(sessionIds)}`
    }
    return {
      converted: changed.length,
      next: (window?.rows ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly n: number }>`
      SELECT CASE WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0)) END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state ON state.name = ${HANDOFF_ROLE_BACKFILL}`
    return row?.n ?? 0
  })
}

export const backfills: ReadonlyArray<AnyBackfill> = checkBackfills([
  sessionForkOriginBackfill,
  pendingDecisionVisibilityBackfill,
  chatUploadMessagesBackfill,
  scriptProgressBackfill,
  messageTurnIdsBackfill,
  runOutcomeBackfill,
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
  messageAuthorsBackfill,
  taskTextQuestionIdsBackfill,
  storedRefFormsBackfill,
  storedReadFormsBackfill,
  handoffRoleBackfill
])
