import { ToolChoice } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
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

  it("sends session-id on Codex chat and approval review requests without cross-turn leakage", async () => {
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

    const seen: Array<{
      readonly sessionId: string | null
      readonly underscoreSessionId: string | null
      readonly turnState: string | null
    }> = []
    let callCount = 0
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      callCount += 1
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      )
      seen.push({
        sessionId: headers.get("session-id"),
        underscoreSessionId: headers.get("session_id"),
        turnState: headers.get("x-codex-turn-state")
      })
      const responseHeaders = new Headers({ "content-type": "text/event-stream" })
      if (callCount === 1) responseHeaders.set("x-codex-turn-state", "ts-session-a-1")
      return new Response(sseBody(`resp_${callCount}`, '{"ok":true}'), {
        status: 200,
        headers: responseHeaders
      })
    }

    const runtime = await makeOpenAiCodexRuntime({
      credentials: CREDENTIALS,
      initialCredential: CREDENTIAL,
      resolveClientVersion: async () => "0.42.0",
      httpGet: async () => new Response(CATALOG_RESPONSE, { status: 200 }),
      fetch: mockFetch
    })
    if (runtime === null) throw new Error("Expected Codex runtime")

    const sendChat = async (cacheScope: string) => {
      for await (const _ of await runtime.provider.stream({
        messages: [{ role: ROLE.user, content: "ping" }],
        model: "openai-codex/gpt-6.2-sol",
        cacheScope,
        tools: [],
        deferredTools: [],
        toolChoice: ToolChoice.NONE,
        renderInteraction: () => "",
        signal: new AbortController().signal
      })) {
        void _
      }
    }

    await sendChat("session-a")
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

    expect(seen).toEqual([
      { sessionId: "session-a", underscoreSessionId: null, turnState: null },
      { sessionId: "session-a", underscoreSessionId: null, turnState: null }
    ])
  })
})
