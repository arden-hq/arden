import {
  createTool,
  MODEL_PROVIDER_PROTOCOL,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import type { ModelAssignment } from "@arden-hq/protocol/models"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { ModelCatalog } from "../src/models/catalog.js"
import type { ModelHost } from "../src/models/host.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion
} from "../src/models/structured-completion.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { UsageStore } from "../src/persistence/usage/store.js"
import { partialService } from "./kit.js"

const testHost: ModelHost = {
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: ["none"],
      context: { hardLimit: 32_768, compactionTrigger: 26_214 }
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
}

const makeLayer = (provider: ModelProvider) => {
  const assignment: ModelAssignment = { modelId: "m", reasoningEffort: "none" }
  return StructuredCompletion.layer.pipe(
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
          installed: () => makeSettingsRuntime(testHost)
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
}

const usage = { kind: "chat_title", owner: { type: "none" } } as const

describe("StructuredCompletion", () => {
  it("fails immediately with invalid_output on schema mismatch without a retry turn", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => {
        requests.push(request)
        return [
          {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: '{"wrong":1}',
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

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* Effect.flip(
          completion.run({
            role: "helper",
            usage,
            system: "Name the chat.",
            user: "Plan a trip",
            output: Schema.Struct({ title: Schema.String }),
            outputName: "chat_name",
            maxOutputTokens: 80
          })
        )
      }).pipe(Effect.provide(makeLayer(provider)))
    )

    expect(error.reason).toBe(STRUCTURED_COMPLETION_FAILURE.invalid_output)
    expect(requests).toHaveLength(1)
  })

  it("omits background-tool system notice in multi-step runTool with infinite foreground budget", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => {
        requests.push(request)
        return [
          {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: null,
              tool_calls: [
                {
                  id: "tc1",
                  type: "function",
                  function: { name: "finish", arguments: '{"done":true}' }
                }
              ],
              reasoning_content: null
            },
            finish_reason: "tool_calls",
            usage: { prompt_tokens: 2, completion_tokens: 1 },
            model: request.model
          }
        ]
      }
    }
    const helperTool = createTool({
      name: "read_page",
      description: "Read page content",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
      metadata: {},
      execute: async () => "page"
    })

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* completion.runTool({
          role: "helper",
          usage,
          system: "Complete the task.",
          user: "Go",
          maxOutputTokens: 200,
          result: {
            schema: Schema.Struct({ done: Schema.Boolean }),
            name: "finish",
            displayName: "Finish",
            description: "Report completion"
          },
          steps: { tools: [helperTool], maxIterations: 3, maxToolCalls: 3 }
        })
      }).pipe(Effect.provide(makeLayer(provider)))
    )

    expect(result).toEqual({ done: true })
    expect(requests).toHaveLength(1)
    const systemMessages = requests[0]?.messages.filter((m) => m.role === ROLE.system) ?? []
    expect(systemMessages).toHaveLength(1)
  })

  it("rejects runText and run responses truncated at the output token limit", async () => {
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: '{"ok":true}',
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "length",
          usage: { prompt_tokens: 4, completion_tokens: 4096 },
          model: request.model
        }
      ]
    }
    const textResult = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* Effect.result(
          completion.runText({
            role: "background",
            usage,
            system: "Answer.",
            user: "Write long output",
            maxOutputTokens: 4096,
            maxCharacters: 64_000
          })
        )
      }).pipe(Effect.provide(makeLayer(provider)))
    )
    expect(textResult._tag).toBe("Failure")
    if (textResult._tag === "Failure") {
      expect(textResult.failure.reason).toBe("invalid_output")
      expect(textResult.failure.message).toContain("output token limit")
    }

    const jsonResult = await Effect.runPromise(
      Effect.gen(function* () {
        const completion = yield* StructuredCompletion
        return yield* Effect.result(
          completion.run({
            role: "background",
            usage,
            system: "Answer.",
            user: "Return json",
            output: Schema.Struct({ ok: Schema.Boolean }),
            outputName: "llm_result",
            maxOutputTokens: 4096
          })
        )
      }).pipe(Effect.provide(makeLayer(provider)))
    )
    expect(jsonResult._tag).toBe("Failure")
    if (jsonResult._tag === "Failure") {
      expect(jsonResult.failure.reason).toBe("invalid_output")
      expect(jsonResult.failure.message).toContain("output token limit")
    }
  })
})
