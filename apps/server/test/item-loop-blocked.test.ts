import { AUTOMATION_RUN_OUTCOME } from "@arden-hq/protocol/automations"
import { CHAT_RUN_ERROR_CODE } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Clock, Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { makeHandlerItemRunner } from "../src/automations/system.js"
import {
  MEMORY_CAPTURE_AUTOMATION_ID,
  memoryCaptureHandler
} from "../src/automations/handlers/system-handlers.js"
import type { SystemHandlerServices } from "../src/automations/runner.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import { awaitEnded } from "../src/automations/runner.js"
import type { ChatMessage } from "../src/chat/message.js"
import { mapWriteError } from "../src/chat/message-errors.js"
import {
  automationRequestHash,
  makeAutomationMessage,
  receipt,
  type ChatAutomationStartInput
} from "../src/chat/message-input.js"
import { omittedSkills, SESSION_ORIGIN_SOURCE } from "../src/context/session-origin.js"
import { makeMemoryCaptureBatches } from "../src/memory/capture-batches.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationHandlerItems } from "../src/persistence/automations/handler-items.js"
import { AutomationId } from "../src/persistence/automations/model.js"
import { AUTOMATION_JOB_OUTCOME } from "../src/persistence/automations/store.js"
import {
  AUTOMATION_BLOCKED_KIND,
  AutomationQueue,
  type AutomationBlockedReport
} from "../src/persistence/automations/queue.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"
import { JOB_PURPOSE } from "../src/persistence/job-classification.js"
import { MemoryCaptureStore } from "../src/persistence/memory/store.js"
import { SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { builtInSkillByName } from "../src/skills/builtin.js"
import { captureBatchKey } from "../src/wiki/capture.js"
import { snapshotOf } from "../src/wiki/snapshot.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-26T09:00:00.000Z"

type SimulatedChatOutcome =
  | { readonly kind: "blocked"; readonly report: AutomationBlockedReport }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "completed"; readonly text: string }

const recordUserTurn = Effect.fn("recordUserTurn")(function* (sessionId: string, id: string) {
  const chat = yield* ChatWriteStore
  const started = yield* chat.start({
    sessionId,
    clientId: id,
    requestHash: id,
    assistantMessageId: `${id}-answer`,
    message: { message_id: id, client_id: id, role: ROLE.user, content: id, created_at: AT }
  })
  if (started._tag !== CHAT_WRITE_START.started)
    throw new Error(`Turn ${id} did not start: ${started._tag}`)
  yield* chat.finish({
    runId: started.runId,
    messages: [
      ...started.activeMessages,
      { message_id: `${id}-answer`, role: ROLE.assistant, content: `Noted ${id}`, created_at: AT }
    ]
  })
})

