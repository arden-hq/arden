import { describe, expect, it } from "vitest"
import {
  CHAT_RUN_ERROR_CODE,
  inTaskWords,
  isRetryableRunFailure,
  providerSentence,
  RUN_FAILURE_TEXT,
  runFailureText
} from "@arden-hq/protocol/chat"

describe("run failure presentation", () => {
  it("explains 503 high-demand errors cleanly for both classified and legacy records", () => {
    const raw =
      'model-server-bfcf7d2b-0b39-40b9-a925-c9d1792245ae request failed with status 503: {"error":{"message":"gemini-4-neon is currently experiencing high demand, spikes in demand are usually temporary. Please try again later.","code":"service_unavailable"}}'
    const expected = {
      kind: RUN_FAILURE_TEXT.explained,
      text: "gemini-4-neon is currently experiencing high demand, spikes in demand are usually temporary. Please try again later.",
      detail: raw
    }
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, raw)).toEqual(expected)
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerError, raw)).toEqual(expected)
    expect(runFailureText(undefined, raw)).toEqual(expected)
  })

  it("extracts sentences from Gemini arrays, OpenRouter metadata.raw, stream frames, and clipped JSON", () => {
    const geminiArray =
      'Gemini request failed with status 503: [{"error":{"code":503,"message":"The model is overloaded. Please try again later.","status":"UNAVAILABLE"}}]'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, geminiArray)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model is overloaded. Please try again later.",
      detail: geminiArray
    })

    const openRouterRelayed = `OpenRouter request failed with status 429: ${JSON.stringify({
      error: {
        message: "Provider returned error",
        code: 429,
        metadata: {
          raw: JSON.stringify({ error: { message: "Daily token limit exceeded" } }),
          provider_name: "DeepInfra"
        }
      }
    })}`
    expect(runFailureText(CHAT_RUN_ERROR_CODE.rateLimited, openRouterRelayed)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Daily token limit exceeded. Try again in a moment.",
      detail: openRouterRelayed
    })

    const streamFrame =
      "Gemini stream failed (service_unavailable): gemini-4-neon is temporarily busy."
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, streamFrame)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "gemini-4-neon is temporarily busy. Try again in a moment.",
      detail: streamFrame
    })

    const clipped = `Gemini request failed with status 503: {"error":{"code":503,"message":"Service is at capacity in this region.","details":[{"blob":"${"x".repeat(400)}…`
    expect(providerSentence(clipped)).toBe("Service is at capacity in this region.")
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, clipped)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Service is at capacity in this region. Try again in a moment.",
      detail: clipped
    })
  })

  it("handles generic provider overload, HTML gateways, unreachable servers, and dropped streams", () => {
    const anthropic529 =
      'Anthropic request failed with status 529: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, anthropic529)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model provider is temporarily overloaded. Try again in a moment.",
      detail: anthropic529
    })

    const html502 =
      "OpenAI request failed with status 502: <html><head><title>502 Bad Gateway</title></head></html>"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, html502)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model provider is temporarily unavailable. Try again in a moment.",
      detail: html502
    })

    const unreachable =
      "llama.cpp: cannot reach http://127.0.0.1:8080/v1/chat/completions: fetch failed (connect ECONNREFUSED 127.0.0.1:8080)"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, unreachable)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Couldn't reach the model server. Check your connection or model settings, then try again.",
      detail: unreachable
    })

    const idle = "Gemini response stream timed out waiting for a response"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerUnavailable, idle)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model stopped responding before finishing. Try again in a moment.",
      detail: idle
    })
  })

  it("handles rate limits, auth failures, context overflow, model unavailable, and other provider errors", () => {
    const gemini429 =
      'Gemini request failed with status 429: {"error":{"code":429,"message":"Resource has been exhausted.","status":"RESOURCE_EXHAUSTED"}}'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.rateLimited, gemini429)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model provider is rate-limiting requests. Try again in a moment.",
      detail: gemini429
    })

    const auth401 =
      'OpenRouter request failed with status 401: {"error":{"message":"User not found.","code":401}}'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerAuth, auth401)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "The model provider rejected your credentials. Check your API key or account in Settings, then try again.",
      detail: auth401
    })

    const missingKey = "No Gemini API key is saved"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerAuth, missingKey)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "No Gemini API key is saved. Check your API key or account in Settings, then try again.",
      detail: missingKey
    })

    const rawOverflow =
      "OpenAI request failed with status 413: <html><title>413 Request Entity Too Large</title></html>"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.contextLengthExceeded, rawOverflow)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Your input exceeds this model's context window. Shorten the conversation or use a larger-context model.",
      detail: rawOverflow
    })

    const modelMissing =
      'OpenRouter request failed with status 400: {"error":{"message":"openai/no-such-model is not a valid model ID","code":400}}'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.modelUnavailable, modelMissing)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "openai/no-such-model is not a valid model ID. Pick another model for this chat, then try again.",
      detail: modelMissing
    })

    const creditCap =
      'OpenRouter request failed with status 402: {"error":{"message":"Insufficient credits on this account","code":402}}'
    expect(runFailureText(CHAT_RUN_ERROR_CODE.providerError, creditCap)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Insufficient credits on this account. Try again — if it keeps happening, send a report.",
      detail: creditCap
    })
  })

  it("leaves already-plain non-technical messages untouched and adapts task retry wording", () => {
    expect(
      runFailureText(
        CHAT_RUN_ERROR_CODE.providerUnavailable,
        "The model server did not answer. Check the model server in Settings."
      )
    ).toEqual({
      kind: RUN_FAILURE_TEXT.raw,
      text: "The model server did not answer. Check the model server in Settings."
    })
    expect(runFailureText("model_error", "boom")).toEqual({
      kind: RUN_FAILURE_TEXT.raw,
      text: "boom"
    })
    expect(
      inTaskWords("The model provider is temporarily unavailable. Try again in a moment.")
    ).toBe("The model provider is temporarily unavailable. Retry in a moment.")
    expect(
      inTaskWords(
        "The model provider rejected your credentials. Check your API key or account in Settings, then try again."
      )
    ).toBe(
      "The model provider rejected your credentials. Check your API key or account in Settings, then Retry."
    )
  })

  it("explains uncertain tool persistence failures and marks them non-retryable", () => {
    const raw = "Durable tool execution state could not be recorded"
    expect(runFailureText(CHAT_RUN_ERROR_CODE.toolPersistenceFailed, raw)).toEqual({
      kind: RUN_FAILURE_TEXT.explained,
      text: "Arden couldn't confirm whether the action went through. Check before trying again.",
      detail: raw
    })
    expect(isRetryableRunFailure(CHAT_RUN_ERROR_CODE.toolPersistenceFailed)).toBe(false)
    expect(isRetryableRunFailure(CHAT_RUN_ERROR_CODE.providerUnavailable)).toBe(true)
  })
})
