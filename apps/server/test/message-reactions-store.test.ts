import {
  CHAT_SENT_FROM,
  REACTION_ACTOR,
  REACTION_SENDER_ID,
  REACTION_WAKE,
  type ChatApprovalMode
} from "@arden-hq/protocol/chat"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { decide } from "../src/execution/decide.js"
import { defaultImpact } from "../src/execution/impact.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import {
  MessageReactionStore,
  NO_REPLY_TARGET,
  type MessageReactionStoreError
} from "../src/persistence/reactions/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { toolFacts } from "../src/tools/approval-decision.js"
import { noReplyTools } from "../src/tools/no-reply.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { runAuthority } from "./kit.js"

const AT = "2026-12-01T10:00:00.000Z"

const runTurn = Effect.fn("runTurn")(function* (
  sessionId: string,
  id: string,
  options: {
    readonly userText?: string
    readonly assistantText?: string
    readonly sentFrom?: typeof CHAT_SENT_FROM.cli
  } = {}
) {
  const chat = yield* ChatWriteStore
  const userMessageId = `user-${id}`
  const assistantMessageId = `asst-${id}`
  const started = yield* chat.start({
    sessionId,
    clientId: userMessageId,
    requestHash: `hash-${id}`,
    assistantMessageId,
    message: {
      message_id: userMessageId,
      client_id: userMessageId,
      role: ROLE.user,
      content: options.userText ?? `Prompt ${id}`,
      created_at: AT,
      ...(options.sentFrom === undefined ? {} : { sent_from: options.sentFrom })
    }
  })
  if (started._tag !== "Started") {
    throw new Error(`Expected turn ${id} to start, got ${started._tag}`)
  }
  yield* chat.finish({
    runId: started.runId,
    messages: [
      ...started.activeMessages,
      {
        message_id: assistantMessageId,
        role: ROLE.assistant,
        content: options.assistantText ?? `Answer ${id}`,
        created_at: AT
      }
    ]
  })
  return { runId: started.runId, userMessageId, assistantMessageId }
})

const reactionEvents = Effect.fn("reactionEvents")(function* (sessionId: string) {
  const events = yield* ChatEventStore
  const watermarks = yield* events.watermarks(sessionId)
  if (watermarks.headSequence === 0) return []
  const page = yield* events.readPage({
    sessionId,
    afterSequence: 0,
    throughSequence: watermarks.headSequence,
    limit: 500
  })
  return page.records.flatMap((record) =>
    record.event.type === "message_reactions_updated" ? [record.event] : []
  )
})

const reactionEventCount = (sessionId: string) =>
  reactionEvents(sessionId).pipe(Effect.map((events) => events.length))

const reactionRows = (sql: SqlClient.SqlClient, sessionId: string) =>
  sql<{
    readonly message_id: string
    readonly actor: string
    readonly emoji: string
    readonly wake_due_at: string | null
    readonly wake_key: string | null
  }>`SELECT message_id, actor, emoji, wake_due_at, wake_key
    FROM message_reactions
    WHERE session_id = ${sessionId}
    ORDER BY message_id, actor`

const storeErrorReason = <A>(
  effect: Effect.Effect<A, MessageReactionStoreError>
): Effect.Effect<MessageReactionStoreError["reason"] | "ok"> =>
  effect.pipe(
    Effect.map(() => "ok" satisfies MessageReactionStoreError["reason"] | "ok"),
    Effect.catchTag("MessageReactionStoreError", (error) => Effect.succeed(error.reason))
  )

