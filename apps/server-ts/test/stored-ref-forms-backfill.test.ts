import { SqliteClient } from "@effect/sql-sqlite-node"
import { createHash } from "node:crypto"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"

import { artifactHandle } from "../src/artifacts/artifact-handle.js"
import { ArtifactNameIndex } from "../src/persistence/artifact-names.js"
import { managedShortRef } from "../src/persistence/managed-output/ref.js"
import { backfills } from "../src/persistence/sqlite/backfills/index.js"
import { initializeSchema } from "./fixtures/initialize-schema.js"

const AT = "2026-11-28T10:00:00.000Z"
const hex = (seed: string): string => createHash("sha256").update(seed).digest("hex")
const KNOWN = `file-${hex("known").slice(0, 32)}`
const GONE = `file-${hex("gone").slice(0, 32)}`
const DIGEST = hex("digest")
const RAW_OUTPUT = `arden:managed-output/${hex("owner")}/${DIGEST}/json`
const ASKED = `question:${hex("q")}`
const index = { names: async () => new Map([[KNOWN, "report.md"]]) }

describe("stored ref forms backfill", () => {
  it("gives every stored message and call the names the model is shown", async () => {
    const backfill = backfills.find((entry) => entry.name === "stored_ref_forms")
    if (backfill?.prepare === undefined) throw new Error("backfill missing")
    const prepare = backfill.prepare
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          yield* sql`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at)
            VALUES (${ASKED}, 'run-1', 'ask-1', ${JSON.stringify({ prompt: "Which colour?" })}, ${AT})`
          const call = JSON.stringify({
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "artifact_export",
                  arguments: JSON.stringify({ artifact_ref: KNOWN, path: RAW_OUTPUT })
                }
              }
            ]
          })
          const text = JSON.stringify({
            role: "assistant",
            content: `Kept ${KNOWN} and ${GONE} at /x/artifacts/${KNOWN}/report.md; asked ${ASKED}`
          })
          yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, search_text)
            VALUES ('chat-1', 'm1', 1, 'assistant', ${call}, ${AT}, ''),
                   ('chat-1', 'm2', 2, 'assistant', ${text}, ${AT}, ${`see ${KNOWN}`})`
          yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at, ended_at)
            VALUES ('run-1', 'chat-1', 'c1', 'artifact_export',
              ${JSON.stringify({ artifact_ref: KNOWN, path: "o.md" })}, 0, 'paused', ${AT}, ${AT})`
          let cursor: string | undefined
          for (let round = 0; round < 40; round += 1) {
            const chunk = yield* yield* prepare({ cursor, limit: 10, reader: sql })
            cursor = chunk.next
            if (cursor === undefined) break
          }
          const messages = yield* sql<{
            readonly message_json: string
            readonly search_text: string
          }>`
            SELECT message_json, search_text FROM session_messages ORDER BY seq`
          const [args] = yield* sql<{ readonly arguments_json: string }>`
            SELECT arguments_json FROM tool_calls`
          return { messages, args, cursor }
        }).pipe(
          Effect.provideService(ArtifactNameIndex, index),
          Effect.provide(SqliteClient.layer({ filename: ":memory:" }))
        )
      )
    )
    const handle = artifactHandle({ filename: "report.md", ref: KNOWN })
    const short = managedShortRef({ digest: DIGEST, format: "json" })
    expect(stored.cursor).toBeUndefined()
    const first = JSON.parse(stored.messages[0]?.message_json ?? "{}")
    expect(JSON.parse(first.tool_calls[0].function.arguments)).toEqual({
      artifact_ref: handle,
      path: short
    })
    expect(JSON.parse(stored.messages[1]?.message_json ?? "{}").content).toBe(
      `Kept ${handle} and an earlier file at /x/artifacts/${KNOWN}/report.md; asked "Which colour?"`
    )
    expect(stored.messages[1]?.search_text).toBe(`see ${handle}`)
    expect(JSON.parse(stored.args?.arguments_json ?? "{}")).toEqual({
      artifact_ref: handle,
      path: "o.md"
    })
  })
})
