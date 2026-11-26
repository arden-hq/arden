import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CANONICAL_HISTORY_RESULT,
  MODEL_PROVIDER_PROTOCOL,
  ToolChoice,
  type CanonicalHistoryContext,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { DEFAULT_INTELLIGENCE_SETTINGS, DEFAULT_LIMIT_SETTINGS } from "@arden-hq/protocol/settings"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { DATA_LOCATION, ServerConfig, type ServerConfigShape } from "../src/config/service.js"
import { makeCompactionStep } from "../src/chat/loop-runner-middleware.js"
import {
  LOOP_COMPACTION_RESULT,
  type LoopChatCompactionResult
} from "../src/chat/loop-runner-options.js"
import type { ChatRunnerInput } from "../src/chat/runner-contract.js"
import { handoffContent } from "../src/context/handoff.js"
import {
  IdleCompactionQueue,
  type IdleCompactionDecision,
  type IdleCompactionRequest
} from "../src/context/idle-queue.js"
import { ContextCompaction } from "../src/context/service.js"
import { summarizeContext } from "../src/context/summarizer.js"
import { ModelCatalog } from "../src/models/catalog.js"
import type { ModelHost } from "../src/models/host.js"
import type { PlanLimitsSource } from "../src/models/plan-limits.js"
import { ModelProviderService } from "../src/models/provider.js"
import { ContextCompactionStore } from "../src/persistence/compaction/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { IntelligenceSettingsStore, LimitSettingsStore } from "../src/persistence/settings/store.js"
import { UsageStore } from "../src/persistence/usage/store.js"
import { PROMPTS } from "../src/prompts/catalog.js"
import { Diagnostics } from "../src/runtime/diagnostics.js"
import { partialService } from "./kit.js"

const recordingProvider = (responses: ReadonlyArray<string | Error>) => {
  const requests: Array<ModelProviderRequest> = []
  let index = 0
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      requests.push(request)
      const next = responses[Math.min(index, responses.length - 1)]
      index += 1
      if (next instanceof Error) throw next
      return [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: next ?? "",
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 100, completion_tokens: 50 },
          model: request.model
        }
      ]
    }
  }
  return { requests, provider }
}

const makeCachedRequest = (model: string): ModelProviderRequest => ({
  model,
  messages: [
    { role: ROLE.system, content: "Chat system prompt" },
    { role: ROLE.user, content: "Earlier user message" },
    { role: ROLE.assistant, content: "Earlier assistant reply" }
  ],
  tools: [],
  deferredTools: [],
  toolChoice: ToolChoice.AUTO,
  cacheScope: "tree-1",
  renderInteraction: () => ""
})

const makeIdleRequest = (
  provider: ModelProvider,
  model: string,
  sessionId = "session-1"
): IdleCompactionRequest => ({
  sessionId,
  provider,
  startedAt: Date.now(),
  request: makeCachedRequest(model),
  response: {
    _tag: "Completed",
    message: {
      role: ROLE.assistant,
      content: "Final reply",
      tool_calls: null,
      reasoning_content: null
    },
    finish_reason: "stop",
    usage: { prompt_tokens: 10_000, cache_read_tokens: 60_000, completion_tokens: 200 },
    model
  }
})

