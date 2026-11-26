import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { hasOpenRunAsks } from "../src/persistence/sqlite/run-asks.js"
import { fenceRunCancellation } from "../src/persistence/sqlite/run-cancellation.js"
import { DeferredToolCalls } from "../src/persistence/tools/deferred.js"
import { ToolHistoryQueries } from "../src/persistence/tools/history-queries.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { inUnitOfWork } from "./fixtures/unit-of-work.js"

const AT = "2026-11-26T11:00:00.000Z"
const CANCELLED_AT = "2026-11-26T11:05:00.000Z"

describe("run-asks cancellation cleanup", () => {
  it("transitions pause and deferred approvals to rejected with valid resolution_json and clears visibility routes", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const tools = yield* ToolExecutionStore
        const deferred = yield* DeferredToolCalls
        const history = yield* ToolHistoryQueries
        const sessionEvents = yield* SessionLifecycleEvents

        const session = yield* sessions.create({ name: "Cancel cleanup" })
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start-1",
          requestHash: "hash-1",
          assistantMessageId: "assistant-1",
          message: {
            message_id: "start-1",
            client_id: "start-1",
            role: ROLE.user,
            content: "Do work",
            created_at: AT
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Run did not start")

        const pauseCall = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "call-pause",
          toolName: "file_write",
          arguments: { path: "/tmp/a.txt" },
          changesState: true
        }
        yield* tools.begin(pauseCall)
        yield* tools.pause(pauseCall, { reason: "approval", preview: "Write a.txt" })

        const deferredPendingCall = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "call-deferred-pending",
          toolName: "email_send",
          arguments: { subject: "Pending" },
          changesState: false
        }
        yield* tools.begin(deferredPendingCall)
        yield* deferred.defer({
          call: { ...deferredPendingCall, data: undefined },
          prompt: { preview: "Send pending" }
        })

        const deferredApprovedCall = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "call-deferred-approved",
          toolName: "email_send",
          arguments: { subject: "Approved" },
          changesState: false
        }
        yield* tools.begin(deferredApprovedCall)
        yield* deferred.defer({
          call: { ...deferredApprovedCall, data: undefined },
          prompt: { preview: "Send approved" }
        })
        yield* deferred.decide({
          runId: started.runId,
          toolCallId: deferredApprovedCall.toolCallId,
          approved: true,
          result: ""
        })

        const openBefore = yield* hasOpenRunAsks(sql, started.runId)
        const visibilityBefore = yield* sql<{
          readonly source_kind: string
          readonly tool_call_id: string
        }>`SELECT source_kind, tool_call_id FROM pending_decision_visibility
          WHERE run_id = ${started.runId} ORDER BY tool_call_id`

        yield* inUnitOfWork(
          fenceRunCancellation({
            sql,
            sessionEvents,
            runId: started.runId,
            now: CANCELLED_AT
          })
        )

        const openAfter = yield* hasOpenRunAsks(sql, started.runId)
        const visibilityAfter = yield* sql`SELECT * FROM pending_decision_visibility
          WHERE run_id = ${started.runId}`
        const rowsAfter = yield* sql<{
          readonly tool_call_id: string
          readonly delivery_mode: string
          readonly status: string
          readonly resolved_at: string | null
          readonly resolution_json: string | null
        }>`SELECT tool_call_id, delivery_mode, status, resolved_at, resolution_json
          FROM pending_approvals
          WHERE run_id = ${started.runId}
          ORDER BY tool_call_id`
        const visibleCardsAfter = yield* history.pendingApprovals(session.sessionId)

        return {
          openBefore,
          visibilityBefore,
          openAfter,
          visibilityAfter,
          rowsAfter,
          visibleCardsAfter
        }
      })
    )

    expect(result.openBefore).toBe(true)
    expect(result.visibilityBefore).toEqual([
      { source_kind: "deferred", tool_call_id: "call-deferred-pending" },
      { source_kind: "run", tool_call_id: "call-pause" }
    ])
    expect(result.openAfter).toBe(false)
    expect(result.visibilityAfter).toEqual([])
    expect(result.visibleCardsAfter).toEqual([])
    expect(result.rowsAfter).toEqual([
      {
        tool_call_id: "call-deferred-approved",
        delivery_mode: "deferred",
        status: "rejected",
        resolved_at: expect.any(String),
        resolution_json: '{"approved":true,"feedback":null}'
      },
      {
        tool_call_id: "call-deferred-pending",
        delivery_mode: "deferred",
        status: "rejected",
        resolved_at: CANCELLED_AT,
        resolution_json: '{"approved":false,"feedback":null}'
      },
      {
        tool_call_id: "call-pause",
        delivery_mode: "pause",
        status: "rejected",
        resolved_at: CANCELLED_AT,
        resolution_json: '{"approved":false,"feedback":null}'
      }
    ])
  })

  it("does not report an already-approved pause approval as an open run ask", async () => {
    const open = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const tools = yield* ToolExecutionStore

        const session = yield* sessions.create({ name: "Approved pause" })
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start-2",
          requestHash: "hash-2",
          assistantMessageId: "assistant-2",
          message: {
            message_id: "start-2",
            client_id: "start-2",
            role: ROLE.user,
            content: "Approve once",
            created_at: AT
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Run did not start")

        const call = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "call-once",
          toolName: "file_write",
          arguments: { path: "/tmp/once.txt" },
          changesState: false
        }
        yield* tools.begin(call)
        yield* tools.pause(call, { reason: "approval", preview: "Write once" })
        const before = yield* hasOpenRunAsks(sql, started.runId)
        yield* tools.resolve({
          runId: started.runId,
          toolCallId: call.toolCallId,
          approved: true
        })
        const after = yield* hasOpenRunAsks(sql, started.runId)
        return { before, after }
      })
    )

    expect(open).toEqual({ before: true, after: false })
  })
})
