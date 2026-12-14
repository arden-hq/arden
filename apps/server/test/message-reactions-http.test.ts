import { MODEL_PROVIDER_PROTOCOL, type ModelProvider } from "@arden-hq/loop"
import {
  ACTIVE_WORK,
  ACTOR_NAME,
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  FORWARDED_FROM,
  FROM_CHAT,
  HISTORY_WINDOW,
  INTERACTION_PREVIEW,
  INTERACTION_REFERENCE,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  REACTION_ACTOR,
  REACTION_SENDER_ID,
  REACTION_WAKE,
  REASONING_ROW,
  RUNTIME_RUN,
  SENDER_ADDRESS,
  SENDER_CAUSE,
  SENT_FROM,
  STEER_STAMP,
  TOOL_CALL_RESULT,
  TOOL_CALL_STARTED,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  TOOL_DURATION,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_KIND,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE,
  TRANSCRIPT_ROLE,
  UPDATE_ROW,
  chatDecoders,
  chatRequests,
  chatRoutes,
  type HistoryMessage,
  type HistoryResponse
} from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRequests, sessionRoutes } from "@arden-hq/protocol/sessions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { transcriptSearchText } from "../src/persistence/transcript/search-text.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const HEADERS = { "content-type": "application/json" }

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

const reactionEvents = (databasePath: string, sessionId: string): number => {
  const database = new DatabaseSync(databasePath, { readOnly: true })
  try {
    const row = database
      .prepare(
        `SELECT COUNT(*) AS count FROM journal_records
         WHERE stream_id = ? AND event_type = 'message_reactions_updated'`
      )
      .get(sessionId)
    return typeof row?.count === "number" ? row.count : 0
  } finally {
    database.close()
  }
}

const waitForRun = async (server: ServerHandle, runId: string) => {
  await expect
    .poll(
      async () =>
        runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status,
      { timeout: 15_000 }
    )
    .toBe("completed")
}

