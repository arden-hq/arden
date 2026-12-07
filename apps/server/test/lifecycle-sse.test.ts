import { LINK, SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { AutomationEventSchema } from "@arden-hq/protocol/effect/events"
import { RUN_ACTIVITY_TARGET } from "@arden-hq/protocol/chat"
import { Effect, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { lifecycleSse, sessionRunActivitySse } from "../src/http/automations/lifecycle-sse.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const frameData = (event: Parameters<typeof lifecycleSse>[0]) => {
  const frame = lifecycleSse(event)
  return frame._tag === "Event" ? JSON.parse(frame.data) : undefined
}

describe("automation event stream frames", () => {
  it("keeps the chat a question change names", () => {
    expect(
      frameData({
        kind: "record",
        sequence: 7,
        createdAtMs: 1_000,
        replayed: false,
        event: {
          type: "question_changed",
          question_id: "question-1",
          run_id: "run-1",
          session_id: "chat-1",
          task: { kind: LINK.none }
        }
      })
    ).toEqual(
      expect.objectContaining({ session_id: "chat-1", seq: 7, timestamp: 1_000, replay: false })
    )
  })

  it("keeps the chat a blocking-work change names", () => {
    expect(
      frameData({
        kind: "record",
        sequence: 8,
        createdAtMs: 1_000,
        replayed: true,
        event: { type: "session_blocking_work", session_id: "chat-2", blocking_work: true }
      })
    ).toEqual(expect.objectContaining({ session_id: "chat-2", seq: 8, replay: true }))
  })

  it("coalesces live session_run_activity per session and skips text deltas", async () => {
    await withTempDatabase(
      Effect.scoped(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const first = yield* sessions.create({ name: "Quiet agent" })
          const second = yield* sessions.create({ name: "Busy agent" })
          const events = yield* ChatEventStore
          const stream = yield* events.openActivityUpdates()
          for (const [sessionId, runId, description] of [
            [first.sessionId, "run-1", "Checking acknowledgments"],
            [second.sessionId, "run-2", "First step"],
            [second.sessionId, "run-2", "Second step"]
          ] as const) {
            yield* events.append({
              sessionId,
              events: [
                ...(description === "Second step"
                  ? []
                  : [
                      {
                        runId,
                        event: {
                          type: SERVER_EVENT_TYPE.runStarted,
                          session_id: sessionId,
                          run_id: runId,
                          causes: [],
                          turn_id: "turn-1"
                        }
                      }
                    ]),
                {
                  runId,
                  event: {
                    type: SERVER_EVENT_TYPE.textMessageContent,
                    message_id: "assistant-1",
                    delta: "ignored delta"
                  }
                },
                {
                  runId,
                  event: {
                    type: SERVER_EVENT_TYPE.runActivity,
                    run_id: runId,
                    description,
                    target: { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids: ["fast-call"] }
                  }
                }
              ]
            })
          }
          const updates = yield* stream.pipe(Stream.take(2), Stream.runCollect)
          const decoded = updates.map((update) => {
            const frame = sessionRunActivitySse(update)
            expect(frame._tag === "Event" && frame.id).toBeUndefined()
            return frame._tag === "Event"
              ? Schema.decodeUnknownSync(AutomationEventSchema)(JSON.parse(frame.data))
              : undefined
          })
          expect(decoded).toEqual([
            {
              type: "session_run_activity",
              session_id: first.sessionId,
              activity: {
                kind: "running",
                run_id: "run-1",
                sequence: 3,
                purpose: { kind: "stated", text: "Checking acknowledgments" },
                run_purpose: { kind: "stated", text: "Checking acknowledgments" },
                operations: []
              }
            },
            {
              type: "session_run_activity",
              session_id: second.sessionId,
              activity: {
                kind: "running",
                run_id: "run-2",
                sequence: 5,
                purpose: { kind: "stated", text: "Second step" },
                run_purpose: { kind: "stated", text: "Second step" },
                operations: []
              }
            }
          ])
        })
      )
    )
  })
})
