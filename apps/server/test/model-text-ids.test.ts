import { RUN_STATUS } from "@arden-hq/protocol/runs"
import { expect, it } from "vitest"
import { renderForkOriginContext } from "../src/context/system-context.js"
import { renderThreadLocations } from "../src/context/thread.js"
import { THREAD_SIDE } from "../src/persistence/focus-choices/store.js"
import { THREAD_LOCATION } from "../src/persistence/focus-choices/thread-location.js"
import { parentCompletion } from "../src/persistence/runs/parent-completion.js"
import { EXECUTION_OUTCOME } from "../src/persistence/runs/outcome-verdict.js"

const SESSION_UUID = "7b37fb64-c187-42aa-9780-76e93ecc4622"
const MESSAGE_UUID = "bd88f742-571d-4359-bde5-306ca64f5c2f"

it("names the other chat in a thread line and never a thread id", () => {
  const threads = [
    {
      ref: "pricing~cccccc",
      name: "Pricing",
      side: THREAD_SIDE.source,
      location: THREAD_LOCATION.target,
      transition: "moved",
      at: "2026-11-28T10:00:00.000Z",
      source: { ref: "main-chat~aaaaaa", name: "Main" },
      target: { ref: "pricing-chat~bbbbbb", name: "Pricing chat" }
    }
  ] as const
  const rendered = renderThreadLocations(threads, true)
  expect(renderThreadLocations(threads, false)).not.toContain("thread_bring_back")
  expect(rendered).toContain('thread_bring_back with thread_ref "pricing~cccccc"')
  expect(rendered).not.toContain("thread_id")
  expect(rendered).not.toContain("question:")
})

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
