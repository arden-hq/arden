import { describe, expect, it } from "vitest"

import {
  errorMessage,
  failureText,
  redactedFailureText,
  toError,
  withoutErrorClass
} from "../src/errors.js"

describe("errorMessage", () => {
  it("reads an Error's message, else the fallback, else the value as text", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom")
    expect(errorMessage("plain", "fallback")).toBe("fallback")
    expect(errorMessage(42)).toBe("42")
  })

  it("wraps a thrown non-Error once and passes an Error through", () => {
    const original = new Error("kept")
    expect(toError(original)).toBe(original)
    expect(toError("text").cause).toBe("text")
  })
})

describe("redactedFailureText", () => {
  it("keeps credentials out of a stored failure", () => {
    const text = redactedFailureText(
      "GET https://user:hunter2@host/x failed\nAuthorization: Bearer abc.def api_key=sk-123 token: 'tok'"
    )
    expect(text).not.toMatch(/hunter2|abc\.def|sk-123|tok'/)
    expect(text).toContain("[redacted]")
    expect(text).not.toContain("\n")
  })

  it("cuts to the limit", () => {
    expect(redactedFailureText("x".repeat(5_000))).toHaveLength(2_000)
  })
})

describe("failureText", () => {
  class WikiError extends Error {
    override readonly name = "WikiError"
  }

  it("is the message without the class name, redacted, with a fallback when empty", () => {
    expect(failureText(new WikiError("daily/README.md was changed"), "x")).toBe(
      "daily/README.md was changed"
    )
    expect(failureText(new Error("token=abc"), "x")).toBe("token=[redacted]")
    expect(failureText(new Error(""), "Job failed")).toBe("Job failed")
  })

  it("strips a stored class prefix once, at the start only", () => {
    expect(withoutErrorClass("StructuredCompletionError: The Chat model request failed")).toBe(
      "The Chat model request failed"
    )
    expect(withoutErrorClass("Paused: WikiError: kept inside")).toBe(
      "Paused: WikiError: kept inside"
    )
    expect(withoutErrorClass("Note: plain")).toBe("Note: plain")
  })
})
