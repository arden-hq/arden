import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { zstdDecompressSync } from "node:zlib"
import { ToolChoice } from "@arden-hq/loop"
import { isRecord } from "@arden-hq/std/json"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import { makeOpenAiCodexRuntime } from "../src/providers/openai-codex/runtime.js"
import { resolveCodexClientVersion } from "../src/providers/openai-codex/wire.js"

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

  it("defaults chat and aside to gpt-6.3-astra fast, background to sol, and helper to luna", async () => {
    const body = JSON.stringify({
      models: [
        {
          slug: "gpt-6.3-astra",
          display_name: "GPT-6.3 Astra",
          visibility: "list",
          context_window: 256_000,
          default_reasoning_level: "medium",
          supported_reasoning_levels: [
            { effort: "low" },
            { effort: "medium" },
            { effort: "high" },
            { effort: "xhigh" },
            { effort: "max" },
            { effort: "ultra" },
            { effort: "persistent" }
          ],
          service_tiers: [{ id: "priority", name: "Fast" }]
        },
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
          slug: "gpt-6.2-luna",
          display_name: "GPT-6.2 Luna",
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
    expect(runtime?.modelHost.models[0]?.reasoningEfforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max"
    ])
    expect(runtime?.modelHost.defaults).toEqual({
      chatModelId: "openai-codex/gpt-6.3-astra",
      reasoningEfforts: {
        "openai-codex/gpt-6.3-astra": "medium",
        "openai-codex/gpt-6.2-sol": "medium",
        "openai-codex/gpt-6.2-luna": "medium"
      },
      serviceTiers: { "openai-codex/gpt-6.3-astra": "fast" },
      roles: {
        background: {
          modelId: "openai-codex/gpt-6.2-sol",
          reasoningEffort: null,
          serviceTier: null
        },
        helper: {
          modelId: "openai-codex/gpt-6.2-luna",
          reasoningEffort: null,
          serviceTier: null
        },
        aside: {
          modelId: "openai-codex/gpt-6.3-astra",
          reasoningEffort: null,
          serviceTier: "fast"
        }
      }
    })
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
    expect(runtime?.modelHost.defaults.chatModelId).toBe("openai-codex/gpt-6.2-sol")
    expect(runtime?.modelHost.defaults.roles.helper.modelId).toBe("openai-codex/gpt-6-luna")
  })

  it("sends codex-rs wire headers, zstd HTTP bodies, and input_developer instructions on chat and approval review", async () => {
    const jwt = `h.${Buffer.from(
      JSON.stringify({ "https://api.openai.com/auth": { chatgpt_data_residency: "us" } })
    ).toString("base64url")}.s`
    const residencyCred = {
      accessToken: jwt,
      headers: { "chatgpt-account-id": "acct-us" }
    }
    const sseBody = (id: string, text: string) =>
      `event: response.completed\ndata: ${JSON.stringify({
        type: "response.completed",
        response: {
          id,
          status: "completed",
          output: [
            {
              id: `msg_${id}`,
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text, annotations: [], logprobs: [] }]
            }
          ],
          usage: {
            input_tokens: 10,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens: 4
          }
        }
      })}\n\n`

    const captured: Array<{
      readonly headers: Record<string, string>
      readonly body: Record<string, unknown>
    }> = []
    let callCount = 0
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      callCount += 1
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      )
      const rawBody = init?.body
      const decodeBody = (): string => {
        if (headers.get("content-encoding") === "zstd" && rawBody instanceof Uint8Array) {
          return zstdDecompressSync(rawBody).toString("utf8")
        }
        return typeof rawBody === "string" ? rawBody : "{}"
      }
      const parsed: unknown = JSON.parse(decodeBody())
      if (!isRecord(parsed)) throw new Error("Expected JSON object payload")
      captured.push({ headers: Object.fromEntries(headers.entries()), body: parsed })
      const responseHeaders = new Headers({ "content-type": "text/event-stream" })
      if (callCount === 1) responseHeaders.set("x-codex-turn-state", "ts-session-a-1")
      return new Response(sseBody(`resp_${callCount}`, '{"ok":true}'), {
        status: 200,
        headers: responseHeaders
      })
    }

    const runtime = await makeOpenAiCodexRuntime({
      credentials: { get: async () => residencyCred },
      initialCredential: residencyCred,
      resolveClientVersion: async () => "0.174.0",
      httpGet: async () => new Response(CATALOG_RESPONSE, { status: 200 }),
      fetch: mockFetch
    })
    if (runtime === null) throw new Error("Expected Codex runtime")

    for await (const _ of await runtime.provider.stream({
      messages: [
        { role: ROLE.system, content: "Arden base instructions." },
        { role: ROLE.user, content: "ping" }
      ],
      model: "openai-codex/gpt-6.2-sol",
      serviceTier: "fast",
      cacheScope: "session-a",
      tools: [],
      deferredTools: [],
      toolChoice: ToolChoice.NONE,
      renderInteraction: () => "",
      signal: new AbortController().signal
    })) {
      void _
    }
    await runtime.approvalReview.complete({
      system: "review",
      user: "check",
      cacheScope: "session-a",
      responseFormat: {
        name: "review",
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] }
      },
      signal: new AbortController().signal
    })

    expect(captured).toHaveLength(2)
    expect(captured[0]?.headers["content-encoding"]).toBe("zstd")
    expect(captured[0]?.headers["openai-beta"]).toBeUndefined()
    expect(captured[0]?.headers["session-id"]).toBe("session-a")
    expect(captured[0]?.headers["session_id"]).toBeUndefined()
    expect(captured[0]?.headers["thread-id"]).toBe("session-a")
    expect(captured[0]?.headers["x-client-request-id"]).toBe("session-a")
    expect(captured[0]?.headers["x-codex-turn-state"]).toBeUndefined()
    expect(captured[0]?.headers["x-codex-routing-hint"]).toBe("model=gpt-6.2-sol;tier=priority")
    expect(captured[0]?.headers["x-codex-exclude"]).toBe("tools,usage.attribution")
    expect(captured[0]?.headers["x-codex-exclude-stream-fields"]).toBe(
      "delta.sequence_number,reasoning.added.encrypted_content"
    )
    expect(captured[0]?.headers["x-openai-internal-codex-residency"]).toBe("us")
    expect(captured[0]?.body["instructions"]).toBeUndefined()
    expect(captured[0]?.body["input"]).toEqual([
      {
        type: "message",
        role: ROLE.developer,
        content: [{ type: "input_text", text: "Arden base instructions." }]
      },
      { role: ROLE.user, content: "ping" }
    ])

    expect(captured[1]?.headers["session-id"]).toBe("session-a")
    expect(captured[1]?.headers["x-codex-turn-state"]).toBeUndefined()
    expect(captured[1]?.headers["x-codex-guardian"]).toBe("reviewer")
    expect(captured[1]?.headers["x-codex-routing-hint"]).toBeUndefined()
    expect(captured[1]?.headers["x-codex-exclude"]).toBeUndefined()
    expect(captured[1]?.body["instructions"]).toBeUndefined()
  })

  it("caches npm-discovered client version locally and falls back to it when npm fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "codex-version-cache-"))
    try {
      const codexCachePath = join(dir, "models_cache.json")
      const fallbackCachePath = join(dir, "codex-client-version.json")
      await writeFile(codexCachePath, "{malformed")
      const discovered = await resolveCodexClientVersion({
        codexCachePath,
        fallbackCachePath,
        startupGet: async () =>
          new Response(JSON.stringify({ version: "0.180.0" }), { status: 200 })
      })
      expect(discovered).toBe("0.180.0")
      const cached = await resolveCodexClientVersion({
        codexCachePath,
        fallbackCachePath,
        startupGet: async () => {
          throw new Error("npm offline")
        }
      })
      expect(cached).toBe("0.180.0")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("picks the newer client version between npm and models_cache.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "codex-version-newer-"))
    try {
      const codexCachePath = join(dir, "models_cache.json")
      const fallbackCachePath = join(dir, "codex-client-version.json")
      await writeFile(codexCachePath, JSON.stringify({ client_version: "0.174.0" }))
      const fromNpm = await resolveCodexClientVersion({
        codexCachePath,
        fallbackCachePath,
        startupGet: async () =>
          new Response(JSON.stringify({ version: "0.177.1" }), { status: 200 })
      })
      expect(fromNpm).toBe("0.177.1")

      await writeFile(codexCachePath, JSON.stringify({ client_version: "0.178.0" }))
      const fromCodexCache = await resolveCodexClientVersion({
        codexCachePath,
        fallbackCachePath,
        startupGet: async () =>
          new Response(JSON.stringify({ version: "0.177.1" }), { status: 200 })
      })
      expect(fromCodexCache).toBe("0.178.0")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
