import {
  CACHE_TTL,
  MODEL_PROVIDER_PROTOCOL,
  ToolChoice,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { CONTEXT_LIMIT } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { DATA_LOCATION, ServerConfig, type ServerConfigShape } from "../src/config/service.js"
import type { AutomaticCompactionInput } from "../src/context/automatic-compaction.js"
import { ContextCompaction } from "../src/context/service.js"
import { ContextCompactionStore } from "../src/persistence/compaction/store.js"
import { ContextVmStore } from "../src/persistence/context-vm/store.js"
import { placeCollapsedBlocks } from "../src/persistence/context-vm/model.js"
import { ModelCatalog } from "../src/models/catalog.js"
import type { ModelHost } from "../src/models/host.js"
import { ModelProviderService } from "../src/models/provider.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { UsageStore } from "../src/persistence/usage/store.js"
import { Diagnostics, type DiagnosticsService } from "../src/runtime/diagnostics.js"
import { ALL_TOOLS_PROFILE } from "../src/tools/tool-profile.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import {
  appendMessages,
  generationOf,
  MODEL,
  seedChat,
  text,
  toolCall,
  toolResult,
  transcriptIds
} from "./context-vm-kit.js"
import { partialService } from "./kit.js"

const TRIGGER = 10_000
const SOFT = 8_000
const HARD = 12_000

const testConfig: ServerConfigShape = {
  hostname: "127.0.0.1",
  port: 0,
  version: "test",
  contextVmMode: "epoch",
  reactionWakeDelayMs: 0,
  data: { kind: DATA_LOCATION.ephemeral, managedOutputRoot: "/tmp" },
  sharedSkillRoots: [],
  commandSandbox: true,
  maxRunSteps: 20,
  memory: false,
  userFacing: true,
  toolProfile: ALL_TOOLS_PROFILE
}

const testHost: ModelHost = {
  models: [
    {
      id: MODEL,
      name: MODEL,
      provider: { id: "p", name: "P" },
      reasoningEfforts: ["low"],
      context: { hardLimit: 100_000, compactionTrigger: TRIGGER }
    }
  ],
  defaults: {
    chatModelId: MODEL,
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const gatedProvider = () => {
  const requests: Array<ModelProviderRequest> = []
  const { promise: gate, resolve: open } = Promise.withResolvers<void>()
  const waitForRequests = (count = 1) =>
    Effect.promise(async () => {
      await expect.poll(() => requests, { timeout: 5_000 }).toHaveLength(count)
    })
  const finished = Promise.withResolvers<void>()
  const finishSummary = Effect.promise(() => {
    open()
    return finished.promise
  }).pipe(Effect.timeout("5 seconds"))
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: async function* (request) {
      requests.push(request)
      const signal = request.signal
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal?.reason)
        if (signal?.aborted) return abort()
        signal?.addEventListener("abort", abort, { once: true })
        void gate.then(() => {
          signal?.removeEventListener("abort", abort)
          resolve()
        })
      })
      try {
        yield {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: "Short handoff of the early budget work.",
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 100, completion_tokens: 20 },
          model: request.model
        }
      } finally {
        setImmediate(finished.resolve)
      }
    }
  }
  return { provider, requests, open, waitForRequests, finishSummary }
}

const history = Array.from({ length: 12 }, (_, index) =>
  text(
    `m${index}`,
    index % 2 === 0 ? "user" : "assistant",
    `${index} ${"budget line ".repeat(150)}`
  )
)

