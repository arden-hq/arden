import { MODEL_SETTINGS_CHANGE, REASONING_TARGET } from "@arden-hq/protocol/models"
import { Result } from "effect"
import { describe, expect, it } from "vitest"
import type { ModelHost } from "../src/models/host.js"
import {
  applyPatch,
  makeSettingsRuntime,
  selectModel,
  snapshot
} from "../src/persistence/models/settings.js"

const host: ModelHost = {
  models: [
    {
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      provider: { id: "gemini", name: "Gemini" },
      reasoningEfforts: ["low", "medium", "high", "xhigh"],
      context: { hardLimit: 1_048_576, compactionTrigger: 800_000 }
    },
    {
      id: "openai-codex/gpt-6.1-sol",
      name: "GPT 6.1 Sol",
      provider: { id: "codex", name: "Codex" },
      reasoningEfforts: ["low", "medium", "high"],
      context: { hardLimit: 272_000, compactionTrigger: 200_000 }
    },
    {
      id: "gemini-3-pro",
      name: "Gemini 3 Pro",
      provider: { id: "gemini", name: "Gemini" },
      reasoningEfforts: ["low", "high"],
      context: { hardLimit: 1_048_576, compactionTrigger: 800_000 }
    }
  ],
  defaults: {
    chatModelId: "gemini-4-neon",
    reasoningEfforts: { "openai-codex/gpt-6.1-sol": "low" },
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const emptyStored = {
  chatModelId: "gemini-4-neon",
  modelReasoningEfforts: {},
  modelServiceTiers: {},
  roleOverrides: {
    background: { modelId: null, reasoningEffort: null, serviceTier: null },
    helper: { modelId: null, reasoningEffort: null, serviceTier: null },
    aside: { modelId: null, reasoningEffort: null, serviceTier: null }
  }
}

describe("model reasoning effort defaults", () => {
  it("defaults unset models supporting medium to medium while keeping declared defaults and unsupported models intact", () => {
    const runtime = makeSettingsRuntime(host)
    expect(runtime.defaults.modelReasoningEfforts).toEqual({
      "gemini-4-neon": "medium",
      "openai-codex/gpt-6.1-sol": "low"
    })

    const snap = snapshot(emptyStored, runtime.defaults)
    expect(snap.effective.chat).toEqual({
      modelId: "gemini-4-neon",
      reasoningEffort: "medium",
      serviceTier: null
    })
    expect(snap.modelReasoningEfforts).toEqual({
      "gemini-4-neon": "medium",
      "openai-codex/gpt-6.1-sol": "low"
    })
    expect(snap.atDefaults.chat).toBe(true)

    const neon = selectModel(emptyStored, "gemini-4-neon", runtime)
    expect(Result.isSuccess(neon) && neon.success).toEqual({
      modelId: "gemini-4-neon",
      reasoningEffort: "medium",
      serviceTier: null
    })

    const sol = selectModel(emptyStored, "openai-codex/gpt-6.1-sol", runtime)
    expect(Result.isSuccess(sol) && sol.success).toEqual({
      modelId: "openai-codex/gpt-6.1-sol",
      reasoningEffort: "low",
      serviceTier: null
    })

    const pro = selectModel(emptyStored, "gemini-3-pro", runtime)
    expect(Result.isSuccess(pro) && pro.success).toEqual({
      modelId: "gemini-3-pro",
      reasoningEffort: null,
      serviceTier: null
    })
  })

  it("respects explicit overrides and falls back to medium on reset to default", () => {
    const runtime = makeSettingsRuntime(host)
    const raised = applyPatch(
      emptyStored,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelReasoning,
          modelId: "gemini-4-neon",
          reasoning: { kind: REASONING_TARGET.effort, effort: "high" }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(raised)).toBe(true)
    if (!Result.isSuccess(raised)) return
    expect(snapshot(raised.success, runtime.defaults).atDefaults.chat).toBe(false)
    const selectedHigh = selectModel(raised.success, "gemini-4-neon", runtime)
    expect(Result.isSuccess(selectedHigh) && selectedHigh.success).toEqual({
      modelId: "gemini-4-neon",
      reasoningEffort: "high",
      serviceTier: null
    })

    const reset = applyPatch(
      raised.success,
      [
        {
          kind: MODEL_SETTINGS_CHANGE.modelReasoning,
          modelId: "gemini-4-neon",
          reasoning: { kind: REASONING_TARGET.default }
        }
      ],
      runtime
    )
    expect(Result.isSuccess(reset)).toBe(true)
    if (!Result.isSuccess(reset)) return
    expect(snapshot(reset.success, runtime.defaults).atDefaults.chat).toBe(true)
    const selectedReset = selectModel(reset.success, "gemini-4-neon", runtime)
    expect(Result.isSuccess(selectedReset) && selectedReset.success).toEqual({
      modelId: "gemini-4-neon",
      reasoningEffort: "medium",
      serviceTier: null
    })
  })
})