describe("MessageReactionStore (D2)", () => {
  it("upserts, deduplicates, swaps, normalizes VS16, and clears user reactions with wake semantics", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Reactions" })
        const turn = yield* runTurn(chat.sessionId, "1")

        const eventsBefore = yield* reactionEventCount(chat.sessionId)
        const first = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "❤",
          wakeDelayMs: 2_000
        })
        expect(first).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          reactions: [
            {
              actor: REACTION_ACTOR.user,
              emoji: "❤️",
              updated_at: expect.any(String)
            }
          ],
          wake: { kind: REACTION_WAKE.scheduled, at: expect.any(String) }
        })
        expect(yield* reactionEventCount(chat.sessionId)).toBe(eventsBefore + 1)
        expect((yield* reactionEvents(chat.sessionId)).at(-1)).toMatchObject({
          message_id: turn.assistantMessageId,
          reactions: first.reactions
        })

        const firstRow = (yield* reactionRows(sql, chat.sessionId))[0]
        if (firstRow === undefined || firstRow.wake_due_at === null || firstRow.wake_key === null) {
          throw new Error("Expected scheduled wake on first user reaction")
        }

        const same = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "❤️",
          wakeDelayMs: 60_000
        })
        expect(same).toEqual(first)
        expect(yield* reactionEventCount(chat.sessionId)).toBe(eventsBefore + 1)

        const rowAfterSame = (yield* reactionRows(sql, chat.sessionId))[0]
        expect(rowAfterSame).toEqual(firstRow)

        const swapped = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "❓",
          wakeDelayMs: 5_000
        })
        expect(swapped).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          reactions: [
            {
              actor: REACTION_ACTOR.user,
              emoji: "❓",
              updated_at: expect.any(String)
            }
          ],
          wake: { kind: REACTION_WAKE.scheduled, at: expect.any(String) }
        })
        expect(yield* reactionEventCount(chat.sessionId)).toBe(eventsBefore + 2)

        const rowsAfterSwap = yield* reactionRows(sql, chat.sessionId)
        expect(rowsAfterSwap).toHaveLength(1)
        expect(rowsAfterSwap[0]?.emoji).toBe("❓")
        expect(rowsAfterSwap[0]?.wake_key).not.toBe(firstRow.wake_key)

        const cleared = yield* reactions.clearUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId
        })
        expect(cleared).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          reactions: [],
          wake: { kind: REACTION_WAKE.none }
        })
        expect(yield* reactionEventCount(chat.sessionId)).toBe(eventsBefore + 3)
        expect((yield* reactionEvents(chat.sessionId)).at(-1)).toMatchObject({
          message_id: turn.assistantMessageId,
          reactions: []
        })
        expect(yield* reactionRows(sql, chat.sessionId)).toEqual([])

        const clearedAgain = yield* reactions.clearUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId
        })
        expect(clearedAgain).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          reactions: [],
          wake: { kind: REACTION_WAKE.none }
        })
        expect(yield* reactionEventCount(chat.sessionId)).toBe(eventsBefore + 3)

        const farFuture = DateTime.toEpochMillis(DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"))
        expect(yield* reactions.dueWakes(farFuture)).toEqual({
          due: [],
          nextDueAt: undefined
        })
      })
    )
  })

  it("refuses invalid emojis, non-assistant or invisible targets, superseded/forked/missing messages, and non-chat or archived sessions", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Targets" })
        const turn = yield* runTurn(chat.sessionId, "1")

        const insertMessage = (input: {
          readonly messageId: string
          readonly seq: number
          readonly role: string
          readonly messageJson: Record<string, unknown>
          readonly searchText: string | null
        }) =>
          sql`INSERT INTO session_messages (
              session_id, message_id, seq, role, message_json, created_at, search_text
            ) VALUES (
              ${chat.sessionId}, ${input.messageId}, ${input.seq}, ${input.role},
              ${JSON.stringify(input.messageJson)}, ${AT}, ${input.searchText}
            )`

        yield* insertMessage({
          messageId: "tool-row",
          seq: 10,
          role: ROLE.tool,
          messageJson: { role: ROLE.tool, tool_call_id: "c1", content: "ok" },
          searchText: null
        })
        yield* insertMessage({
          messageId: "interaction-row",
          seq: 11,
          role: ROLE.interaction,
          messageJson: {
            role: ROLE.interaction,
            kind: INTERACTION_KIND.event,
            from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
            content: "note"
          },
          searchText: null
        })
        yield* insertMessage({
          messageId: "silent-asst",
          seq: 12,
          role: ROLE.assistant,
          messageJson: { role: ROLE.assistant, content: "" },
          searchText: null
        })
        yield* insertMessage({
          messageId: "superseded-asst",
          seq: 13,
          role: ROLE.assistant,
          messageJson: { role: ROLE.assistant, content: "old", superseded: true },
          searchText: "old"
        })
        yield* insertMessage({
          messageId: "forked-asst",
          seq: 14,
          role: ROLE.assistant,
          messageJson: { role: ROLE.assistant, content: "copied", forked_from: "origin" },
          searchText: "copied"
        })

        for (const badEmoji of ["", "   ", "ok", "👍👍", "a".repeat(65)]) {
          expect(
            yield* storeErrorReason(
              reactions.setUser({
                sessionId: chat.sessionId,
                messageId: turn.assistantMessageId,
                emoji: badEmoji,
                wakeDelayMs: 2_000
              })
            )
          ).toBe("invalid")
        }

        for (const invalidTarget of [
          turn.userMessageId,
          "tool-row",
          "interaction-row",
          "silent-asst"
        ]) {
          expect(
            yield* storeErrorReason(
              reactions.setUser({
                sessionId: chat.sessionId,
                messageId: invalidTarget,
                emoji: "👍",
                wakeDelayMs: 2_000
              })
            )
          ).toBe("invalid")
        }

        for (const missingTarget of ["superseded-asst", "forked-asst", "no-such-message"]) {
          expect(
            yield* storeErrorReason(
              reactions.setUser({
                sessionId: chat.sessionId,
                messageId: missingTarget,
                emoji: "👍",
                wakeDelayMs: 2_000
              })
            )
          ).toBe("not_found")
        }

        expect(
          yield* storeErrorReason(
            reactions.setUser({
              sessionId: "no-such-session",
              messageId: turn.assistantMessageId,
              emoji: "👍",
              wakeDelayMs: 2_000
            })
          )
        ).toBe("not_found")

        yield* sql`INSERT INTO sessions (session_id, public_ref, name, started_at, last_activity, session_type)
          VALUES ('channel-1', 'channel-1-ref', 'Channel', ${AT}, ${AT}, ${SESSION_TYPE.channel})`
        yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, search_text)
          VALUES ('channel-1', 'ch-asst', 1, ${ROLE.assistant}, ${JSON.stringify({ content: "Hi" })}, ${AT}, 'Hi')`
        expect(
          yield* storeErrorReason(
            reactions.setUser({
              sessionId: "channel-1",
              messageId: "ch-asst",
              emoji: "👍",
              wakeDelayMs: 2_000
            })
          )
        ).toBe("invalid")

        yield* sessions.archive(chat.sessionId)
        expect(
          yield* storeErrorReason(
            reactions.setUser({
              sessionId: chat.sessionId,
              messageId: turn.assistantMessageId,
              emoji: "👍",
              wakeDelayMs: 2_000
            })
          )
        ).toBe("conflict")
      })
    )
  })

  it("enforces CHECK preventing assistant wakes, supports setAssistant, and returns ordered forMessages map", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Assistant and Map" })
        const turn = yield* runTurn(chat.sessionId, "1")

        const assistantSaved = yield* reactions.setAssistant({
          sessionId: chat.sessionId,
          messageId: turn.userMessageId,
          emoji: "👍"
        })
        expect(assistantSaved).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.userMessageId,
          reactions: [
            {
              actor: REACTION_ACTOR.assistant,
              emoji: "👍",
              updated_at: expect.any(String)
            }
          ],
          wake: { kind: REACTION_WAKE.none }
        })

        const assistantReplaced = yield* reactions.setAssistant({
          sessionId: chat.sessionId,
          messageId: turn.userMessageId,
          emoji: "🎉"
        })
        expect(assistantReplaced).toEqual({
          sessionId: chat.sessionId,
          messageId: turn.userMessageId,
          reactions: [
            {
              actor: REACTION_ACTOR.assistant,
              emoji: "🎉",
              updated_at: expect.any(String)
            }
          ],
          wake: { kind: REACTION_WAKE.none }
        })

        expect(
          yield* storeErrorReason(
            reactions.setAssistant({
              sessionId: chat.sessionId,
              messageId: turn.assistantMessageId,
              emoji: "👍"
            })
          )
        ).toBe("not_found")

        const userSaved = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "🔥",
          wakeDelayMs: 2_000
        })

        const checkFailure = yield* Effect.exit(
          sql`INSERT INTO message_reactions (
              session_id, message_id, actor, emoji, created_at, updated_at, wake_due_at, wake_key
            ) VALUES (
              ${chat.sessionId}, ${turn.assistantMessageId}, ${REACTION_ACTOR.assistant}, '👍',
              ${AT}, ${AT}, ${AT}, 'bad-key'
            )`
        )
        expect(checkFailure._tag).toBe("Failure")

        yield* sql`INSERT INTO message_reactions (
            session_id, message_id, actor, emoji, created_at, updated_at
          ) VALUES (
            ${chat.sessionId}, ${turn.assistantMessageId}, ${REACTION_ACTOR.assistant}, '✅',
            ${AT}, ${AT}
          )`

        const map = yield* reactions.forMessages(chat.sessionId, [
          turn.userMessageId,
          turn.assistantMessageId,
          "unreacted-message"
        ])
        expect(map.get(turn.userMessageId)).toEqual(assistantReplaced.reactions)
        expect(map.get(turn.assistantMessageId)).toEqual([
          ...userSaved.reactions,
          { actor: REACTION_ACTOR.assistant, emoji: "✅", updated_at: AT }
        ])
        expect(map.has("unreacted-message")).toBe(false)
        expect(yield* reactions.forMessages(chat.sessionId, [])).toEqual(new Map())
      })
    )
  })

  it("resolves noReplyTarget for message, cli, reaction wake, and non-user turns", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const chat = yield* ChatWriteStore
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const session = yield* sessions.create({ name: "Targets" })

        const normal = yield* runTurn(session.sessionId, "normal")
        expect(
          yield* reactions.noReplyTarget({ sessionId: session.sessionId, runId: normal.runId })
        ).toEqual({ kind: NO_REPLY_TARGET.message, messageId: normal.userMessageId })

        const cli = yield* runTurn(session.sessionId, "cli", { sentFrom: CHAT_SENT_FROM.cli })
        expect(
          yield* reactions.noReplyTarget({ sessionId: session.sessionId, runId: cli.runId })
        ).toEqual({ kind: NO_REPLY_TARGET.commandLine })

        const wakeStart = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "reaction:wake-1",
          requestHash: "reaction:wake-1",
          assistantMessageId: "asst-wake-1",
          message: {
            message_id: "reaction:wake-1",
            client_id: "reaction:wake-1",
            role: ROLE.interaction,
            kind: INTERACTION_KIND.event,
            from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
            caused_by: { type: "message", id: normal.assistantMessageId },
            preview: "👍",
            content: "The user reacted 👍",
            created_at: AT
          }
        })
        if (wakeStart._tag !== "Started") throw new Error("Expected wake turn to start")
        expect(
          yield* reactions.noReplyTarget({
            sessionId: session.sessionId,
            runId: wakeStart.runId
          })
        ).toEqual({ kind: NO_REPLY_TARGET.reaction })
        yield* chat.cancel({ runId: wakeStart.runId })

        const harnessStart = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "harness-other",
          requestHash: "harness-other",
          assistantMessageId: "asst-harness",
          message: {
            message_id: "harness-other",
            client_id: "harness-other",
            role: ROLE.interaction,
            kind: INTERACTION_KIND.instruction,
            from: { source: INTERACTION_SOURCE.harness, id: "onboarding" },
            content: "Welcome",
            created_at: AT
          }
        })
        if (harnessStart._tag !== "Started") throw new Error("Expected harness turn to start")
        expect(
          yield* reactions.noReplyTarget({
            sessionId: session.sessionId,
            runId: harnessStart.runId
          })
        ).toEqual({ kind: NO_REPLY_TARGET.none })
      })
    )
  })
})

describe("Message reactions across branch, clear, and revert (D10, D11)", () => {
  it("copies reactions onto a branched chat with no wake, only for copied messages (D10)", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const origin = yield* sessions.create({ name: "Origin" })

        const turn1 = yield* runTurn(origin.sessionId, "1")
        const turn2 = yield* runTurn(origin.sessionId, "2")

        yield* reactions.setAssistant({
          sessionId: origin.sessionId,
          messageId: turn1.userMessageId,
          emoji: "👍"
        })
        yield* reactions.setUser({
          sessionId: origin.sessionId,
          messageId: turn1.assistantMessageId,
          emoji: "❤️",
          wakeDelayMs: 2_000
        })
        yield* reactions.setUser({
          sessionId: origin.sessionId,
          messageId: turn2.assistantMessageId,
          emoji: "🔥",
          wakeDelayMs: 2_000
        })

        const branch = yield* sessions.branch(origin.sessionId, {
          name: "Branch at turn 1",
          upToMessageId: turn1.assistantMessageId
        })
        if (branch === undefined) throw new Error("Expected branch to be created")

        const copied = yield* reactionRows(sql, branch.sessionId)
        expect(copied).toEqual([
          {
            message_id: turn1.assistantMessageId,
            actor: REACTION_ACTOR.user,
            emoji: "❤️",
            wake_due_at: null,
            wake_key: null
          },
          {
            message_id: turn1.userMessageId,
            actor: REACTION_ACTOR.assistant,
            emoji: "👍",
            wake_due_at: null,
            wake_key: null
          }
        ])

        const farFuture = DateTime.toEpochMillis(DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"))
        const due = yield* reactions.dueWakes(farFuture)
        expect(due.due.every((wake) => wake.sessionId === origin.sessionId)).toBe(true)
      })
    )
  })

  it("deletes reactions on session clear and on reverted turns only (D11)", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chatA = yield* sessions.create({ name: "Chat A" })
        const chatB = yield* sessions.create({ name: "Chat B" })

        const turn1 = yield* runTurn(chatA.sessionId, "a1")
        const turn2 = yield* runTurn(chatA.sessionId, "a2")
        const turnB = yield* runTurn(chatB.sessionId, "b1")

        yield* reactions.setUser({
          sessionId: chatA.sessionId,
          messageId: turn1.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 2_000
        })
        yield* reactions.setAssistant({
          sessionId: chatA.sessionId,
          messageId: turn2.userMessageId,
          emoji: "😂"
        })
        yield* reactions.setUser({
          sessionId: chatA.sessionId,
          messageId: turn2.assistantMessageId,
          emoji: "❓",
          wakeDelayMs: 2_000
        })
        yield* reactions.setUser({
          sessionId: chatB.sessionId,
          messageId: turnB.assistantMessageId,
          emoji: "🔥",
          wakeDelayMs: 2_000
        })

        const reverted = yield* sessions.revert({ sessionId: chatA.sessionId, turns: 1 })
        expect(reverted?.revertedCount).toBe(2)

        expect(yield* reactionRows(sql, chatA.sessionId)).toEqual([
          {
            message_id: turn1.assistantMessageId,
            actor: REACTION_ACTOR.user,
            emoji: "👍",
            wake_due_at: expect.any(String),
            wake_key: expect.any(String)
          }
        ])

        yield* sessions.clear(chatA.sessionId)
        expect(yield* reactionRows(sql, chatA.sessionId)).toEqual([])
        expect(yield* reactionRows(sql, chatB.sessionId)).toEqual([
          {
            message_id: turnB.assistantMessageId,
            actor: REACTION_ACTOR.user,
            emoji: "🔥",
            wake_due_at: expect.any(String),
            wake_key: expect.any(String)
          }
        ])
      })
    )
  })

  it("allows no_reply without approval across read_only, ask, safe, and allow modes", async () => {
    const modes: ReadonlyArray<ChatApprovalMode> = ["read_only", "ask", "safe", "allow"]
    const decisions = await withTempDatabase(
      Effect.gen(function* () {
        const [tool] = yield* noReplyTools
        if (tool === undefined) throw new Error("Expected no_reply tool")
        const facts = toolFacts(tool.definition)
        return modes.map(
          (mode) =>
            decide(
              runAuthority(),
              { state: "active", mode, rule: undefined },
              {
                tool: facts,
                available: true,
                unattended_scope: false,
                floor: undefined,
                target: undefined,
                requirement: false,
                user_only: false,
                reads_only: true,
                impact: defaultImpact(facts),
                approved: false
              }
            ).kind
        )
      })
    )
    expect(decisions).toEqual(["allow", "allow", "allow", "allow"])
  })
})
