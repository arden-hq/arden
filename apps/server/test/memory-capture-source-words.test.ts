import { describe, expect, it } from "vitest"
import {
  AUTOMATION_SOURCE_WORDS,
  POST_SOURCE_WORDS,
  TASK_SOURCE_WORDS
} from "../src/memory/capture-batches.js"

describe("memory capture source words", () => {
  it("name the kind of source without any id", () => {
    for (const words of [AUTOMATION_SOURCE_WORDS, POST_SOURCE_WORDS, TASK_SOURCE_WORDS]) {
      expect(words).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{24}|queue:|question:|occurrence/u)
      expect(words).toMatch(/not a human assertion$/u)
    }
  })
})
