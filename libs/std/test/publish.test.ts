import { expect, it } from "vitest"

import { isPublishTemporary } from "../src/publish.js"

it("recognises the temporary name a publish writes and nothing else", () => {
  expect(isPublishTemporary(".report.json-8b7f2f0e-5c1d-4f8e-9a3b-0c6d2e4f1a7b.tmp")).toBe(true)
  expect(isPublishTemporary("report.json")).toBe(false)
  expect(isPublishTemporary(`${"a".repeat(64)}.text.json`)).toBe(false)
})
