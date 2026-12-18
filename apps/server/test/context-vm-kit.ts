import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { appendMessagesInTransaction } from "../src/persistence/sqlite/chat-transcript.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"

const AT = "2026-12-18T10:00:00.000Z"
export const TURN = "turn-1"
export const MODEL = "test-model"

export const text = (
  id: string,
  role: "user" | "assistant",
  content: string
): StoredMessageEnvelope => ({ message_id: id, role, created_at: AT, content })

export const toolCall = (id: string, callIds: ReadonlyArray<string>): StoredMessageEnvelope => ({
  message_id: id,
  role: ROLE.assistant,
  created_at: AT,
  content: "",
  tool_calls: callIds.map((callId) => ({
    id: callId,
    type: "function",
    function: { name: "file_read", arguments: "{}" }
  }))
})

export const toolResult = (
  id: string,
  callId: string,
  content = "result"
): StoredMessageEnvelope => ({
  message_id: id,
  role: ROLE.tool,
  created_at: AT,
  tool_call_id: callId,
  name: "file_read",
  content
})

export const seedChat = Effect.fn("test.seedChat")(function* (options: {
  readonly runId?: string
}) {
  const sessions = yield* SessionStore
  const sql = yield* SqlClient.SqlClient
  const created = yield* sessions.create({ name: "Context VM" })
  if (options.runId !== undefined)
    yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
        metadata_json, assistant_message_id, model_id)
      VALUES (${options.runId}, ${created.sessionId}, 'running', ${AT}, ${AT},
        ${JSON.stringify({ turn_id: TURN })}, ${`${options.runId}:assistant`}, ${MODEL})`
  return created.sessionId
})

export const appendMessages = Effect.fn("test.appendMessages")(function* (
  sessionId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  const sql = yield* SqlClient.SqlClient
  yield* appendMessagesInTransaction(sql, sessionId, messages, AT, "checkpoint", TURN)
})

export const generationOf = Effect.fn("test.generationOf")(function* (sessionId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly context_generation: number }>`
    SELECT context_generation FROM sessions WHERE session_id = ${sessionId}`
  return rows[0]?.context_generation
})

export const transcriptIds = Effect.fn("test.transcriptIds")(function* (sessionId: string) {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ readonly message_id: string }>`
    SELECT message_id FROM session_messages WHERE session_id = ${sessionId} ORDER BY seq`
  return rows.map((row) => row.message_id)
})
