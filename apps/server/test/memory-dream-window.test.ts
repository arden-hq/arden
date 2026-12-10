import { StopReason } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import {
  makeMemoryDreamRunner,
  memoryDreamHandler
} from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import { makeHandlerItemRunner } from "../src/automations/system.js"
import { mapWriteError } from "../src/chat/message-errors.js"
import { automationRequestHash, makeAutomationMessage, receipt } from "../src/chat/message-input.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationHandlerItems } from "../src/persistence/automations/handler-items.js"
import { MEMORY_DREAM_AUTOMATION_ID } from "../src/persistence/automations/model.js"
import {
  AUTOMATION_BLOCKED_KIND,
  AutomationQueue,
  OBSERVED_RUN
} from "../src/persistence/automations/queue.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"
import { ReaderPositions } from "../src/persistence/reader-position.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { resumeAutomation } from "../src/persistence/sqlite/automation-auto-pause.js"
import { iso } from "../src/runtime/clock.js"
import { claimAll } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const HOUR_MS = 60 * 60 * 1_000
const DAY_MS = 24 * HOUR_MS
const SAFETY_MARGIN_MS = 1_000

const insertChat = (
  sql: SqlClient.SqlClient,
  input: {
    readonly id: string
    readonly ref: string
    readonly name: string
    readonly lastActivity: string
    readonly messageCount?: number
    readonly originAutomationId?: string | null
    readonly archivedAt?: string | null
  }
) =>
  sql`INSERT INTO sessions (
      session_id, public_ref, started_at, last_activity, name,
      visible_message_count, session_type, origin_automation_id, archived_at
    ) VALUES (
      ${input.id}, ${input.ref}, ${input.lastActivity}, ${input.lastActivity}, ${input.name},
      ${input.messageCount ?? 4}, 'chat', ${input.originAutomationId ?? null}, ${input.archivedAt ?? null}
    )`

const seedAndClaimDream = (leasedAt: number) =>
  Effect.gen(function* () {
    const catalog = yield* AutomationCatalog
    const queue = yield* AutomationQueue
    yield* catalog.seedSystemAutomations([memoryDreamHandler.spec])
    expect(yield* queue.requestRun(MEMORY_DREAM_AUTOMATION_ID)).toBe(true)
    const leases = yield* claimAll("dream-test", leasedAt)
    const lease = leases.find((entry) => entry.payload.automationId === MEMORY_DREAM_AUTOMATION_ID)
    expect(lease).toBeDefined()
    if (lease === undefined) throw new Error("Expected leased Memory Dream job")
    return lease
  })

type SimulatedOutcome =
  | { readonly kind: "completed"; readonly text?: string; readonly stopReason?: StopReason }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "failed"; readonly error: string }

