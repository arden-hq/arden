import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CONTENT_BLOCK_TYPE,
  MODEL_PROVIDER_PROTOCOL,
  ToolChoice,
  type ChatMessage,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { CONTEXT_COMPACTION_STATUS } from "@arden-hq/protocol/context"
import { DEFAULT_LIMIT_SETTINGS } from "@arden-hq/protocol/settings"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { DATA_LOCATION, ServerConfig, type ServerConfigShape } from "../src/config/service.js"
import { ALL_TOOLS_PROFILE } from "../src/tools/tool-profile.js"
import { TIME_SINCE_LAST_MESSAGE_CONTEXT } from "../src/context/idle-gap.js"
import {
  defaultCompactionSummaryTargetTokens,
  estimateHistoryTokens,
  messageTextBytes,
  messagesTextBytes,
  planCompaction
} from "../src/context/planner.js"
import { CONTEXT_COMPACTION_FAILURE } from "../src/context/compaction-error.js"
import {
  ContextCompaction,
  makeIdleCompactor,
  type IdleCompactionCandidate,
  type IdleCompactionDecision
} from "../src/context/service.js"
import { ModelCatalog } from "../src/models/catalog.js"
import type { ModelHost } from "../src/models/host.js"
import type { PlanLimitsSource } from "../src/models/plan-limits.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  ContextCompactionStore,
  type ContextCompactionSnapshot
} from "../src/persistence/compaction/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { LimitSettingsStore } from "../src/persistence/settings/store.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"
import { UsageStore } from "../src/persistence/usage/store.js"
import { Diagnostics } from "../src/runtime/diagnostics.js"
import { partialService } from "./kit.js"

const NOW_ISO = "2026-11-26T12:00:00.000Z"

const storedMessage = (
  id: string,
  role: StoredMessageEnvelope["role"],
  content: StoredMessageEnvelope[string],
  extra: Record<string, StoredMessageEnvelope[string]> = {}
): StoredMessageEnvelope => ({
  message_id: id,
  role,
  created_at: NOW_ISO,
  content,
  ...extra
})

const staticProvider = (reply: string): ModelProvider => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request) => [
    {
      _tag: "Completed",
      message: {
        role: ROLE.assistant,
        content: reply,
        tool_calls: null,
        reasoning_content: null
      },
      finish_reason: "stop",
      usage: { prompt_tokens: 100, completion_tokens: 50 },
      model: request.model
    }
  ]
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
  contextVmMode: "epoch",
  data: { kind: DATA_LOCATION.ephemeral, managedOutputRoot: "/tmp" },
  sharedSkillRoots: [],
  commandSandbox: true,
  maxRunSteps: 20,
  memory: false,
  userFacing: true,
  toolProfile: ALL_TOOLS_PROFILE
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

const makeSnapshot = (
  sessionId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>,
  ownerIds: ReadonlyArray<string>,
  runAssignment: ContextCompactionSnapshot["runAssignment"] = null
): ContextCompactionSnapshot => ({
  sessionId,
  sessionRef: `ref-${sessionId}`,
  sourceSessionRef: undefined,
  runId: runAssignment === null ? null : "run-1",
  runAssignment,
  contextGeneration: 1,
  activeMessageIds: messages.map((message) => message.message_id),
  contextVmVersion: "",
  contextVersion: "1:1:1:1",
  messages,
  ownerWords: new Set(ownerIds),
  metadata: {}
})

const makeDepsLayer = (options: {
  readonly provider: ModelProvider
  readonly modelId: string
  readonly reasoningEffort?: string | null
  readonly hardLimit?: number
  readonly planLimits?: PlanLimitsSource
  readonly store: Partial<ContextCompactionStore["Service"]>
}) =>
  Layer.mergeAll(
    Layer.succeed(ServerConfig, testConfig),
    Layer.succeed(
      Diagnostics,
      partialService<Diagnostics["Service"]>("Diagnostics", { operational: () => Effect.void })
    ),
    ModelProviderService.layer({
      provider: options.provider,
      ...(options.planLimits === undefined ? {} : { planLimits: options.planLimits }),
      planMeters: () => true
    }),
    Layer.succeed(
      ContextCompactionStore,
      partialService<ContextCompactionStore["Service"]>("ContextCompactionStore", options.store)
    ),
    Layer.succeed(
      ModelStore,
      partialService<ModelStore["Service"]>("ModelStore", {
        selection: () =>
          Effect.succeed({
            modelId: options.modelId,
            reasoningEffort: options.reasoningEffort ?? "none"
          }),
        contextBudget: ({ messageCount }) =>
          Effect.succeed({
            model_id: options.modelId,
            hard_limit: options.hardLimit ?? 128_000,
            compaction_trigger: 100_000,
            input_tokens: 70_000,
            message_count: messageCount,
            utilization: 0.55,
            state: "normal"
          })
      })
    ),
    Layer.succeed(
      ModelCatalog,
      partialService<ModelCatalog["Service"]>("ModelCatalog", {
        installed: () => makeSettingsRuntime(testHost(options.modelId))
      })
    ),
    Layer.succeed(
      LimitSettingsStore,
      partialService<LimitSettingsStore["Service"]>("LimitSettingsStore", {
        settings: () => Effect.succeed(DEFAULT_LIMIT_SETTINGS)
      })
    ),
    Layer.succeed(ChatEventStore, partialService<ChatEventStore["Service"]>("ChatEventStore", {})),
    Layer.succeed(
      UsageStore,
      partialService<UsageStore["Service"]>("UsageStore", { recordModelCall: () => Effect.void })
    )
  )

