import {
  MODEL_PROVIDER_PROTOCOL,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelSource,
  type ModelStreamItem
} from "@arden-hq/loop"
import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { automationDecoders, automationRoutes } from "@arden-hq/protocol/automations"
import {
  CHAT_SENT_FROM,
  HISTORY_WINDOW,
  REACTION_ACTOR,
  REACTION_SENDER_ID,
  SENT_FROM,
  TRANSCRIPT_ROLE,
  chatDecoders,
  chatRequests,
  chatRoutes,
  type ChatMessageInput
} from "@arden-hq/protocol/chat"
import {
  RUN_LIST_FILTER,
  RUN_PAGE,
  RUN_RESULT,
  RUN_STATUS,
  runDecoders,
  runRoutes
} from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRequests, sessionRoutes } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { makeInputMessage, type ChatSendInput } from "../src/chat/message-input.js"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { MessageReactionStore, NO_REPLY_TARGET } from "../src/persistence/reactions/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { NO_REPLY_TEXT, NO_REPLY_TOOL_NAME } from "../src/tools/no-reply.js"
import { everyTrigger, newAutomation } from "./fixtures/automation-input.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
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

const makeScriptedProvider = (
  match: (request: ModelProviderRequest) => boolean,
  respond: (request: ModelProviderRequest, chatIndex: number) => ModelSource<ModelStreamItem>
) => {
  const chatRequests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      if (request.tools.length === 0 || !match(request)) {
        return [textReply(request, "Done.")]
      }
      const index = chatRequests.length
      chatRequests.push(request)
      return respond(request, index)
    }
  }
  return { provider, chatRequests }
}

