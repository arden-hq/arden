import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import { renderOwnerInstructions } from "../src/chat/local-instruction-runtime.js"

const AT = "2026-12-02T16:05:00.000Z"

describe("renderOwnerInstructions", () => {
  it("keeps short messages verbatim", () => {
    const recital = renderOwnerInstructions(
      [{ role: ROLE.user, message_id: "m1", created_at: AT, content: "Send the report to Alex." }],
      new Set(["m1"])
    )
    expect(recital).toContain("The user's latest messages, verbatim, newest last.")
    expect(recital).toContain("Send the report to Alex.")
  })

  it("preserves both start and trailing request for long user prompts", () => {
    const longPrompt = [
      "Policy Preamble: follow standard company procedures.",
      "Background details. ".repeat(60),
      "## Request\nUpgrade entitlement 31 to premium 24x7 and email Alex."
    ].join("\n")
    const recital = renderOwnerInstructions(
      [{ role: ROLE.user, message_id: "m2", created_at: AT, content: longPrompt }],
      new Set(["m2"])
    )
    expect(recital).toContain("Excerpts of the user's latest messages")
    expect(recital).toContain("Policy Preamble")
    expect(recital).toContain("[… omitted …]")
    expect(recital).toContain("Upgrade entitlement 31 to premium 24x7 and email Alex.")
  })

  it("keeps the user's answer first for long question_answer messages", () => {
    const qa = `<question_answer>${JSON.stringify({
      answer: "Use the Tuesday 2 PM slot.",
      prompt: "Which slot should I book? ".repeat(30)
    })}</question_answer>`
    const recital = renderOwnerInstructions(
      [
        {
          role: ROLE.user,
          message_id: "m3",
          created_at: AT,
          question_answer: { question_id: "q1" },
          content: qa
        }
      ],
      new Set(["m3"])
    )
    expect(recital).toContain('The user answered: "Use the Tuesday 2 PM slot."')
  })
})