describe("I-06 Fix 4: messageTextBytes excludes opaque blobs across planning and shrink checks", () => {
  it("measures only text, non-idle context, media placeholders, and tool call payloads", () => {
    const bare = storedMessage("m-1", ROLE.assistant, "hello world", {
      tool_calls: [
        {
          id: "tc-1",
          type: "function",
          function: { name: "read_file", arguments: '{"path":"a.ts"}' }
        }
      ],
      provider_tool_calls: [
        { id: "ptc-1", name: "web_search", arguments: { q: "arden" }, result: "found" }
      ]
    })
    const bloated = storedMessage("m-1", ROLE.assistant, "hello world", {
      tool_calls: bare.tool_calls,
      provider_tool_calls: bare.provider_tool_calls,
      provider_state: { encrypted_content: "E".repeat(100_000) },
      reasoning_content: "R".repeat(50_000),
      output_parts: [{ type: "text", text: "hello world" }],
      compaction: {
        compaction_id: "c-1",
        kind: "session_handoff",
        preserved_tail_ids: Array.from({ length: 50 }, (_, i) => `msg-${i}`)
      }
    })
    const expectedBytes =
      Buffer.byteLength("hello world") +
      Buffer.byteLength("read_file") +
      Buffer.byteLength('{"path":"a.ts"}') +
      Buffer.byteLength("web_search") +
      Buffer.byteLength(JSON.stringify({ q: "arden" })) +
      Buffer.byteLength("found")

    expect(messageTextBytes(bare)).toBe(expectedBytes)
    expect(messageTextBytes(bloated)).toBe(expectedBytes)
    expect(estimateHistoryTokens([bloated])).toBe(Math.ceil(expectedBytes / 3))

    const multimodal = storedMessage("m-2", ROLE.user, [
      { type: CONTENT_BLOCK_TYPE.text, text: "Look at this" },
      {
        type: CONTENT_BLOCK_TYPE.context,
        content_type: TIME_SINCE_LAST_MESSAGE_CONTEXT,
        content: "2 hours ago"
      },
      { type: CONTENT_BLOCK_TYPE.context, content_type: "attachment_note", content: "photo.png" },
      { type: CONTENT_BLOCK_TYPE.image, media_type: "image/png", data: "A".repeat(200_000) },
      { type: CONTENT_BLOCK_TYPE.audio, media_type: "audio/mp3", data: "B".repeat(200_000) }
    ])
    expect(messageTextBytes(multimodal)).toBe(
      Buffer.byteLength("Look at this") + Buffer.byteLength("photo.png") + 16 + 16
    )
    expect(messagesTextBytes([bare, multimodal])).toBe(
      messageTextBytes(bare) + messageTextBytes(multimodal)
    )
  })

  it("does not let provider_state or base64 blobs skew planCompaction tail selection", () => {
    const makeTurns = (withBlobs: boolean): ReadonlyArray<StoredMessageEnvelope> => {
      const messages: Array<StoredMessageEnvelope> = []
      for (let turn = 1; turn <= 6; turn += 1) {
        messages.push(
          storedMessage(
            `u-${turn}`,
            ROLE.user,
            withBlobs && turn === 6
              ? [
                  {
                    type: CONTENT_BLOCK_TYPE.text,
                    text: `Turn ${turn} user text ${"u".repeat(150)}`
                  },
                  {
                    type: CONTENT_BLOCK_TYPE.image,
                    media_type: "image/png",
                    data: "I".repeat(250_000)
                  }
                ]
              : `Turn ${turn} user text ${"u".repeat(150)}`
          )
        )
        messages.push(
          storedMessage(
            `a-${turn}`,
            ROLE.assistant,
            `Turn ${turn} assistant text ${"a".repeat(150)}`,
            withBlobs && turn === 5
              ? { provider_state: { encrypted_content: "P".repeat(250_000) } }
              : {}
          )
        )
      }
      return messages
    }
    const ownerWords = new Set(["u-1", "u-2", "u-3", "u-4", "u-5", "u-6"])
    const plainPlan = planCompaction(makeTurns(false), ownerWords, 0.35)
    const blobPlan = planCompaction(makeTurns(true), ownerWords, 0.35)
    expect(plainPlan).not.toBeNull()
    expect(blobPlan?.tail.map((m) => m.message_id)).toEqual(
      plainPlan?.tail.map((m) => m.message_id)
    )
  })

  it("uses text bytes for commit shrink check: rejects provider_state bloat, allows compaction metadata", async () => {
    const shortSource: ReadonlyArray<StoredMessageEnvelope> = [
      storedMessage("u-1", ROLE.user, "Short question 1"),
      storedMessage("a-1", ROLE.assistant, "Short answer 1", {
        provider_state: { encrypted_content: "Z".repeat(100_000) }
      }),
      storedMessage("u-2", ROLE.user, "Short question 2"),
      storedMessage("a-2", ROLE.assistant, "Short answer 2"),
      storedMessage("u-3", ROLE.user, "Latest question"),
      storedMessage("a-3", ROLE.assistant, "Latest answer")
    ]
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ContextCompaction
        return yield* Effect.flip(service.manual("s-1"))
      }).pipe(
        Effect.provide(
          ContextCompaction.layer.pipe(
            Layer.provide(
              makeDepsLayer({
                provider: staticProvider("This summary is longer than the replaced text."),
                modelId: "test-model",
                store: {
                  snapshot: () =>
                    Effect.succeed(makeSnapshot("s-1", shortSource, ["u-1", "u-2", "u-3"])),
                  commit: () => {
                    throw new Error("commit must not be called when text did not shrink")
                  }
                }
              })
            )
          )
        )
      )
    )
    expect(failure.reason).toBe(CONTEXT_COMPACTION_FAILURE.invalid)

    const tailMessages = Array.from({ length: 20 }, (_, i) =>
      storedMessage(`tail-${i}-${"0".repeat(32)}`, i % 2 === 0 ? ROLE.user : ROLE.assistant, "ok")
    )
    const largeMetaSource: ReadonlyArray<StoredMessageEnvelope> = [
      storedMessage("u-1", ROLE.user, "A".repeat(400)),
      storedMessage("a-1", ROLE.assistant, "B".repeat(400)),
      ...tailMessages
    ]
    let committed = false
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ContextCompaction
        return yield* service.manual("s-1")
      }).pipe(
        Effect.provide(
          ContextCompaction.layer.pipe(
            Layer.provide(
              makeDepsLayer({
                provider: staticProvider("Short summary."),
                modelId: "test-model",
                store: {
                  snapshot: () => Effect.succeed(makeSnapshot("s-1", largeMetaSource, ["u-1"])),
                  commit: ({ handoff }) =>
                    Effect.sync(() => {
                      committed = true
                      return {
                        sessionId: "s-1",
                        contextGeneration: 2,
                        messagesBefore: largeMetaSource.length,
                        messagesAfter: 1 + tailMessages.length,
                        messages: [handoff.envelope, ...tailMessages]
                      }
                    })
                }
              })
            )
          )
        )
      )
    )
    expect(committed).toBe(true)
    expect(result.status).toBe(CONTEXT_COMPACTION_STATUS.compacted)
  })

  it("idle compactor measures text bytes so tail provider_state does not falsely reject valid savings", async () => {
    const modelId = "anthropic/claude-sonnet-4-6"
    const messages: ReadonlyArray<StoredMessageEnvelope> = [
      storedMessage("u-1", ROLE.user, "U1 ".repeat(1_000)),
      storedMessage("a-1", ROLE.assistant, "A1 ".repeat(1_000)),
      storedMessage("u-2", ROLE.user, "U2 ".repeat(1_000)),
      storedMessage("a-2", ROLE.assistant, "A2 ".repeat(1_000)),
      storedMessage("u-3", ROLE.user, "U3 ".repeat(1_000)),
      storedMessage("a-3", ROLE.assistant, "A3 ".repeat(1_000)),
      storedMessage("u-4", ROLE.user, "Short tail question"),
      storedMessage("a-4", ROLE.assistant, "Short tail answer", {
        provider_state: { encrypted_content: "X".repeat(200_000) }
      })
    ]
    const provider = staticProvider("Compact idle summary.")
    const now = Date.now()
    const replayMessages: ReadonlyArray<ChatMessage> = messages
      .slice(0, -1)
      .map((m) =>
        m.role === ROLE.user
          ? { role: ROLE.user, message_id: m.message_id, content: String(m.content) }
          : { role: ROLE.assistant, message_id: m.message_id, content: String(m.content) }
      )
    const candidate: IdleCompactionCandidate = {
      sessionId: "s-idle",
      provider,
      startedAt: now - 5_000,
      dueAt: now,
      inputTokens: 70_000,
      request: {
        model: modelId,
        reasoningEffort: "none",
        messages: [{ role: ROLE.system, content: "system" }, ...replayMessages],
        tools: [],
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        cacheScope: "tree-1",
        renderInteraction: () => ""
      },
      response: {
        _tag: "Completed",
        message: {
          role: ROLE.assistant,
          content: "Short tail answer",
          tool_calls: null,
          reasoning_content: null
        },
        finish_reason: "stop",
        usage: { prompt_tokens: 10_000, cache_read_tokens: 60_000, completion_tokens: 200 },
        model: modelId
      }
    }
    const decisions: Array<IdleCompactionDecision> = []
    let committed = false
    await Effect.runPromise(
      Effect.gen(function* () {
        const compactIdle = yield* makeIdleCompactor({
          report: (decision) => decisions.push(decision),
          commit: () =>
            Effect.sync(() => {
              committed = true
            })
        })
        yield* compactIdle(candidate, new AbortController().signal)
      }).pipe(
        Effect.provide(
          makeDepsLayer({
            provider,
            modelId,
            planLimits: dummyPlanLimits,
            store: {
              snapshot: () =>
                Effect.succeed(makeSnapshot("s-idle", messages, ["u-1", "u-2", "u-3", "u-4"]))
            }
          })
        )
      )
    )
    expect(committed).toBe(true)
    expect(decisions.at(-1)?.decision).toBe("ran")
  })

  it("manual compaction resolves chat reasoningEffort for warm cache replay", async () => {
    const modelId = "gemini-4-neon"
    const messages: ReadonlyArray<StoredMessageEnvelope> = [
      storedMessage("u-1", ROLE.user, "U1 ".repeat(1_000)),
      storedMessage("a-1", ROLE.assistant, "A1 ".repeat(1_000)),
      storedMessage("u-2", ROLE.user, "U2 ".repeat(1_000)),
      storedMessage("a-2", ROLE.assistant, "A2 ".repeat(1_000)),
      storedMessage("u-3", ROLE.user, "Recent question"),
      storedMessage("a-3", ROLE.assistant, "Recent answer")
    ]
    const seen: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => {
        seen.push(request)
        return [
          {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: "Compact handoff.",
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
    const replay: ReadonlyArray<ChatMessage> = messages.slice(0, -1).map((m) => ({
      role: m.role === ROLE.user ? ROLE.user : ROLE.assistant,
      message_id: m.message_id,
      content: String(m.content)
    }))
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* ContextCompaction
        service.rememberRequest({
          sessionId: "s-warm",
          provider,
          startedAt: Date.now() - 5_000,
          request: {
            model: modelId,
            reasoningEffort: "medium",
            messages: [{ role: ROLE.system, content: "system" }, ...replay],
            tools: [],
            deferredTools: [],
            toolChoice: ToolChoice.AUTO,
            cacheScope: "tree-warm",
            renderInteraction: () => ""
          },
          response: {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: "Recent answer",
              tool_calls: null,
              reasoning_content: null
            },
            finish_reason: "stop",
            usage: { prompt_tokens: 10_000, cache_read_tokens: 560_000, completion_tokens: 200 },
            model: modelId
          }
        })
        return yield* service.manual("s-warm")
      }).pipe(
        Effect.provide(
          ContextCompaction.layer.pipe(
            Layer.provide(
              makeDepsLayer({
                provider,
                modelId,
                reasoningEffort: "medium",
                hardLimit: 1_000_000,
                store: {
                  snapshot: () =>
                    Effect.succeed(makeSnapshot("s-warm", messages, ["u-1", "u-2", "u-3"])),
                  commit: ({ handoff }) =>
                    Effect.succeed({
                      sessionId: "s-warm",
                      contextGeneration: 2,
                      messagesBefore: messages.length,
                      messagesAfter: 3,
                      messages: [handoff.envelope, ...messages.slice(-2)]
                    })
                }
              })
            )
          )
        )
      )
    )
    expect(result.status).toBe(CONTEXT_COMPACTION_STATUS.compacted)
    expect(seen).toHaveLength(1)
    expect({
      cacheScope: seen[0]?.cacheScope,
      reasoningEffort: seen[0]?.reasoningEffort,
      maxOutputTokens: seen[0]?.maxOutputTokens
    }).toEqual({
      cacheScope: "tree-warm",
      reasoningEffort: "medium",
      maxOutputTokens: defaultCompactionSummaryTargetTokens(1_000_000) + 32_768
    })
  })
})
