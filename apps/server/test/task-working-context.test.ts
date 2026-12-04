import { expect, it } from "vitest"

import type { TaskWorkerSnapshot } from "../src/persistence/automations/job-prompt.js"
import { taskWorkingContext } from "../src/tools/task-working-context.js"

const question = `question:${"a".repeat(64)}`
const itemId = "11111111-2222-4333-8444-555555555555"

const snapshot: TaskWorkerSnapshot = {
  itemId,
  stableKey: "ship-it",
  taskRef: "ship-it~k3x9ab",
  text: "Ship it",
  body: undefined,
  state: undefined,
  dueAt: undefined,
  nextAttemptAt: undefined,
  blockReason: undefined,
  status: "open",
  owner: "worker",
  workMode: "full",
  blocked: false,
  waitingOn: undefined,
  updatedAt: "2026-11-28T10:00:00.000Z",
  space: {
    spaceId: "22222222-2222-4333-8444-555555555555",
    spaceRef: "delivery~abc123",
    spaceName: "Delivery",
    spaceInstructions: undefined,
    pagePath: undefined
  },
  speaksIn: "space",
  comments: [],
  history: [],
  saved: [{ ref: "report-md~k3x9ab", name: "report.md", createdAt: "2026-11-28T09:00:00.000Z" }],
  sources: [],
  stalledRuns: 0,
  openQuestion: undefined,
  contract: {
    lines: [
      {
        kind: "criterion",
        lineId: 3,
        text: "Report saved",
        sourceMessageId: "33333333-2222-4333-8444-555555555555",
        evidence: [
          {
            evidence: { kind: "attachment", attachment_id: 41, name: "report.md" },
            recorded_at: "2026-11-28T09:00:00.000Z"
          }
        ]
      }
    ],
    pending: [
      {
        questionId: question,
        change: { kind: "retire", line_id: 3 }
      }
    ]
  }
}

it("shows a Task's working context without its ids", () => {
  const text = JSON.stringify(taskWorkingContext(snapshot))
  expect(text).toContain("ship-it~k3x9ab")
  expect(text).toContain("report-md~k3x9ab")
  expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|question:|"attachment_id|\b41\b/)
})
