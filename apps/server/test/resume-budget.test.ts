import {
  ACTIVE_WORK,
  CONTEXT_LIMIT,
  FORWARDED_FROM,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  RUNTIME_RUN,
  SENT_FROM,
  STEER_STAMP,
  TOOL_DATA,
  type ChatProjectionEvent,
  type HistoryMessage
} from "@arden-hq/protocol/chat"
import { Buffer } from "node:buffer"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Schema, Stream } from "effect"
import { expect, it } from "vitest"
import { automationRulesLayer } from "../src/automations/rules.js"
import { ChatEventStream } from "../src/chat/events.js"
import { ChatHistory, type HistoryRows } from "../src/chat/history.js"
import { chatRulesLayer } from "../src/chat/rules.js"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"
import { EVENT_ADMISSION } from "../src/persistence/events/model.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { sqliteStoresOnWriter } from "../src/persistence/sqlite/layer.js"
import { sqliteWriterLayer } from "../src/persistence/sqlite/writer-client.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { ROLE } from "@arden-hq/std/message-vocabulary"

const SNAPSHOT_CAP_BYTES = 8 * 1024 * 1024
const ACTIVE_TOOL_FRAMES = 512

const userMessage = (index: number, size = 60_000): HistoryMessage => ({
  message_id: `m${index}`,
  turn_id: `m${index}`,
  role: ROLE.user,
  content: "x".repeat(size),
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
})

const SnapshotPayload = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("stream_snapshot"),
    snapshot: Schema.Struct({
      applied_seq: Schema.Int,
      history: Schema.Struct({
        page: Schema.Struct({ has_more_before: Schema.Boolean }),
        transcript: Schema.Struct({ rows: Schema.Array(Schema.Unknown) })
      }),
      active_events: Schema.Array(Schema.Struct({ seq: Schema.Int }))
    })
  })
)

const runResumeScenario = async (options: {
  readonly modelId: string
  readonly toolOutputSize: number
  readonly detachedToolFrames?: boolean
}) => {
  const directory = await mkdtemp(join(tmpdir(), "arden-resume-budget-"))
  const filename = join(directory, "arden.db")
  try {
    const persistence = sqliteStoresOnWriter({ dataDir: null, filename }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          sqliteWriterLayer({ filename }),
          PersistenceWriteQueue.layer,
          automationRulesLayer,
          chatRulesLayer
        )
      )
    )
    const messages = Array.from({ length: 100 }, (_, index) => userMessage(index))
    const historyLayer = Layer.effect(
      ChatHistory,
      Effect.gen(function* () {
        const events = yield* ChatEventStore
        const buildRows = (
          sessionId: string,
          headSequence: number,
          checkpointSequence: number
        ): HistoryRows => {
          const base = {
            messages,
            active_work_tail: { kind: ACTIVE_WORK.idle },
            runtime: {
              session_id: sessionId,
              latest_event_seq: headSequence,
              checkpoint_seq: checkpointSequence,
              active_run: { kind: RUNTIME_RUN.idle },
              blocking_work: false,
              pending_approvals: [],
              pending_connections: []
            },
            page: {
              has_more_before: false,
              has_more_after: false,
              bounds: { kind: PAGE_BOUNDS.bounded, before: "m0", after: "m99" }
            },
            turn_shells: []
          } as const
          return { ...base, transcript: projectHistoryTranscript(base) }
        }
        return ChatHistory.of({
          read: (input) =>
            events.watermarks(input.sessionId).pipe(
              Effect.map((watermarks) => ({
                history: buildRows(
                  input.sessionId,
                  watermarks.headSequence,
                  watermarks.checkpointSequence
                ),
                budget: {
                  model: options.modelId,
                  inputTokens: 12_345,
                  messageCount: messages.length
                }
              })),
              Effect.orDie
            ),
          withBudget: (loaded) =>
            Effect.succeed({
              ...loaded.history,
              context_budget: {
                kind: CONTEXT_LIMIT.resolved,
                model: loaded.budget.model ?? options.modelId,
                hard_limit: 200_000,
                compaction_trigger: 160_000,
                input_tokens: loaded.budget.inputTokens,
                message_count: loaded.budget.messageCount
              }
            }),
          get: () => Effect.die("unused"),
          getTurnWork: () => Effect.die("unused"),
          getTurnDetails: () => Effect.die("unused"),
          getToolCall: () => Effect.die("unused"),
          getToolResultValue: () => Effect.die("unused")
        })
      })
    )
    const layer = ChatEventStream.layer.pipe(
      Layer.provideMerge(historyLayer),
      Layer.provideMerge(persistence)
    )

    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const events = yield* ChatEventStore
          const streamService = yield* ChatEventStream
          const session = yield* sessions.create({ name: "Busy running chat" })
          const runId = "busy-run"
          const toolOutput = "o".repeat(options.toolOutputSize)
          yield* events.append({
            sessionId: session.sessionId,
            events: [
              {
                event: {
                  type: "RUN_STARTED",
                  run_id: runId,
                  session_id: session.sessionId,
                  turn_id: "m99",
                  causes: []
                } satisfies ChatProjectionEvent,
                runId
              },
              ...Array.from({ length: ACTIVE_TOOL_FRAMES }, (_, index) =>
                options.detachedToolFrames === true
                  ? {
                      event: {
                        type: "TOOL_CALL_PROGRESS",
                        tool_call_id: `tc-${index}`,
                        message: toolOutput,
                        data: { kind: TOOL_DATA.none },
                        execution: "runtime"
                      } satisfies ChatProjectionEvent,
                      runId,
                      admission: EVENT_ADMISSION.detached
                    }
                  : {
                      event: {
                        type: "TOOL_CALL_OUTPUT_DELTA",
                        tool_call_id: `tc-${index}`,
                        delta: toolOutput,
                        stream: "stdout",
                        execution: "runtime"
                      } satisfies ChatProjectionEvent,
                      runId
                    }
              )
            ]
          })
          const { stream } = yield* streamService.open({ sessionId: session.sessionId })
          const [first] = yield* stream.pipe(Stream.take(1), Stream.runCollect)
          return first
        })
      ).pipe(Effect.provide(layer))
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