const makeMemoryCaptureHarness = Effect.fn("makeMemoryCaptureHarness")(function* (
  outcomes: ReadonlyArray<SimulatedChatOutcome>
) {
  const catalog = yield* AutomationCatalog
  const queue = yield* AutomationQueue
  const handlerItems = yield* AutomationHandlerItems
  const chatStore = yield* ChatWriteStore
  const sessions = yield* SessionStore
  const sql = yield* SqlClient.SqlClient
  const receipts = new Set<string>()
  const batches = makeMemoryCaptureBatches({
    wiki: {
      hasCaptureReceipt: (key) => Effect.succeed(receipts.has(key)),
      finalizeCaptureBatch: (identity) =>
        Effect.sync(() => void receipts.add(captureBatchKey(identity))),
      snapshot: () => Effect.succeed(snapshotOf(null, []))
    },
    captures: yield* MemoryCaptureStore,
    sessions: yield* SessionQueries,
    transcript: yield* TranscriptQueries
  })

  yield* catalog.seedSystemAutomations([memoryCaptureHandler.spec])
  const userChat = (yield* sessions.create({ name: "Owner chat" })).sessionId
  yield* recordUserTurn(userChat, "capture-turn-1")

  let startedRuns = 0
  const startAutomation: ChatMessage["Service"]["startAutomation"] = Effect.fn(
    "Test.startAutomation"
  )(function* (input: ChatAutomationStartInput) {
    const nextOutcome = outcomes[startedRuns]
    if (nextOutcome === undefined) throw new Error(`Unexpected chat run #${startedRuns + 1}`)
    startedRuns += 1
    const message = yield* makeAutomationMessage(input)
    const assistantMessageId = `assistant-${startedRuns}`
    const started = yield* chatStore
      .start({
        sessionId: input.sessionId,
        clientId: input.clientId,
        requestHash: automationRequestHash(input),
        assistantMessageId,
        message,
        approvalMode: "ask",
        automation: input.automation,
        automationContextMode: input.contextMode,
        automationLease: input.lease,
        ...(input.handlerItem === undefined ? {} : { handlerItem: input.handlerItem }),
        automationPrompt: input.prompt
      })
      .pipe(Effect.mapError(mapWriteError))
    if (started._tag !== CHAT_WRITE_START.started)
      return receipt(
        input,
        started.runId,
        started._tag === CHAT_WRITE_START.existing ? started.status : "queued"
      )
    if (nextOutcome.kind === "failed") {
      yield* chatStore
        .fail({
          runId: started.runId,
          code: CHAT_RUN_ERROR_CODE.providerError,
          message: nextOutcome.message
        })
        .pipe(Effect.mapError(mapWriteError))
    } else {
      if (nextOutcome.kind === "blocked") {
        yield* queue
          .reportBlocked({
            sessionId: input.sessionId,
            chatRunId: started.runId,
            report: nextOutcome.report
          })
          .pipe(Effect.orDie)
      }
      const reply =
        nextOutcome.kind === "blocked" ? `Blocked: ${nextOutcome.report.reason}` : nextOutcome.text
      yield* chatStore
        .finish({
          runId: started.runId,
          messages: [
            ...started.activeMessages,
            { message_id: assistantMessageId, role: ROLE.assistant, content: reply, created_at: AT }
          ]
        })
        .pipe(Effect.mapError(mapWriteError))
    }
    return receipt(input, started.runId, "running")
  })

  const sessionEvents = yield* SessionLifecycleEvents
  const awaitRun = (chatRunId: string) =>
    awaitEnded(queue.observeChatRun(chatRunId), { sessionEvents, runId: chatRunId })
  const runItem = makeHandlerItemRunner({
    chat: { startAutomation },
    handlerItems,
    awaitRun
  })
  const systemServices = new Proxy(
    { memory: batches, handlerItems, runItem },
    {
      get(target, prop, receiver) {
        if (prop in target) return Reflect.get(target, prop, receiver)
        throw new Error(`Unexpected service access: ${String(prop)}`)
      }
    }
  ) as unknown as SystemHandlerServices
  const runner = memoryCaptureHandler.run(systemServices)

  let clockMs = yield* Clock.currentTimeMillis
  const runOnce = Effect.fn("Test.runOnce")(function* () {
    clockMs = Math.max(clockMs + 1_000, yield* Clock.currentTimeMillis)
    const queued = yield* queue.requestRun(MEMORY_CAPTURE_AUTOMATION_ID)
    expect(queued).toBe(true)
    const [claimed] = yield* Effect.promise(() =>
      queue.jobs.claim({
        workerId: "worker-1",
        now: clockMs,
        limit: 1,
        leaseDurationMs: 60_000
      })
    )
    if (claimed === undefined) throw new Error("Expected a claimed Memory Capture job")
    const result = yield* runner(renderAutomationJob(claimed))
    yield* Effect.promise(() =>
      queue.jobs.complete({
        ...claimed,
        completedAt: clockMs + 500,
        result
      })
    )
    return result
  })

  const taskState = Effect.fn("Test.taskState")(function* () {
    const [row] = yield* sql<{
      readonly enabled: number
      readonly failed_runs: number
      readonly failed_item: string | null
    }>`SELECT enabled, failed_runs, failed_item FROM scheduled_tasks WHERE task_id = ${MEMORY_CAPTURE_AUTOMATION_ID}`
    if (row === undefined) throw new Error("Expected Memory Capture scheduled_tasks row")
    return row
  })

  const runHistory = Effect.fn("Test.runHistory")(function* () {
    return yield* sql<{
      readonly outcome: string | null
      readonly result: string | null
      readonly error: string | null
    }>`SELECT outcome, result, error FROM automation_runs WHERE task_id = ${MEMORY_CAPTURE_AUTOMATION_ID} ORDER BY id ASC`
  })

  return {
    batches,
    queue,
    handlerItems,
    runner,
    runOnce,
    taskState,
    runHistory,
    startedRuns: () => startedRuns,
    nextClockMs: () => {
      clockMs += 10_000
      return clockMs
    }
  }
})

