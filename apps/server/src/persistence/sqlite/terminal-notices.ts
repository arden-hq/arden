import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import { Effect, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { iso, ServerClock } from "../../runtime/clock.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import {
  PROCESS_EXITED_TOPIC,
  TERMINAL_NOTICE_OUTCOME,
  TerminalNoticeStore,
  TerminalNoticeStoreError,
  type DetachedCommand,
  type TerminalNotice
} from "../terminals/store.js"
import type { PersistenceDeps } from "./deps.js"
import { publishScriptEventInTransaction } from "./script-durable.js"
import { SCRIPT_EVENT_ACCESS } from "../scripts/event-access.js"

const DUE_LIMIT = 100

const RowSchema = Schema.Struct({
  session_id: Schema.NonEmptyString,
  client_id: Schema.NonEmptyString,
  tool_call_id: Schema.NonEmptyString,
  terminal_id: Schema.Int,
  pid: Schema.NullOr(Schema.Int),
  process_start: Schema.NullOr(Schema.String),
  command: Schema.String,
  approval_mode: ApprovalModeSchema,
  outcome: Schema.NullOr(Schema.Literals(Object.values(TERMINAL_NOTICE_OUTCOME))),
  content: Schema.NullOr(Schema.String),
  attempt: Schema.Int,
  started_at: Schema.String
})
const decodeRow = Schema.decodeUnknownEffect(RowSchema)
type Row = typeof RowSchema.Type

const columns = (sql: SqlClient.SqlClient) =>
  sql`session_id, client_id, tool_call_id, terminal_id, pid, process_start, command, approval_mode,
    outcome, content, attempt, started_at`

const failure =
  (operation: TerminalNoticeStoreError["operation"], message: string) =>
  (cause: unknown): TerminalNoticeStoreError =>
    cause instanceof TerminalNoticeStoreError
      ? cause
      : new TerminalNoticeStoreError({ operation, reason: "storage", message, cause })

const commandOf = (row: Row): DetachedCommand => ({
  sessionId: row.session_id,
  clientId: row.client_id,
  toolCallId: row.tool_call_id,
  terminalId: row.terminal_id,
  pid: row.pid ?? undefined,
  processStart: row.process_start ?? undefined,
  command: row.command,
  approvalMode: row.approval_mode,
  startedAt: Date.parse(row.started_at)
})

const noticeOf = (row: Row): Effect.Effect<TerminalNotice, TerminalNoticeStoreError> =>
  row.outcome === null || row.content === null
    ? Effect.fail(
        new TerminalNoticeStoreError({
          operation: "read",
          reason: "corrupt",
          message: "A pending command notice has no text"
        })
      )
    : Effect.succeed({
        ...commandOf(row),
        outcome: row.outcome,
        content: row.content,
        attempt: row.attempt
      })

const decodeRows = (rows: ReadonlyArray<unknown>) =>
  Effect.forEach(rows, (row) =>
    decodeRow(row).pipe(
      Effect.mapError(
        (cause) =>
          new TerminalNoticeStoreError({
            operation: "read",
            reason: "corrupt",
            message: "A command notice row is unreadable",
            cause
          })
      )
    )
  )