it("reserves replay event and envelope bytes before trimming history during SSE resume", async () => {
  const first = await runResumeScenario({ modelId: "gpt-5", toolOutputSize: 8_050 })
  expect(first).toBeDefined()
  if (first === undefined) return
  expect(first.event).toBe("stream_snapshot")
  const snapshotBytes = Buffer.byteLength(first.data, "utf8")
  expect(snapshotBytes).toBeLessThanOrEqual(SNAPSHOT_CAP_BYTES)
  const raw = JSON.parse(first.data) as {
    readonly snapshot: { readonly history: Record<string, unknown> }
  }
  expect("messages" in raw.snapshot.history).toBe(false)
  const decoded = Schema.decodeUnknownSync(SnapshotPayload)(first.data)
  expect(decoded.snapshot.active_events).toHaveLength(ACTIVE_TOOL_FRAMES + 1)
  expect(decoded.snapshot.history.page.has_more_before).toBe(true)
  expect(decoded.snapshot.history.transcript.rows.length).toBeGreaterThan(0)
})

it("budgets actual encoded context_budget bytes > 1 KiB without false stream_overflow", async () => {
  const cjkModelId = "模".repeat(512)
  expect(Buffer.byteLength(cjkModelId, "utf8")).toBeGreaterThan(1024)
  const first = await runResumeScenario({ modelId: cjkModelId, toolOutputSize: 8_050 })
  expect(first).toBeDefined()
  if (first === undefined) return
  expect(first.event).toBe("stream_snapshot")
  expect(Buffer.byteLength(first.data, "utf8")).toBeLessThanOrEqual(SNAPSHOT_CAP_BYTES)
  const raw = JSON.parse(first.data) as {
    readonly snapshot: { readonly history: Record<string, unknown> }
  }
  expect("messages" in raw.snapshot.history).toBe(false)
})

it("does not double-charge detached tool-progress events already counted in active projection", async () => {
  const first = await runResumeScenario({
    modelId: "gpt-5",
    toolOutputSize: 8_050,
    detachedToolFrames: true
  })
  expect(first).toBeDefined()
  if (first === undefined) return
  expect(first.event).toBe("stream_snapshot")
  expect(Buffer.byteLength(first.data, "utf8")).toBeLessThanOrEqual(SNAPSHOT_CAP_BYTES)
  const decoded = Schema.decodeUnknownSync(SnapshotPayload)(first.data)
  expect(decoded.snapshot.active_events).toHaveLength(ACTIVE_TOOL_FRAMES + 1)
  expect(decoded.snapshot.history.transcript.rows.length).toBeGreaterThan(0)
})
