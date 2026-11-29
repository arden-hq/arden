import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { INTERACTION_KIND, INTERACTION_OUTCOME, ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { isDeepStrictEqual } from "node:util"

import { contentText } from "../../../lib/text.js"
import { isRecord } from "@arden-hq/std/json"
import { isJsonObject, type JsonObject } from "../../json.js"
import type { PreparedBackfill } from "./backfill.js"
import { UPGRADED_EVENT_TYPES, upgradeStoredChatEvent } from "./stored-chat-events.js"

export const STORED_READ_FORMS_BACKFILL = "stored_read_forms"

const LEGACY_RESTART_INTERRUPTIONS: ReadonlySet<string> = new Set([
  "The assistant run was interrupted by a server restart.",
  "interrupted by server restart"
])

const TARGET = { events: 0, restarts: 1 } as const
const TARGET_COUNT = 2

const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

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

const nextCursor = (target: number, lastKey: number | undefined): string | undefined => {
  if (lastKey !== undefined) return `${target}:${lastKey}`
  return target + 1 < TARGET_COUNT ? `${target + 1}:0` : undefined
}

const apply = Effect.fn("StoredReadForms.apply")(function* (
  events: boolean,
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>,
  next: string | undefined
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = events
      ? yield* sql`UPDATE journal_records SET data_json = ${swap.to}
          WHERE rowid = ${swap.rowKey} AND data_json = ${swap.from} RETURNING rowid`
      : yield* sql`UPDATE session_messages SET message_json = ${swap.to}
          WHERE message_rowid = ${swap.rowKey} AND message_json = ${swap.from}
          RETURNING message_rowid`
    converted += changed.length
  }
  return { converted, next }
})

export const storedReadFormsBackfill: PreparedBackfill = {
  name: STORED_READ_FORMS_BACKFILL,
  landed: "2026-11-29",
  prepare: Effect.fn("StoredReadForms.prepare")(function* ({ cursor, limit, reader }) {
    const at = parseCursor(cursor)
    if (at.target >= TARGET_COUNT) return Effect.succeed({ converted: 0, next: undefined })
    const events = at.target === TARGET.events
    const rows = events
      ? yield* reader<{
          readonly row_key: number
          readonly stream_id: string
          readonly text: string
        }>`SELECT rowid AS row_key, stream_id, data_json AS text FROM journal_records
          WHERE rowid > ${at.rowid} AND event_type IN (${reader.literal(eventTypes)})
          ORDER BY rowid LIMIT ${limit}`
      : yield* reader<{
          readonly row_key: number
          readonly stream_id: string
          readonly text: string
        }>`SELECT message_rowid AS row_key, session_id AS stream_id, message_json AS text
          FROM session_messages
          WHERE message_rowid > ${at.rowid} AND role = ${ROLE.interaction}
            AND (instr(message_json, 'interrupted by') > 0)
          ORDER BY message_rowid LIMIT ${limit}`
    const swaps = rows.flatMap((row) => {
      const stored = parseJson(row.text)
      if (!isJsonObject(stored)) return []
      const next = events ? upgradeStoredChatEvent(stored, row.stream_id) : interrupted(stored)
      return next === undefined || isDeepStrictEqual(next, stored)
        ? []
        : [{ rowKey: row.row_key, from: row.text, to: JSON.stringify(next) }]
    })
    const last = rows.at(-1)
    const next = nextCursor(at.target, rows.length === limit ? last?.row_key : undefined)
    return apply(events, swaps, next)
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`SELECT cursor, finished_at FROM data_backfills WHERE name = ${STORED_READ_FORMS_BACKFILL}`
    if (state?.finished_at != null) return 0
    const at = parseCursor(state?.cursor ?? undefined)
    const [events] = yield* sql<{ readonly top: number | null }>`
      SELECT max(rowid) AS top FROM journal_records`
    const [messages] = yield* sql<{ readonly top: number | null }>`
      SELECT max(message_rowid) AS top FROM session_messages`
    return (
      (at.target === TARGET.events ? Math.max(0, (events?.top ?? 0) - at.rowid) : 0) +
      Math.max(0, (messages?.top ?? 0) - (at.target === TARGET.restarts ? at.rowid : 0))
    )
  })
}
