import {
  MODEL_PROVIDER_PROTOCOL,
  type CompletionResponse,
  type InteractionMessage,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelSource,
  type ModelStreamItem
} from "@arden-hq/loop"
import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import {
  HISTORY_WINDOW,
  REACTION_ACTOR,
  REACTION_SENDER_ID,
  REACTION_WAKE,
  TRANSCRIPT_ROLE,
  chatDecoders,
  chatRequests,
  chatRoutes
} from "@arden-hq/protocol/chat"
import {
  RUN_LIST_FILTER,
  RUN_PAGE,
  RUN_RESULT,
  RUN_STATUS,
  RUN_STOP_REASON,
  runDecoders,
  runRoutes
} from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRequests, sessionRoutes } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer, Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { ChatMessage } from "../src/chat/message.js"
import type { ChatRunner } from "../src/chat/runner-contract.js"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { diagnosticsLayer } from "../src/runtime/diagnostics.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"
import { TerminalSessions } from "../src/terminals/service.js"
import { NO_REPLY_TEXT, NO_REPLY_TOOL_NAME } from "../src/tools/no-reply.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { terminalResult } from "./fixtures/chat-result.js"
import { newChat } from "./fixtures/new-chat.js"
import { noModelProvider } from "./fixtures/no-model-provider.js"
import { withTestSqlClient } from "./fixtures/temp-database.js"
import { decodeRow, decodeRows, present } from "./kit.js"

const jsonHeaders: Record<string, string> = { "content-type": "application/json" }

const modelHost: ModelHost = {
  models: [
    {
      id: "fixture-model",
      name: "Fixture model",
      provider: { id: "fixture", name: "Fixture" },
      reasoningEfforts: [],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: "fixture-model",
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

interface PlannedToolCall {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}

const textReply = (request: ModelProviderRequest, content: string): CompletionResponse => ({
  _tag: "Completed",
  message: { role: ROLE.assistant, content, tool_calls: null, reasoning_content: null },
  finish_reason: "stop",
  usage: { prompt_tokens: 2, completion_tokens: 1 },
  model: request.model
})

const toolCallReply = (
  request: ModelProviderRequest,
  calls: ReadonlyArray<PlannedToolCall>
): CompletionResponse => ({
  _tag: "Completed",
  message: {
    role: ROLE.assistant,
    content: null,
    tool_calls: calls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.args) }
    })),
    reasoning_content: null
  },
  finish_reason: "tool_calls",
  usage: { prompt_tokens: 2, completion_tokens: 1 },
  model: request.model
})

const isNamingRequest = (request: ModelProviderRequest): boolean =>
  request.cacheScope === undefined &&
  JSON.stringify(request.messages).includes("first_user_message")

const makeScriptedProvider = (
  respond: (request: ModelProviderRequest, chatIndex: number) => ModelSource<ModelStreamItem>,
  options: { readonly shouldName?: () => boolean } = {}
) => {
  let targetSessionId: string | undefined
  const chatRequests: Array<ModelProviderRequest> = []
  const namingRequests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      if (isNamingRequest(request)) {
        namingRequests.push(request)
        if (options.shouldName !== undefined && !options.shouldName()) {
          throw new Error("skip naming on first turn")
        }
        return [textReply(request, "Generated Title")]
      }
      if (request.cacheScope !== targetSessionId || request.tools.length === 0) {
        return [textReply(request, "Done.")]
      }
      const index = chatRequests.length
      chatRequests.push(request)
      return respond(request, index)
    }
  }
  return {
    provider,
    chatRequests,
    namingRequests,
    watchSession: (sessionId: string) => {
      targetSessionId = sessionId
    }
  }
}

