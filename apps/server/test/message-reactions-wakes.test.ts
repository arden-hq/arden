import {
  MODEL_PROVIDER_PROTOCOL,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import {
  CHAT_RECEIPT_STATUS,
  REACTION_SENDER_ID,
  chatDecoders,
  chatRequests,
  chatRoutes
} from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRequests, sessionRoutes } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import { DateTime, Effect, Exit } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { ChatMessage } from "../src/chat/message.js"
import {
  CHAT_MESSAGE_FAILURE,
  ChatMessageError,
  mapWriteError,
  type ChatMessageFailure
} from "../src/chat/message-errors.js"
import { makeInputMessage, type ChatSendInput } from "../src/chat/message-input.js"
import { reactionWakePass } from "../src/chat/reaction-wakes-runtime.js"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import type { ChatSendReceipt } from "../src/persistence/chat/send-contracts.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { MessageReactionStore } from "../src/persistence/reactions/store.js"
import { Persistence } from "../src/persistence/service.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PROMPTS } from "../src/prompts/catalog.js"
import { outboxRetryDelayMs } from "../src/runtime/outbox.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-12-01T10:00:00.000Z"
const HEADERS = { "content-type": "application/json" }

const seedAssistantMessage = Effect.fn("seedAssistantMessage")(function* (
  sessionId: string,
  id: string,
  assistantText: string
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
      content: `Prompt ${id}`,
      created_at: AT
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
        content: assistantText,
        created_at: AT
      }
    ]
  })
  return { userMessageId, assistantMessageId }
})

const recordingChat = (
  handler?: (
    inputs: ReadonlyArray<ChatSendInput>
  ) => Effect.Effect<ReadonlyArray<Exit.Exit<ChatSendReceipt, ChatMessageFailure>>>
): {
  readonly batches: Array<ReadonlyArray<ChatSendInput>>
  readonly chat: Pick<ChatMessage["Service"], "sendTogether">
} => {
  const batches: Array<ReadonlyArray<ChatSendInput>> = []
  const chat: Pick<ChatMessage["Service"], "sendTogether"> = {
    sendTogether: (inputs) => {
      batches.push(inputs)
      if (handler !== undefined) return handler(inputs)
      return Effect.succeed(
        inputs.map((input, index) =>
          Exit.succeed<ChatSendReceipt>({
            runId: `run-${batches.length}-${index}`,
            sessionId: input.sessionId,
            status: CHAT_RECEIPT_STATUS.running,
            clientId: input.clientId
          })
        )
      )
    }
  }
  return { batches, chat }
}

