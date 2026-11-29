import { SqliteClient } from "@effect/sql-sqlite-node"
import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"

import { backfills } from "../src/persistence/sqlite/backfills/index.js"
import { initializeSchema } from "./fixtures/initialize-schema.js"

const AT = "2026-11-28T10:00:00.000Z"

describe("stored read forms backfill", () => {
  it("writes old chat events and restart messages in today's shape", async () => {
    const backfill = backfills.find((entry) => entry.name === "stored_read_forms")
    if (backfill?.prepare === undefined) throw new Error("backfill missing")
    const prepare = backfill.prepare
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          const old = {
            type: "connection_needed",
            run_id: "run-1",
            tool_id: "tool-1",
            integration_id: "gmail",
            connection_id: "connection:run-1:tool-1",
            label: "Gmail",
            reason: "auth_required",
            detail: "Sign in again",
            capability: "send",
            action: "oauth",
            settings_tab: "connections",
            required_scopes: [],
            source: "recovery",
            account_ref: "me@example.com"
          }
          yield* sql`INSERT INTO journal_streams (stream_id, created_at) VALUES ('chat-1', ${AT})`.pipe(
            Effect.ignore
          )
          yield* sql`INSERT INTO journal_records (stream_id, sequence, event_type, data_json, attributes_json, created_at)
            VALUES ('chat-1', 1, 'connection_needed', ${JSON.stringify(old)}, '{}', ${AT})`
          const restart = JSON.stringify({
            role: "interaction",
            kind: "completion",
            outcome: "completed",
            from: { source: "agent", id: "a" },
            content: "interrupted by server restart",
            agent_result: { session_id: "s", name: "n", content: "interrupted by server restart" }
          })
          yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
            VALUES ('chat-1', 'm1', 1, 'interaction', ${restart}, ${AT})`
          let cursor: string | undefined
          for (let round = 0; round < 20; round += 1) {
            const chunk = yield* yield* prepare({ cursor, limit: 10, reader: sql })
            cursor = chunk.next
            if (cursor === undefined) break
          }
          const [event] = yield* sql<{ readonly data_json: string }>`
            SELECT data_json FROM journal_records`
          const [message] = yield* sql<{ readonly message_json: string }>`
            SELECT message_json FROM session_messages`
          return { event, message, cursor }
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
    expect(stored.cursor).toBeUndefined()
    const event = JSON.parse(stored.event?.data_json ?? "{}")
    expect(event.account).toEqual({ kind: "account", ref: "me@example.com" })
    expect(event).not.toHaveProperty("account_ref")
    const message = JSON.parse(stored.message?.message_json ?? "{}")
    expect(message.content).toBe(RESTART_INTERRUPTION)
    expect(message.outcome).toBe("interrupted")
    expect(message.agent_result.content).toBe(RESTART_INTERRUPTION)
  })
})