const compactionLayer = (
  provider: ModelProvider,
  diagnostics: Array<Readonly<Record<string, unknown>>>
) =>
  ContextCompaction.layer.pipe(
    Layer.provide(Layer.succeed(ServerConfig, testConfig)),
    Layer.provide(
      Layer.succeed(
        Diagnostics,
        partialService<DiagnosticsService>("Diagnostics", {
          operational: (event) =>
            Effect.sync(() => {
              diagnostics.push({ ...event })
            })
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        UsageStore,
        partialService<UsageStore["Service"]>("UsageStore", { recordModelCall: () => Effect.void })
      )
    ),
    Layer.provide(ModelProviderService.layer({ provider, planMeters: () => false })),
    Layer.provide(
      Layer.succeed(
        ModelStore,
        partialService<ModelStore["Service"]>("ModelStore", {
          selection: () =>
            Effect.succeed({ modelId: MODEL, reasoningEffort: null, serviceTier: null }),
          contextBudget: (input) =>
            Effect.succeed({
              kind: CONTEXT_LIMIT.resolved,
              model: MODEL,
              hard_limit: 100_000,
              compaction_trigger: TRIGGER,
              input_tokens: input.inputTokens,
              message_count: input.messageCount
            })
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        ModelCatalog,
        partialService<ModelCatalog["Service"]>("ModelCatalog", {
          installed: () => makeSettingsRuntime(testHost)
        })
      )
    )
  )

const scenario = <A, E>(
  body: (input: {
    readonly sessionId: string
    readonly gated: ReturnType<typeof gatedProvider>
    readonly diagnostics: ReadonlyArray<Readonly<Record<string, unknown>>>
    readonly compaction: ContextCompaction["Service"]
    readonly automatic: (
      inputTokens: number,
      options?: Pick<AutomaticCompactionInput, "signal" | "requiredMessageIds" | "cacheOptions">
    ) => ReturnType<ContextCompaction["Service"]["automatic"]>
  }) => Effect.Effect<A, E, ContextCompaction | SqlClient.SqlClient | ContextVmStore>,
  raceArrival = false
) => {
  const gated = gatedProvider()
  const diagnostics: Array<Readonly<Record<string, unknown>>> = []
  return withTempDatabase(
    Effect.gen(function* () {
      const sessionId = yield* seedChat({ runId: "run-1" })
      yield* appendMessages(sessionId, history)
      const store = yield* ContextCompactionStore
      const sql = yield* SqlClient.SqlClient
      let injected = false
      const appendBeforeCommit = Effect.gen(function* () {
        if (injected) return
        injected = true
        yield* appendMessages(sessionId, [text("commit-race", "user", "Preserve this arrival")])
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
      const layer = compactionLayer(gated.provider, diagnostics).pipe(
        Layer.provide(
          Layer.succeed(ContextCompactionStore, {
            ...store,
            commit: (input) =>
              raceArrival
                ? Effect.andThen(appendBeforeCommit, store.commit(input))
                : store.commit(input)
          })
        )
      )
      return yield* Effect.gen(function* () {
        const compaction = yield* ContextCompaction
        const automatic = (
          inputTokens: number,
          options?: Pick<AutomaticCompactionInput, "signal" | "requiredMessageIds" | "cacheOptions">
        ) =>
          compaction.automatic({
            sessionId,
            runId: "run-1",
            inputTokens,
            overflow: false,
            pendingCallIds: new Set(),
            signal: new AbortController().signal,
            ...options
          } satisfies AutomaticCompactionInput)
        return yield* body({ sessionId, gated, diagnostics, automatic, compaction })
      }).pipe(Effect.provide(layer))
    })
  )
}

describe("in-flight compaction", () => {
  it("starts at the soft threshold, never blocks the run, and swaps at the next step keeping newer messages and open tool calls", async () => {
    await scenario(({ sessionId, gated, diagnostics, automatic }) =>
      Effect.gen(function* () {
        const before = yield* generationOf(sessionId)
        expect(yield* automatic(SOFT)).toMatchObject({ mode: "none" })
        yield* gated.waitForRequests()
        expect(yield* automatic(SOFT)).toMatchObject({ mode: "none" })
        expect(gated.requests).toHaveLength(1)

        yield* appendMessages(sessionId, [
          text("late-user", "user", "And the totals?"),
          toolCall("late-call", ["c-open"]),
          { ...toolResult("late-receipt", "c-open"), async_tool_launch: { call_id: "c-open" } }
        ])
        yield* gated.finishSummary

        const swapped = yield* automatic(SOFT)
        if (swapped.mode !== "async_inflight")
          throw new Error(`expected a swap, got ${swapped.mode}`)
        expect(swapped.blockingMs).toBeLessThan(250)
        const active = swapped.messages.map((message) => message.message_id)
        expect(swapped.messages[0]?.role).toBe(ROLE.handoff)
        expect(active.slice(-3)).toEqual(["late-user", "late-call", "late-receipt"])
        expect(active.slice(1)).toEqual(
          [
            ...history.map((message) => message.message_id),
            "late-user",
            "late-call",
            "late-receipt"
          ].slice(-(active.length - 1))
        )
        expect(yield* generationOf(sessionId)).toBe((before ?? 0) + 1)
        expect(yield* transcriptIds(sessionId)).toEqual([
          ...history.map((message) => message.message_id),
          "late-user",
          "late-call",
          "late-receipt",
          active[0]
        ])
        expect(gated.requests).toHaveLength(1)
        expect(
          diagnostics.map((event) => [event["code"], event["outcome"], event["mode"]])
        ).toEqual([
          ["context.compaction", "launched", "none"],
          ["context.compaction", "swapped", "async_inflight"]
        ])
      })
    )
  })

  it("discards a finished summary when the context generation moved on", async () => {
    await scenario(({ sessionId, gated, diagnostics, automatic }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* automatic(SOFT)
        yield* gated.waitForRequests()
        yield* sql`UPDATE sessions SET context_generation = context_generation + 1
          WHERE session_id = ${sessionId}`
        yield* gated.finishSummary
        expect(yield* automatic(SOFT)).toMatchObject({ mode: "none" })
        expect(yield* transcriptIds(sessionId)).toEqual(
          history.map((message) => message.message_id)
        )
        expect(diagnostics.map((event) => [event["outcome"], event["reason"]])).toEqual([
          ["launched", undefined],
          ["stale", "context generation changed"],
          ["launched", undefined]
        ])
      })
    )
  })

  it("waits for the running summary at the hard threshold instead of starting a second one", async () => {
    await scenario(({ gated, automatic }) =>
      Effect.gen(function* () {
        yield* automatic(SOFT)
        yield* gated.waitForRequests()
        const pending = Effect.runPromise(
          Effect.gen(function* () {
            yield* Effect.sleep("40 millis")
            gated.open()
          })
        )
        const result = yield* automatic(HARD)
        yield* Effect.promise(() => pending)
        if (result.mode !== "sync_blocking")
          throw new Error(`expected a blocking swap, got ${result.mode}`)
        expect(result.messages[0]?.role).toBe(ROLE.handoff)
        expect(result.blockingMs).toBeGreaterThanOrEqual(30)
        expect(gated.requests).toHaveLength(1)
      })
    )
  })

  it("reuses the finished summary when a durable arrival wins the commit race", async () => {
    await scenario(
      ({ gated, automatic }) =>
        Effect.gen(function* () {
          yield* automatic(SOFT)
          yield* gated.waitForRequests()
          yield* gated.finishSummary
          const result = yield* automatic(SOFT)
          if (result.mode !== "async_inflight")
            throw new Error(`expected a rebased commit, got ${result.mode}`)
          expect(result.messages.at(-1)?.message_id).toBe("commit-race")
          expect(gated.requests).toHaveLength(1)
        }),
      true
    )
  })

  it("cancels without leaving a job or committing a canceled summary", async () => {
    await scenario(({ sessionId, gated, automatic }) =>
      Effect.gen(function* () {
        const controller = new AbortController()
        yield* automatic(SOFT, { signal: controller.signal })
        yield* gated.waitForRequests()
        controller.abort()
        expect(yield* automatic(HARD, { signal: controller.signal })).toMatchObject({
          mode: "none"
        })
        expect(gated.requests[0]?.signal?.aborted).toBe(true)
        expect(yield* transcriptIds(sessionId)).toEqual(
          history.map((message) => message.message_id)
        )
        yield* automatic(SOFT)
        yield* gated.waitForRequests(2)
        gated.open()
      })
    )
  })

  it("deduplicates simultaneous hard-threshold calls and waits for uncheckpointed history", async () => {
    await scenario(({ sessionId, gated, automatic }) =>
      Effect.gen(function* () {
        const requiredMessageIds = ["runtime-arrival"]
        expect(
          yield* automatic(HARD, { signal: new AbortController().signal, requiredMessageIds })
        ).toMatchObject({ mode: "none" })
        expect(gated.requests).toHaveLength(0)
        yield* appendMessages(sessionId, [text("runtime-arrival", "user", "Do not lose me")])
        const cacheOptions = { cacheTtl: CACHE_TTL.long, cacheScope: sessionId }
        const requests = Effect.runPromise(
          Effect.all(
            [
              automatic(HARD, { signal: new AbortController().signal, cacheOptions }),
              automatic(HARD)
            ],
            { concurrency: "unbounded" }
          )
        )
        yield* gated.waitForRequests()
        expect(gated.requests).toMatchObject([cacheOptions])
        gated.open()
        const results = yield* Effect.promise(() => requests)
        expect(results.map((result) => result.mode)).toEqual(["sync_blocking", "none"])
      })
    )
  })

  it("discards in-flight work after a VM edit and excludes tombstones from the replacement request", async () => {
    await scenario(({ sessionId, gated, diagnostics, automatic, compaction }) =>
      Effect.gen(function* () {
        const vm = yield* ContextVmStore
        const original = history[0]
        if (original === undefined) throw new Error("missing history")
        const cached: ModelProviderRequest = {
          model: MODEL,
          cacheTtl: CACHE_TTL.long,
          cacheScope: sessionId,
          messages: [
            { role: ROLE.user, message_id: original.message_id, content: "EXCLUDE-TOMBSTONE" },
            { role: ROLE.assistant, message_id: "m1", content: "older reply", tool_calls: [] },
            ...history.slice(2).map((message) =>
              message.role === ROLE.user
                ? ({
                    role: ROLE.user,
                    message_id: message.message_id,
                    content: "rest of history"
                  } as const)
                : ({
                    role: ROLE.assistant,
                    message_id: message.message_id,
                    content: "rest of history",
                    tool_calls: []
                  } as const)
            )
          ],
          tools: [],
          toolChoice: ToolChoice.AUTO,
          renderInteraction: () => ""
        }
        compaction.rememberRequest({
          sessionId,
          provider: gated.provider,
          request: cached,
          response: {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: "end",
              tool_calls: null,
              reasoning_content: null
            },
            finish_reason: "stop",
            model: MODEL,
            usage: { prompt_tokens: SOFT, completion_tokens: 5 }
          }
        })
        yield* automatic(SOFT)
        yield* gated.waitForRequests()
        expect(gated.requests[0]).toMatchObject({ cacheTtl: CACHE_TTL.long, cacheScope: sessionId })
        expect(JSON.stringify(gated.requests[0]?.messages)).toContain("EXCLUDE-TOMBSTONE")
        yield* vm.drop({ sessionId, blockId: original.message_id })
        yield* vm.collapse({
          sessionId,
          collapseId: "late-collapse",
          blockIds: ["m10"],
          summary: "Condensed latest question"
        })
        yield* vm.collapse({
          sessionId,
          collapseId: "early-collapse",
          blockIds: ["m2"],
          summary: "Condensed earlier question"
        })
        yield* gated.finishSummary
        const result = yield* automatic(HARD)
        expect(result).toMatchObject({ mode: "sync_blocking" })
        expect(
          diagnostics.some((event) => event["reason"] === "pending context edits changed")
        ).toBe(true)
        expect(gated.requests).toHaveLength(2)
        expect(gated.requests[1]).toMatchObject({ cacheTtl: CACHE_TTL.long, cacheScope: sessionId })
        const serialized = JSON.stringify(gated.requests[1]?.messages)
        expect(serialized).not.toContain("EXCLUDE-TOMBSTONE")
        expect(serialized).not.toContain(String(original.content).slice(0, 120))
        if (result.mode === "none") throw new Error("expected compaction")
        expect(result.messages.map((message) => message.message_id)).toContain(
          "context-vm:late-collapse"
        )
        expect(result.messages.map((message) => message.message_id)).not.toContain(
          original.message_id
        )
        expect(
          placeCollapsedBlocks(result.messages)
            .slice(1)
            .map((message) => message.message_id)
        ).toEqual(["context-vm:early-collapse", "context-vm:late-collapse", "m11"])
        expect(yield* transcriptIds(sessionId)).toContain(original.message_id)
        expect(yield* vm.state({ sessionId, defaultMode: "epoch" })).toMatchObject({
          tombstones: [],
          collapses: []
        })
      })
    )
  })

  it("rebases and swaps in-flight compaction when a new message arrives alongside an unchanged pending collapse", async () => {
    await scenario(({ sessionId, gated, diagnostics, automatic }) =>
      Effect.gen(function* () {
        const vm = yield* ContextVmStore
        yield* vm.collapse({
          sessionId,
          collapseId: "tail-collapse",
          blockIds: ["m10"],
          summary: "Condensed latest question"
        })
        expect(yield* automatic(SOFT)).toMatchObject({ mode: "none" })
        yield* gated.waitForRequests()

        yield* appendMessages(sessionId, [text("late-user", "user", "Keep going")])
        yield* gated.finishSummary

        const swapped = yield* automatic(SOFT)
        expect(swapped).toMatchObject({ mode: "async_inflight" })
        expect(gated.requests).toHaveLength(1)
        expect(diagnostics.some((event) => event["outcome"] === "stale")).toBe(false)
        if (swapped.mode === "none") throw new Error("expected compaction")
        expect(swapped.messages.map((message) => message.message_id)).toContain("late-user")
        expect(swapped.messages.map((message) => message.message_id)).toContain(
          "context-vm:tail-collapse"
        )
      })
    )
  })
})