describe("Message reaction HTTP routes and history (D3, D4)", () => {
  it(
    "handles PUT/DELETE validation, normalization, errors, message_reactions_updated events, and /session/history reactions",
    { timeout: 30_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-reaction-http-"))
      const databasePath = join(directory, "arden.db")
      let server: ServerHandle | undefined
      try {
        let turn = 0
        const provider: ModelProvider = {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
          stream: (request) => {
            turn += 1
            if (turn === 1) {
              return [
                {
                  _tag: "Completed",
                  message: {
                    role: ROLE.assistant,
                    content: null,
                    tool_calls: [
                      {
                        id: "call-send-1",
                        type: "function",
                        function: {
                          name: SEND_MESSAGE_TOOL_NAME,
                          arguments: JSON.stringify({
                            text: "Here is your answer.",
                            end_turn: true
                          })
                        }
                      }
                    ],
                    reasoning_content: null
                  },
                  finish_reason: "tool_calls",
                  usage: { prompt_tokens: 4, completion_tokens: 3 },
                  model: request.model
                }
              ]
            }
            return [
              {
                _tag: "Completed",
                message: {
                  role: ROLE.assistant,
                  content: "",
                  tool_calls: [
                    {
                      id: "call-no-reply-1",
                      type: "function",
                      function: { name: "no_reply", arguments: JSON.stringify({ reaction: "👍" }) }
                    }
                  ],
                  reasoning_content: null
                },
                finish_reason: "tool_calls",
                usage: { prompt_tokens: 4, completion_tokens: 3 },
                model: request.model
              }
            ]
          }
        }

        server = await startServer({
          port: 0,
          databasePath,
          provider,
          modelHost,
          reactionWakeDelayMs: 60_000,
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
              body: sessionRequests.create(newChat({ name: "HTTP reactions" }))
            })
          ).json()
        )
        const sessionId = created.session_id

        const firstReceipt = chatDecoders.receipt(
          await (
            await running.fetch(chatRoutes.message, {
              method: "POST",
              headers: HEADERS,
              body: chatRequests.message(messageInput(sessionId, "Tell me something")).body
            })
          ).json()
        )
        await waitForRun(running, receiptRunId(firstReceipt))

        const initialHistory = chatDecoders.history(
          await (
            await running.fetch(
              chatRoutes.history({
                sessionId,
                limit: 50,
                window: { kind: HISTORY_WINDOW.latest }
              })
            )
          ).json()
        )
        const userRow = initialHistory.transcript.rows.find(
          (row) => row.role === TRANSCRIPT_ROLE.user
        )
        const assistantRow = initialHistory.transcript.rows.find(
          (row) => row.role === TRANSCRIPT_ROLE.assistant
        )
        if (userRow === undefined || assistantRow === undefined) {
          throw new Error("Expected initial user and assistant rows")
        }
        expect(userRow.reactions).toEqual([])
        expect(assistantRow.reactions).toEqual([])

        const eventsBeforePut = reactionEvents(databasePath, sessionId)
        const putThumbs = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "👍" })
          }
        )
        expect(putThumbs.status).toBe(200)
        expect(chatDecoders.reactions(await putThumbs.json())).toEqual({
          session_id: sessionId,
          message_id: assistantRow.id,
          reactions: [{ actor: REACTION_ACTOR.user, emoji: "👍", updated_at: expect.any(String) }],
          wake: { kind: REACTION_WAKE.scheduled, at: expect.any(String) }
        })
        expect(reactionEvents(databasePath, sessionId)).toBe(eventsBeforePut + 1)

        for (const badEmoji of ["ok", "👍👍", "", "x".repeat(65)]) {
          const bad = await running.fetch(
            chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
            {
              method: "PUT",
              headers: HEADERS,
              body: JSON.stringify({ emoji: badEmoji })
            }
          )
          expect(bad.status).toBe(400)
        }

        const putHeart = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "❤" })
          }
        )
        expect(putHeart.status).toBe(200)
        expect(chatDecoders.reactions(await putHeart.json())).toEqual({
          session_id: sessionId,
          message_id: assistantRow.id,
          reactions: [{ actor: REACTION_ACTOR.user, emoji: "❤️", updated_at: expect.any(String) }],
          wake: { kind: REACTION_WAKE.scheduled, at: expect.any(String) }
        })

        const putOnUser = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: userRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "👍" })
          }
        )
        expect(putOnUser.status).toBe(422)
        expect(await putOnUser.json()).toEqual({ detail: "You can react to Arden's messages" })

        const putMissingMessage = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: "unknown-message" }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "👍" })
          }
        )
        expect(putMissingMessage.status).toBe(404)

        const putMissingSession = await running.fetch(
          chatRoutes.reaction({ sessionId: "unknown-session", messageId: assistantRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "👍" })
          }
        )
        expect(putMissingSession.status).toBe(404)

        const ackReceipt = chatDecoders.receipt(
          await (
            await running.fetch(chatRoutes.message, {
              method: "POST",
              headers: HEADERS,
              body: chatRequests.message(messageInput(sessionId, "ok thanks")).body
            })
          ).json()
        )
        await waitForRun(running, receiptRunId(ackReceipt))

        const reactedHistory = chatDecoders.history(
          await (
            await running.fetch(
              chatRoutes.history({
                sessionId,
                limit: 50,
                window: { kind: HISTORY_WINDOW.latest }
              })
            )
          ).json()
        )
        const reactedAssistant = reactedHistory.transcript.rows.find(
          (row) => row.role === TRANSCRIPT_ROLE.assistant && row.id === assistantRow.id
        )
        const reactedUser = reactedHistory.transcript.rows.find(
          (row) => row.role === TRANSCRIPT_ROLE.user && row.content === "ok thanks"
        )
        expect(reactedAssistant?.reactions).toEqual([
          { actor: REACTION_ACTOR.user, emoji: "❤️", updated_at: expect.any(String) }
        ])
        expect(reactedUser?.reactions).toEqual([
          { actor: REACTION_ACTOR.assistant, emoji: "👍", updated_at: expect.any(String) }
        ])
        expect(
          reactedHistory.transcript.rows.some((row) => row.role === TRANSCRIPT_ROLE.activity)
        ).toBe(false)

        const eventsBeforeDelete = reactionEvents(databasePath, sessionId)
        const firstDelete = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          { method: "DELETE" }
        )
        expect(firstDelete.status).toBe(200)
        expect(chatDecoders.reactions(await firstDelete.json())).toEqual({
          session_id: sessionId,
          message_id: assistantRow.id,
          reactions: [],
          wake: { kind: REACTION_WAKE.none }
        })
        expect(reactionEvents(databasePath, sessionId)).toBe(eventsBeforeDelete + 1)

        const secondDelete = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          { method: "DELETE" }
        )
        expect(secondDelete.status).toBe(200)
        expect(chatDecoders.reactions(await secondDelete.json())).toEqual({
          session_id: sessionId,
          message_id: assistantRow.id,
          reactions: [],
          wake: { kind: REACTION_WAKE.none }
        })
        expect(reactionEvents(databasePath, sessionId)).toBe(eventsBeforeDelete + 1)

        const archived = await running.fetch(sessionRoutes.archive(sessionId, { stop: true }), {
          method: "DELETE"
        })
        expect(archived.status).toBe(200)

        const putArchived = await running.fetch(
          chatRoutes.reaction({ sessionId, messageId: assistantRow.id }),
          {
            method: "PUT",
            headers: HEADERS,
            body: JSON.stringify({ emoji: "👍" })
          }
        )
        expect(putArchived.status).toBe(409)
      } finally {
        await server?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
      }
    }
  )

  it("projects reactions onto user and primary assistant rows, hides no_reply calls, and omits reaction wakes from search text (D4)", () => {
    const runtime: HistoryResponse["runtime"] = {
      session_id: "s-1",
      latest_event_seq: 10,
      checkpoint_seq: 10,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    }
    const page: HistoryResponse["page"] = {
      has_more_before: false,
      has_more_after: false,
      bounds: { kind: PAGE_BOUNDS.empty }
    }
    const messages: ReadonlyArray<HistoryMessage> = [
      {
        message_id: "u1",
        turn_id: "u1",
        role: ROLE.user,
        content: "ok thanks",
        seq: 1,
        created_at: "2026-12-01T10:00:01.000Z",
        client: { kind: MESSAGE_CLIENT.untracked },
        applied: { kind: STEER_STAMP.unstamped },
        context: [],
        reply_to: [],
        compact: false,
        images: [],
        question_answer: { kind: QUESTION_ANSWER_ROW.none },
        sent_from: { kind: SENT_FROM.typed },
        forwarded_from: { kind: FORWARDED_FROM.original },
        reactions: [
          {
            actor: REACTION_ACTOR.assistant,
            emoji: "👍",
            updated_at: "2026-12-01T10:00:02.000Z"
          }
        ]
      },
      {
        message_id: "a1",
        turn_id: "u1",
        role: ROLE.assistant,
        content: "Part onePart two",
        seq: 2,
        created_at: "2026-12-01T10:00:02.000Z",
        client: { kind: MESSAGE_CLIENT.untracked },
        applied: { kind: STEER_STAMP.unstamped },
        context: [],
        reply_to: [],
        compact: false,
        reasoning: { kind: REASONING_ROW.none },
        automation: { kind: AUTOMATION_ROW.none },
        tool_calls: [],
        output_parts: [
          { type: "text", text: "Part one", source_index: 0 },
          { type: "text", text: "Part two", source_index: 1 }
        ],
        reactions: [
          {
            actor: REACTION_ACTOR.user,
            emoji: "❤️",
            updated_at: "2026-12-01T10:00:03.000Z"
          }
        ]
      },
      {
        message_id: "reaction:wake-1",
        turn_id: "reaction:wake-1",
        role: ROLE.interaction,
        kind: INTERACTION_KIND.event,
        from: {
          source: INTERACTION_SOURCE.harness,
          id: REACTION_SENDER_ID,
          name: { kind: ACTOR_NAME.unnamed }
        },
        to: { kind: SENDER_ADDRESS.unaddressed },
        preview: { kind: INTERACTION_PREVIEW.previewed, text: "❤️" },
        caused_by: {
          kind: SENDER_CAUSE.traced,
          reference: { type: INTERACTION_REFERENCE.message, id: "a1" }
        },
        content: "The user reacted ❤️ to your message and wrote nothing.",
        seq: 3,
        created_at: "2026-12-01T10:00:04.000Z",
        client: { kind: MESSAGE_CLIENT.untracked },
        applied: { kind: STEER_STAMP.unstamped },
        context: [],
        reply_to: [],
        compact: false,
        forwarded_from: { kind: FORWARDED_FROM.original },
        from_chat: { kind: FROM_CHAT.direct },
        connection: { kind: CONNECTION_ROW.none },
        communication: { kind: COMMUNICATION_ROW.none },
        update: { kind: UPDATE_ROW.none },
        agent_result: { kind: AGENT_RESULT_ROW.none },
        automation: { kind: AUTOMATION_ROW.none }
      },
      {
        message_id: "a-silent",
        turn_id: "reaction:wake-1",
        role: ROLE.assistant,
        content: "",
        seq: 4,
        created_at: "2026-12-01T10:00:05.000Z",
        client: { kind: MESSAGE_CLIENT.untracked },
        applied: { kind: STEER_STAMP.unstamped },
        context: [],
        reply_to: [],
        compact: false,
        reasoning: { kind: REASONING_ROW.none },
        automation: { kind: AUTOMATION_ROW.none },
        tool_calls: [
          {
            id: "call-no-reply",
            execution: TOOL_EXECUTION.local,
            name: "no_reply",
            arguments: "{}",
            display_name: "No reply",
            kind: TOOL_KIND.tool,
            title: { kind: TOOL_TITLE.untitled },
            source: { kind: TOOL_SOURCE.builtin },
            icon: TOOL_ICON.dot,
            presentation: {
              kind: TOOL_PRESENTATION.verb,
              verb: "Finished without a reply",
              noun: { kind: TOOL_NOUN.none }
            },
            started_at: { kind: TOOL_CALL_STARTED.unrecorded },
            duration_ms: { kind: TOOL_DURATION.unrecorded },
            retry: { kind: TOOL_RETRY.none },
            parent: { kind: TOOL_PARENT.root },
            result: {
              kind: TOOL_CALL_RESULT.recorded,
              status: TOOL_CALL_STATUS.ok,
              output: "No reply sent.",
              preview: "No reply",
              data: { kind: TOOL_DATA.none }
            }
          }
        ],
        output_parts: [
          {
            type: "tool_call",
            tool_call_id: "call-no-reply",
            execution: TOOL_EXECUTION.local,
            source_index: 0
          }
        ],
        reactions: []
      }
    ]

    const projected = projectHistoryTranscript({
      messages,
      active_work_tail: { kind: ACTIVE_WORK.idle },
      runtime,
      page,
      turn_shells: []
    })

    const userRow = projected.rows.find(
      (row) => row.role === TRANSCRIPT_ROLE.user && row.id === "u1"
    )
    const primaryAssistant = projected.rows.find(
      (row) => row.role === TRANSCRIPT_ROLE.assistant && row.id === "a1"
    )
    const secondaryAssistant = projected.rows.find(
      (row) => row.role === TRANSCRIPT_ROLE.assistant && row.id === "a1-text-2"
    )
    const wakeRow = projected.rows.find((row) => row.id === "reaction:wake-1")

    expect(userRow?.role === TRANSCRIPT_ROLE.user ? userRow.reactions : undefined).toEqual([
      { actor: REACTION_ACTOR.assistant, emoji: "👍", updated_at: "2026-12-01T10:00:02.000Z" }
    ])
    expect(
      primaryAssistant?.role === TRANSCRIPT_ROLE.assistant ? primaryAssistant.reactions : undefined
    ).toEqual([])
    expect(
      secondaryAssistant?.role === TRANSCRIPT_ROLE.assistant
        ? secondaryAssistant.reactions
        : undefined
    ).toEqual([{ actor: REACTION_ACTOR.user, emoji: "❤️", updated_at: "2026-12-01T10:00:03.000Z" }])
    expect([primaryAssistant?.sourceMessageId, secondaryAssistant?.sourceMessageId]).toEqual([
      "a1",
      "a1-text-2"
    ])
    expect(
      [primaryAssistant, secondaryAssistant].map((row) =>
        row?.role === TRANSCRIPT_ROLE.assistant ? row.reactionMessageId : undefined
      )
    ).toEqual(["a1", "a1"])
    expect(projected.rows.some((row) => row.role === TRANSCRIPT_ROLE.activity)).toBe(false)
    expect(projected.rows.some((row) => row.id === "a-silent")).toBe(false)
    expect(wakeRow).toBeUndefined()

    expect(
      transcriptSearchText({
        message_id: "reaction:wake-1",
        role: ROLE.interaction,
        kind: INTERACTION_KIND.event,
        from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
        caused_by: { type: "message", id: "a1" },
        preview: "❤️",
        content: "The user reacted ❤️ to your message and wrote nothing.",
        created_at: "2026-12-01T10:00:04.000Z"
      })
    ).toBeNull()
  })
})
