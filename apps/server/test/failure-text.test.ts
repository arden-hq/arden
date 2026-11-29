import { Cause } from "effect"
import { describe, expect, it } from "vitest"

import { persistedRunFailure } from "../src/chat/run-driver-support.js"
import { inArdenWords } from "../src/persistence/restart-notice.js"
import { serializeOperationalCause } from "../src/runtime/operational-events.js"

class WikiError extends Error {
  override readonly name = "WikiError"
}

describe("failure text a person reads", () => {
  it("never carries the class name of a caught value", () => {
    const error = new WikiError("daily/README.md was changed outside Arden")
    expect(serializeOperationalCause(error)).toBe("daily/README.md was changed outside Arden")
    expect(serializeOperationalCause(Cause.fail(error))).toBe(
      "daily/README.md was changed outside Arden"
    )
  })

  it("keeps the distinct message of a nested cause and redacts secrets", () => {
    const error = new WikiError("Could not save the page", {
      cause: new Error("disk full; token=abc123")
    })
    expect(serializeOperationalCause(Cause.fail(error))).toBe(
      "Could not save the page: disk full; token=[redacted]"
    )
    expect(
      serializeOperationalCause(new Error("same text", { cause: new Error("same text") }))
    ).toBe("same text")
  })

  it("redacts a secret in the failure a run stores and streams", () => {
    const failure = persistedRunFailure(
      Cause.fail(new Error("Provider refused", { cause: new Error("Bearer sk-live-123 rejected") }))
    )
    expect(failure.message).toBe("Bearer [redacted] rejected")
  })

  it("reads an old stored row without its class name", () => {
    expect(inArdenWords("StructuredCompletionError: The Chat model request failed")).toBe(
      "The Chat model request failed"
    )
    expect(inArdenWords(null)).toBeNull()
  })
})