const withServer = async (
  provider: ModelProvider,
  body: (context: { readonly server: ServerHandle; readonly databasePath: string }) => Promise<void>
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-reaction-refusals-"))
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

const createSession = async (server: ServerHandle, name: string): Promise<string> => {
  const response = await server.fetch(sessionRoutes.collection, {
    method: "POST",
    headers: jsonHeaders,
    body: sessionRequests.create(newChat({ name }))
  })
  expect(response.status).toBe(200)
  return sessionDecoders.createResponse(await response.json()).session_id
}

const sendMessage = async (
  server: ServerHandle,
  sessionId: string,
  text: string,
  fields: Partial<ChatMessageInput> = {}
): Promise<string> => {
  const response = await server.fetch(chatRoutes.message, {
    method: "POST",
    headers: jsonHeaders,
    body: chatRequests.message(messageInput(sessionId, text, fields)).body
  })
  expect(response.status).toBe(200)
  return receiptRunId(chatDecoders.receipt(await response.json()))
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

const findToolResultContent = (
  request: ModelProviderRequest,
  toolCallId: string
): string | undefined => {
  const row = request.messages.find(
    (message) => message.role === ROLE.tool && message.tool_call_id === toolCallId
  )
  return row?.role === ROLE.tool ? row.content : undefined
}

const ReactionDbRowSchema = Schema.Struct({
  message_id: Schema.String,
  actor: Schema.String,
  emoji: Schema.String
})

const ToolCallResultJsonSchema = Schema.Struct({
  content: Schema.String,
  preview: Schema.String,
  is_error: Schema.optionalKey(Schema.Boolean)
})

const ToolCallDbRowSchema = Schema.Struct({
  status: Schema.String,
  result_json: Schema.NullOr(Schema.String)
})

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

describe("no_reply refusals (D9)", () => {
  it(
    "refuses reaction on a reaction-wake turn and gives the model another step",
    { timeout: 30_000 },
    async () => {
      let targetSessionId: string | undefined
      const scripted = makeScriptedProvider(
        (request) => request.cacheScope === targetSessionId,
        (request, index) => {
          if (index === 0) {
            return [
              toolCallReply(request, [
                {
                  id: "call-send-1",
                  name: SEND_MESSAGE_TOOL_NAME,
                  args: { text: "Here is your answer.", end_turn: true }
                }
              ])
            ]
          }
          if (index === 1) {
            return [
              toolCallReply(request, [
                { id: "call-react-back", name: NO_REPLY_TOOL_NAME, args: { reaction: "👍" } }
              ])
            ]
          }
          return [
            toolCallReply(request, [{ id: "call-silent-2", name: NO_REPLY_TOOL_NAME, args: {} }])
          ]
        }
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server, "Wake refusal")
        targetSessionId = sessionId
        const run1Id = await sendMessage(server, sessionId, "Hello")
        await waitForCompletedRun(server, run1Id)

        const history1 = await fetchHistory(server, sessionId)
        const assistantRow = present(
          history1.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.assistant),
          "assistant row"
        )

        const putResponse = await server.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          { method: "PUT", headers: jsonHeaders, body: chatRequests.reaction({ emoji: "👍" }) }
        )
        expect(putResponse.status).toBe(200)

        const wakeRunId = await waitForNewRunId(server, sessionId, new Set([run1Id]))
        const wakeRun = await waitForCompletedRun(server, wakeRunId)

        expect(runResultText(wakeRun)).toBe("")
        expect(scripted.chatRequests).toHaveLength(3)

        const expectedRefusal =
          "Not run: the user reacted rather than wrote, and a reaction back adds nothing. Call `no_reply` again without `reaction`."
        const events = await fetchRunEvents(server, wakeRunId)
        expect(findToolEvent(events.events, "call-react-back")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: expectedRefusal,
          preview: "No reaction to a reaction",
          is_error: true
        })
        expect(findToolEvent(events.events, "call-silent-2")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: NO_REPLY_TEXT.silent,
          preview: "No reply",
          is_error: false
        })
        expect(
          findToolResultContent(
            present(scripted.chatRequests[2], "follow-up wake request"),
            "call-react-back"
          )
        ).toBe(expectedRefusal)
        expect(readStoredReactions(databasePath, sessionId)).toEqual([
          { message_id: assistantRow.id, actor: REACTION_ACTOR.user, emoji: "👍" }
        ])
      })
    }
  )

  it(
    "refuses no_reply on an automation turn with no user input and gives the model another step",
    { timeout: 30_000 },
    async () => {
      const scripted = makeScriptedProvider(
        (request) =>
          request.messages.some(
            (message) =>
              message.role === ROLE.interaction &&
              typeof message.content === "string" &&
              message.content.includes("Check status and report.")
          ),
        (request, index) =>
          index === 0
            ? [
                toolCallReply(request, [
                  { id: "call-auto-no-reply", name: NO_REPLY_TOOL_NAME, args: {} }
                ])
              ]
            : [textReply(request, "Automation report.")]
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const createdResponse = await server.fetch(automationRoutes.collection, {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify(
            newAutomation({
              name: "Morning check",
              prompt: "Check status and report.",
              history: "fresh",
              triggers: [everyTrigger("1h")],
              idempotency_key: randomUUID()
            })
          )
        })
        expect(createdResponse.status).toBe(200)
        const automation = automationDecoders.automation(await createdResponse.json())

        const startResponse = await server.fetch(automationRoutes.run(automation.task_id), {
          method: "POST",
          headers: jsonHeaders
        })
        expect(startResponse.status).toBe(200)
        expect(automationDecoders.started(await startResponse.json())).toEqual({
          status: "started"
        })

        await expect
          .poll(
            async () => {
              const runs = automationDecoders.runs(
                await (
                  await server.fetch(automationRoutes.runs(automation.task_id, { limit: 5 }))
                ).json()
              )
              return runs.runs[0]?.status
            },
            { timeout: 20_000, interval: 100 }
          )
          .toBe("completed")

        expect(scripted.chatRequests).toHaveLength(2)
        const expectedRefusal =
          "Not run: nothing in this turn came from the user, so it needs a written answer. Write your reply."
        expect(
          findToolResultContent(
            present(scripted.chatRequests[1], "second automation step"),
            "call-auto-no-reply"
          )
        ).toBe(expectedRefusal)

        const database = new DatabaseSync(databasePath, { readOnly: true })
        try {
          const toolRow = decodeRow(
            ToolCallDbRowSchema,
            database
              .prepare("SELECT status, result_json FROM tool_calls WHERE tool_call_id = ?")
              .get("call-auto-no-reply")
          )
          const parsed = Schema.decodeUnknownSync(Schema.fromJsonString(ToolCallResultJsonSchema))(
            present(toolRow.result_json, "automation refusal result")
          )
          expect({ status: toolRow.status, result: parsed }).toEqual({
            status: "completed",
            result: {
              content: expectedRefusal,
              preview: "Needs a written answer",
              is_error: true
            }
          })
        } finally {
          database.close()
        }
      })
    }
  )

  it(
    "refuses no_reply on a command-line turn and gives the model another step",
    { timeout: 30_000 },
    async () => {
      let targetSessionId: string | undefined
      const scripted = makeScriptedProvider(
        (request) => request.cacheScope === targetSessionId,
        (request, index) =>
          index === 0
            ? [
                toolCallReply(request, [
                  { id: "call-cli-no-reply", name: NO_REPLY_TOOL_NAME, args: { reaction: "👍" } }
                ])
              ]
            : [textReply(request, "Written CLI answer.")]
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server, "CLI chat")
        targetSessionId = sessionId
        const runId = await sendMessage(server, sessionId, "ok thanks", {
          sentFrom: { kind: SENT_FROM.surface, surface: CHAT_SENT_FROM.cli }
        })
        const run = await waitForCompletedRun(server, runId)

        expect(runResultText(run)).toBe("Written CLI answer.")
        expect(scripted.chatRequests).toHaveLength(2)

        const expectedRefusal =
          "Not run: this message came from the command line, which needs a written answer. Write your reply."
        const events = await fetchRunEvents(server, runId)
        expect(findToolEvent(events.events, "call-cli-no-reply")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: expectedRefusal,
          preview: "Needs a written answer",
          is_error: true
        })
        expect(
          findToolResultContent(
            present(scripted.chatRequests[1], "follow-up CLI request"),
            "call-cli-no-reply"
          )
        ).toBe(expectedRefusal)
        expect(readStoredReactions(databasePath, sessionId)).toEqual([])
      })
    }
  )

  it(
    "refuses no_reply when batched with another tool call and lets the model call it alone next",
    { timeout: 30_000 },
    async () => {
      let targetSessionId: string | undefined
      const scripted = makeScriptedProvider(
        (request) => request.cacheScope === targetSessionId,
        (request, index) =>
          index === 0
            ? [
                toolCallReply(request, [
                  {
                    id: "call-todo-batch",
                    name: "todo_update",
                    args: { items: [{ content: "Check", status: "completed" }] }
                  },
                  {
                    id: "call-no-reply-batch",
                    name: NO_REPLY_TOOL_NAME,
                    args: { reaction: "👍" }
                  }
                ])
              ]
            : [
                toolCallReply(request, [
                  {
                    id: "call-no-reply-alone",
                    name: NO_REPLY_TOOL_NAME,
                    args: { reaction: "👍" }
                  }
                ])
              ]
      )

      await withServer(scripted.provider, async ({ server, databasePath }) => {
        const sessionId = await createSession(server, "Batched refusal")
        targetSessionId = sessionId
        const runId = await sendMessage(server, sessionId, "ok thanks")
        const run = await waitForCompletedRun(server, runId)

        expect(runResultText(run)).toBe("")
        expect(scripted.chatRequests).toHaveLength(2)

        const expectedBatchRefusal =
          "Not run: a turn-ending tool must be the only call in its step. Call it again by itself once the other work is done and its results are in."
        const events = await fetchRunEvents(server, runId)
        expect(findToolEvent(events.events, "call-no-reply-batch")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: expectedBatchRefusal,
          preview: "Call it by itself",
          is_error: true
        })
        expect(findToolEvent(events.events, "call-no-reply-alone")).toEqual({
          name: NO_REPLY_TOOL_NAME,
          content: NO_REPLY_TEXT.reacted("👍"),
          preview: "👍",
          is_error: false
        })
        expect(
          findToolResultContent(
            present(scripted.chatRequests[1], "step after batch refusal"),
            "call-no-reply-batch"
          )
        ).toBe(expectedBatchRefusal)

        const history = await fetchHistory(server, sessionId)
        const userRow = present(
          history.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.user),
          "user row"
        )
        expect(readStoredReactions(databasePath, sessionId)).toEqual([
          { message_id: userRow.id, actor: REACTION_ACTOR.assistant, emoji: "👍" }
        ])
      })
    }
  )
})

