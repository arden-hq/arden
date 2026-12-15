import { RUN_STATUS } from "@arden-hq/protocol/runs"
import { expect, it } from "vitest"
import { renderForkOriginContext } from "../src/context/system-context.js"
import { parentCompletion } from "../src/persistence/runs/parent-completion.js"
import { EXECUTION_OUTCOME } from "../src/persistence/runs/outcome-verdict.js"

const SESSION_UUID = "7b37fb64-c187-42aa-9780-76e93ecc4622"
const MESSAGE_UUID = "bd88f742-571d-4359-bde5-306ca64f5c2f"

it("describes a fork without the source chat or message ids", () => {
  const withoutRef = renderForkOriginContext({
    sourceSessionId: SESSION_UUID,
    sourceSessionRef: null,
    throughSequence: 4,
    sourceMessageId: MESSAGE_UUID,
    createdAt: "2026-11-28T10:00:00.000Z"
  })
  const withRef = renderForkOriginContext({
    sourceSessionId: SESSION_UUID,
    sourceSessionRef: "calm-otter~a1b2c3",
    throughSequence: 4,
    sourceMessageId: MESSAGE_UUID,
    createdAt: "2026-11-28T10:00:00.000Z"
  })
  for (const text of [withoutRef, withRef]) {
    expect(text).toContain("sequence 4")
    expect(text).not.toContain(SESSION_UUID)
    expect(text).not.toContain(MESSAGE_UUID)
  }
  expect(withRef).toContain("arden:session/calm-otter~a1b2c3")
})

it("points a shortened child report at the chat reference only", () => {
  const report = parentCompletion({
    sessionRef: "steady-crane~ybtexi",
    status: RUN_STATUS.completed,
    stopReason: null,
    ending: { kind: EXECUTION_OUTCOME.finished, detail: null, text: "x".repeat(30_000) },
    noChangeReason: undefined
  })
  expect(report.text).toContain('session_ref "steady-crane~ybtexi"')
  expect(report.text).not.toContain("run_id")
})