const makeRealDreamItemRunner = (outcomeOf: (prompt: string) => SimulatedOutcome) =>
  Effect.gen(function* () {
    const chat = yield* ChatWriteStore
    const queue = yield* AutomationQueue
    const handlerItems = yield* AutomationHandlerItems
    const prompts: Array<string> = []

    const runItem = makeHandlerItemRunner({
      handlerItems,
      chat: {
        startAutomation: (input) =>
          Effect.gen(function* () {
            prompts.push(input.prompt)
            const outcome = outcomeOf(input.prompt)
            const message = yield* makeAutomationMessage(input)
            const assistantMessageId = `${input.clientId}-answer`
            const startedRun = yield* chat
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
            if (startedRun._tag !== CHAT_WRITE_START.started)
              return receipt(
                input,
                startedRun.runId,
                startedRun._tag === CHAT_WRITE_START.existing ? startedRun.status : "queued"
              )
            const stamp = iso(Date.now())
            if (outcome.kind === "failed") {
              yield* chat
                .fail({
                  runId: startedRun.runId,
                  code: "runner_error",
                  message: outcome.error
                })
                .pipe(Effect.mapError(mapWriteError))
            } else {
              yield* chat
                .finish({
                  runId: startedRun.runId,
                  ...(outcome.kind === "completed" && outcome.stopReason !== undefined
                    ? { stopReason: outcome.stopReason }
                    : {}),
                  messages: [
                    ...startedRun.activeMessages,
                    {
                      message_id: assistantMessageId,
                      role: ROLE.assistant,
                      content:
                        outcome.kind === "blocked" ? outcome.reason : (outcome.text ?? "Done."),
                      created_at: stamp
                    }
                  ]
                })
                .pipe(Effect.mapError(mapWriteError))
              if (outcome.kind === "blocked") {
                yield* queue
                  .reportBlocked({
                    sessionId: input.sessionId,
                    chatRunId: startedRun.runId,
                    report: {
                      kind: AUTOMATION_BLOCKED_KIND.dependency,
                      reason: outcome.reason
                    }
                  })
                  .pipe(Effect.orDie)
              }
            }
            return receipt(input, startedRun.runId, "running")
          })
      },
      awaitRun: (runId) =>
        queue.observeChatRun(runId).pipe(
          Effect.mapError((cause) => new Error(cause.message)),
          Effect.flatMap((observed) => {
            if (
              observed === null ||
              observed.status === OBSERVED_RUN.running ||
              observed.status === OBSERVED_RUN.paused
            ) {
              return Effect.fail(new Error(`Expected settled Chat Run ${runId}`))
            }
            return Effect.succeed(observed)
          })
        )
    })

    return { runItem, prompts }
  })