const admit = Effect.fn("admit")(function* (input: ChatSendInput) {
  const chat = yield* ChatWriteStore
  return yield* chat.start({
    sessionId: input.sessionId,
    clientId: input.clientId,
    requestHash: `${input.clientId}-request`,
    assistantMessageId: `${input.clientId}-answer`,
    message: yield* makeInputMessage(input)
  })
})

const reactionWakeInput = (sessionId: string): ChatSendInput => ({
  sessionId,
  clientId: "reaction:wake-1",
  message: "The user reacted 👍 to your message.",
  sender: {
    kind: INTERACTION_KIND.event,
    from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
    caused_by: { type: "message", id: "asst-1" },
    preview: "👍"
  }
})

describe("no_reply targets", () => {
  it("keeps the command-line reply rule when a reaction steers into the same turn", async () => {
    const target = await withTempDatabase(
      Effect.gen(function* () {
        const { sessionId } = yield* (yield* SessionStore).create({})
        const started = yield* admit({
          sessionId,
          clientId: "cli-1",
          message: "Summarize the repo",
          sentFrom: CHAT_SENT_FROM.cli
        })
        if (started._tag !== "Started") throw new Error(`Expected a run, got ${started._tag}`)
        expect(yield* admit(reactionWakeInput(sessionId))).toEqual({
          _tag: "Queued",
          runId: started.runId
        })
        expect(yield* (yield* ChatWriteStore).drainPending(started.runId)).toHaveLength(1)
        return yield* (yield* MessageReactionStore).noReplyTarget({
          sessionId,
          runId: started.runId
        })
      })
    )
    expect(target).toEqual({ kind: NO_REPLY_TARGET.commandLine })
  })

  it("treats a question-card answer as needing a written reply", async () => {
    const targets = await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const reactions = yield* MessageReactionStore
        const answered = yield* sessions.create({})
        const typed = yield* sessions.create({})
        const answer = yield* admit({
          sessionId: answered.sessionId,
          clientId: "answer-1",
          message: "Blue",
          questionAnswer: { questionId: "question-1" }
        })
        const message = yield* admit({
          sessionId: typed.sessionId,
          clientId: "typed-1",
          message: "thanks!"
        })
        if (answer._tag !== "Started" || message._tag !== "Started")
          throw new Error("Expected both messages to start runs")
        return [
          yield* reactions.noReplyTarget({ sessionId: answered.sessionId, runId: answer.runId }),
          yield* reactions.noReplyTarget({ sessionId: typed.sessionId, runId: message.runId })
        ]
      })
    )
    expect(targets).toEqual([
      { kind: NO_REPLY_TARGET.none },
      { kind: NO_REPLY_TARGET.message, messageId: "typed-1" }
    ])
  })
})
