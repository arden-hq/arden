import { CHAT_SENT_FROM, FORWARDED_FROM, RUN_CAUSE, SENT_FROM } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

it("emits user_message cause on RUN_STARTED for text turns without emitting transcript_changed", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const chat = yield* ChatWriteStore
      const events = yield* ChatEventStore
      const session = yield* sessions.create({ name: "User cause" })

      const started = yield* chat.start({
        sessionId: session.sessionId,
        clientId: "u-text",
        requestHash: "u-text-hash",
        assistantMessageId: "a-text",
        message: {
          message_id: "u-text",
          client_id: "u-text",
          role: ROLE.user,
          content: "hello from server test",
          replyTo: [{ messageId: "prev-1", role: "assistant", content: "earlier reply" }],
          sent_from: CHAT_SENT_FROM.cli,
          forwarded_from: {
            session_id: "origin-session",
            session_ref: "chat~origin",
            message_id: "origin-msg"
          },
          created_at: "2026-12-03T19:00:00.000Z"
        }
      })
      expect(started._tag).toBe("Started")

      const watermarks = yield* events.watermarks(session.sessionId)
      const page = yield* events.readPage({
        sessionId: session.sessionId,
        afterSequence: 0,
        throughSequence: watermarks.headSequence,
        limit: 20
      })
      expect(page.records.map((record) => record.event.type)).toEqual([
        "RUN_STARTED",
        "TEXT_MESSAGE_START"
      ])
      const runStart = page.records[0]?.event
      expect(runStart?.type).toBe("RUN_STARTED")
      if (runStart?.type === "RUN_STARTED") {
        expect(runStart.causes).toEqual([
          {
            kind: RUN_CAUSE.userMessage,
            content: "hello from server test",
            reply_to: [{ message_id: "prev-1", role: "assistant", content: "earlier reply" }],
            sent_from: { kind: SENT_FROM.surface, surface: CHAT_SENT_FROM.cli },
            forwarded_from: {
              kind: FORWARDED_FROM.forwarded,
              session_id: "origin-session",
              session_ref: "chat~origin",
              message_id: "origin-msg"
            }
          }
        ])
      }
    })
  )
})

it("emits transcript_changed and omits user_message cause when a user message carries images", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const chat = yield* ChatWriteStore
      const events = yield* ChatEventStore
      const session = yield* sessions.create({ name: "User image" })

      const started = yield* chat.start({
        sessionId: session.sessionId,
        clientId: "u-img",
        requestHash: "u-img-hash",
        assistantMessageId: "a-img",
        message: {
          message_id: "u-img",
          client_id: "u-img",
          role: ROLE.user,
          content: [
            { type: "text", text: "look at this" },
            { type: "image", media_type: "image/png", data: PNG_1X1_BASE64 }
          ],
          created_at: "2026-12-03T19:01:00.000Z"
        }
      })
      expect(started._tag).toBe("Started")

      const watermarks = yield* events.watermarks(session.sessionId)
      const page = yield* events.readPage({
        sessionId: session.sessionId,
        afterSequence: 0,
        throughSequence: watermarks.headSequence,
        limit: 20
      })
      expect(page.records.map((record) => record.event.type)).toEqual([
        "RUN_STARTED",
        "TEXT_MESSAGE_START",
        "transcript_changed"
      ])
      const runStart = page.records[0]?.event
      expect(runStart?.type).toBe("RUN_STARTED")
      if (runStart?.type === "RUN_STARTED") {
        expect(runStart.causes).toEqual([])
      }
    })
  )
})