const testHost = (modelId: string): ModelHost => ({
  models: [
    {
      id: modelId,
      name: modelId,
      provider: { id: "p", name: "P" },
      reasoningEfforts: ["none"],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: modelId,
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
})

const testConfig: ServerConfigShape = {
  hostname: "127.0.0.1",
  port: 0,
  version: "test",
  idleCompactionAfterMs: 60_000,
  data: { kind: DATA_LOCATION.ephemeral, managedOutputRoot: "/tmp" },
  sharedSkillRoots: [],
  commandSandbox: true,
  maxRunSteps: 20,
  memory: false,
  userFacing: true
}

const dummyPlanLimits: PlanLimitsSource = {
  latest: () => ({
    observedAt: Date.now(),
    windows: [{ id: "5h", label: "5h", usedPercent: 10, resetsAt: Date.now() + 3_600_000 }]
  }),
  refresh: async () => ({
    observedAt: Date.now(),
    windows: [{ id: "5h", label: "5h", usedPercent: 10, resetsAt: Date.now() + 3_600_000 }]
  })
}

const makeIdleLayer = (options: {
  readonly provider: ModelProvider
  readonly modelId: string
  readonly planLimits?: PlanLimitsSource | undefined
  readonly planMeters: (modelId: string) => boolean
  readonly onDiagnostic: (event: unknown) => void
}) =>
  ContextCompaction.layer.pipe(
    Layer.provide(Layer.succeed(ServerConfig, testConfig)),
    Layer.provide(
      Layer.succeed(
        Diagnostics,
        partialService<Diagnostics["Service"]>("Diagnostics", {
          operational: (event) =>
            Effect.sync(() => {
              options.onDiagnostic(event)
            })
        })
      )
    ),
    Layer.provide(
      ModelProviderService.layer({
        provider: options.provider,
        ...(options.planLimits === undefined ? {} : { planLimits: options.planLimits }),
        planMeters: options.planMeters
      })
    ),
    Layer.provide(
      Layer.succeed(
        ContextCompactionStore,
        partialService<ContextCompactionStore["Service"]>("ContextCompactionStore", {})
      )
    ),
    Layer.provide(
      Layer.succeed(ModelStore, partialService<ModelStore["Service"]>("ModelStore", {}))
    ),
    Layer.provide(
      Layer.succeed(
        ModelCatalog,
        partialService<ModelCatalog["Service"]>("ModelCatalog", {
          installed: () => makeSettingsRuntime(testHost(options.modelId))
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        IntelligenceSettingsStore,
        partialService<IntelligenceSettingsStore["Service"]>("IntelligenceSettingsStore", {
          settings: () => Effect.succeed(DEFAULT_INTELLIGENCE_SETTINGS)
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        LimitSettingsStore,
        partialService<LimitSettingsStore["Service"]>("LimitSettingsStore", {
          settings: () => Effect.succeed(DEFAULT_LIMIT_SETTINGS)
        })
      )
    ),
    Layer.provide(
      Layer.succeed(ChatEventStore, partialService<ChatEventStore["Service"]>("ChatEventStore", {}))
    ),
    Layer.provide(
      Layer.succeed(UsageStore, partialService<UsageStore["Service"]>("UsageStore", {}))
    )
  )

const dummyRunnerInput = (signal = new AbortController().signal): ChatRunnerInput =>
  partialService<ChatRunnerInput>("ChatRunnerInput", {
    sessionId: "s-1",
    runId: "r-1",
    turnId: "t-1",
    reasoningEffort: null,
    signal
  })

const dummyCanonicalContext = (
  step: number,
  options: { readonly contextOverflow?: true } = {}
): CanonicalHistoryContext => ({
  step,
  messages: [
    { role: ROLE.system, content: "system" },
    { role: ROLE.user, content: "hello" }
  ],
  model: "test-model",
  toolChoice: ToolChoice.AUTO,
  previousResponse: null,
  ...(options.contextOverflow === true ? { contextOverflow: true as const } : {})
})

describe("I-06 compaction fixes: summarizer, idle eligibility, and retryable middleware", () => {
  it("converts token budget to character budget using HANDOFF_BYTES_PER_TOKEN", async () => {
    const model = recordingProvider(["Concise handoff."])
    await summarizeContext({
      provider: model.provider,
      model: "m",
      reasoningEffort: "none",
      sessionRef: "chat-1",
      sourceText: "a".repeat(30_000),
      contextWindow: 10_000,
      maxOutputTokens: 1_000,
      outputCap: undefined,
      onResponse: () => undefined
    })
    const source = model.requests[0]?.messages[1]?.content
    expect(typeof source === "string" ? source.length : 0).toBe((10_000 - 1_000 - 2_000) * 3)
  })

  it("keeps 15k source text intact inside a 10k-token window without premature omission", async () => {
    const model = recordingProvider(["Concise handoff."])
    const sourceText = "b".repeat(15_000)
    await summarizeContext({
      provider: model.provider,
      model: "m",
      reasoningEffort: "none",
      sessionRef: "chat-1",
      sourceText,
      contextWindow: 10_000,
      maxOutputTokens: 1_000,
      outputCap: undefined,
      onResponse: () => undefined
    })
    expect(model.requests[0]?.messages[1]?.content).toBe(sourceText)
  })

  it("sends PROMPTS.compaction once on standalone and targets summaryBytes / 6 words", async () => {
    const model = recordingProvider(["Concise handoff."])
    const maxOutputTokens = 1_500
    await summarizeContext({
      provider: model.provider,
      model: "m",
      reasoningEffort: "none",
      sessionRef: "chat-1",
      sourceText: "user: hello\n\nassistant: hi",
      contextWindow: 32_000,
      maxOutputTokens,
      outputCap: undefined,
      onResponse: () => undefined
    })
    const request = model.requests[0]
    expect(String(request?.messages[0]?.content ?? "")).toContain(PROMPTS.compaction)
    const instruction = String(request?.messages[2]?.content ?? "")
    expect(instruction).not.toContain(PROMPTS.compaction)
    const summaryBytes =
      maxOutputTokens * 3 - Buffer.byteLength(handoffContent({ sessionRef: "chat-1", summary: "" }))
    expect(instruction).toContain(`targeting at most ${Math.floor(summaryBytes / 6)} words`)
  })

  it("includes PROMPTS.compaction on cachedRequest and omits it on standalone fallback", async () => {
    const model = recordingProvider([new Error("cache miss"), "Fallback handoff."])
    await summarizeContext({
      provider: model.provider,
      model: "m",
      reasoningEffort: "none",
      sessionRef: "chat-1",
      sourceText: "user: hello\n\nassistant: hi",
      contextWindow: 32_000,
      maxOutputTokens: 1_500,
      outputCap: undefined,
      cachedRequest: makeCachedRequest("m"),
      onResponse: () => undefined
    })
    expect(model.requests).toHaveLength(2)
    expect(String(model.requests[0]?.messages.at(-1)?.content ?? "")).toContain(PROMPTS.compaction)
    expect(String(model.requests[1]?.messages[0]?.content ?? "")).toContain(PROMPTS.compaction)
    expect(String(model.requests[1]?.messages.at(-1)?.content ?? "")).not.toContain(
      PROMPTS.compaction
    )
  })

  it("does not duplicate PROMPTS.compaction during standalone length-rewrite pass", async () => {
    const model = recordingProvider(["x".repeat(10_000), "Short rewritten handoff."])
    const result = await summarizeContext({
      provider: model.provider,
      model: "m",
      reasoningEffort: "none",
      sessionRef: "chat-1",
      sourceText: "user: hello\n\nassistant: hi",
      contextWindow: 32_000,
      maxOutputTokens: 1_500,
      outputCap: undefined,
      onResponse: () => undefined
    })
    expect(result).toBe("Short rewritten handoff.")
    expect(model.requests).toHaveLength(2)
    const rewriteInstruction = String(model.requests[1]?.messages.at(-1)?.content ?? "")
    expect(rewriteInstruction).not.toContain(PROMPTS.compaction)
    expect(rewriteInstruction).toContain("previous candidate was too long")
  })

  it("allows any model by default in IdleCompactionQueue and respects isModelEligible", () => {
    const decisions: Array<IdleCompactionDecision> = []
    const { provider } = recordingProvider(["ok"])
    const defaultQueue = new IdleCompactionQueue({
      delayMs: 60_000,
      report: (decision) => decisions.push(decision)
    })
    defaultQueue.remember(makeIdleRequest(provider, "anthropic/claude-opus-4-6", "s-any"))
    expect(decisions.at(-1)).toMatchObject({ sessionId: "s-any", decision: "queued" })

    const filteredQueue = new IdleCompactionQueue({
      delayMs: 60_000,
      isModelEligible: (modelId) => modelId === "anthropic/claude-sonnet-4-6",
      report: (decision) => decisions.push(decision)
    })
    filteredQueue.remember(makeIdleRequest(provider, "openai/gpt-5", "s-rejected"))
    expect(decisions.at(-1)).toMatchObject({
      sessionId: "s-rejected",
      decision: "skipped",
      reason: "model is not idle-capable"
    })
    filteredQueue.remember(makeIdleRequest(provider, "anthropic/claude-sonnet-4-6", "s-ok"))
    expect(decisions.at(-1)).toMatchObject({ sessionId: "s-ok", decision: "queued" })
  })

  it("wires ContextCompaction idle eligibility from active route planLimits and planMeters", async () => {
    const { provider } = recordingProvider(["ok"])
    const decisions: Array<Record<string, unknown>> = []
    const record = (event: unknown) => {
      if (typeof event === "object" && event !== null)
        decisions.push(event as Record<string, unknown>)
    }
    await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ContextCompaction
        service.rememberRequest(makeIdleRequest(provider, "anthropic/claude-sonnet-4-6", "s-1"))
        service.rememberRequest(makeIdleRequest(provider, "unmetered-model", "s-2"))
        yield* Effect.yieldNow
      }).pipe(
        Effect.provide(
          makeIdleLayer({
            provider,
            modelId: "anthropic/claude-sonnet-4-6",
            planLimits: dummyPlanLimits,
            planMeters: (m) => m === "anthropic/claude-sonnet-4-6",
            onDiagnostic: record
          })
        )
      )
    )
    expect(decisions.find((d) => d.sessionId === "s-1")).toMatchObject({ decision: "queued" })
    expect(decisions.find((d) => d.sessionId === "s-2")).toMatchObject({
      decision: "skipped",
      reason: "model is not idle-capable"
    })

    decisions.length = 0
    await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ContextCompaction
        service.rememberRequest(makeIdleRequest(provider, "anthropic/claude-sonnet-4-6", "s-3"))
        yield* Effect.yieldNow
      }).pipe(
        Effect.provide(
          makeIdleLayer({
            provider,
            modelId: "anthropic/claude-sonnet-4-6",
            planLimits: undefined,
            planMeters: () => true,
            onDiagnostic: record
          })
        )
      )
    )
    expect(decisions.find((d) => d.sessionId === "s-3")).toMatchObject({
      decision: "skipped",
      reason: "model is not idle-capable"
    })
  })

  const makeStepHarness = (nextReply: () => LoopChatCompactionResult) => {
    const calls: Array<{ readonly step: number; readonly overflow: boolean }> = []
    let currentStep = 0
    const compactStep = makeCompactionStep(async (input) => {
      calls.push({ step: currentStep, overflow: input.overflow })
      return nextReply()
    }, dummyRunnerInput())
    const runStep = async (step: number, contextOverflow?: true) => {
      currentStep = step
      return compactStep(
        dummyCanonicalContext(step, contextOverflow === true ? { contextOverflow: true } : {})
      )
    }
    return { calls, runStep }
  }

  it("backs off proactively 1/2/4 steps on transient errors and recovers on step 3", async () => {
    const results: Array<LoopChatCompactionResult> = [
      { kind: LOOP_COMPACTION_RESULT.retryableError },
      { kind: LOOP_COMPACTION_RESULT.retryableError },
      { kind: LOOP_COMPACTION_RESULT.retryableError },
      {
        kind: LOOP_COMPACTION_RESULT.replacement,
        messages: [{ role: ROLE.user, content: "compacted" }]
      },
      { kind: LOOP_COMPACTION_RESULT.retryableError },
      { kind: LOOP_COMPACTION_RESULT.unchanged }
    ]
    let resultIndex = 0
    const { calls, runStep } = makeStepHarness(() => {
      const current = results[resultIndex] ?? { kind: LOOP_COMPACTION_RESULT.unchanged }
      resultIndex += 1
      return current
    })
    for (let step = 1; step <= 10; step += 1) await runStep(step)
    expect((await runStep(11)).kind).toBe(CANONICAL_HISTORY_RESULT.replace)
    for (let step = 12; step <= 14; step += 1) await runStep(step)

    expect(calls).toEqual([
      { step: 1, overflow: false },
      { step: 3, overflow: false },
      { step: 6, overflow: false },
      { step: 11, overflow: false },
      { step: 12, overflow: false },
      { step: 14, overflow: false }
    ])
  })

  it("retries immediately on contextOverflow during backoff, capped at 3 consecutive overflow failures", async () => {
    let reply: LoopChatCompactionResult = { kind: LOOP_COMPACTION_RESULT.retryableError }
    const { calls, runStep } = makeStepHarness(() => reply)

    await runStep(1)
    reply = {
      kind: LOOP_COMPACTION_RESULT.replacement,
      messages: [{ role: ROLE.user, content: "recovered on overflow" }]
    }
    const recovered = await runStep(1, true)
    expect(recovered.kind).toBe(CANONICAL_HISTORY_RESULT.replace)
    if (recovered.kind === CANONICAL_HISTORY_RESULT.replace) {
      expect(recovered.overflowAnswered).toBe(true)
    }

    reply = { kind: LOOP_COMPACTION_RESULT.retryableError }
    for (const step of [2, 3, 4, 5]) {
      expect((await runStep(step, true)).kind).toBe(CANONICAL_HISTORY_RESULT.unchanged)
    }

    expect(calls).toEqual([
      { step: 1, overflow: false },
      { step: 1, overflow: true },
      { step: 2, overflow: true },
      { step: 3, overflow: true },
      { step: 4, overflow: true }
    ])
  })

  it("does not let 3 proactive failures consume the contextOverflow retry allowance", async () => {
    let reply: LoopChatCompactionResult = { kind: LOOP_COMPACTION_RESULT.retryableError }
    const { calls, runStep } = makeStepHarness(() => reply)

    for (let step = 1; step <= 6; step += 1) await runStep(step)
    reply = {
      kind: LOOP_COMPACTION_RESULT.replacement,
      messages: [{ role: ROLE.user, content: "overflow recovered" }]
    }
    const recovered = await runStep(7, true)
    expect(recovered.kind).toBe(CANONICAL_HISTORY_RESULT.replace)
    if (recovered.kind === CANONICAL_HISTORY_RESULT.replace) {
      expect(recovered.overflowAnswered).toBe(true)
    }
    expect(calls).toEqual([
      { step: 1, overflow: false },
      { step: 3, overflow: false },
      { step: 6, overflow: false },
      { step: 7, overflow: true }
    ])
  })
})
