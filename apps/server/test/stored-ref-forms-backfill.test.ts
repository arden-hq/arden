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
            content: `Kept ${KNOWN} and ${GONE} at /x/artifacts/${KNOWN}/report.md; asked ${ASKED}; cut ${ASKED.slice(0, 22)}\u2026 and {\\"question_id\\":\\"${ASKED.slice(0, 40)}"} via arden:managed-output/${KNOWN} and arden:managed-output/${GONE} [Automation source: 2cbc3a44-64fe-4fcc-9542-0941c45696f7; occurrence queue:1910; not a human assertion]`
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
      `Kept ${handle} and an earlier file at /x/artifacts/${KNOWN}/report.md; asked "Which colour?"; cut an earlier question and {} via ${handle} and an earlier file [Automation source; not a human assertion]`
    )
    expect(stored.messages[1]?.search_text).toBe(`see ${handle}`)
    expect(JSON.parse(stored.args?.arguments_json ?? "{}")).toEqual({
      artifact_ref: handle,
      path: "o.md"
    })
  })

  it("leaves the question ids that records are keyed by", async () => {
    const backfill = backfills.find((entry) => entry.name === "stored_ref_forms")
    if (backfill?.prepare === undefined) throw new Error("backfill missing")
    const prepare = backfill.prepare
    const first = `question:${hex("first")}`
    const second = `question:${hex("second")}`
    const payload = (questionId: string) => JSON.stringify({ kind: "answer", questionId })
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          yield* sql`INSERT INTO automation_deliveries (delivery_id, subject, body, payload, destinations)
            VALUES (${hex("d1")}, 'Answer', ${`Answered ${first}`}, ${payload(first)}, '[]'),
                   (${hex("d2")}, 'Answer', ${`Answered ${second}`}, ${payload(second)}, '[]')`
          let cursor: string | undefined
          for (let round = 0; round < 40; round += 1) {
            const chunk = yield* yield* prepare({ cursor, limit: 10, reader: sql })
            cursor = chunk.next
            if (cursor === undefined) break
          }
          return yield* sql<{ readonly body: string; readonly payload: string }>`
            SELECT body, payload FROM automation_deliveries ORDER BY delivery_id`
        }).pipe(
          Effect.provideService(ArtifactNameIndex, index),
          Effect.provide(SqliteClient.layer({ filename: ":memory:" }))
        )
      )
    )
    const byPayload = new Map(stored.map((row) => [row.payload, row.body]))
    expect(byPayload.get(payload(first))).toBe("Answered an earlier question")
    expect(byPayload.get(payload(second))).toBe("Answered an earlier question")
  })

  it("preserves internal artifact_ref inside prepared snapshot payloads", async () => {
    const backfill = backfills.find((entry) => entry.name === "stored_ref_forms")
    if (backfill?.prepare === undefined) throw new Error("backfill missing")
    const prepare = backfill.prepare
    const payload = JSON.stringify({
      description: `Send ${KNOWN}`,
      approval_data: {
        files: [
          {
            kind: "snapshot",
            artifact_ref: KNOWN,
            session_id: "chat-1",
            name: "report.md",
            size: 12,
            media_type: "text/markdown",
            sha256: hex("body"),
            source: { artifact_ref: KNOWN }
          }
        ]
      }
    })
    const updated = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
            VALUES ('chat-1', 'chat~one', ${AT}, ${AT}, 'chat')`
          yield* sql`INSERT INTO pending_approvals (run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope, preview, kind, payload_json, changes_state, status, requested_at)
            VALUES ('run-1', 'chat-1', 'c-snap', 'pause', 'email_send', 'send', 'chat-1', 'Send', 'tool_approval', ${payload}, 1, 'pending', ${AT})`
          let cursor: string | undefined
          for (let round = 0; round < 40; round += 1) {
            const chunk = yield* yield* prepare({ cursor, limit: 10, reader: sql })
            cursor = chunk.next
            if (cursor === undefined) break
          }
          const [row] = yield* sql<{ readonly payload_json: string }>`
            SELECT payload_json FROM pending_approvals WHERE tool_call_id = 'c-snap'`
          return JSON.parse(row?.payload_json ?? "{}")
        }).pipe(
          Effect.provideService(ArtifactNameIndex, index),
          Effect.provide(SqliteClient.layer({ filename: ":memory:" }))
        )
      )
    )
    const handle = artifactHandle({ filename: "report.md", ref: KNOWN })
    expect(updated.description).toBe(`Send ${handle}`)
    expect(updated.approval_data.files[0].artifact_ref).toBe(KNOWN)
    expect(updated.approval_data.files[0].source.artifact_ref).toBe(handle)
  })
})
