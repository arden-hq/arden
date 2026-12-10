import { describe, expect, it } from "vitest"
import { makeOpenAiCodexRuntime } from "../src/providers/openai-codex/runtime.js"

const CATALOG_RESPONSE = JSON.stringify({
  models: [
    {
      slug: "gpt-6.2-sol",
      display_name: "GPT-6.2 Sol",
      visibility: "list",
      context_window: 256_000,
      default_reasoning_level: "medium",
      supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }]
    }
  ]
})

const CREDENTIAL = {
  accessToken: "test-access-token",
  headers: { "chatgpt-account-id": "acct-test" }
}

const CREDENTIALS = {
  get: async () => CREDENTIAL
}

describe("makeOpenAiCodexRuntime startup retries", () => {
  it("retries catalog fetch after a timeout error", async () => {
    let calls = 0
    const runtime = await makeOpenAiCodexRuntime({
      credentials: CREDENTIALS,
      initialCredential: CREDENTIAL,
      catalogTimeoutMs: 50,
      resolveClientVersion: async () => "0.42.0",
      httpGet: async () => {
        calls += 1
        if (calls === 1) {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
        }
        return new Response(CATALOG_RESPONSE, { status: 200 })
      }
    })
    expect(calls).toBe(2)
    expect(runtime?.modelHost.models.map((m) => m.id)).toEqual(["openai-codex/gpt-6.2-sol"])
  })

  it("retries catalog fetch after HTTP 503", async () => {
    let calls = 0
    const runtime = await makeOpenAiCodexRuntime({
      credentials: CREDENTIALS,
      initialCredential: CREDENTIAL,
      catalogTimeoutMs: 50,
      resolveClientVersion: async () => "0.42.0",
      httpGet: async () => {
        calls += 1
        if (calls === 1) {
          return new Response("upstream unavailable", { status: 503 })
        }
        return new Response(CATALOG_RESPONSE, { status: 200 })
      }
    })
    expect(calls).toBe(2)
    expect(runtime?.modelHost.models.map((m) => m.id)).toEqual(["openai-codex/gpt-6.2-sol"])
  })

  it("does not retry HTTP 403 authentication errors", async () => {
    let calls = 0
    const runtime = await makeOpenAiCodexRuntime({
      credentials: CREDENTIALS,
      initialCredential: CREDENTIAL,
      catalogTimeoutMs: 50,
      resolveClientVersion: async () => "0.42.0",
      httpGet: async () => {
        calls += 1
        return new Response("forbidden", { status: 403 })
      }
    })
    expect(calls).toBe(1)
    expect(runtime).toBeNull()
  })

  it("parses Codex service_tiers into model serviceTiers", async () => {
    const body = JSON.stringify({
      models: [
        {
          slug: "gpt-6.2-sol",
          display_name: "GPT-6.2 Sol",
          visibility: "list",
          context_window: 256_000,
          default_reasoning_level: "medium",
          supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }],
          service_tiers: [
            { id: "priority", name: "Fast" },
            { id: "ultrafast", name: "Ultrafast" }
          ]
        },
        {
          slug: "gpt-6-luna",
          display_name: "GPT-6 Luna",
          visibility: "list",
          context_window: 256_000,
          default_reasoning_level: "medium",
          supported_reasoning_levels: [{ effort: "medium" }],
          service_tiers: [{ id: "priority", name: "Fast" }]
        }
      ]
    })
    const runtime = await makeOpenAiCodexRuntime({
      credentials: CREDENTIALS,
      initialCredential: CREDENTIAL,
      resolveClientVersion: async () => "0.174.0",
      httpGet: async () => new Response(body, { status: 200 })
    })
    expect(
      runtime?.modelHost.models.map((m) => ({ id: m.id, serviceTiers: m.serviceTiers }))
    ).toEqual([
      { id: "openai-codex/gpt-6.2-sol", serviceTiers: ["standard", "fast", "ultrafast"] },
      { id: "openai-codex/gpt-6-luna", serviceTiers: ["standard", "fast"] }
    ])
  })
})
