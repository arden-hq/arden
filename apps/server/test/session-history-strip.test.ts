import {
  ACTIVE_WORK,
  AUTOMATION_ROW,
  CONTEXT_LIMIT,
  CONTEXT_MODEL,
  FORWARDED_FROM,
  HISTORY_WINDOW,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  REASONING_ROW,
  RUNTIME_RUN,
  SENT_FROM,
  STEER_STAMP,
  TRANSCRIPT_ROLE,
  chatDecoders,
  chatRequests,
  chatRoutes,
  type HistoryMessage
} from "@arden-hq/protocol/chat"
import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { mobileDecoders, mobileRoutes } from "@arden-hq/protocol/mobile"
import { sessionDecoders, sessionRequests, sessionRoutes } from "@arden-hq/protocol/sessions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import {
  snapshotJsonBytes,
  stripHistoryRawMessages,
  type FullHistoryResponse,
  type HistoryRows
} from "../src/chat/history.js"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"
import { relayLoopback } from "../src/relay/service.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { messageInput } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { openTurn } from "./fixtures/work-arrivals.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const headers = { [LOCAL_CAPABILITY_HEADER]: access.capability, "content-type": "application/json" }

it("strips raw arrays on GET /session/history while keeping mobile in-process history intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-history-strip-"))
  try {
    const server = await startServerWithLocalAccess({
      port: 0,
      databasePath: join(directory, "arden.db"),
      localAccess: access,
      runner: openTurn,
      memory: false,
      sharedSkillRoots: []
    })
    try {
      const phone = relayLoopback(
        { _tag: "TcpAddress", hostname: "127.0.0.1", port: server.port },
        access
      )
      const created = await server.fetch(sessionRoutes.collection, {
        method: "POST",
        headers,
        body: sessionRequests.create(newChat())
      })
      const { session_id: sessionId } = sessionDecoders.createResponse(await created.json())
      const sent = await server.fetch(chatRoutes.message, {
        method: "POST",
        headers,
        body: chatRequests.message(messageInput(sessionId, "Check active work tail")).body
      })
      expect(sent.status).toBe(200)

      const httpResponse = await server.fetch(
        chatRoutes.history({ sessionId, limit: 50, window: { kind: HISTORY_WINDOW.latest } }),
        { headers }
      )
      expect(httpResponse.status).toBe(200)
      const rawBody: unknown = await httpResponse.json()
      expect(typeof rawBody === "object" && rawBody !== null && "messages" in rawBody).toBe(false)
      const history = chatDecoders.history(rawBody)
      expect(history.active_work_tail.kind).toBe(ACTIVE_WORK.running)
      if (history.active_work_tail.kind === ACTIVE_WORK.running) {
        expect(history.active_work_tail.work.turn_id.length).toBeGreaterThan(0)
        expect("messages" in history.active_work_tail.work).toBe(false)
      }
      expect(
        history.transcript.rows.find((row) => row.role === TRANSCRIPT_ROLE.user)
      ).toMatchObject({
        content: "Check active work tail"
      })
      expect(history.runtime.session_id).toBe(sessionId)
      expect(history.context_budget.message_count).toBeGreaterThan(0)

      const mobileResponse = await phone.request({
        method: "GET",
        path: mobileRoutes.conversation(sessionId)
      })
      expect(mobileResponse.status).toBe(200)
      const conversation = mobileDecoders.conversation(mobileResponse.body)
      expect(
        conversation.items.some(
          (item) => item.kind === "user" && item.text === "Check active work tail"
        )
      ).toBe(true)
    } finally {
      await server.stop()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it("reduces a 60-message history payload by roughly half when raw arrays are stripped", () => {
  const messages: Array<HistoryMessage> = Array.from({ length: 60 }, (_, index) =>
    index % 2 === 0
      ? {
          message_id: `m${index}`,
          turn_id: `m${index}`,
          role: ROLE.user,
          content: "u".repeat(400),
          seq: index + 1,
          created_at: "2026-01-01T00:00:01.000Z",
          client: { kind: MESSAGE_CLIENT.untracked },
          applied: { kind: STEER_STAMP.unstamped },
          context: [],
          reply_to: [],
          compact: false,
          images: [],
          question_answer: { kind: QUESTION_ANSWER_ROW.none },
          sent_from: { kind: SENT_FROM.typed },
          forwarded_from: { kind: FORWARDED_FROM.original },
          reactions: []
        }
      : {
          message_id: `a${index}`,
          turn_id: `m${index - 1}`,
          role: ROLE.assistant,
          content: "a".repeat(1200),
          seq: index + 1,
          created_at: "2026-01-01T00:00:02.000Z",
          client: { kind: MESSAGE_CLIENT.untracked },
          applied: { kind: STEER_STAMP.unstamped },
          context: [],
          reply_to: [],
          compact: false,
          reasoning: { kind: REASONING_ROW.none },
          tool_calls: [],
          output_parts: [{ type: "text", text: "a".repeat(1200), source_index: 0 }],
          automation: { kind: AUTOMATION_ROW.none },
          reactions: []
        }
  )
  const base: Omit<HistoryRows, "transcript"> = {
    messages,
    active_work_tail: { kind: ACTIVE_WORK.idle },
    runtime: {
      session_id: "s-60",
      latest_event_seq: 60,
      checkpoint_seq: 60,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: {
      has_more_before: false,
      has_more_after: false,
      bounds: { kind: PAGE_BOUNDS.bounded, before: "m0", after: "a59" }
    },
    turn_shells: []
  }
  const unstripped: FullHistoryResponse = {
    ...base,
    transcript: projectHistoryTranscript(base),
    context_budget: {
      kind: CONTEXT_LIMIT.unresolved,
      model: { kind: CONTEXT_MODEL.unselected },
      input_tokens: 0,
      message_count: 60
    }
  }
  const stripped = stripHistoryRawMessages(unstripped)
  const beforeBytes = snapshotJsonBytes(unstripped)
  const afterBytes = snapshotJsonBytes(stripped)
  const reduction = (beforeBytes - afterBytes) / beforeBytes
  expect("messages" in stripped).toBe(false)
  expect(stripped.transcript.rows).toHaveLength(60)
  expect(reduction).toBeGreaterThanOrEqual(0.45)
})