const modelHost: ModelHost = {
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: [],
      context: { hardLimit: 32_768, compactionTrigger: 26_214 }
    }
  ],
  defaults: {
    chatModelId: "m",
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

describe("reactionWakePass (D5)", () => {
  it("waits until due, then sends one harness interaction and settles the wake", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake single" })
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", "Here is the summary.")

        const set = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 2_000
        })
        if (set.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const dueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(set.wake.at))

        const wakeRow = (yield* sql<{ readonly wake_key: string | null }>`
          SELECT wake_key FROM message_reactions
          WHERE session_id = ${chat.sessionId} AND message_id = ${turn.assistantMessageId}`)[0]
        if (wakeRow?.wake_key == null) throw new Error("Expected wake_key")

        const sink = recordingChat()
        const beforeDue = yield* reactionWakePass(reactions, sink.chat, dueMs - 1)
        expect(beforeDue).toBe(dueMs)
        expect(sink.batches).toEqual([])

        const atDue = yield* reactionWakePass(reactions, sink.chat, dueMs)
        expect(atDue).toBeUndefined()
        expect(sink.batches).toEqual([
          [
            {
              sessionId: chat.sessionId,
              clientId: `reaction:${wakeRow.wake_key}`,
              message: PROMPTS.reactionWake({
                emoji: "👍",
                message_excerpt: "Here is the summary."
              }),
              sender: {
                kind: INTERACTION_KIND.event,
                from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
                caused_by: { type: "message", id: turn.assistantMessageId },
                preview: "👍"
              },
              reactionWake: { messageId: turn.assistantMessageId, wakeKey: wakeRow.wake_key }
            }
          ]
        ])

        expect(yield* reactions.dueWakes(dueMs + 60_000)).toEqual({
          due: [],
          nextDueAt: undefined
        })
      })
    )
  })

  it("debounces emoji swaps into one send with the latest emoji and collapsed truncated excerpt", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake swap" })
        const longAnswer = `Line one\n\n  ${"word ".repeat(80)}end`
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", longAnswer)

        const first = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 2_000
        })
        if (first.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")

        const second = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "❓",
          wakeDelayMs: 5_000
        })
        if (second.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const secondDueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(second.wake.at))

        const sink = recordingChat()
        expect(yield* reactionWakePass(reactions, sink.chat, secondDueMs - 1)).toBe(secondDueMs)
        expect(sink.batches).toEqual([])

        expect(yield* reactionWakePass(reactions, sink.chat, secondDueMs)).toBeUndefined()
        expect(sink.batches).toHaveLength(1)
        const sent = sink.batches[0]?.[0]
        const expectedExcerpt = cutText(longAnswer.replaceAll(/\s+/gu, " ").trim(), 280)
        expect(sent?.sender?.preview).toBe("❓")
        expect(sent?.message).toBe(
          PROMPTS.reactionWake({
            emoji: "❓",
            message_excerpt: expectedExcerpt
          })
        )
      })
    )
  })

  it("sends nothing when the user clears the reaction before it is due", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake clear" })
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", "Clear me.")

        const set = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 2_000
        })
        if (set.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const dueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(set.wake.at))

        yield* reactions.clearUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId
        })

        const sink = recordingChat()
        expect(yield* reactionWakePass(reactions, sink.chat, dueMs + 10_000)).toBeUndefined()
        expect(sink.batches).toEqual([])
      })
    )
  })

  it("delivers an overdue wake row found on boot", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake boot" })
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", "Saved before restart.")

        yield* sql`INSERT INTO message_reactions (
            session_id, message_id, actor, emoji, created_at, updated_at, wake_due_at, wake_key
          ) VALUES (
            ${chat.sessionId}, ${turn.assistantMessageId}, 'user', '📌',
            '2026-12-01T09:00:00.000Z', '2026-12-01T09:00:00.000Z',
            '2026-12-01T09:00:02.000Z', 'boot-wake-1'
          )`

        const bootNow = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"))
        const sink = recordingChat()
        expect(yield* reactionWakePass(reactions, sink.chat, bootNow)).toBeUndefined()
        expect(sink.batches).toHaveLength(1)
        expect(sink.batches[0]?.[0]?.clientId).toBe("reaction:boot-wake-1")
        expect(sink.batches[0]?.[0]?.sender?.preview).toBe("📌")
        expect(yield* reactions.dueWakes(bootNow)).toEqual({ due: [], nextDueAt: undefined })
      })
    )
  })

  it("keeps the row and returns a retry timestamp on transient failure, and settles permanent failures", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake retry" })
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", "Retry target.")

        const set = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 1_000
        })
        if (set.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const dueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(set.wake.at))

        const transientSink = recordingChat((inputs) =>
          Effect.succeed(
            inputs.map(() =>
              Exit.fail<ChatMessageFailure>(
                new ChatMessageError({
                  reason: CHAT_MESSAGE_FAILURE.unavailable,
                  message: "Temporarily busy"
                })
              )
            )
          )
        )
        const retryAt = yield* reactionWakePass(reactions, transientSink.chat, dueMs)
        expect(retryAt).toBe(dueMs + outboxRetryDelayMs(1))
        expect((yield* reactions.dueWakes(dueMs)).due).toEqual([])
        expect((yield* reactions.dueWakes(retryAt ?? dueMs)).due).toHaveLength(1)

        const permanentSink = recordingChat((inputs) =>
          Effect.succeed(
            inputs.map(() =>
              Exit.fail<ChatMessageFailure>(
                new ChatMessageError({
                  reason: CHAT_MESSAGE_FAILURE.not_found,
                  message: "Session deleted"
                })
              )
            )
          )
        )
        const afterPermanent = yield* reactionWakePass(
          reactions,
          permanentSink.chat,
          retryAt ?? dueMs
        )
        expect(afterPermanent).toBeUndefined()
        expect(yield* reactions.dueWakes(dueMs + 60_000)).toEqual({
          due: [],
          nextDueAt: undefined
        })
      })
    )
  })

  it("preserves a newer wake via settleWake compare-and-set when the emoji swaps during delivery", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chat = yield* sessions.create({ name: "Wake CAS" })
        const turn = yield* seedAssistantMessage(chat.sessionId, "1", "Concurrent swap.")

        const first = yield* reactions.setUser({
          sessionId: chat.sessionId,
          messageId: turn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 1_000
        })
        if (first.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const firstDueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(first.wake.at))

        let swappedDueMs: number | undefined
        const swapDuringSend = recordingChat((inputs) =>
          Effect.gen(function* () {
            const swapped = yield* reactions.setUser({
              sessionId: chat.sessionId,
              messageId: turn.assistantMessageId,
              emoji: "👎",
              wakeDelayMs: 5_000
            })
            if (swapped.wake.kind !== "scheduled") throw new Error("Expected new scheduled wake")
            swappedDueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(swapped.wake.at))
            return inputs.map((input) =>
              Exit.succeed<ChatSendReceipt>({
                runId: "run-first",
                sessionId: input.sessionId,
                status: CHAT_RECEIPT_STATUS.running,
                clientId: input.clientId
              })
            )
          })
        )

        yield* reactionWakePass(reactions, swapDuringSend.chat, firstDueMs)
        expect(swapDuringSend.batches[0]?.[0]?.sender?.preview).toBe("👍")
        if (swappedDueMs === undefined) throw new Error("Expected swap during send")

        const pendingAfterFirst = yield* reactions.dueWakes(swappedDueMs)
        expect(pendingAfterFirst.due).toHaveLength(1)
        expect(pendingAfterFirst.due[0]?.emoji).toBe("👎")

        const secondSink = recordingChat()
        expect(yield* reactionWakePass(reactions, secondSink.chat, swappedDueMs)).toBeUndefined()
        expect(secondSink.batches[0]?.[0]?.sender?.preview).toBe("👎")
      })
    )
  })

  it("defers a failed wake on its own so other chats' wakes go first", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const blocked = yield* sessions.create({ name: "Blocked" })
        const healthy = yield* sessions.create({ name: "Healthy" })
        const blockedTurn = yield* seedAssistantMessage(blocked.sessionId, "1", "Blocked target.")
        const healthyTurn = yield* seedAssistantMessage(healthy.sessionId, "2", "Healthy target.")
        const first = yield* reactions.setUser({
          sessionId: blocked.sessionId,
          messageId: blockedTurn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 1_000
        })
        if (first.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const dueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(first.wake.at))

        const failBlocked = recordingChat((inputs) =>
          Effect.succeed(
            inputs.map(() =>
              Exit.fail<ChatMessageFailure>(
                new ChatMessageError({
                  reason: CHAT_MESSAGE_FAILURE.unavailable,
                  message: "Temporarily busy"
                })
              )
            )
          )
        )
        const retryAt = yield* reactionWakePass(reactions, failBlocked.chat, dueMs)
        expect(retryAt).toBe(dueMs + outboxRetryDelayMs(1))

        yield* reactions.setUser({
          sessionId: healthy.sessionId,
          messageId: healthyTurn.assistantMessageId,
          emoji: "❤️",
          wakeDelayMs: 0
        })
        const pending = yield* reactions.dueWakes(dueMs + 1)
        expect(pending.due.map((wake) => wake.sessionId)).toEqual([healthy.sessionId])
        expect(pending.nextDueAt).toBe(retryAt)
      })
    )
  })

  it("never admits a wake whose reaction was cleared while another chat's wakes were sent", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const chatWrites = yield* ChatWriteStore
        const first = yield* sessions.create({ name: "First" })
        const second = yield* sessions.create({ name: "Second" })
        const firstTurn = yield* seedAssistantMessage(first.sessionId, "1", "First target.")
        const secondTurn = yield* seedAssistantMessage(second.sessionId, "2", "Second target.")
        yield* reactions.setUser({
          sessionId: first.sessionId,
          messageId: firstTurn.assistantMessageId,
          emoji: "👍",
          wakeDelayMs: 1_000
        })
        const later = yield* reactions.setUser({
          sessionId: second.sessionId,
          messageId: secondTurn.assistantMessageId,
          emoji: "❓",
          wakeDelayMs: 2_000
        })
        if (later.wake.kind !== "scheduled") throw new Error("Expected scheduled wake")
        const dueMs = DateTime.toEpochMillis(DateTime.makeUnsafe(later.wake.at))

        const admit = (input: ChatSendInput) =>
          Effect.exit(
            chatWrites
              .start({
                sessionId: input.sessionId,
                clientId: input.clientId,
                requestHash: input.clientId,
                assistantMessageId: `asst-${input.clientId}`,
                message: {
                  message_id: input.clientId,
                  client_id: input.clientId,
                  role: ROLE.user,
                  content: input.message,
                  created_at: AT
                },
                ...(input.reactionWake === undefined ? {} : { reactionWake: input.reactionWake })
              })
              .pipe(
                Effect.map((): ChatSendReceipt => ({
                  runId: null,
                  sessionId: input.sessionId,
                  status: CHAT_RECEIPT_STATUS.accepted,
                  clientId: input.clientId
                })),
                Effect.mapError(mapWriteError)
              )
          )
        const exits: Array<Exit.Exit<ChatSendReceipt, ChatMessageFailure>> = []
        const sink = recordingChat((inputs) =>
          Effect.gen(function* () {
            if (inputs[0]?.sessionId === first.sessionId)
              yield* reactions.clearUser({
                sessionId: second.sessionId,
                messageId: secondTurn.assistantMessageId
              })
            const results = yield* Effect.forEach(inputs, admit)
            exits.push(...results)
            return results
          })
        )

        expect(yield* reactionWakePass(reactions, sink.chat, dueMs)).toBeUndefined()
        expect(sink.batches.map((batch) => batch[0]?.sessionId)).toEqual([
          first.sessionId,
          second.sessionId
        ])
        expect(exits.map(Exit.isSuccess)).toEqual([true, false])
        const wakeIds = sink.batches.flat().map((input) => input.clientId)
        const admitted = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM session_messages WHERE message_id IN ${sql.in(wakeIds)}`
        expect(admitted.map((row) => row.session_id)).toEqual([first.sessionId])
        expect((yield* reactions.dueWakes(dueMs + 60_000)).due).toEqual([])
      })
    )
  })

  it("keeps recency when a restart recovers a silent reaction wake", async () => {
    const OLD = "2026-01-01T00:00:00.000Z"
    const activity = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const chatWrites = yield* ChatWriteStore
        const silent = yield* sessions.create({ name: "Silent wake" })
        const typed = yield* sessions.create({ name: "Typed" })
        const turn = yield* seedAssistantMessage(silent.sessionId, "1", "Done.")
        const admit = (input: ChatSendInput) =>
          Effect.gen(function* () {
            return yield* chatWrites.start({
              sessionId: input.sessionId,
              clientId: input.clientId,
              requestHash: `${input.clientId}-request`,
              assistantMessageId: `${input.clientId}-answer`,
              message: yield* makeInputMessage(input)
            })
          })
        yield* admit({
          sessionId: silent.sessionId,
          clientId: "reaction:wake-1",
          message: "The user reacted 👍 to your message.",
          sender: {
            kind: INTERACTION_KIND.event,
            from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
            caused_by: { type: "message", id: turn.assistantMessageId },
            preview: "👍"
          }
        })
        yield* admit({ sessionId: typed.sessionId, clientId: "typed-1", message: "Hello" })
        yield* sql`UPDATE sessions SET last_activity = ${OLD}
          WHERE session_id IN ${sql.in([silent.sessionId, typed.sessionId])}`
        yield* (yield* Persistence).recoverAfterRestart
        const rows = yield* sql<{ readonly session_id: string; readonly last_activity: string }>`
          SELECT session_id, last_activity FROM sessions
          WHERE session_id IN ${sql.in([silent.sessionId, typed.sessionId])}`
        return {
          silent: rows.find((row) => row.session_id === silent.sessionId)?.last_activity,
          typed: rows.find((row) => row.session_id === typed.sessionId)?.last_activity
        }
      })
    )
    expect(activity.silent).toBe(OLD)
    expect(activity.typed).not.toBe(OLD)
  })

  it(
    "fires a reaction wake through the real DeliveryScheduler with reactionWakeDelayMs: 50",
    { timeout: 30_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-reaction-wake-scheduler-"))
      let server: ServerHandle | undefined
      try {
        const requests: Array<ModelProviderRequest> = []
        const provider: ModelProvider = {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
          stream: (request) => {
            requests.push(request)
            const last = request.messages.at(-1)
            const content =
              typeof last?.content === "string" && last.content.includes("reacted")
                ? "Clarified answer."
                : "Original answer."
            const hasSendMessage = request.tools.some(
              (tool) => tool.name === SEND_MESSAGE_TOOL_NAME
            )
            return [
              {
                _tag: "Completed",
                message: hasSendMessage
                  ? {
                      role: ROLE.assistant,
                      content: null,
                      tool_calls: [
                        {
                          id: `call-send-${requests.length}`,
                          type: "function",
                          function: {
                            name: SEND_MESSAGE_TOOL_NAME,
                            arguments: JSON.stringify({ text: content, end_turn: true })
                          }
                        }
                      ],
                      reasoning_content: null
                    }
                  : {
                      role: ROLE.assistant,
                      content,
                      tool_calls: null,
                      reasoning_content: null
                    },
                finish_reason: hasSendMessage ? "tool_calls" : "stop",
                usage: { prompt_tokens: 4, completion_tokens: 2 },
                model: request.model
              }
            ]
          }
        }
        server = await startServer({
          port: 0,
          databasePath: join(directory, "arden.db"),
          provider,
          modelHost,
          reactionWakeDelayMs: 50,
          sharedSkillRoots: [],
          memory: false,
          idleCompactionAfterMs: 0
        })
        const running = server
        const created = sessionDecoders.createResponse(
          await (
            await running.fetch(sessionRoutes.collection, {
              method: "POST",
              headers: HEADERS,
              body: sessionRequests.create(newChat())
            })
          ).json()
        )
        const sessionId = created.session_id

        const receipt = chatDecoders.receipt(
          await (
            await running.fetch(chatRoutes.message, {
              method: "POST",
              headers: HEADERS,
              body: chatRequests.message(messageInput(sessionId, "Explain this")).body
            })
          ).json()
        )
        const firstRunId = receiptRunId(receipt)
        await expect
          .poll(
            async () =>
              runDecoders.detail(await (await running.fetch(runRoutes.detail(firstRunId))).json())
                .status,
            { timeout: 15_000 }
          )
          .toBe("completed")

        const history = chatDecoders.history(
          await (
            await running.fetch(
              chatRoutes.history({
                sessionId,
                limit: 50,
                window: { kind: "latest" }
              })
            )
          ).json()
        )
        const assistantRow = history.transcript.rows.find((row) => row.role === "assistant")
        if (assistantRow === undefined) throw new Error("Expected assistant row in history")

        const put = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "❓" })
          }
        )
        expect(put.status).toBe(200)

        await expect
          .poll(
            () =>
              requests.filter((request) =>
                request.messages.some(
                  (message) =>
                    typeof message.content === "string" &&
                    message.content.includes("The user reacted ❓ to your message")
                )
              ).length,
            { timeout: 10_000 }
          )
          .toBe(1)
      } finally {
        await server?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
})