it("5 consecutive blocked runs on the same Memory Capture batch keep failed_runs at 0, never skip the batch, and never auto-pause", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const blockedSequence: ReadonlyArray<SimulatedChatOutcome> = [
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.dependency, reason: "Waiting on external sync" }
        },
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.needs_input, reason: "Need owner clarification" }
        },
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.capability, reason: "Missing read tool" }
        },
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.transient, reason: "Temporary lock held" }
        },
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.dependency, reason: "Still waiting on sync" }
        },
        { kind: "completed", text: "Captured memory batch" }
      ]
      const harness = yield* makeMemoryCaptureHarness(blockedSequence)
      const initialBatch = yield* harness.batches.nextCaptureBatch(false)
      expect(initialBatch).not.toBeNull()

      const results = []
      for (let i = 0; i < 5; i += 1) {
        results.push(yield* harness.runOnce())
        const state = yield* harness.taskState()
        expect(state).toEqual({ enabled: 1, failed_runs: 0, failed_item: null })
        const stillQueued = yield* harness.batches.nextCaptureBatch(false)
        expect(stillQueued?.identity).toEqual(initialBatch?.identity)
      }

      expect(results.map((r) => r.outcome)).toEqual([
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.needs_you,
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.blocked
      ])
      expect(
        results.every((r) => r.result === "memory capture: reviewed 0 batch(es), skipped 0")
      ).toBe(true)

      const history = yield* harness.runHistory()
      expect(history.map((row) => row.outcome)).toEqual([
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.needs_you,
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.blocked,
        AUTOMATION_RUN_OUTCOME.blocked
      ])

      const sixth = yield* harness.runOnce()
      expect(sixth.outcome).toBe(AUTOMATION_RUN_OUTCOME.finished)
      expect(sixth.result).toBe("memory capture: reviewed 1 batch(es), skipped 0")
      expect(yield* harness.batches.nextCaptureBatch(false)).toBeNull()
    })
  )
})

it("resuming a reclaimed lease after settling a blocked item returns blocked idempotently without starting another run or incrementing failed_runs", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const harness = yield* makeMemoryCaptureHarness([
        {
          kind: "blocked",
          report: { kind: AUTOMATION_BLOCKED_KIND.needs_input, reason: "Need owner input" }
        }
      ])
      const initialBatch = yield* harness.batches.nextCaptureBatch(false)
      expect(initialBatch).not.toBeNull()

      yield* harness.queue.requestRun(MEMORY_CAPTURE_AUTOMATION_ID)
      const firstAt = harness.nextClockMs()
      const [firstLease] = yield* Effect.promise(() =>
        harness.queue.jobs.claim({
          workerId: "worker-1",
          now: firstAt,
          limit: 1,
          leaseDurationMs: 60_000
        })
      )
      if (firstLease === undefined) throw new Error("Expected first lease")

      const firstResult = yield* harness.runner(renderAutomationJob(firstLease))
      expect(firstResult.outcome).toBe(AUTOMATION_RUN_OUTCOME.needs_you)
      expect(harness.startedRuns()).toBe(1)

      yield* Effect.promise(() =>
        harness.queue.jobs.release({ ...firstLease, releasedAt: firstAt + 500 })
      )

      const secondAt = harness.nextClockMs()
      const [reclaimed] = yield* Effect.promise(() =>
        harness.queue.jobs.claim({
          workerId: "worker-2",
          now: secondAt,
          limit: 1,
          leaseDurationMs: 60_000
        })
      )
      if (reclaimed === undefined) throw new Error("Expected reclaimed lease")

      const resumedResult = yield* harness.runner(renderAutomationJob(reclaimed))
      expect(harness.startedRuns()).toBe(1)
      expect(resumedResult).toEqual(firstResult)

      yield* Effect.promise(() =>
        harness.queue.jobs.complete({
          ...reclaimed,
          completedAt: secondAt + 500,
          result: resumedResult
        })
      )

      expect(yield* harness.taskState()).toEqual({ enabled: 1, failed_runs: 0, failed_item: null })
      expect((yield* harness.batches.nextCaptureBatch(false))?.identity).toEqual(
        initialBatch?.identity
      )
    })
  )
})