const withServer = async (
  provider: ModelProvider,
  body: (context: { readonly server: ServerHandle; readonly databasePath: string }) => Promise<void>
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-reaction-turns-"))
  const databasePath = join(directory, "arden.db")
  let server: ServerHandle | undefined
  try {
    server = await startServer({
      port: 0,
      databasePath,
      provider,
      modelHost,
      sharedSkillRoots: [],
      memory: false,
      idleCompactionAfterMs: 0,
      reactionWakeDelayMs: 50
    })
    await body({ server, databasePath })
  } finally {
    await server?.stop().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}

const createSession = async (server: ServerHandle, name?: string): Promise<string> => {
  const response = await server.fetch(sessionRoutes.collection, {
    method: "POST",
    headers: jsonHeaders,
    body: sessionRequests.create(newChat(name === undefined ? {} : { name }))
  })
  expect(response.status).toBe(200)
  return sessionDecoders.createResponse(await response.json()).session_id
}

const sendMessage = async (
  server: ServerHandle,
  sessionId: string,
  text: string
): Promise<string> => {
  const response = await server.fetch(chatRoutes.message, {
    method: "POST",
    headers: jsonHeaders,
    body: chatRequests.message(messageInput(sessionId, text)).body
  })
  expect(response.status).toBe(200)
  return receiptRunId(chatDecoders.receipt(await response.json()))
}

const putReaction = async (
  server: ServerHandle,
  sessionId: string,
  messageId: string,
  emoji: string
) => {
  const response = await server.fetch(chatRoutes.reaction({ sessionId, messageId }), {
    method: "PUT",
    headers: jsonHeaders,
    body: chatRequests.reaction({ emoji })
  })
  expect(response.status).toBe(200)
  return chatDecoders.reactions(await response.json())
}

const waitForCompletedRun = async (server: ServerHandle, runId: string) => {
  await expect
    .poll(
      async () =>
        runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status,
      { timeout: 15_000 }
    )
    .toBe(RUN_STATUS.completed)
  return runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json())
}

const waitForNewRunId = async (
  server: ServerHandle,
  sessionId: string,
  knownRunIds: ReadonlySet<string>
): Promise<string> => {
  let found: string | undefined
  await expect
    .poll(
      async () => {
        const list = runDecoders.list(
          await (
            await server.fetch(
              runRoutes.list({
                filter: { kind: RUN_LIST_FILTER.session, session_id: sessionId },
                active: false,
                limit: 20,
                page: { kind: RUN_PAGE.first }
              })
            )
          ).json()
        )
        found = list.runs.find((run) => !knownRunIds.has(run.run_id))?.run_id
        return found !== undefined
      },
      { timeout: 15_000 }
    )
    .toBe(true)
  return present(found, "new wake run id")
}

const fetchHistory = async (server: ServerHandle, sessionId: string) =>
  chatDecoders.history(
    await (
      await server.fetch(
        chatRoutes.history({ sessionId, limit: 50, window: { kind: HISTORY_WINDOW.latest } })
      )
    ).json()
  )

const fetchRunEvents = async (server: ServerHandle, runId: string) =>
  runDecoders.eventPage(
    await (await server.fetch(runRoutes.events(runId, { afterSequence: 0, limit: 200 }))).json()
  )

const runResultText = (detail: ReturnType<typeof runDecoders.detail>): string => {
  if (detail.status !== RUN_STATUS.completed)
    throw new Error(`expected completed, got ${detail.status}`)
  if (detail.result.kind !== RUN_RESULT.on_time)
    throw new Error(`expected on_time, got ${detail.result.kind}`)
  return detail.result.result.text
}

const findToolEvent = (
  events: ReturnType<typeof runDecoders.eventPage>["events"],
  toolCallId: string
) => {
  for (const entry of events) {
    if (
      entry.event.type === SERVER_EVENT_TYPE.toolCallResult &&
      entry.event.tool_call_id === toolCallId
    ) {
      return {
        name: entry.event.name,
        content: entry.event.content,
        preview: entry.event.preview,
        is_error: entry.event.is_error
      }
    }
  }
  return undefined
}

const SessionStateSchema = Schema.Struct({
  has_unread: Schema.Number,
  last_activity: Schema.String,
  name: Schema.NullOr(Schema.String)
})

