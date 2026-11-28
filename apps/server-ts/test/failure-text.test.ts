import { Cause } from "effect"
import { describe, expect, it } from "vitest"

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

  it("reads an old stored row without its class name", () => {
    expect(inArdenWords("StructuredCompletionError: The Chat model request failed")).toBe(
      "The Chat model request failed"
    )
    expect(inArdenWords(null)).toBeNull()
  })
})
