import { MODEL_PROVIDER_PROTOCOL } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import type { ModelCapabilities, ModelProvider, ModelProviderRequest } from "@arden-hq/loop"
import type { ModelAssignment } from "@arden-hq/protocol/models"
import { Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { summarizeContext } from "../src/context/planner.js"
import { ModelCatalog } from "../src/models/catalog.js"
import type { ModelHost } from "../src/models/host.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  COMPACTION_THINKING_ALLOWANCE_TOKENS,
  REASONING_ALLOWANCE_TOKENS
} from "../src/models/side-call.js"
import { StructuredCompletion } from "../src/models/structured-completion.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { UsageStore } from "../src/persistence/usage/store.js"
import { partialService } from "./kit.js"

const recording = (answer: string, outputLimit: ModelCapabilities["outputLimit"] = undefined) => {
  const requests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({
      hostedTools: [],
      structuredOutput: "native",
      ...(outputLimit === undefined ? {} : { outputLimit })
    }),
    stream: (request) => {
      requests.push(request)
      return [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: answer,
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 2, completion_tokens: 1 },
          model: request.model
        }
      ]
    }
  }
  return { requests, provider }
}

const host = (reasoningEfforts: ReadonlyArray<string>, outputCap?: number): ModelHost => ({
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts,
      context: {
        hardLimit: 32_768,
        compactionTrigger: 26_214,
        ...(outputCap === undefined ? {} : { outputCap })
      }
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
})