export const makeTerminalNoticeStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): TerminalNoticeStore["Service"] => {
  const sql = writer.sql
  const reader = writer.reader

  const track: TerminalNoticeStore["Service"]["track"] = (command) =>
    Effect.gen(function* () {
      const clock = yield* ServerClock
      const now = iso(clock.now())
      yield* sql`INSERT INTO terminal_notices (session_id, client_id, tool_call_id, terminal_id, pid,
          process_start, command, approval_mode, state, started_at, updated_at)
        VALUES (${command.sessionId}, ${command.clientId}, ${command.toolCallId}, ${command.terminalId},
          ${command.pid ?? null}, ${command.processStart ?? null}, ${command.command},
          ${command.approvalMode}, 'running',
          ${iso(command.startedAt)}, ${now})`
    }).pipe(
      writer.run,
      Effect.mapError(failure("track", "Could not record the running command")),
      Effect.asVoid
    )

  const importLegacy: TerminalNoticeStore["Service"]["importLegacy"] = (rows, now) =>
    writer
      .transact(
        Effect.forEach(
          rows,
          (row) => {
            const command = row.kind === "running" ? row.command : row.notice
            return sql`INSERT INTO terminal_notices (session_id, client_id, tool_call_id, terminal_id,
            pid, command, approval_mode, state, outcome, content, due_at_ms, started_at, updated_at)
          SELECT session_id, ${command.clientId}, ${command.toolCallId}, ${command.terminalId},
            ${command.pid ?? null}, ${command.command}, ${command.approvalMode}, ${row.kind},
            ${row.kind === "pending" ? row.notice.outcome : null},
            ${row.kind === "pending" ? row.notice.content : null},
            ${row.kind === "pending" ? now : null}, ${iso(command.startedAt)}, ${iso(now)}
          FROM sessions WHERE session_id = ${command.sessionId}
          ON CONFLICT(session_id, client_id) DO NOTHING`
          },
          { discard: true }
        )
      )
      .pipe(Effect.mapError(failure("track", "Could not import the previous terminal notices")))

  const lastTerminalId: TerminalNoticeStore["Service"]["lastTerminalId"] = () =>
    reader<{ readonly id: number }>`SELECT COALESCE(
        (SELECT last_id FROM terminal_id_sequence WHERE singleton = 1), 0) AS id`.pipe(
      Effect.map(([row]) => row?.id ?? 0),
      Effect.mapError(failure("read", "Could not read the last terminal ID"))
    )

  const running: TerminalNoticeStore["Service"]["running"] = () =>
    reader`SELECT ${columns(reader)} FROM terminal_notices WHERE state = 'running'
      ORDER BY started_at, session_id, tool_call_id`.pipe(
      Effect.mapError(failure("read", "Could not read the running commands")),
      Effect.flatMap(decodeRows),
      Effect.map((rows) => rows.map(commandOf))
    )

  const exited: TerminalNoticeStore["Service"]["exited"] = ({ command, exit, notice }) =>
    writer
      .transact(
        Effect.gen(function* () {
          const clock = yield* ServerClock
          const now = clock.now()
          const running = sql`WHERE session_id = ${command.sessionId}
            AND terminal_id = ${command.terminalId} AND state = 'running' RETURNING terminal_id`
          const transitioned = yield* notice === undefined
            ? sql`DELETE FROM terminal_notices ${running}`
            : sql`UPDATE terminal_notices SET state = 'pending', outcome = ${exit.outcome},
                content = ${notice.content}, due_at_ms = ${notice.dueAtMs},
                updated_at = ${iso(now)} ${running}`
          if (transitioned.length === 0) return
          if (notice !== undefined)
            yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.terminalNotices)
          yield* publishScriptEventInTransaction(sql, {
            topic: PROCESS_EXITED_TOPIC,
            access: { kind: SCRIPT_EVENT_ACCESS.session, session_id: command.sessionId },
            payload: {
              terminal_id: command.terminalId,
              tool_call_id: command.toolCallId,
              outcome: exit.outcome,
              exit_code: exit.exitCode ?? null,
              signal: exit.signal ?? null
            },
            now
          })
          yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.scriptWaits)
        })
      )
      .pipe(Effect.mapError(failure("exit", "Could not record the command's exit")))

  const released: TerminalNoticeStore["Service"]["released"] = ({ command, notice }) =>
    writer
      .transact(
        Effect.gen(function* () {
          const clock = yield* ServerClock
          const transitioned = yield* sql`UPDATE terminal_notices SET state = 'pending',
              outcome = ${TERMINAL_NOTICE_OUTCOME.cancelled}, content = ${notice.content},
              due_at_ms = ${notice.dueAtMs}, updated_at = ${iso(clock.now())}
            WHERE session_id = ${command.sessionId} AND terminal_id = ${command.terminalId}
              AND state = 'running' RETURNING terminal_id`
          if (transitioned.length > 0)
            yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.terminalNotices)
        })
      )
      .pipe(Effect.mapError(failure("exit", "Could not release the command")))

  const due: TerminalNoticeStore["Service"]["due"] = (nowMs) =>
    Effect.gen(function* () {
      const rows = yield* reader`SELECT ${columns(reader)} FROM terminal_notices
        WHERE state = 'pending' AND due_at_ms <= ${nowMs}
        ORDER BY due_at_ms, session_id, tool_call_id LIMIT ${DUE_LIMIT}`
      const notices = yield* Effect.forEach(yield* decodeRows(rows), noticeOf)
      const [next] = yield* reader<{ readonly at: number | null }>`
        SELECT MIN(due_at_ms) AS at FROM terminal_notices
        WHERE state = 'pending' AND due_at_ms > ${nowMs}`
      return {
        due: notices,
        nextDueAt: notices.length === DUE_LIMIT ? nowMs : (next?.at ?? undefined)
      }
    }).pipe(Effect.mapError(failure("read", "Could not read the due command notices")))

  const settle: TerminalNoticeStore["Service"]["settle"] = (notice) =>
    writer
      .run(
        sql`DELETE FROM terminal_notices WHERE session_id = ${notice.sessionId}
          AND terminal_id = ${notice.terminalId} AND state = 'pending'`
      )
      .pipe(
        Effect.mapError(failure("deliver", "Could not settle the command notice")),
        Effect.asVoid
      )

  const defer: TerminalNoticeStore["Service"]["defer"] = (notice, dueAtMs) =>
    writer
      .run(
        sql`UPDATE terminal_notices SET due_at_ms = ${dueAtMs}, attempt = attempt + 1
          WHERE session_id = ${notice.sessionId} AND terminal_id = ${notice.terminalId}
            AND state = 'pending'`
      )
      .pipe(
        Effect.mapError(failure("deliver", "Could not defer the command notice")),
        Effect.asVoid
      )

  const hasPending: TerminalNoticeStore["Service"]["hasPending"] = () =>
    reader<{ readonly pending: number }>`SELECT EXISTS (
        SELECT 1 FROM terminal_notices) AS pending`.pipe(
      Effect.map(([row]) => row?.pending === 1),
      Effect.mapError(failure("read", "Could not read the pending command notices"))
    )

  return TerminalNoticeStore.of({
    track,
    importLegacy,
    lastTerminalId,
    running,
    exited,
    released,
    due,
    settle,
    defer,
    hasPending
  })
}
