import {
  MODEL_RESET_SCOPE,
  MODEL_SETTINGS_CHANGE,
  MODEL_TARGET,
  SERVICE_TIER_TARGET,
  mapSettings,
  ModelSettingsResponseSchema
} from "@arden-hq/protocol/models"
import { Effect, Layer, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { modelSettingsResponse } from "../src/http/routes/models.js"
import { MODEL_HOST_SOURCE, type ModelHost } from "../src/models/host.js"
import {
  applyPatch,
  makeSettingsRuntime,
  resetScope,
  selectModel,
  selectRole,
  snapshot
} from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { anthropicServiceTiers } from "../src/providers/anthropic/route.js"
import { openAiServiceTiers } from "../src/providers/openai-api/route.js"
import { sqlitePersistenceLayer, withTempDatabaseFile } from "./fixtures/temp-database.js"

const HOST: ModelHost = {
  models: [
    {
      id: "openai-codex/gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      provider: { id: "openai-codex", name: "OpenAI Codex" },
      reasoningEfforts: ["low", "medium", "high"],
      serviceTiers: ["standard", "fast", "ultrafast"],
      context: { hardLimit: 256_000, compactionTrigger: 194_560 }
    },
    {
      id: "openai-codex/gpt-6-luna",
      name: "GPT-6 Luna",
      provider: { id: "openai-codex", name: "OpenAI Codex" },
      reasoningEfforts: ["low", "medium"],
      serviceTiers: ["standard", "fast"],
      context: { hardLimit: 256_000, compactionTrigger: 194_560 }
    },
    {
      id: "claude-sonnet-5.5",
      name: "Claude Sonnet 5.5",
      provider: { id: "anthropic", name: "Anthropic" },
      reasoningEfforts: ["low", "medium", "high"],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: "openai-codex/gpt-6.2-sol",
    reasoningEfforts: { "openai-codex/gpt-6.2-sol": "medium" },
    roles: {
      background: { modelId: null, reasoningEffort: null, serviceTier: null },
      helper: { modelId: "openai-codex/gpt-6-luna", reasoningEffort: null, serviceTier: null },
      aside: { modelId: null, reasoningEffort: null, serviceTier: null }
    }
  }
}

describe("model service tier settings", () => {
  it("applies per-model serviceTier without letting roles inherit chat speed", () => {
    const runtime = makeSettingsRuntime(HOST)
    const patched = applyPatch(
      runtime.defaults,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
          modelId: "openai-codex/gpt-6.2-sol",
          serviceTier: { kind: SERVICE_TIER_TARGET.tier, tier: "ultrafast" }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(patched)).toBe(true)
    if (Result.isFailure(patched)) return

    const chat = selectModel(patched.success, null, runtime)
    const background = selectRole(patched.success, "background", runtime)
    const helper = selectRole(patched.success, "helper", runtime)
    expect(Result.isSuccess(chat) && chat.success).toEqual({
      modelId: "openai-codex/gpt-6.2-sol",
      reasoningEffort: "medium",
      serviceTier: "ultrafast"
    })
    expect(Result.isSuccess(background) && background.success).toEqual({
      modelId: "openai-codex/gpt-6.2-sol",
      reasoningEffort: "medium",
      serviceTier: null
    })
    expect(Result.isSuccess(helper) && helper.success).toEqual({
      modelId: "openai-codex/gpt-6-luna",
      reasoningEffort: "medium",
      serviceTier: null
    })

    const snap = snapshot(patched.success, runtime.defaults)
    expect(snap.atDefaults).toEqual({ chat: false, roles: true })

    const wire = modelSettingsResponse(runtime.catalog, snap)
    const decoded = Schema.decodeUnknownSync(ModelSettingsResponseSchema)(wire)
    const mapped = mapSettings(decoded)
    expect(mapped.chat.serviceTier).toBe("ultrafast")
    expect(mapped.chatServiceTiers).toEqual(["standard", "fast", "ultrafast"])
    expect(mapped.serviceTierByModel).toEqual({ "openai-codex/gpt-6.2-sol": "ultrafast" })
    expect(mapped.roles.background.serviceTier).toBeNull()
  })

  it("rejects unsupported service tiers for models", () => {
    const runtime = makeSettingsRuntime(HOST)
    const lunaUltrafast = applyPatch(
      runtime.defaults,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
          modelId: "openai-codex/gpt-6-luna",
          serviceTier: { kind: SERVICE_TIER_TARGET.tier, tier: "ultrafast" }
        }
      ],
      runtime
    )
    expect(Result.isFailure(lunaUltrafast)).toBe(true)

    const claudeFast = applyPatch(
      runtime.defaults,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
          modelId: "claude-sonnet-5.5",
          serviceTier: { kind: SERVICE_TIER_TARGET.tier, tier: "fast" }
        }
      ],
      runtime
    )
    expect(Result.isFailure(claudeFast)).toBe(true)
  })

  it("supports explicit role overrides, clears on role model switch, and resets cleanly", () => {
    const runtime = makeSettingsRuntime(HOST)
    const patched = applyPatch(
      runtime.defaults,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.roleServiceTier,
          role: "helper",
          serviceTier: { kind: SERVICE_TIER_TARGET.tier, tier: "fast" }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(patched)).toBe(true)
    if (Result.isFailure(patched)) return

    const helper = selectRole(patched.success, "helper", runtime)
    expect(Result.isSuccess(helper) && helper.success.serviceTier).toBe("fast")

    const switched = applyPatch(
      patched.success,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.roleModel,
          role: "helper",
          model: { kind: MODEL_TARGET.model, modelId: "claude-sonnet-5.5" }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(switched)).toBe(true)
    if (Result.isFailure(switched)) return
    expect(switched.success.roleOverrides.helper.serviceTier).toBeNull()

    const restored = resetScope(patched.success, runtime.defaults, MODEL_RESET_SCOPE.roles)
    expect(restored.roleOverrides.helper.serviceTier).toBeNull()
  })

  it("infers OpenAI API service tiers per model family", () => {
    expect(openAiServiceTiers("gpt-6.3-astra")).toEqual(["standard", "fast", "ultrafast"])
    expect(openAiServiceTiers("gpt-6.2-sol")).toEqual(["standard", "fast", "ultrafast"])
    expect(openAiServiceTiers("gpt-6.2-astra")).toEqual(["standard", "fast", "ultrafast"])
    expect(openAiServiceTiers("gpt-6.1-sol")).toEqual(["standard", "fast", "ultrafast"])
    expect(openAiServiceTiers("gpt-6-astra")).toEqual(["standard", "fast", "ultrafast"])
    expect(openAiServiceTiers("gpt-6-sol")).toEqual(["standard", "fast"])
    expect(openAiServiceTiers("gpt-6.2-sol-healthcare")).toEqual(["standard", "fast"])
    expect(openAiServiceTiers("gpt-6-luna")).toEqual(["standard", "fast"])
    expect(openAiServiceTiers("gpt-5.4")).toEqual(["standard", "fast"])
    expect(openAiServiceTiers("gpt-4o")).toEqual(["standard", "fast"])
    expect(openAiServiceTiers("gpt-5.4-nano")).toEqual([])
    expect(openAiServiceTiers("gpt-3.5-turbo")).toEqual([])
  })

  it("scopes service_tier per session, overrides model default, and clears incompatible tiers on model switch", async () => {
    await withTempDatabaseFile((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const models = yield* ModelStore
          const chatA = yield* sessions.create({})
          const chatB = yield* sessions.create({})

          yield* models.setSessionServiceTier(chatA.sessionId, "ultrafast")
          expect(yield* models.selection(chatA.sessionId)).toEqual({
            modelId: "openai-codex/gpt-6.2-sol",
            reasoningEffort: "medium",
            serviceTier: "ultrafast"
          })
          expect(yield* models.selection(chatB.sessionId)).toEqual({
            modelId: "openai-codex/gpt-6.2-sol",
            reasoningEffort: "medium",
            serviceTier: null
          })

          yield* models.patch([
            {
              kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
              modelId: "openai-codex/gpt-6.2-sol",
              serviceTier: { kind: SERVICE_TIER_TARGET.tier, tier: "fast" }
            }
          ])
          expect((yield* models.selection(chatB.sessionId)).serviceTier).toBe("fast")
          expect((yield* models.selection(chatA.sessionId)).serviceTier).toBe("ultrafast")

          yield* models.setSessionServiceTier(chatB.sessionId, "standard")
          expect((yield* models.selection(chatB.sessionId)).serviceTier).toBeNull()

          const listed = yield* sessions.list({
            sessionIds: [chatA.sessionId, chatB.sessionId]
          })
          const byId = new Map(listed.map((row) => [row.sessionId, row]))
          expect(byId.get(chatA.sessionId)?.serviceTier).toBe("ultrafast")
          expect(byId.get(chatB.sessionId)?.serviceTier).toBe("standard")

          const switchedIncompatible = yield* models.setSessionModel(
            chatA.sessionId,
            "openai-codex/gpt-6-luna"
          )
          expect(switchedIncompatible.overrideServiceTier).toBeNull()
          expect(switchedIncompatible.serviceTier).toBeNull()

          const rejected = yield* Effect.result(
            models.setSessionServiceTier(chatA.sessionId, "ultrafast")
          )
          expect(Result.isFailure(rejected)).toBe(true)

          yield* models.setSessionServiceTier(chatA.sessionId, "fast")
          const switchedCompatible = yield* models.setSessionModel(
            chatA.sessionId,
            "openai-codex/gpt-6.2-sol"
          )
          expect(switchedCompatible.overrideServiceTier).toBe("fast")
          expect(switchedCompatible.serviceTier).toBe("fast")
        }).pipe(
          Effect.provide(
            sqlitePersistenceLayer({
              dataDir: null,
              filename,
              models: { kind: MODEL_HOST_SOURCE.ready, host: HOST }
            }).pipe(Layer.provide(PersistenceWriteQueue.layer))
          )
        )
      )
    )
  })

  it("allows overriding a fast-by-default chat model back to standard and restoring defaults", () => {
    const fastHost: ModelHost = {
      ...HOST,
      defaults: {
        ...HOST.defaults,
        serviceTiers: { "openai-codex/gpt-6.2-sol": "fast" },
        roles: {
          ...HOST.defaults.roles,
          aside: {
            modelId: "openai-codex/gpt-6.2-sol",
            reasoningEffort: null,
            serviceTier: "fast"
          }
        }
      }
    }
    const runtime = makeSettingsRuntime(fastHost)
    expect(snapshot(runtime.defaults, runtime.defaults).atDefaults).toEqual({
      chat: true,
      roles: true
    })
    expect(selectModel(runtime.defaults, null, runtime)).toEqual(
      Result.succeed({
        modelId: "openai-codex/gpt-6.2-sol",
        reasoningEffort: "medium",
        serviceTier: "fast"
      })
    )
    expect(selectRole(runtime.defaults, "aside", runtime)).toEqual(
      Result.succeed({
        modelId: "openai-codex/gpt-6.2-sol",
        reasoningEffort: "medium",
        serviceTier: "fast"
      })
    )

    const standard = applyPatch(
      runtime.defaults,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelServiceTier,
          modelId: "openai-codex/gpt-6.2-sol",
          serviceTier: { kind: SERVICE_TIER_TARGET.default }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(standard)).toBe(true)
    if (Result.isFailure(standard)) return

    expect(selectModel(standard.success, null, runtime)).toEqual(
      Result.succeed({
        modelId: "openai-codex/gpt-6.2-sol",
        reasoningEffort: "medium",
        serviceTier: null
      })
    )
    expect(snapshot(standard.success, runtime.defaults).atDefaults).toEqual({
      chat: false,
      roles: true
    })

    const restored = resetScope(standard.success, runtime.defaults, MODEL_RESET_SCOPE.chat)
    expect(selectModel(restored, null, runtime)).toEqual(
      Result.succeed({
        modelId: "openai-codex/gpt-6.2-sol",
        reasoningEffort: "medium",
        serviceTier: "fast"
      })
    )
    expect(snapshot(restored, runtime.defaults).atDefaults).toEqual({ chat: true, roles: true })
  })

  it("declares fast service tier for Anthropic Opus 4.6 and Opus 5+ only", () => {
    expect(anthropicServiceTiers("claude-opus-4-6")).toEqual(["standard", "fast"])
    expect(anthropicServiceTiers("claude-opus-5-5")).toEqual(["standard", "fast"])
    expect(anthropicServiceTiers("claude-opus-4-7")).toEqual([])
    expect(anthropicServiceTiers("claude-opus-4-5")).toEqual([])
    expect(anthropicServiceTiers("claude-sonnet-4-6")).toEqual([])
    expect(anthropicServiceTiers("claude-haiku-4-5")).toEqual([])
  })
})