const helperRequest = async (
  call: (completion: StructuredCompletion["Service"]) => Effect.Effect<unknown, unknown>,
  {
    efforts,
    assigned,
    outputCap,
    outputLimit
  }: {
    efforts: ReadonlyArray<string>
    assigned: string | null
    outputCap?: number
    outputLimit?: ModelCapabilities["outputLimit"]
  }
) => {
  const model = recording('{"title":"Lisbon trip"}', outputLimit)
  const assignment: ModelAssignment = { modelId: "m", reasoningEffort: assigned }
  const layer = StructuredCompletion.layer.pipe(
    Layer.provide(ModelProviderService.layer({ provider: model.provider })),
    Layer.provide(
      Layer.succeed(
        ModelStore,
        partialService<ModelStore["Service"]>("ModelStore", {
          roleSelection: () => Effect.succeed(assignment)
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        ModelCatalog,
        partialService<ModelCatalog["Service"]>("ModelCatalog", {
          installed: () => makeSettingsRuntime(host(efforts, outputCap))
        })
      )
    ),
    Layer.provide(
      Layer.succeed(
        UsageStore,
        partialService<UsageStore["Service"]>("UsageStore", { recordModelCall: () => Effect.void })
      )
    )
  )
  await Effect.runPromise(
    Effect.gen(function* () {
      const completion = yield* StructuredCompletion
      yield* Effect.exit(call(completion))
    }).pipe(Effect.provide(layer))
  )
  const [request] = model.requests
  if (request === undefined) throw new Error("no model request")
  return {
    maxOutputTokens: request.maxOutputTokens,
    reasoningEffort: request.reasoningEffort,
    cacheScope: request.cacheScope
  }
}

const usage = { kind: "chat_title", owner: { type: "none" } } as const

const name = (completion: StructuredCompletion["Service"]) =>
  completion.runText({
    role: "helper",
    usage,
    system: "Name the chat.",
    user: "Plan a trip to Lisbon",
    maxOutputTokens: 80,
    maxCharacters: 100
  })

describe("a side call's effort and output limit", () => {
  it("turns thinking off where the model declares the switch, and keeps the answer budget", async () => {
    expect(await helperRequest(name, { efforts: ["none"], assigned: null })).toEqual({
      maxOutputTokens: 80,
      reasoningEffort: "none",
      cacheScope: undefined
    })
    const structured = (completion: StructuredCompletion["Service"]) =>
      completion.run({
        role: "helper",
        usage,
        system: "Name the chat.",
        user: "Plan a trip to Lisbon",
        output: Schema.Struct({ title: Schema.String }),
        outputName: "chat_name",
        maxOutputTokens: 300
      })
    expect(
      await helperRequest(structured, { efforts: ["high", "low", "none"], assigned: null })
    ).toEqual({ maxOutputTokens: 300, reasoningEffort: "none", cacheScope: undefined })
  })

  it("caps run and runText reasoning effort and forwards cacheScope when requested", async () => {
    const status = (completion: StructuredCompletion["Service"]) =>
      completion.runText({
        role: "helper",
        usage,
        system: "Describe the current task.",
        user: "Draft an X reply",
        cacheScope: "run-purpose:session-1",
        maxOutputTokens: 100,
        maxCharacters: 160,
        maxReasoningEffort: "none"
      })
    expect(
      await helperRequest(status, { efforts: ["none", "low", "medium"], assigned: "low" })
    ).toEqual({
      maxOutputTokens: 100,
      reasoningEffort: "none",
      cacheScope: "run-purpose:session-1"
    })
    expect(await helperRequest(status, { efforts: ["minimal", "low"], assigned: "low" })).toEqual({
      maxOutputTokens: 100 + REASONING_ALLOWANCE_TOKENS,
      reasoningEffort: "minimal",
      cacheScope: "run-purpose:session-1"
    })

    const structuredStatus = (completion: StructuredCompletion["Service"]) =>
      completion.run({
        role: "helper",
        usage,
        system: "Describe the current task.",
        user: "Draft an X reply",
        output: Schema.Struct({ description: Schema.String }),
        outputName: "run_activity",
        cacheScope: "run-purpose:session-1",
        maxOutputTokens: 100,
        maxReasoningEffort: "none"
      })
    expect(
      await helperRequest(structuredStatus, { efforts: ["low", "medium"], assigned: "medium" })
    ).toEqual({
      maxOutputTokens: 100 + REASONING_ALLOWANCE_TOKENS,
      reasoningEffort: "low",
      cacheScope: "run-purpose:session-1"
    })
  })

  it("forwards prior user and assistant history between system and the final user turn", async () => {
    const model = recording('{"description":"Checking Ramp"}')
    const assignment: ModelAssignment = { modelId: "m", reasoningEffort: "none" }
    const layer = StructuredCompletion.layer.pipe(
      Layer.provide(ModelProviderService.layer({ provider: model.provider })),
      Layer.provide(
        Layer.succeed(
          ModelStore,
          partialService<ModelStore["Service"]>("ModelStore", {
            roleSelection: () => Effect.succeed(assignment)
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          ModelCatalog,
          partialService<ModelCatalog["Service"]>("ModelCatalog", {
            installed: () => makeSettingsRuntime(host(["none"]))
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          UsageStore,
          partialService<UsageStore["Service"]>("UsageStore", {
            recordModelCall: () => Effect.void
          })
        )
      )
    )
    const history = [
      { role: ROLE.user, content: "Current request:\nUser:\nCheck Stripe" },
      { role: ROLE.assistant, content: '{"description":"Checking Stripe"}' }
    ] as const
    await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        yield* completion.run({
          role: "helper",
          usage,
          system: "Describe the task.",
          history,
          user: "Starting tool calls:\n- email_search",
          output: Schema.Struct({ description: Schema.String }),
          outputName: "run_activity",
          maxOutputTokens: 100
        })
        yield* completion.runText({
          role: "helper",
          usage,
          system: "Describe the task.",
          history,
          user: "Starting tool calls:\n- email_search",
          maxOutputTokens: 100,
          maxCharacters: 160
        })
      }).pipe(Effect.provide(layer))
    )

    expect(model.requests).toHaveLength(2)
    for (const request of model.requests) {
      expect(request.messages.map((message) => message.role)).toEqual([
        ROLE.system,
        ROLE.user,
        ROLE.assistant,
        ROLE.user
      ])
      expect(request.messages[1]?.content).toBe(history[0].content)
      expect(request.messages[2]?.content).toBe(history[1].content)
      expect(request.messages[3]?.content).toBe("Starting tool calls:\n- email_search")
    }
  })

  it("reads only the final_answer phase when a Responses model emits commentary and final_answer parts", async () => {
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content:
              "Checking Halo submission workChecking the Halo submission work in `submission.yaml`",
            output_parts: [
              { type: "text", text: "Checking Halo submission work", phase: "commentary" },
              {
                type: "text",
                text: "Checking the Halo submission work in submission.yaml",
                phase: "final_answer"
              }
            ],
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 2, completion_tokens: 1 },
          model: request.model
        }
      ]
    }
    const assignment: ModelAssignment = { modelId: "m", reasoningEffort: "low" }
    const layer = StructuredCompletion.layer.pipe(
      Layer.provide(ModelProviderService.layer({ provider })),
      Layer.provide(
        Layer.succeed(
          ModelStore,
          partialService<ModelStore["Service"]>("ModelStore", {
            roleSelection: () => Effect.succeed(assignment)
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          ModelCatalog,
          partialService<ModelCatalog["Service"]>("ModelCatalog", {
            installed: () => makeSettingsRuntime(host(["low", "medium"]))
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          UsageStore,
          partialService<UsageStore["Service"]>("UsageStore", {
            recordModelCall: () => Effect.void
          })
        )
      )
    )

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* completion.runText({
          role: "helper",
          usage,
          system: "Describe the current task.",
          user: "Check Halo submission",
          maxOutputTokens: 100,
          maxCharacters: 160
        })
      }).pipe(Effect.provide(layer))
    )
    expect(result).toBe("Checking the Halo submission work in submission.yaml")

    const unphasedProvider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: "First paragraph.\nSecond paragraph.",
            output_parts: [
              { type: "text", text: "First paragraph." },
              { type: "text", text: "Second paragraph." }
            ],
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 2, completion_tokens: 2 },
          model: request.model
        }
      ]
    }
    const unphasedLayer = StructuredCompletion.layer.pipe(
      Layer.provide(ModelProviderService.layer({ provider: unphasedProvider })),
      Layer.provide(
        Layer.succeed(
          ModelStore,
          partialService<ModelStore["Service"]>("ModelStore", {
            roleSelection: () => Effect.succeed(assignment)
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          ModelCatalog,
          partialService<ModelCatalog["Service"]>("ModelCatalog", {
            installed: () => makeSettingsRuntime(host(["low", "medium"]))
          })
        )
      ),
      Layer.provide(
        Layer.succeed(
          UsageStore,
          partialService<UsageStore["Service"]>("UsageStore", {
            recordModelCall: () => Effect.void
          })
        )
      )
    )
    const fullText = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* completion.runText({
          role: "helper",
          usage,
          system: "Write instructions.",
          user: "Write two lines",
          maxOutputTokens: 100,
          maxCharacters: 160
        })
      }).pipe(Effect.provide(unphasedLayer))
    )
    expect(fullText).toBe("First paragraph.\nSecond paragraph.")
  })

  it("leaves room for thinking at an assigned effort or the model's default", async () => {
    const medium = await helperRequest(name, {
      efforts: ["low", "medium", "high"],
      assigned: "medium"
    })
    expect(medium.reasoningEffort).toBe("medium")
    expect(medium.maxOutputTokens).toBeGreaterThan(80)
    const mandatory = await helperRequest(name, { efforts: [], assigned: null })
    expect(mandatory.reasoningEffort).toBeUndefined()
    expect(mandatory.maxOutputTokens).toBeGreaterThan(80)
    expect(await helperRequest(name, { efforts: ["none", "high"], assigned: "none" })).toEqual({
      maxOutputTokens: 80,
      reasoningEffort: "none",
      cacheScope: undefined
    })
  })

  it("keeps a multi-step worker at its assigned effort", async () => {
    const worker = (completion: StructuredCompletion["Service"]) =>
      completion.runTool({
        role: "helper",
        usage,
        system: "Do the task.",
        user: "Open the page",
        maxOutputTokens: 4_000,
        result: {
          schema: Schema.Struct({ done: Schema.Boolean }),
          name: "finish",
          displayName: "Finish",
          description: "Report the result"
        },
        steps: { tools: [], maxIterations: 3, maxToolCalls: 3 }
      })
    expect(await helperRequest(worker, { efforts: ["none"], assigned: null })).toEqual({
      maxOutputTokens: 4_000 + REASONING_ALLOWANCE_TOKENS,
      reasoningEffort: undefined
    })
  })

  it("keeps a route that sends no output limit at the model's own effort", async () => {
    expect(
      await helperRequest(name, {
        efforts: ["none", "low"],
        assigned: null,
        outputLimit: "omitted"
      })
    ).toEqual({ maxOutputTokens: 80 + REASONING_ALLOWANCE_TOKENS, reasoningEffort: undefined })
  })

  it("never asks for more output than the model's own cap", async () => {
    expect(await helperRequest(name, { efforts: [], assigned: null, outputCap: 1_024 })).toEqual({
      maxOutputTokens: 1_024,
      reasoningEffort: undefined
    })
  })

  describe("a compaction summary", () => {
    const summary = async (input: {
      readonly reasoningEffort: string | null
      readonly declaredEfforts?: ReadonlyArray<string>
      readonly contextWindow: number
      readonly summaryTargetTokens?: number
      readonly outputCap?: number
      readonly outputLimit?: "sent" | "omitted"
    }) => {
      const model = recording("Handoff: planning a trip to Lisbon.", input.outputLimit)
      await summarizeContext({
        provider: model.provider,
        model: "m",
        reasoningEffort: input.reasoningEffort,
        declaredEfforts: input.declaredEfforts,
        sessionRef: "chat-1",
        sourceText: "x".repeat(1_000_000),
        contextWindow: input.contextWindow,
        summaryTargetTokens: input.summaryTargetTokens ?? 1_500,
        outputCap: input.outputCap,
        onResponse: () => undefined
      })
      return model.requests.map((request) => {
        const source = request.messages[1]?.content
        return {
          limit: request.maxOutputTokens,
          effort: request.reasoningEffort,
          sourceChars: typeof source === "string" ? source.length : undefined
        }
      })
    }

    it("reserves thinking headroom on large windows while bounding small windows to a quarter", async () => {
      expect(await summary({ reasoningEffort: "none", contextWindow: 131_072 })).toEqual([
        { limit: 3_000, effort: "none", sourceChars: (131_072 - 3_000 - 2_000) * 3 }
      ])
      expect(
        await summary({
          reasoningEffort: "medium",
          declaredEfforts: ["minimal", "low", "medium", "high"],
          contextWindow: 1_000_000,
          summaryTargetTokens: 3_200,
          outputCap: 65_536
        })
      ).toEqual([
        {
          limit: 3_200 + COMPACTION_THINKING_ALLOWANCE_TOKENS,
          effort: "low",
          sourceChars: 1_000_000
        }
      ])
      expect(await summary({ reasoningEffort: null, contextWindow: 32_000 })).toEqual([
        {
          limit: 8_000,
          effort: undefined,
          sourceChars: (32_000 - 8_000 - 2_000) * 3
        }
      ])
      expect(await summary({ reasoningEffort: "high", contextWindow: 8_192 })).toEqual([
        {
          limit: 2_048,
          effort: "high",
          sourceChars: (8_192 - 2_048 - 2_000) * 3
        }
      ])
    })

    it("stays within the model's output cap and accounts for omitted wire caps", async () => {
      expect(
        await summary({ reasoningEffort: "high", contextWindow: 131_072, outputCap: 1_000 })
      ).toEqual([{ limit: 1_000, effort: "high", sourceChars: (131_072 - 1_000 - 2_000) * 3 }])
      expect(
        await summary({
          reasoningEffort: "medium",
          contextWindow: 32_000,
          outputLimit: "omitted"
        })
      ).toEqual([{ limit: 8_000, effort: "medium", sourceChars: (32_000 - 1_500 - 2_000) * 3 }])
    })
  })
})
