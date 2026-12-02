import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"

import { spaceValue } from "../src/persistence/space-words-released.js"
import { backfills } from "../src/persistence/sqlite/backfills/index.js"
import { initializeSchema } from "./fixtures/initialize-schema.js"

const AT = "2026-12-02T13:41:25.000Z"

describe("space_words backfill", () => {
  it("preserves third-party product names while rewriting legacy desk identifiers", () => {
    expect(spaceValue("zendesk.organizations.search")).toBe("zendesk.organizations.search")
    expect(spaceValue("helpdesk")).toBe("helpdesk")
    expect(spaceValue("ZENDESK")).toBe("ZENDESK")
    expect(spaceValue("desktop_app")).toBe("desktop_app")
    expect(spaceValue("desk_list")).toBe("space_list")
    expect(spaceValue("desk_id")).toBe("space_id")
    expect(spaceValue("myDesk")).toBe("mySpace")
    expect(spaceValue("DESK_REF")).toBe("SPACE_REF")
  })

  it("skips active runs and slimmed tool results while converting legacy completed rows", async () => {
    const backfill = backfills.find((entry) => entry.name === "space_words")
    if (backfill === undefined || backfill.prepare !== undefined)
      throw new Error("space_words backfill missing")
    const runChunk = backfill.chunk
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          yield* sql`INSERT INTO chat_runs (
              run_id, session_id, status, started_at, updated_at, ended_at,
              client_id, assistant_message_id
            ) VALUES
              ('run-active', 'chat-active', 'running', ${AT}, ${AT}, NULL, 'c1', 'a1'),
              ('run-slim', 'chat-slim', 'completed', ${AT}, ${AT}, ${AT}, 'c2', 'a2'),
              ('run-legacy', 'chat-legacy', 'completed', ${AT}, ${AT}, ${AT}, 'c3', 'a3')`

          const apiPayload = JSON.stringify({
            results: [{ id: "zendesk.organizations.search" }, { id: "zoho_desk.contacts.list" }]
          })
          const slimResultJson = JSON.stringify({
            content: apiPayload,
            preview: apiPayload.slice(0, 80),
            stored_result: {
              ref: "arden:managed-output/owner/abc/json",
              sha256: "abc",
              bytes: 20_000,
              content_chars: apiPayload.length,
              omitted: ["data.structured_content"]
            }
          })
          const unslimResultJson = JSON.stringify({
            content: apiPayload,
            preview: apiPayload.slice(0, 80)
          })
          const legacyResultJson = JSON.stringify({
            content: JSON.stringify({ desk_id: "d-1" }),
            preview: "ok"
          })

          yield* sql`INSERT INTO tool_calls (
              run_id, session_id, tool_call_id, tool_name, arguments_json,
              changes_state, status, result_json, started_at, ended_at
            ) VALUES
              ('run-active', 'chat-active', 'call-active', 'mcp__company__api_search',
                ${JSON.stringify({ query: "zoho_desk" })}, 0, 'completed', ${unslimResultJson}, ${AT}, ${AT}),
              ('run-slim', 'chat-slim', 'call-slim', 'mcp__company__api_search',
                ${JSON.stringify({ query: "zoho_desk" })}, 0, 'completed', ${slimResultJson}, ${AT}, ${AT}),
              ('run-legacy', 'chat-legacy', 'call-legacy', 'desk_list',
                ${JSON.stringify({ desk_id: "d-1" })}, 0, 'completed', ${legacyResultJson}, ${AT}, ${AT})`

          yield* sql`INSERT INTO session_messages (
              session_id, message_id, seq, role, message_json, created_at
            ) VALUES
              ('chat-active', 'm-active', 1, 'tool',
                ${JSON.stringify({ message_id: "m-active", role: "tool", created_at: AT, tool_call_id: "call-active", content: apiPayload })}, ${AT}),
              ('chat-slim', 'm-slim', 1, 'tool',
                ${JSON.stringify({ message_id: "m-slim", role: "tool", created_at: AT, tool_call_id: "call-slim", content: apiPayload })}, ${AT}),
              ('chat-legacy', 'm-legacy', 1, 'tool',
                ${JSON.stringify({ message_id: "m-legacy", role: "tool", created_at: AT, tool_call_id: "call-legacy", content: JSON.stringify({ desk_id: "d-1" }) })}, ${AT})`

          let cursor: string | undefined
          for (let round = 0; round < 20; round += 1) {
            const chunk = yield* runChunk({ cursor, limit: 10 })
            cursor = chunk.next
            if (cursor === undefined) break
          }

          const calls = yield* sql<{
            readonly tool_call_id: string
            readonly tool_name: string
            readonly result_json: string
          }>`SELECT tool_call_id, tool_name, result_json FROM tool_calls ORDER BY tool_call_id`
          const messages = yield* sql<{
            readonly message_id: string
            readonly message_json: string
          }>`SELECT message_id, message_json FROM session_messages ORDER BY message_id`
          return { calls, messages, cursor, apiPayload }
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )

    expect(result.cursor).toBeUndefined()
    const callById = new Map(result.calls.map((row) => [row.tool_call_id, row]))
    const msgById = new Map(result.messages.map((row) => [row.message_id, row]))

    expect(JSON.parse(msgById.get("m-active")?.message_json ?? "{}").content).toBe(
      result.apiPayload
    )
    expect(JSON.parse(callById.get("call-active")?.result_json ?? "{}").content).toBe(
      result.apiPayload
    )

    expect(JSON.parse(msgById.get("m-slim")?.message_json ?? "{}").content).toBe(result.apiPayload)
    expect(JSON.parse(callById.get("call-slim")?.result_json ?? "{}").content).toBe(
      result.apiPayload
    )

    expect(callById.get("call-legacy")?.tool_name).toBe("space_list")
    expect(JSON.parse(msgById.get("m-legacy")?.message_json ?? "{}").content).toBe(
      JSON.stringify({ space_id: "d-1" })
    )
  })
})
