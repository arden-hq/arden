import { AGENT_MODE } from "@arden-hq/protocol/chat"
import type { ToolCallRequest, ToolResult, Toolset } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Deferred, Effect, Fiber, Queue, Stream } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  makeManagedOutputWriter,
  managedOutputHandle,
  type ManagedOutputWriter
} from "../src/artifacts/managed-output/managed-output.js"
import { PlanLimitPause, awaitEnded } from "../src/automations/runner.js"
import type { ModelCatalog } from "../src/models/catalog.js"
import { AutomationQueue, OBSERVED_RUN } from "../src/persistence/automations/queue.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { ScriptJournal } from "../src/persistence/scripts/journal.js"
import {
  LIFECYCLE_DELIVERY,
  SessionLifecycleEvents,
  type SessionLifecycleDelivery
} from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { CODE_MODE_TOOL, SPAWN_AGENT_TOOL } from "../src/persistence/tools/tool-roles.js"
import { makeWorkflowNodeRunner } from "../src/tools/workflow-node-runner.js"
import type { ServerTool } from "../src/tools/define.js"
import type { ServerToolRun } from "../src/chat/runner-contract.js"
import type {
  ScriptAgentDeliverable,
  ScriptAgentObserver
} from "../src/workflows/runtime/contract.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-26T10:00:00.000Z"

const startTestRun = Effect.fn("SessionLifecycleWakeupsTest.startRun")(function* (
  sessionId: string,
  clientId: string
) {
  const chat = yield* ChatWriteStore
  const started = yield* chat.start({
    sessionId,
    clientId,
    requestHash: clientId,
    assistantMessageId: `${clientId}-assistant`,
    message: {
      message_id: clientId,
      client_id: clientId,
      role: ROLE.user,
      content: `Prompt ${clientId}`,
      created_at: AT
    }
  })
  if (started._tag !== CHAT_WRITE_START.started) {
    throw new Error(`Expected started run, got ${started._tag}`)
  }
  return started
})

const finishTestRun = Effect.fn("SessionLifecycleWakeupsTest.finishRun")(function* (
  started: {
    readonly runId: string
    readonly activeMessages: ReadonlyArray<never> | ReadonlyArray<unknown>
  },
  assistantMessageId: string,
  text: string
) {
  const chat = yield* ChatWriteStore
  yield* chat.finish({
    runId: started.runId,
    messages: [
      ...(started.activeMessages as ReadonlyArray<
        Parameters<ChatWriteStore["Service"]["finish"]>[0]["messages"][number]
      >),
      {
        message_id: assistantMessageId,
        role: ROLE.assistant,
        content: text,
        created_at: AT
      }
    ]
  })
})