const ReactionDbRowSchema = Schema.Struct({
  message_id: Schema.String,
  actor: Schema.String,
  emoji: Schema.String
})

const IdempotencyRowSchema = Schema.Struct({
  client_id: Schema.String,
  status: Schema.String
})

const AssistantTextRowSchema = Schema.Struct({
  message_id: Schema.String,
  search_text: Schema.NullOr(Schema.String)
})

const readSessionState = (databasePath: string, sessionId: string) => {
  const database = new DatabaseSync(databasePath, { readOnly: true })
  try {
    return decodeRow(
      SessionStateSchema,
      database
        .prepare("SELECT has_unread, last_activity, name FROM sessions WHERE session_id = ?")
        .get(sessionId)
    )
  } finally {
    database.close()
  }
}

const readStoredReactions = (databasePath: string, sessionId: string) => {
  const database = new DatabaseSync(databasePath, { readOnly: true })
  try {
    return decodeRows(
      ReactionDbRowSchema,
      database
        .prepare(
          "SELECT message_id, actor, emoji FROM message_reactions WHERE session_id = ? ORDER BY message_id, actor"
        )
        .all(sessionId)
    )
  } finally {
    database.close()
  }
}

const findReactionInteractions = (
  request: ModelProviderRequest
): ReadonlyArray<InteractionMessage> =>
  request.messages.filter(
    (message): message is InteractionMessage =>
      message.role === ROLE.interaction &&
      message.from.source === INTERACTION_SOURCE.harness &&
      message.from.id === REACTION_SENDER_ID
  )

const findToolResultContent = (
  request: ModelProviderRequest,
  toolCallId: string
): string | undefined => {
  const row = request.messages.find(
    (message) => message.role === ROLE.tool && message.tool_call_id === toolCallId
  )
  return row?.role === ROLE.tool ? row.content : undefined
}

