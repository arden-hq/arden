import { AGENT_MODE } from "@arden-hq/protocol/chat"
import {
  ArchivedSessionsResponseSchema,
  SessionListItemSchema,
  SessionListResponseSchema
} from "@arden-hq/protocol/effect/sessions"
import {
  SESSION_LIST_NEXT,
  SESSION_LIST_SCOPE,
  SESSION_PARENT,
  SESSION_PARENT_STEP
} from "@arden-hq/protocol/sessions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema, Stream } from "effect"
import { describe, expect, it } from "vitest"
import { archivedSessionToWire, listedSessionToWire } from "../src/http/wire/sessions.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"
import { LIFECYCLE_DELIVERY, SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const startTurn = Effect.fn("SessionParentTurnTest.startTurn")(function* (
  sessionId: string,
  turnId: string,
  at: string
) {
  const chat = yield* ChatWriteStore
  const started = yield* chat.start({
    sessionId,
    clientId: turnId,
    requestHash: turnId,
    assistantMessageId: `assistant:${turnId}`,
    approvalMode: "allow",
    message: {
      message_id: turnId,
      client_id: turnId,
      role: ROLE.user,
      content: `Request ${turnId}`,
      created_at: at
    }
  })
  if (started._tag !== CHAT_WRITE_START.started) {
    throw new Error(`Expected started run, got ${started._tag}`)
  }
  return started
})

const finishTurn = Effect.fn("SessionParentTurnTest.finishTurn")(function* (
  runId: string,
  activeMessages: Parameters<ChatWriteStore["Service"]["finish"]>[0]["messages"],
  assistantMessageId: string,
  at: string
) {
  const chat = yield* ChatWriteStore
  yield* chat.finish({
    runId,
    messages: [
      ...activeMessages,
      {
        message_id: assistantMessageId,
        role: ROLE.assistant,
        content: `Reply ${assistantMessageId}`,
        created_at: at
      }
    ]
  })
})

describe("session parent_turn_id attribution", () => {
  it("attributes a turn 1 child agent strictly to turn 1 even when it finishes during turn 2", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const executions = yield* ToolExecutionStore
        const lifecycle = yield* SessionLifecycleEvents

        const parent = yield* sessions.create({ name: "Parent chat" })
        const opened = yield* lifecycle.open(0)

        const turn1 = yield* startTurn(parent.sessionId, "turn-1", "2026-11-26T10:00:00.000Z")
        const spawn1 = {
          runId: turn1.runId,
          sessionId: parent.sessionId,
          toolCallId: "spawn-turn-1",
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Investigate turn 1", mode: AGENT_MODE.research }
        }
        yield* executions.begin(spawn1)
        const { child: child1 } = yield* chat.spawnAgent({
          parent: spawn1,
          task: "Investigate turn 1",
          mode: AGENT_MODE.research
        })

        yield* finishTurn(
          turn1.runId,
          turn1.activeMessages,
          "assistant:turn-1",
          "2026-11-26T10:00:10.000Z"
        )

        const turn2 = yield* startTurn(parent.sessionId, "turn-2", "2026-11-26T10:00:20.000Z")

        yield* finishTurn(
          child1.runId,
          child1.activeMessages,
          child1.assistantMessageId,
          "2026-11-26T10:00:25.000Z"
        )

        const spawn2 = {
          runId: turn2.runId,
          sessionId: parent.sessionId,
          toolCallId: "spawn-turn-2",
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Investigate turn 2", mode: AGENT_MODE.research }
        }
        yield* executions.begin(spawn2)
        const { child: child2 } = yield* chat.spawnAgent({
          parent: spawn2,
          task: "Investigate turn 2",
          mode: AGENT_MODE.research
        })

        yield* finishTurn(
          child2.runId,
          child2.activeMessages,
          child2.assistantMessageId,
          "2026-11-26T10:00:28.000Z"
        )
        yield* finishTurn(
          turn2.runId,
          turn2.activeMessages,
          "assistant:turn-2",
          "2026-11-26T10:00:30.000Z"
        )

        const listed = yield* sessions.list({
          scope: SESSION_LIST_SCOPE.agent,
          parentSessionIds: [parent.sessionId]
        })
        const wireList = Schema.decodeUnknownSync(SessionListResponseSchema)({
          sessions: listed.map(listedSessionToWire),
          next: { kind: SESSION_LIST_NEXT.end }
        })

        const wireChild1 = wireList.sessions.find((row) => row.session_id === child1.sessionId)
        const wireChild2 = wireList.sessions.find((row) => row.session_id === child2.sessionId)
        expect(wireChild1?.parent).toEqual({
          kind: SESSION_PARENT.agent,
          session_id: parent.sessionId,
          run_id: turn1.runId,
          parent_turn_id: turn1.turnId,
          tool_call_id: "spawn-turn-1",
          step: { kind: SESSION_PARENT_STEP.none }
        })
        expect(wireChild2?.parent).toEqual({
          kind: SESSION_PARENT.agent,
          session_id: parent.sessionId,
          run_id: turn2.runId,
          parent_turn_id: turn2.turnId,
          tool_call_id: "spawn-turn-2",
          step: { kind: SESSION_PARENT_STEP.none }
        })

        const child1Created = yield* opened.stream.pipe(
          Stream.filter(
            (delivery) =>
              delivery.kind === LIFECYCLE_DELIVERY.record &&
              delivery.event.type === "session_created" &&
              delivery.event.session.session_id === child1.sessionId
          ),
          Stream.take(1),
          Stream.runCollect
        )
        const createdRecord = Array.from(child1Created)[0]
        if (
          createdRecord?.kind !== LIFECYCLE_DELIVERY.record ||
          createdRecord.event.type !== "session_created"
        ) {
          throw new Error("Expected session_created lifecycle record for child 1")
        }
        expect(createdRecord.event.session.parent).toEqual({
          kind: SESSION_PARENT.agent,
          session_id: parent.sessionId,
          run_id: turn1.runId,
          parent_turn_id: turn1.turnId,
          tool_call_id: "spawn-turn-1",
          step: { kind: SESSION_PARENT_STEP.none }
        })

        yield* sessions.archive(child1.sessionId)
        const archived = yield* sessions.listArchived()
        const wireArchived = Schema.decodeUnknownSync(ArchivedSessionsResponseSchema)({
          sessions: archived.map(archivedSessionToWire)
        })
        const archivedChild1 = wireArchived.sessions.find(
          (row) => row.session_id === child1.sessionId
        )
        expect(archivedChild1?.parent).toEqual({
          kind: SESSION_PARENT.agent,
          session_id: parent.sessionId,
          run_id: turn1.runId,
          parent_turn_id: turn1.turnId,
          tool_call_id: "spawn-turn-1",
          step: { kind: SESSION_PARENT_STEP.none }
        })
      }).pipe(Effect.scoped)
    )
  })

  it("decodes pre-Wave-4 agent parent snapshots without parent_turn_id as null", () => {
    const decoded = Schema.decodeUnknownSync(SessionListItemSchema)({
      session_id: "child-legacy",
      public_ref: "ref-legacy",
      presentation: { kind: "execution", label: "Agent", title: "Legacy", owner: { kind: "none" } },
      name: { kind: "named", name: "Legacy" },
      started_at: "2026-11-01T10:00:00.000Z",
      last_activity: "2026-11-01T11:00:00.000Z",
      has_unread: false,
      message_count: 1,
      space: { kind: "none" },
      chat_model: { kind: "inherited" },
      session_type: "agent",
      origin_automation: { kind: "none" },
      parent: {
        kind: SESSION_PARENT.agent,
        session_id: "p1",
        run_id: "r1",
        tool_call_id: "call-1",
        step: { kind: SESSION_PARENT_STEP.none }
      },
      run: { kind: "settled", run_id: "cr1", status: "completed" },
      checkpoint_seq: 0,
      latest_event_seq: 1,
      pending_approvals_count: 0,
      pending_connections_count: 0,
      triage: { kind: "none" },
      fork: { kind: "none" },
      thread_source: { kind: "none" },
      origin: "ordinary",
      current_activity: { kind: "idle" }
    })
    expect(decoded.parent).toEqual({
      kind: SESSION_PARENT.agent,
      session_id: "p1",
      run_id: "r1",
      parent_turn_id: null,
      tool_call_id: "call-1",
      step: { kind: SESSION_PARENT_STEP.none }
    })
  })
})
