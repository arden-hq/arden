import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { expect, it } from "vitest"
import { ChatMessage } from "../src/chat/message.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ToolHistoryQueries } from "../src/persistence/tools/history-queries.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"
import { TerminalSessions } from "../src/terminals/service.js"
import { noModelProvider } from "./fixtures/no-model-provider.js"

const ENDING = { cancel: "cancel", approve: "approve", reject: "reject" } as const
type Ending = (typeof ENDING)[keyof typeof ENDING]

const layer = () =>
  ChatMessage.layer({ runner: async function* () {} }).pipe(
    Layer.provide(noModelProvider),
    Layer.provide(TerminalSessions.layer),
    Layer.provideMerge(
      recoveredSqlitePersistenceLayer({ dataDir: null, filename: ":memory:" }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
    )
  )

const settle = (ending: Ending) =>
  Effect.gen(function* () {
    const sender = yield* ChatMessage
    const chat = yield* ChatWriteStore
    const tools = yield* ToolExecutionStore
    const history = yield* ToolHistoryQueries
    const events = yield* ChatEventStore
    const session = yield* (yield* SessionStore).create({ name: `Card ${ending}` })
    const run = yield* chat.start({
      sessionId: session.sessionId,
      clientId: "start",
      requestHash: "start",
      assistantMessageId: "answer",
      message: {
        message_id: "start",
        client_id: "start",
        role: ROLE.user,
        content: "Work",
        created_at: new Date().toISOString()
      }
    })
    if (run._tag !== "Started") return yield* Effect.die("the run did not start")
    const call = {
      runId: run.runId,
      sessionId: session.sessionId,
      toolCallId: "change",
      toolName: "file_write",
      arguments: { path: "/tmp/file" },
      changesState: true
    }
    yield* tools.begin(call)
    yield* tools.pause(call, { reason: "approval", preview: "Write file" })
    const asked = yield* history.pendingApprovals(session.sessionId)
    if (ending === ENDING.cancel) yield* sender.cancel({ runId: run.runId })
    else
      yield* sender.resolveTool({
        runId: run.runId,
        toolId: call.toolCallId,
        result: "",
        approved: ending === ENDING.approve
      })
    const left = yield* history.pendingApprovals(session.sessionId)
    const page = yield* events.readPage({
      sessionId: session.sessionId,
      afterSequence: 0,
      throughSequence: 10_000,
      limit: 1_000
    })
    return {
      asked: asked.map((card) => card.actions.kind),
      left: left.length,
      told: page.records.flatMap(({ event }) => {
        if (event.type === "approval_needed")
          return [{ type: event.type, headline: event.actions.headline }]
        if (event.type === "approval_resolved")
          return [{ type: event.type, approved: event.approved }]
        return []
      })
    }
  }).pipe(Effect.provide(layer()), Effect.scoped, Effect.runPromise)

it.each([
  [ENDING.approve, true],
  [ENDING.reject, false],
  [ENDING.cancel, false]
])("a paused card that is %s tells its chat it closed", async (ending, approved) => {
  const seen = await settle(ending)
  expect(seen.asked).toEqual(["permission"])
  expect(seen.left).toBe(0)
  expect(seen.told).toEqual([
    { type: "approval_needed", headline: "Allow “File write”?" },
    { type: "approval_resolved", approved }
  ])
})