it("a reclaimed job whose never-run item was already done elsewhere ends with nothing to do, without a model run", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const harness = yield* makeMemoryCaptureHarness([])
      const batch = yield* harness.batches.nextCaptureBatch(false)
      if (batch === null) throw new Error("Expected a Memory Capture batch")

      yield* harness.queue.requestRun(MEMORY_CAPTURE_AUTOMATION_ID)
      const firstAt = harness.nextClockMs()
      const [deferred] = yield* Effect.promise(() =>
        harness.queue.jobs.claim({
          workerId: "worker-1",
          now: firstAt,
          limit: 1,
          leaseDurationMs: 60_000
        })
      )
      if (deferred === undefined) throw new Error("Expected a claimed Memory Capture job")
      const job = renderAutomationJob(deferred)
      const sessionId = job.payload.sessionId
      if (sessionId === null) throw new Error("Expected the Memory Capture chat")
      yield* harness.handlerItems.prepareHandlerItem(job, {
        sessionId,
        name: job.payload.name,
        instructions: job.payload.prompt,
        data: { kind: "memory", batch }
      })
      yield* Effect.promise(() =>
        harness.queue.jobs.release({ ...deferred, releasedAt: firstAt + 500 })
      )

      yield* harness.batches.completeCaptureBatch(batch)

      const secondAt = harness.nextClockMs()
      const [resumed] = yield* Effect.promise(() =>
        harness.queue.jobs.claim({
          workerId: "worker-2",
          now: secondAt,
          limit: 1,
          leaseDurationMs: 60_000
        })
      )
      if (resumed === undefined) throw new Error("Expected the reclaimed Memory Capture job")
      const result = yield* harness.runner(renderAutomationJob(resumed))

      expect(harness.startedRuns()).toBe(0)
      expect(result.outcome).toBe(AUTOMATION_JOB_OUTCOME.no_input)
      expect(yield* harness.taskState()).toEqual({ enabled: 1, failed_runs: 0, failed_item: null })
    })
  )
})

it("3 consecutive failed runs on the same Memory Capture batch still trigger skip and giveUp", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const harness = yield* makeMemoryCaptureHarness([
        { kind: "failed", message: "Provider 500 #1" },
        { kind: "failed", message: "Provider 500 #2" },
        { kind: "failed", message: "Provider 500 #3" }
      ])
      const initialBatch = yield* harness.batches.nextCaptureBatch(false)
      expect(initialBatch).not.toBeNull()

      const first = yield* harness.runOnce()
      expect(first.outcome).toBe(AUTOMATION_RUN_OUTCOME.failed)
      expect((yield* harness.taskState()).failed_runs).toBe(1)
      expect((yield* harness.batches.nextCaptureBatch(false))?.identity).toEqual(
        initialBatch?.identity
      )

      const second = yield* harness.runOnce()
      expect(second.outcome).toBe(AUTOMATION_RUN_OUTCOME.failed)
      expect((yield* harness.taskState()).failed_runs).toBe(2)
      expect((yield* harness.batches.nextCaptureBatch(false))?.identity).toEqual(
        initialBatch?.identity
      )

      const third = yield* harness.runOnce()
      expect(third.outcome).toBe(AUTOMATION_RUN_OUTCOME.failed)
      expect(third.error).toContain("Memory Capture skipped")
      expect(third.result).toBe("memory capture: reviewed 0 batch(es), skipped 1")
      expect(yield* harness.taskState()).toEqual({ enabled: 1, failed_runs: 0, failed_item: null })
      expect(yield* harness.batches.nextCaptureBatch(false)).toBeNull()
    })
  )
})

it("exposes automation-design built-in skill for personal chats and omits it for non-space-work scheduled tasks", () => {
  const skill = builtInSkillByName("automation-design")
  expect(skill).toBeDefined()
  expect(skill?.content.length).toBeGreaterThan(0)

  expect(
    omittedSkills({
      source: SESSION_ORIGIN_SOURCE.personal,
      header: null,
      starting: undefined,
      special: undefined
    })
  ).toEqual([])

  expect(
    omittedSkills({
      source: SESSION_ORIGIN_SOURCE.scheduledTask,
      automationId: AutomationId.make("user-auto-1"),
      policy: {
        purpose: JOB_PURPOSE.userAutomation,
        handler: null,
        toolScope: "all",
        taskItemId: null,
        spaceId: null
      },
      header: {
        sessionId: "s1",
        publicRef: "ref-s1",
        name: "Auto",
        spaceId: null,
        sessionType: "chat",
        startedAt: AT,
        lastActivity: AT
      },
      fork: false,
      ownRun: true
    })
  ).toEqual(["work-coordination", "automation-design"])
})
