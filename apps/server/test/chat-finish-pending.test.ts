import { StopReason } from "@arden-hq/loop"
import { isEphemeralChatEvent } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-12-15T18:00:00.000Z"

it("finishing a run with a queued follow-up message emits structural events before live-only run_activity", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const { sessionId } = yield* (yield* SessionStore).create({ name: "Finish with pending" })
      const chat = yield* ChatWriteStore
      const started = yield* chat.start({
        sessionId,
        clientId: "turn-1",
        requestHash: "hash-1",
        assistantMessageId: "reply-1",
        message: {
          message_id: "turn-1",
          client_id: "turn-1",
          role: ROLE.user,
          content: "First prompt",
          created_at: AT
        }
      })
      if (started._tag !== "Started") return yield* Effect.die("Expected a started Run")

      const queued = yield* chat.start({
        sessionId,
        clientId: "turn-2",
        requestHash: "hash-2",
        assistantMessageId: "reply-2",
        message: {
          message_id: "turn-2",
          client_id: "turn-2",
          role: ROLE.user,
          content: "Queued follow-up",
          created_at: AT
        }
      })
      if (queued._tag !== "Queued") return yield* Effect.die("Expected a queued message")

      const finished = yield* chat.finish({
        runId: started.runId,
        messages: [
          ...started.activeMessages,
          {
            message_id: "reply-1",
            role: ROLE.assistant,
            content: "First answer",
            created_at: AT,
            turn_id: started.turnId
          }
        ],
        stopReason: StopReason.END_TURN
      })
      if (finished._tag !== "Continued") return yield* Effect.die("Expected Continued finish")
      const types = finished.committed.records.map((entry) => entry.event.type)
      const firstLive = finished.committed.records.findIndex((entry) =>
        isEphemeralChatEvent(entry.event)
      )
      const lastStructural = finished.committed.records.findLastIndex(
        (entry) => !isEphemeralChatEvent(entry.event)
      )
      return { tag: finished._tag, types, firstLive, lastStructural }
    })
  )

  expect(outcome.tag).toBe("Continued")
  expect(outcome.types.at(-1)).toBe("run_activity")
  expect(outcome.firstLive).toBeGreaterThan(outcome.lastStructural)
})