const makeWorkflowHarness = Effect.fn("SessionLifecycleWakeupsTest.workflowHarness")(
  function* (input: {
    readonly parentSessionId?: string
    readonly childSessionId: string
    readonly childSessionRef: string
    readonly childRunId: string
    readonly outputs?: ManagedOutputWriter
    readonly onCancel?: (runId: string) => void
    readonly onSharedSpawn?: (request: ToolCallRequest, sources: ReadonlyArray<string>) => void
    readonly onDeliverables?: (items: ReadonlyArray<ScriptAgentDeliverable>) => void
  }) {
    const journal = yield* ScriptJournal
    const sessionEvents = yield* SessionLifecycleEvents
    const models = yield* ModelStore
    const modelId = "test-workflow-model"
    const catalog = {
      catalog: () =>
        Effect.succeed({
          providers: [
            {
              id: "test",
              models: [{ id: modelId, reasoningEfforts: [] }]
            }
          ]
        })
    } as unknown as ModelCatalog["Service"]

    const spawnTool = {
      definition: { name: SPAWN_AGENT_TOOL }
    } as unknown as ServerTool

    const toolset = {
      execute: async (): Promise<ToolResult> => ({
        content: "Spawned child",
        preview: "Spawned child",
        data: {
          child_agent: {
            session_id: input.childSessionId,
            session_ref: input.childSessionRef,
            run_id: input.childRunId,
            status: "running",
            mode: AGENT_MODE.research
          }
        }
      })
    } as unknown as Toolset

    const run = {
      sessionId: input.parentSessionId ?? "parent-workflow-session",
      runId: "parent-workflow-run",
      executeDetachedTool: async (
        _spec: unknown,
        execute: (context: undefined) => Promise<ToolResult>
      ) => execute(undefined),
      cancelAgent: async ({ runId }: { readonly runId: string }) => {
        input.onCancel?.(runId)
      }
    } as unknown as ServerToolRun

    let launches = 0
    const observer: ScriptAgentObserver = {
      recordReuse: () => undefined,
      reserveLaunch: () => {
        launches += 1
        return launches
      },
      recordChildAttempt: async () => undefined,
      ...(input.onDeliverables === undefined
        ? {}
        : { includeDeliverables: (items) => input.onDeliverables?.(items) })
    }

    const nodeRunner = makeWorkflowNodeRunner({
      ...(input.onSharedSpawn === undefined
        ? {}
        : {
            executeSharedSpawn: async (request, sources) => {
              input.onSharedSpawn?.(request, sources)
              return toolset.execute(request)
            }
          }),
      ...(input.outputs === undefined ? {} : { outputs: input.outputs }),
      tools: [spawnTool],
      toolset: () => toolset,
      scope: new Set([SPAWN_AGENT_TOOL]),
      executionProfile: {
        mode: "foreground",
        allowTools: true,
        allowAgents: true
      } as unknown as Parameters<typeof makeWorkflowNodeRunner>[0]["executionProfile"],
      run,
      journal,
      sessionEvents,
      models,
      catalog
    })

    return { nodeRunner, observer, modelId }
  }
)

