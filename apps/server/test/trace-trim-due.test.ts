import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { Persistence } from "../src/persistence/service.js"
import { ScriptStore } from "../src/persistence/scripts/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const DAY = 86_400_000
const NOW = Date.now()
const ago = (days: number) => new Date(NOW - days * DAY).toISOString()

it("the hourly trim shrinks agent logs past the cutoff, archived too, and leaves a recent one and one inside the configured window", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const persistence = yield* Persistence
      yield* sql`INSERT INTO storage_retention (singleton_id, agent_trace_days, wiki_history_days)
        VALUES (1, 30, NULL)
        ON CONFLICT(singleton_id) DO UPDATE SET agent_trace_days = 30`
      const start = ago(50)
      yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, name)
        VALUES ('chat', 'ref-chat', ${start}, ${start}, 'chat', 'A chat')`
      yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
          ended_at, metadata_json, assistant_message_id)
        VALUES ('r-chat', 'chat', 'cancelled', ${start}, ${start}, ${start},
          '{"turn_id":"t-chat"}', 'am-chat')`
      for (const [id, days] of [
        ["old", 40],
        ["shelved", 40],
        ["mid", 20],
        ["new", 5]
      ] as const) {
        const at = ago(days)
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity,
            session_type, parent_session_id, parent_run_id, parent_tool_call_id)
          VALUES (${id}, ${`ref-${id}`}, ${at}, ${at}, 'agent', 'chat', 'r-chat',
            ${`tc-${id}`})`
        yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
          VALUES (${id}, ${`m-${id}`}, 1, 'user', '{"role":"user","content":"do it"}', ${at})`
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
            metadata_json, assistant_message_id)
          VALUES (${`r-${id}`}, ${id}, 'running', ${at}, ${at},
            ${JSON.stringify({ turn_id: `t-${id}` })}, ${`am-${id}`})`
        yield* sql`INSERT INTO session_context_vm (session_id, mode, updated_at)
          VALUES (${id}, 'epoch', ${at})`
        yield* sql`INSERT INTO session_context_pins (
          session_id, pin_id, ref, offset_chars, limit_chars, content, approx_tokens, pinned_at_generation, created_at
        ) VALUES (${id}, 'pin', 'ref', 0, 5, 'trace', 2, 0, ${at})`
        yield* sql`INSERT INTO session_context_tombstones (session_id, block_id, created_at_generation, created_at)
          VALUES (${id}, 'block', 0, ${at})`
        yield* sql`INSERT INTO session_context_collapses (session_id, collapse_id, block_ids_json, summary, created_at_generation, created_at)
          VALUES (${id}, 'collapse', '["block"]', 'summary', 0, ${at})`
        yield* sql`UPDATE chat_runs SET status = 'cancelled', ended_at = ${at}
          WHERE run_id = ${`r-${id}`}`
        yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
            changes_state, status, result_json, started_at, ended_at)
          VALUES (${`r-${id}`}, ${id}, ${`tc-${id}`}, 'web_search', '{}', 0, 'completed', '{}',
            ${at}, ${at})`
      }
      yield* sql`UPDATE sessions SET archived_at = ${start} WHERE session_id = 'shelved'`
      const scripts = yield* ScriptStore
      const owner = yield* scripts.create({
        ref: "parked",
        originSessionRef: "ref-chat",
        originRunId: "r-chat",
        originToolCallId: "parent",
        profileHash: "profile"
      })
      yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
          changes_state, status, result_json, started_at, ended_at, script_tool_call_id)
        VALUES ('r-chat', 'chat', 'tc-old', 'spawn_agent', '{}', 1, 'completed', '{}',
          ${start}, ${start}, 'parent')`
      yield* persistence.retentionTick
      const kept = yield* sql`SELECT message_id FROM session_messages WHERE session_id = 'old'`
      expect(kept).toEqual([{ message_id: "m-old" }])
      yield* scripts.cancel(owner.ref)
      yield* persistence.retentionTick
      const messages = yield* sql<{ readonly session_id: string }>`
        SELECT session_id FROM session_messages ORDER BY session_id`
      const calls = yield* sql<{ readonly session_id: string }>`
        SELECT session_id FROM tool_calls WHERE session_id <> 'chat' ORDER BY session_id`
      const vm = yield* sql<{ readonly kind: string; readonly session_id: string }>`
        SELECT 'mode' AS kind, session_id FROM session_context_vm
        UNION ALL SELECT 'pin', session_id FROM session_context_pins
        UNION ALL SELECT 'tombstone', session_id FROM session_context_tombstones
        UNION ALL SELECT 'collapse', session_id FROM session_context_collapses
        ORDER BY kind, session_id`
      return { messages, calls, vm }
    })
  )
  expect(outcome.messages).toEqual([{ session_id: "mid" }, { session_id: "new" }])
  expect(outcome.calls).toEqual([{ session_id: "mid" }, { session_id: "new" }])
  expect(outcome.vm).toEqual(
    ["collapse", "mode", "pin", "tombstone"].flatMap((kind) =>
      ["mid", "new"].map((session_id) => ({ kind, session_id }))
    )
  )
})