describe("Memory Dream incremental consolidation windows", () => {
  it("writes nothing on cold no_input and picks up chats committed at lease time on the next run", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const queue = yield* AutomationQueue
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        const leasedAt = Date.now()
        yield* insertChat(sql, {
          id: "s-auto",
          ref: "auto~000001",
          name: "Nightly Capture",
          lastActivity: iso(leasedAt - 2 * HOUR_MS),
          originAutomationId: "builtin-memory-capture"
        })
        yield* insertChat(sql, {
          id: "s-empty",
          ref: "empty~000001",
          name: "Blank Tab",
          lastActivity: iso(leasedAt - HOUR_MS),
          messageCount: 0
        })
        yield* insertChat(sql, {
          id: "s-old",
          ref: "old~000001",
          name: "Old Chat",
          lastActivity: iso(leasedAt - 30 * DAY_MS)
        })

        const lease = yield* seedAndClaimDream(leasedAt)
        const { runItem, prompts } = yield* makeRealDreamItemRunner(() => ({ kind: "completed" }))

        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem
        })
        const result = yield* runner(renderAutomationJob(lease))
        yield* Effect.promise(async () =>
          queue.jobs.complete({ ...lease, completedAt: leasedAt + 100, result })
        )
        expect(result).toMatchObject({ status: "ended", outcome: "no_input", chatRunId: null })
        expect(prompts).toHaveLength(0)
        expect((yield* Effect.flip(memoryDream.read())).reason).toBe("missing")

        yield* insertChat(sql, {
          id: "s-race",
          ref: "race~000001",
          name: "Committed At Lease Time",
          lastActivity: iso(leasedAt)
        })
        const nextLeaseAt = leasedAt + 5_000
        expect(yield* queue.requestRun(MEMORY_DREAM_AUTOMATION_ID)).toBe(true)
        const nextLeases = yield* claimAll("dream-test", nextLeaseAt)
        const nextLease = nextLeases.find(
          (entry) => entry.payload.automationId === MEMORY_DREAM_AUTOMATION_ID
        )
        if (nextLease === undefined) throw new Error("Expected second Memory Dream lease")
        const nextResult = yield* runner(renderAutomationJob(nextLease))
        expect(nextResult).toMatchObject({ status: "ended", outcome: "finished" })
        expect(prompts).toHaveLength(1)
        expect(prompts[0]).toContain("race~000001")
        expect(yield* memoryDream.read()).toBe(iso(leasedAt))
      })
    )
  })

  it("lists owner chats oldest-first in the prompt and advances the cursor to the newest reviewed chat", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        const leasedAt = Date.now()
        const secondAt = iso(leasedAt - 2 * HOUR_MS)
        yield* insertChat(sql, {
          id: "s-2",
          ref: "chat-two~000002",
          name: "Second Chat",
          lastActivity: secondAt
        })
        yield* insertChat(sql, {
          id: "s-1",
          ref: "chat-one~000001",
          name: "First Chat",
          lastActivity: iso(leasedAt - 2 * DAY_MS),
          archivedAt: iso(leasedAt - DAY_MS)
        })
        yield* insertChat(sql, {
          id: "s-auto",
          ref: "auto~000003",
          name: "Automation Chat",
          lastActivity: iso(leasedAt - HOUR_MS),
          originAutomationId: MEMORY_DREAM_AUTOMATION_ID
        })

        const lease = yield* seedAndClaimDream(leasedAt)
        const { runItem, prompts } = yield* makeRealDreamItemRunner(() => ({ kind: "completed" }))

        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "finished" })
        expect(prompts).toHaveLength(1)
        const prompt = prompts[0] ?? ""
        expect(prompt).toContain("## Consolidation window")
        expect(prompt).toContain("chat-one~000001")
        expect(prompt).toContain("chat-two~000002")
        expect(prompt).not.toContain("auto~000003")
        expect(prompt.indexOf("chat-one~000001")).toBeLessThan(prompt.indexOf("chat-two~000002"))
        expect(yield* memoryDream.read()).toBe(secondAt)
      })
    )
  })

  it("splits large backlogs into capped oldest-first windows without dropping tied timestamps", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        const leasedAt = Date.now()
        const baseMs = leasedAt - DAY_MS
        for (let index = 0; index < 7; index += 1) {
          const offsetMinutes = index === 3 ? 2 : index
          yield* insertChat(sql, {
            id: `s-${String(index).padStart(2, "0")}`,
            ref: `chat-${index}~00000${index}`,
            name: `Chat ${index}`,
            lastActivity: iso(baseMs + offsetMinutes * 60_000)
          })
        }

        const lease = yield* seedAndClaimDream(leasedAt)
        const { runItem, prompts } = yield* makeRealDreamItemRunner(() => ({ kind: "completed" }))

        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem,
          maxSessionsPerItem: 3,
          maxItemsPerRun: 2
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "finished" })
        expect(prompts).toHaveLength(2)
        const batch1 = prompts[0]?.match(/chat-\d+~00000\d/gu) ?? []
        const batch2 = prompts[1]?.match(/chat-\d+~00000\d/gu) ?? []
        expect(batch1).toEqual(["chat-0~000000", "chat-1~000001", "chat-2~000002", "chat-3~000003"])
        expect(batch2).toEqual(["chat-4~000004", "chat-5~000005", "chat-6~000006"])
        expect(yield* memoryDream.read()).toBe(iso(baseMs + 6 * 60_000))
      })
    )
  })

  it("does not advance the cursor when a run hits max_iterations", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        const leasedAt = Date.now()
        const chatAt = iso(leasedAt - 2 * HOUR_MS)
        yield* insertChat(sql, {
          id: "s-1",
          ref: "chat-one~000001",
          name: "Huge Chat",
          lastActivity: chatAt
        })

        const lease = yield* seedAndClaimDream(leasedAt)
        const { runItem } = yield* makeRealDreamItemRunner(() => ({
          kind: "completed",
          stopReason: StopReason.MAX_ITERATIONS
        }))

        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "failed" })
        expect(yield* memoryDream.read()).toBe(
          `${iso(leasedAt - SAFETY_MARGIN_MS - 7 * DAY_MS)}..${chatAt}`
        )
      })
    )
  })

  it("preserves the frozen cursor on persisted blocked runs and clears it on restart", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        const leasedAt = Date.now()
        const chatAt = iso(leasedAt - 2 * HOUR_MS)
        yield* insertChat(sql, {
          id: "s-1",
          ref: "chat-one~000001",
          name: "Important Chat",
          lastActivity: chatAt
        })

        const lease = yield* seedAndClaimDream(leasedAt)
        const { runItem } = yield* makeRealDreamItemRunner(() => ({
          kind: "blocked",
          reason: "Write conflict"
        }))

        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "blocked" })
        expect(yield* memoryDream.read()).toBe(
          `${iso(leasedAt - SAFETY_MARGIN_MS - 7 * DAY_MS)}..${chatAt}`
        )

        yield* resumeAutomation({
          sql,
          automationId: MEMORY_DREAM_AUTOMATION_ID,
          nextRunAt: null
        })
        const afterReset = yield* Effect.flip(memoryDream.read())
        expect(afterReset.reason).toBe("missing")
      })
    )
  })

  it("freezes a failing batch across retries so new chats neither reset its streak nor get skipped with it", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const queue = yield* AutomationQueue
        const catalog = yield* AutomationCatalog
        const sessions = yield* SessionStore
        const handlerItems = yield* AutomationHandlerItems
        const { memoryDream } = yield* ReaderPositions

        yield* catalog.seedSystemAutomations([memoryDreamHandler.spec])
        const baseNow = Date.now()
        const chatOneAt = iso(baseNow - 4 * HOUR_MS)
        yield* insertChat(sql, {
          id: "s-1",
          ref: "chat-one~000001",
          name: "Poison Chat",
          lastActivity: chatOneAt
        })

        const { runItem, prompts } = yield* makeRealDreamItemRunner((prompt) =>
          prompt.includes("chat-one~000001")
            ? { kind: "failed", error: "poison chat crashed" }
            : { kind: "completed" }
        )
        const runner = makeMemoryDreamRunner({
          sessions,
          position: memoryDream,
          handlerItems,
          runItem
        })

        const runAttempt = (leasedAt: number) =>
          Effect.gen(function* () {
            expect(yield* queue.requestRun(MEMORY_DREAM_AUTOMATION_ID)).toBe(true)
            const leases = yield* claimAll("dream-test", leasedAt)
            const lease = leases.find(
              (entry) => entry.payload.automationId === MEMORY_DREAM_AUTOMATION_ID
            )
            if (lease === undefined) throw new Error("Expected leased Memory Dream job")
            const res = yield* runner(renderAutomationJob(lease))
            yield* Effect.promise(async () =>
              queue.jobs.complete({ ...lease, completedAt: leasedAt + 100, result: res })
            )
            return { outcome: res.outcome, error: res.error, cursor: yield* memoryDream.read() }
          })

        const frozenCursor = `${iso(baseNow - SAFETY_MARGIN_MS - 7 * DAY_MS)}..${chatOneAt}`

        const first = yield* runAttempt(baseNow)
        expect(first.cursor).toBe(frozenCursor)

        const chatTwoAt = iso(baseNow - 2 * HOUR_MS)
        yield* insertChat(sql, {
          id: "s-2",
          ref: "chat-two~000002",
          name: "Night Two Chat",
          lastActivity: chatTwoAt
        })
        const second = yield* runAttempt(baseNow + 1_000)
        expect(second.cursor).toBe(frozenCursor)
        expect(prompts.at(-1)).toContain("chat-one~000001")
        expect(prompts.at(-1)).not.toContain("chat-two~000002")

        const chatThreeAt = iso(baseNow - HOUR_MS)
        yield* insertChat(sql, {
          id: "s-3",
          ref: "chat-three~000003",
          name: "Night Three Chat",
          lastActivity: chatThreeAt
        })
        const third = yield* runAttempt(baseNow + 2_000)
        expect(third.cursor).toBe(chatOneAt)
        expect(third.error).toContain("Memory Dream skipped")
        expect(prompts.at(-1)).toContain("chat-one~000001")
        expect(prompts.at(-1)).not.toContain("chat-two~000002")

        const fourth = yield* runAttempt(baseNow + 3_000)
        expect(fourth.outcome).toBe("finished")
        expect(fourth.cursor).toBe(chatThreeAt)
        expect(prompts.at(-1)).toContain("chat-two~000002")
        expect(prompts.at(-1)).toContain("chat-three~000003")
        expect(prompts.at(-1)).not.toContain("chat-one~000001")
      })
    )
  })
})