describe("SessionLifecycleEvents run-wait wakeups", () => {
  it("wakes awaitEnded immediately on run_settled without waiting for the 30s safety sweep", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const queue = yield* AutomationQueue
        const sessionEvents = yield* SessionLifecycleEvents
        const { sessionId } = yield* sessions.create({ name: "Live wakeup chat" })
        const started = yield* startTestRun(sessionId, "live-wake")

        const waiter = yield* Effect.forkChild(
          awaitEnded(queue.observeChatRun(started.runId), {
            sessionEvents,
            runId: started.runId,
            safetyTimeoutMs: 30_000
          })
        )

        yield* Effect.sleep("30 millis")
        const finishedAt = Date.now()
        yield* finishTestRun(started, "live-wake-assistant", "Settled cleanly")

        const result = yield* Fiber.join(waiter)
        expect(Date.now() - finishedAt).toBeLessThan(200)
        expect(result.status).toBe(OBSERVED_RUN.completed)
        expect(result.result).toBe("Settled cleanly")
      })
    )
  })

  it("returns immediately from awaitEnded when the run already settled before subscribe", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const queue = yield* AutomationQueue
        const sessionEvents = yield* SessionLifecycleEvents
        const { sessionId } = yield* sessions.create({ name: "Pre-settled chat" })
        const started = yield* startTestRun(sessionId, "pre-settled")
        yield* finishTestRun(started, "pre-settled-assistant", "Already done")

        let observations = 0
        const startedAt = Date.now()
        const result = yield* awaitEnded(
          queue.observeChatRun(started.runId).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                observations += 1
              })
            )
          ),
          {
            sessionEvents,
            runId: started.runId,
            safetyTimeoutMs: 30_000
          }
        )

        expect(Date.now() - startedAt).toBeLessThan(100)
        expect(observations).toBe(1)
        expect(result.status).toBe(OBSERVED_RUN.completed)
        expect(result.result).toBe("Already done")
      })
    )
  })

  it("never loses a wakeup when run_settled fires after open() subscribes and before observe() completes", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const queue = yield* AutomationQueue
        const sessionEvents = yield* SessionLifecycleEvents
        const { sessionId } = yield* sessions.create({ name: "Race window chat" })
        const started = yield* startTestRun(sessionId, "race-window")

        let observations = 0
        const observe = Effect.gen(function* () {
          observations += 1
          if (observations === 1) {
            yield* finishTestRun(started, "race-window-assistant", "Committed during first read")
            return { status: OBSERVED_RUN.running } as const
          }
          return yield* queue.observeChatRun(started.runId)
        })

        const startedAt = Date.now()
        const result = yield* awaitEnded(observe, {
          sessionEvents,
          runId: started.runId,
          safetyTimeoutMs: 30_000
        })

        expect(Date.now() - startedAt).toBeLessThan(200)
        expect(observations).toBe(2)
        expect(result.status).toBe(OBSERVED_RUN.completed)
        expect(result.result).toBe("Committed during first read")
      })
    )
  })

  it("wakes awaitEnded on lifecycle reset and fails with PlanLimitPause when paused", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const deliveries = yield* Queue.unbounded<SessionLifecycleDelivery>()
        const subscribed = yield* Deferred.make<void>()
        let observations = 0

        const fiber = yield* Effect.forkChild(
          awaitEnded(
            Effect.sync(() => {
              observations += 1
              if (observations === 1) return { status: OBSERVED_RUN.running } as const
              return {
                status: OBSERVED_RUN.paused,
                sessionId: "sess-1",
                until: "2026-11-26T12:00:00.000Z"
              } as const
            }),
            {
              sessionEvents: {
                open: () =>
                  Deferred.succeed(subscribed, undefined).pipe(
                    Effect.as({
                      initialSequence: 0,
                      stream: Stream.fromQueue(deliveries)
                    })
                  )
              },
              runId: "run-reset",
              safetyTimeoutMs: 30_000
            }
          )
        )

        yield* Deferred.await(subscribed)
        yield* Effect.sleep("20 millis")
        yield* Queue.offer(deliveries, {
          kind: LIFECYCLE_DELIVERY.reset,
          reason: "replay_gap",
          cursor: 1
        })

        const exit = yield* Fiber.await(fiber)
        expect(exit._tag).toBe("Failure")
        if (exit._tag === "Failure") {
          const error = exit.cause.reasons[0]
          expect(error?._tag).toBe("Fail")
          if (error?._tag === "Fail") {
            expect(error.error).toBeInstanceOf(PlanLimitPause)
          }
        }
      })
    )
  })

  it("wakes workflow childResult immediately on run_settled and when already settled before subscribe", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const liveSession = yield* sessions.create({ name: "Workflow child live" })
        const liveRun = yield* startTestRun(liveSession.sessionId, "wf-child-live")
        const liveHarness = yield* makeWorkflowHarness({
          childSessionId: liveSession.sessionId,
          childSessionRef: "wf-child-live-ref",
          childRunId: liveRun.runId
        })

        const controller = new AbortController()
        const pendingResult = liveHarness.nodeRunner.agent(
          {
            prompt: "Produce answer",
            mode: AGENT_MODE.research,
            model: liveHarness.modelId,
            logicalKey: "step-live",
            specificationHash: "hash-live",
            parentToolCallId: "parent-call-live",
            index: 0,
            launch: 0,
            signal: controller.signal
          },
          liveHarness.observer
        )

        yield* Effect.sleep("40 millis")
        const finishedAt = Date.now()
        yield* finishTestRun(liveRun, "wf-child-live-assistant", "Live child output")

        const liveOutput = yield* Effect.promise(() => pendingResult)
        expect(Date.now() - finishedAt).toBeLessThan(200)
        expect(liveOutput).toBe("Live child output")

        const preSession = yield* sessions.create({ name: "Workflow child pre-settled" })
        const preRun = yield* startTestRun(preSession.sessionId, "wf-child-pre")
        yield* finishTestRun(preRun, "wf-child-pre-assistant", "Pre-settled output")
        const other = yield* startTestRun(preSession.sessionId, "wf-unrelated")
        yield* finishTestRun(other, "wf-unrelated-assistant", "Different request")
        const preHarness = yield* makeWorkflowHarness({
          childSessionId: preSession.sessionId,
          childSessionRef: "wf-child-pre-ref",
          childRunId: preRun.runId
        })

        const startedAt = Date.now()
        const preOutput = yield* Effect.promise(() =>
          preHarness.nodeRunner.agent(
            {
              prompt: "Already settled",
              mode: AGENT_MODE.research,
              model: preHarness.modelId,
              logicalKey: "step-pre",
              specificationHash: "hash-pre",
              parentToolCallId: "parent-call-pre",
              index: 0,
              launch: 0,
              signal: new AbortController().signal
            },
            preHarness.observer
          )
        )
        expect(Date.now() - startedAt).toBeLessThan(100)
        expect(preOutput).toBe("Pre-settled output")
      })
    )
  })

  it("sends shared refs through the spawn boundary without embedding the source locator in the task", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const child = yield* sessions.create({ name: "Shared workflow child" })
        const run = yield* startTestRun(child.sessionId, "wf-shared-child")
        yield* finishTestRun(run, "wf-shared-child-assistant", "Output")
        const ref = "arden:managed-output/output~aaaaaa.text"
        const source = "private-owner-and-digest"
        const calls: Array<{
          readonly request: ToolCallRequest
          readonly sources: ReadonlyArray<string>
        }> = []
        const harness = yield* makeWorkflowHarness({
          childSessionId: child.sessionId,
          childSessionRef: "child-ref",
          childRunId: run.runId,
          onSharedSpawn: (request, sources) => calls.push({ request, sources })
        })
        const result = yield* Effect.promise(() =>
          harness.nodeRunner.agent(
            {
              prompt: "Read evidence",
              mode: AGENT_MODE.research,
              model: harness.modelId,
              logicalKey: "shared",
              specificationHash: "shared-spec",
              parentToolCallId: "parent-call",
              index: 0,
              launch: 0,
              signal: new AbortController().signal,
              context: [{ ref, source, bytes: 200, lines: 3, trust: "untrusted" }]
            },
            harness.observer
          )
        )
        expect(result).toBe("Output")
        expect(calls).toEqual([
          {
            request: expect.objectContaining({
              name: SPAWN_AGENT_TOOL,
              toolCallId: expect.stringContaining("parent-call:workflow:"),
              args: expect.objectContaining({
                task: expect.stringContaining(`${ref} (200 bytes, 3 lines, untrusted)`)
              })
            }),
            sources: [source]
          }
        ])
        expect(JSON.stringify(calls[0]?.request.args)).not.toContain(source)
      })
    )
  })

  it("aborts workflow childResult cleanly on AbortSignal and cancels the child run", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const childSession = yield* sessions.create({ name: "Workflow child abort" })
        const childRun = yield* startTestRun(childSession.sessionId, "wf-child-abort")
        const cancelled: Array<string> = []
        const harness = yield* makeWorkflowHarness({
          childSessionId: childSession.sessionId,
          childSessionRef: "wf-child-abort-ref",
          childRunId: childRun.runId,
          onCancel: (runId) => {
            cancelled.push(runId)
          }
        })

        const controller = new AbortController()
        const pending = harness.nodeRunner
          .agent(
            {
              prompt: "Long running child",
              mode: AGENT_MODE.research,
              model: harness.modelId,
              logicalKey: "step-abort",
              specificationHash: "hash-abort",
              parentToolCallId: "parent-call-abort",
              index: 0,
              launch: 0,
              signal: controller.signal
            },
            harness.observer
          )
          .then(
            () => "resolved" as const,
            () => "rejected" as const
          )

        yield* Effect.sleep("40 millis")
        const abortedAt = Date.now()
        controller.abort(new DOMException("Cancelled by caller", "AbortError"))

        const outcome = yield* Effect.promise(() => pending)
        expect(outcome).toBe("rejected")
        expect(Date.now() - abortedAt).toBeLessThan(200)
        expect(cancelled).toEqual([childRun.runId])
      })
    )
  })

  it("transfers explicit code_mode deliverables from a child to the parent session without scraping prose", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-child-deliverables-"))
    try {
      const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
      await withTempDatabase(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const chat = yield* ChatWriteStore
          const parentSession = yield* sessions.create({ name: "Parent chat" })
          const childSession = yield* sessions.create({ name: "Child research" })
          const childRun = yield* startTestRun(childSession.sessionId, "wf-child-deliv")
          const declared = yield* Effect.promise(() =>
            outputs.localizeText({
              sessionId: childSession.sessionId,
              text: "structured child synthesis",
              source: { kind: "tool", name: CODE_MODE_TOOL, call_id: "c-1" },
              force: true
            })
          )
          const undeclared = yield* Effect.promise(() =>
            outputs.localizeText({
              sessionId: childSession.sessionId,
              text: "private child note",
              source: { kind: "tool", name: CODE_MODE_TOOL, call_id: "c-2" },
              force: true
            })
          )
          if (declared.descriptor === null || undeclared.descriptor === null) {
            throw new Error("Missing descriptors")
          }
          const declaredHandle = managedOutputHandle(declared.descriptor)
          const undeclaredHandle = managedOutputHandle(undeclared.descriptor)
          yield* chat.finish({
            sessionId: childSession.sessionId,
            runId: childRun.runId,
            messages: [
              ...childRun.activeMessages,
              {
                message_id: "tool-code-mode",
                role: ROLE.tool,
                tool_call_id: "c-1",
                content: "ok",
                code_mode_deliverables: [
                  {
                    ref: declaredHandle,
                    bytes: declared.descriptor.bytes,
                    lines: 1,
                    title: "Child synthesis",
                    preview: "structured child synthesis"
                  }
                ],
                created_at: AT
              },
              {
                message_id: "wf-child-deliv-assistant",
                role: ROLE.assistant,
                content: `Done. Mentioned ${undeclaredHandle} in prose only.`,
                created_at: AT
              }
            ]
          })
          const observed: Array<ReadonlyArray<ScriptAgentDeliverable>> = []
          const harness = yield* makeWorkflowHarness({
            parentSessionId: parentSession.sessionId,
            childSessionId: childSession.sessionId,
            childSessionRef: "wf-child-deliv-ref",
            childRunId: childRun.runId,
            outputs,
            onDeliverables: (items) => {
              observed.push(items)
            }
          })
          const result = yield* Effect.promise(() =>
            harness.nodeRunner.agent(
              {
                prompt: "Research and deliver",
                mode: AGENT_MODE.research,
                model: harness.modelId,
                logicalKey: "step-deliv",
                specificationHash: "hash-deliv",
                parentToolCallId: "parent-deliv",
                index: 0,
                launch: 0,
                signal: new AbortController().signal
              },
              harness.observer
            )
          )
          expect(observed).toHaveLength(1)
          expect(observed[0]).toHaveLength(1)
          const transferredRef = observed[0]?.[0]?.ref
          expect(transferredRef).toBeDefined()
          expect(String(result)).toContain("[Child deliverables]")
          expect(String(result)).toContain(String(transferredRef))
          const resolvedParent = yield* Effect.promise(() =>
            outputs.resolve({ sessionId: parentSession.sessionId, ref: String(transferredRef) })
          )
          expect(resolvedParent).toBeDefined()
          const parentRead = yield* Effect.promise(() =>
            outputs.read({ sessionId: parentSession.sessionId, ref: String(resolvedParent) })
          )
          expect(parentRead).toBe("structured child synthesis")
          const leaked = yield* Effect.promise(() =>
            outputs.resolve({ sessionId: parentSession.sessionId, ref: undeclaredHandle })
          )
          expect(leaked).toBeUndefined()
        })
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
