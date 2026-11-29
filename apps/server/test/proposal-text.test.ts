import { describe, expect, it } from "vitest"

import { offeredProposalText } from "../src/tools/task-inference.js"

describe("proposal result text", () => {
  it("names the proposal by its text and carries no id", () => {
    const text = offeredProposalText("Send the invoice", true)
    expect(text).toContain("Send the invoice")
    expect(text).not.toMatch(/proposal_id|task-proposal:|[0-9a-f]{16}/u)
    expect(offeredProposalText("Send the invoice", false)).toContain("Already proposed")
  })
})