describe("message reaction turns", () => {
  it(
    "steers an active run with a queued reaction without refusing in-flight tool calls (D6)",
    { timeout: 30_000 },
    async () => {
      const turn2Open = Promise.withResolvers<void>()
      const releaseTurn2 = Promise.withResolvers<void>()
      const scripted = makeScriptedProvider((request, index) => {
        if (index === 0)
          return [
            toolCallReply(request, [
              {
                id: "call-send-1",
                name: SEND_MESSAGE_TOOL_NAME,
                args: { text: "Caching stores values for fast reuse.", end_turn: true }
              }
            ])
          ]
        if (index === 1) {
          turn2Open.resolve()
          return releaseTurn2.promise.then(() => [
            toolCallReply(request, [
              {
                id: "call-todo-steer",
                name: "code_mode",
                args: {
                  code: 'return (await arden.todos.update({ items: [{ content: "Check details", status: "completed" }] })).content'
                }
              }
            ])
          ])
        }
        return [
          toolCallReply(request, [
            {
              id: "call-send-2",
              name: SEND_MESSAGE_TOOL_NAME,
              args: { text: "Here is a simpler explanation.", end_turn: true }
            }
          ])
        ]
      })

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server, "Steering chat")
        scripted.watchSession(sessionId)
        const run1Id = await sendMessage(server, sessionId, "Explain caching.")
        await waitForCompletedRun(server, run1Id)

        const history1 = await fetchHistory(server, sessionId)
        const assistantRow = present(
          history1.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.assistant),
          "assistant row"
        )

        const run2Id = await sendMessage(server, sessionId, "Hold on while I review.")
        await turn2Open.promise

        const reaction = await putReaction(server, sessionId, assistantRow.id, "❓")
        expect(reaction.wake.kind).toBe(REACTION_WAKE.scheduled)

        await expect
          .poll(
            () => {
              const database = new DatabaseSync(databasePath, { readOnly: true })
              try {
                return decodeRows(
                  IdempotencyRowSchema,
                  database
                    .prepare(
                      "SELECT client_id, status FROM chat_idempotency_keys WHERE session_id = ? AND client_id LIKE 'reaction:%'"
                    )
                    .all(sessionId)
                ).map((row) => row.status)
              } finally {
                database.close()
              }
            },
            { timeout: 10_000 }
          )
          .toEqual(["queued"])

        releaseTurn2.resolve()
        const run2 = await waitForCompletedRun(server, run2Id)
        expect(runResultText(run2)).toBe("Here is a simpler explanation.")

        const events = await fetchRunEvents(server, run2Id)
        expect(findToolEvent(events.events, "call-todo-steer")).toEqual({
          name: "code_mode",
          content: '"Todo list updated."',
          preview: "1 nested call",
          is_error: false
        })

        expect(scripted.chatRequests).toHaveLength(3)
        const step2Request = present(scripted.chatRequests[2], "steered step request")
        expect(findToolResultContent(step2Request, "call-todo-steer")).toBe('"Todo list updated."')
        const wakeMessages = findReactionInteractions(step2Request)
        expect(wakeMessages).toHaveLength(1)
        const rendered = step2Request.renderInteraction(
          present(wakeMessages[0], "reaction wake interaction"),
          "text"
        )
        expect(rendered).toContain("❓")
        expect(rendered).toContain("Caching stores values for fast reuse.")
      })
    }
  )

  it(
    "finishes a silent reaction wake turn cleanly and preserves unread, recency, and name (D7)",
    { timeout: 30_000 },
    async () => {
      let allowNaming = false
      const scripted = makeScriptedProvider(
        (request, index) =>
          index === 0
            ? [
                toolCallReply(request, [
                  {
                    id: "call-send-tip",
                    name: SEND_MESSAGE_TOOL_NAME,
                    args: { text: "Try keeping a steady bedtime.", end_turn: true }
                  }
                ])
              ]
            : [toolCallReply(request, [{ id: "call-silent", name: NO_REPLY_TOOL_NAME, args: {} }])],
        { shouldName: () => allowNaming }
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server)
        scripted.watchSession(sessionId)
        const run1Id = await sendMessage(server, sessionId, "Give me one tip for better sleep.")
        await waitForCompletedRun(server, run1Id)
        await expect.poll(() => scripted.namingRequests.length, { timeout: 5_000 }).toBe(1)
        allowNaming = true

        const markRead = await server.fetch(`/sessions/${sessionId}/read`, {
          method: "POST",
          headers: jsonHeaders
        })
        expect(markRead.status).toBe(200)

        const before = readSessionState(databasePath, sessionId)
        expect(before).toEqual({
          has_unread: 0,
          last_activity: expect.any(String),
          name: null
        })
        const namingCountBefore = scripted.namingRequests.length

        const history1 = await fetchHistory(server, sessionId)
        const assistantRow = present(
          history1.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.assistant),
          "assistant row"
        )

        await putReaction(server, sessionId, assistantRow.id, "👍")
        const wakeRunId = await waitForNewRunId(server, sessionId, new Set([run1Id]))
        const wakeRun = await waitForCompletedRun(server, wakeRunId)

        expect(wakeRun.status).toBe(RUN_STATUS.completed)
        if (wakeRun.status === RUN_STATUS.completed) {
          expect(wakeRun.stop_reason).toEqual({
            kind: RUN_STOP_REASON.stated,
            reason: "end_turn"
          })
        }
        expect(runResultText(wakeRun)).toBe("")

        const events = await fetchRunEvents(server, wakeRunId)
        expect(events.events.some((entry) => entry.event.type === "TEXT_MESSAGE_CONTENT")).toBe(
          false
        )
        expect(findToolEvent(events.events, "call-silent")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: NO_REPLY_TEXT.silent,
          preview: "No reply",
          is_error: false
        })

        const checkDb = new DatabaseSync(databasePath, { readOnly: true })
        try {
          const assistantTextRows = decodeRows(
            AssistantTextRowSchema,
            checkDb
              .prepare(
                `SELECT m.message_id, m.search_text
                 FROM session_messages AS m
                 JOIN message_turns AS mt ON mt.message_rowid = m.message_rowid
                 WHERE m.session_id = ? AND mt.turn_id = ? AND m.role = 'assistant'
                   AND m.search_text IS NOT NULL`
              )
              .all(sessionId, wakeRun.turn_id)
          )
          expect(assistantTextRows).toEqual([])
        } finally {
          checkDb.close()
        }

        expect(readStoredReactions(databasePath, sessionId)).toEqual([
          { message_id: assistantRow.id, actor: REACTION_ACTOR.user, emoji: "👍" }
        ])

        expect(readSessionState(databasePath, sessionId)).toEqual(before)
        expect(scripted.namingRequests.length).toBe(namingCountBefore)
      })
    }
  )

  it(
    "does not invoke onInteractiveReplyComplete for a reaction wake turn (D7)",
    { timeout: 30_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-reaction-interactive-hook-"))
      const filename = join(directory, "arden.db")
      const completedSessions: Array<string> = []
      const interactiveFlags: Array<boolean | undefined> = []
      const runner: ChatRunner = async function* (input) {
        interactiveFlags.push(input.interactiveChat)
        yield terminalResult(input, input.interactiveChat === true ? "First answer." : "")
      }

      try {
        await Effect.runPromise(
          Effect.gen(function* () {
            const sessions = yield* SessionStore
            const runs = yield* RunQueries
            const chat = yield* ChatMessage
            const created = yield* sessions.create({ name: "Interactive hook check" })

            const waitRun = Effect.fn("test.waitRun")(function* (runId: string) {
              for (let attempt = 0; attempt < 200; attempt += 1) {
                const run = yield* runs.get(runId)
                if (run?.status === RUN_STATUS.completed) return
                yield* Effect.sleep("25 millis")
              }
              throw new Error(`run ${runId} did not complete`)
            })

            const waitCallbacks = Effect.fn("test.waitCallbacks")(function* (expected: number) {
              for (let attempt = 0; attempt < 200; attempt += 1) {
                if (completedSessions.length >= expected) return
                yield* Effect.sleep("10 millis")
              }
              throw new Error(
                `expected ${expected} onInteractiveReplyComplete calls, got ${completedSessions.length}`
              )
            })

            const userReceipt = yield* chat.send({
              sessionId: created.sessionId,
              clientId: "user-msg-1",
              message: "Hello"
            })
            expect(userReceipt.status).toBe("running")
            yield* waitRun(present(userReceipt.runId, "user run id"))
            yield* waitCallbacks(1)
            expect(completedSessions).toEqual([created.sessionId])

            const wakeReceipt = yield* chat.send({
              sessionId: created.sessionId,
              clientId: "reaction:wake-key-1",
              message: "The user reacted 👍 to your message and wrote nothing.",
              sender: {
                kind: INTERACTION_KIND.event,
                from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
                caused_by: { type: "message", id: "assistant-1" },
                preview: "👍"
              }
            })
            expect(wakeReceipt.status).toBe("running")
            yield* waitRun(present(wakeReceipt.runId, "wake run id"))

            const followUpReceipt = yield* chat.send({
              sessionId: created.sessionId,
              clientId: "user-msg-2",
              message: "Follow-up"
            })
            expect(followUpReceipt.status).toBe("running")
            yield* waitRun(present(followUpReceipt.runId, "follow-up run id"))
            yield* waitCallbacks(2)
            expect(interactiveFlags).toEqual([true, false, true])
            expect(completedSessions).toEqual([created.sessionId, created.sessionId])
          }).pipe(
            Effect.provide(
              ChatMessage.layer(
                { runner },
                {
                  onInteractiveReplyComplete: (sessionId) => {
                    completedSessions.push(sessionId)
                  }
                }
              ).pipe(
                Layer.provide(noModelProvider),
                Layer.provide(TerminalSessions.layer),
                Layer.provideMerge(
                  recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
                    Layer.provide(PersistenceWriteQueue.layer),
                    Layer.provide(
                      diagnosticsLayer({
                        startupPhase: () => {},
                        migration: () => {},
                        operational: () => {}
                      })
                    ),
                    withTestSqlClient(filename)
                  )
                )
              )
            ),
            Effect.scoped
          )
        )
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    }
  )

  it(
    "stores an assistant reaction on the user's ack message in one provider request (D8)",
    { timeout: 30_000 },
    async () => {
      const scripted = makeScriptedProvider((request, index) =>
        index === 0
          ? [
              toolCallReply(request, [
                {
                  id: "call-send-sleep",
                  name: SEND_MESSAGE_TOOL_NAME,
                  args: { text: "Sleep early.", end_turn: true }
                }
              ])
            ]
          : [
              toolCallReply(request, [
                { id: "call-ack", name: NO_REPLY_TOOL_NAME, args: { reaction: "👍" } }
              ])
            ]
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server, "Ack chat")
        scripted.watchSession(sessionId)
        const run1Id = await sendMessage(server, sessionId, "Give me a tip.")
        await waitForCompletedRun(server, run1Id)

        const requestsBeforeAck = scripted.chatRequests.length
        const run2Id = await sendMessage(server, sessionId, "ok thanks")
        const run2 = await waitForCompletedRun(server, run2Id)

        expect(run2.status).toBe(RUN_STATUS.completed)
        if (run2.status === RUN_STATUS.completed) {
          expect(run2.stop_reason).toEqual({
            kind: RUN_STOP_REASON.stated,
            reason: "end_turn"
          })
        }
        expect(runResultText(run2)).toBe("")
        expect(scripted.chatRequests.length - requestsBeforeAck).toBe(1)

        const events = await fetchRunEvents(server, run2Id)
        expect(findToolEvent(events.events, "call-ack")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: NO_REPLY_TEXT.reacted("👍"),
          preview: "👍",
          is_error: false
        })

        const history = await fetchHistory(server, sessionId)
        const userRows = history.transcript.rows.filter((row) => row.role === TRANSCRIPT_ROLE.user)
        expect(userRows).toHaveLength(2)
        const firstUserRow = present(userRows[0], "first user row")
        const ackUserRow = present(userRows[1], "ack user row")
        expect(firstUserRow.reactions).toEqual([])
        expect(ackUserRow.reactions).toEqual([
          { actor: REACTION_ACTOR.assistant, emoji: "👍", updated_at: expect.any(String) }
        ])

        expect(readStoredReactions(databasePath, sessionId)).toEqual([
          { message_id: ackUserRow.id, actor: REACTION_ACTOR.assistant, emoji: "👍" }
        ])
      })
    }
  )

  it(
    "still corrects empty final text on an ordinary turn without no_reply (D13)",
    { timeout: 30_000 },
    async () => {
      const scripted = makeScriptedProvider((request, index) =>
        index === 0
          ? [textReply(request, "")]
          : [
              toolCallReply(request, [
                {
                  id: "call-send-4",
                  name: SEND_MESSAGE_TOOL_NAME,
                  args: { text: "4", end_turn: true }
                }
              ])
            ]
      )

      await withServer(scripted.provider, async ({ server }) => {
        const sessionId = await createSession(server, "Empty text guard")
        scripted.watchSession(sessionId)
        const runId = await sendMessage(server, sessionId, "What is 2 + 2?")
        const run = await waitForCompletedRun(server, runId)

        expect(runResultText(run)).toBe("4")
        expect(scripted.chatRequests).toHaveLength(2)

        const correctionRequest = present(scripted.chatRequests[1], "correction request")
        const correctionText = correctionRequest.messages
          .filter((message): message is InteractionMessage => message.role === ROLE.interaction)
          .map((message) => correctionRequest.renderInteraction(message, "text"))
          .join("\n")
        expect(correctionText).toContain(
          "Your plain text is private and was not shown to the user. Call `send_message` with your reply (set `end_turn: true` if you are done), or call `no_reply` if no reply is needed."
        )
      })
    }
  )
})
