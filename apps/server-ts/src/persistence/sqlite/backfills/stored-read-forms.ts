import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { INTERACTION_KIND, INTERACTION_OUTCOME, ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { isDeepStrictEqual } from "node:util"

import { contentText } from "../../../lib/text.js"
import { isRecord } from "@arden-hq/std/json"
import { isJsonObject, type JsonObject } from "../../json.js"
import { decodeStoredChatEvent } from "../../events/stored-chat-event.js"
import { upgradeQuestionData } from "./stored-question-data.js"
import type { PreparedBackfill } from "./backfill.js"
import { UPGRADED_EVENT_TYPES, upgradeStoredChatEvent } from "./stored-chat-events.js"

export const STORED_READ_FORMS_BACKFILL = "stored_read_forms"

export const decodeStoredChatEventOrUpgradeWhilePending = Effect.fn(
  "StoredReadForms.decodeChatEvent"
)(function* (sql: SqlClient.SqlClient, data: unknown, streamId: string) {
  return yield* decodeStoredChatEvent(data).pipe(
    Effect.catch((schemaError) =>
      Effect.gen(function* () {
        const [done] = yield* sql<{ readonly finished_at: string | null }>`
          SELECT finished_at FROM data_backfills WHERE name = ${STORED_READ_FORMS_BACKFILL}`.pipe(
          Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly finished_at: string | null }>)
        )
        if (done?.finished_at != null) return yield* Effect.fail(schemaError)
        const upgraded = upgradeStoredChatEvent(data, streamId)
        if (upgraded === data) return yield* Effect.fail(schemaError)
        return yield* decodeStoredChatEvent(upgraded)
      })
    )
  )
})

const LEGACY_RESTART_INTERRUPTIONS: ReadonlySet<string> = new Set([
  "The assistant run was interrupted by a server restart.",
  "interrupted by server restart"
])

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const parseCursor = (cursor: string | undefined) => {
  const [target, rowid] = (cursor ?? "0:0").split(":")
  return { target: Number(target ?? 0), rowid: Number(rowid ?? 0) }
}

const interrupted = (envelope: JsonObject): JsonObject | undefined => {
  if (!LEGACY_RESTART_INTERRUPTIONS.has(contentText(envelope["content"]).trim())) return undefined
  const result = envelope["agent_result"]
  return {
    ...envelope,
    content: RESTART_INTERRUPTION,
    ...(envelope["kind"] === INTERACTION_KIND.completion
      ? { outcome: INTERACTION_OUTCOME.interrupted }
      : {}),
    ...(!isRecord(result) ? {} : { agent_result: { ...result, content: RESTART_INTERRUPTION } })
  }
}

const eventTypes = UPGRADED_EVENT_TYPES.map((type) => `'${type}'`).join(", ")

const withQuestionData = (stored: JsonObject): JsonObject => {
  const data = stored["data"]
  return isJsonObject(data) ? { ...stored, data: upgradeQuestionData(data) } : stored
}

interface Target {
  readonly table: string
  readonly key: string
  readonly column: string
  readonly stream: string
  readonly where: string
  readonly rewrite: (stored: JsonObject, stream: string) => JsonObject | undefined
}

const TARGETS: ReadonlyArray<Target> = [
  {
    table: "journal_records",
    key: "rowid",
    column: "data_json",
    stream: "stream_id",
    where: `event_type IN (${eventTypes})`,
    rewrite: (stored, stream) => {
      const upgraded = upgradeStoredChatEvent(stored, stream)
      return isJsonObject(upgraded) ? upgraded : undefined
    }
  },
  {
    table: "session_messages",
    key: "message_rowid",
    column: "message_json",
    stream: "session_id",
    where: `role = '${ROLE.interaction}' AND instr(message_json, 'interrupted by') > 0`,
    rewrite: interrupted
  },
  {
    table: "session_messages",
    key: "message_rowid",
    column: "message_json",
    stream: "session_id",
    where: `role = '${ROLE.tool}' AND instr(message_json, '"question"') > 0`,
    rewrite: withQuestionData
  },
  {
    table: "tool_calls",
    key: "rowid",
    column: "result_json",
    stream: "session_id",
    where: "instr(result_json, '\"question\"') > 0",
    rewrite: withQuestionData
  }
]

const nextCursor = (target: number, lastKey: number | undefined): string | undefined => {
  if (lastKey !== undefined) return `${target}:${lastKey}`
  return target + 1 < TARGETS.length ? `${target + 1}:0` : undefined
}

const apply = Effect.fn("StoredReadForms.apply")(function* (
  target: Target,
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>,
  next: string | undefined
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = yield* sql`UPDATE ${sql.literal(target.table)}
      SET ${sql.literal(target.column)} = ${swap.to}
      WHERE ${sql.literal(target.key)} = ${swap.rowKey}
        AND ${sql.literal(target.column)} = ${swap.from}
      RETURNING ${sql.literal(target.key)}`
    converted += changed.length
  }
  return { converted, next }
})

export const storedReadFormsBackfill: PreparedBackfill = {
  name: STORED_READ_FORMS_BACKFILL,
  landed: "2026-11-29",
  prepare: Effect.fn("StoredReadForms.prepare")(function* ({ cursor, limit, reader }) {
    const at = parseCursor(cursor)
    const target = TARGETS[at.target]
    if (target === undefined) return Effect.succeed({ converted: 0, next: undefined })
    const rows = yield* reader<{
      readonly row_key: number
      readonly stream: string
      readonly text: string
    }>`SELECT ${reader.literal(target.key)} AS row_key, ${reader.literal(target.stream)} AS stream,
        ${reader.literal(target.column)} AS text
      FROM ${reader.literal(target.table)}
      WHERE ${reader.literal(target.key)} > ${at.rowid} AND ${reader.literal(target.column)} IS NOT NULL
        AND ${reader.literal(target.where)}
      ORDER BY ${reader.literal(target.key)} LIMIT ${limit}`
    const swaps = rows.flatMap((row) => {
      const parsed = parseJson(row.text)
      if (Option.isNone(parsed) || !isJsonObject(parsed.value)) return []
      const stored = parsed.value
      const next = target.rewrite(stored, row.stream)
      return next === undefined || isDeepStrictEqual(next, stored)
        ? []
        : [{ rowKey: row.row_key, from: row.text, to: JSON.stringify(next) }]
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
    }>`SELECT cursor, finished_at FROM data_backfills WHERE name = ${STORED_READ_FORMS_BACKFILL}`
    if (state?.finished_at != null) return 0
    const at = parseCursor(state?.cursor ?? undefined)
    let remaining = 0
    for (const [index, target] of TARGETS.entries()) {
      if (index < at.target) continue
      const [row] = yield* sql<{ readonly top: number | null }>`
        SELECT max(${sql.literal(target.key)}) AS top FROM ${sql.literal(target.table)}`
      remaining += Math.max(0, (row?.top ?? 0) - (index === at.target ? at.rowid : 0))
    }
    return remaining
  })
}
