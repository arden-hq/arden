import { expect, it } from "vitest"
import {
  ACTIVE_WORK,
  FORWARDED_FROM,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  RUNTIME_RUN,
  SENT_FROM,
  STEER_STAMP,
  type HistoryMessage
} from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  boundConversationWindow,
  snapshotJsonBytes,
  type HistoryRows
} from "../src/chat/history.js"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"

const CAPACITY = 4 * 1024 * 1024

const userMessage = (index: number): HistoryMessage => ({
  message_id: `m${index}`,
  turn_id: `m${index}`,
  role: ROLE.user,
  content: "x".repeat(60_000),
  seq: index + 1,
  created_at: "2026-01-01T00:00:01.000Z",
  client: { kind: MESSAGE_CLIENT.untracked },
  applied: { kind: STEER_STAMP.unstamped },
  context: [],
  reply_to: [],
  compact: false,
  images: [],
  question_answer: { kind: QUESTION_ANSWER_ROW.none },
  sent_from: { kind: SENT_FROM.typed },
  forwarded_from: { kind: FORWARDED_FROM.original }
})

const largeHistory = (): HistoryRows => {
  const base: Omit<HistoryRows, "transcript"> = {
    messages: Array.from({ length: 100 }, (_, index) => userMessage(index)),
    active_work_tail: { kind: ACTIVE_WORK.idle },
    runtime: {
      session_id: "s",
      latest_event_seq: 1,
      checkpoint_seq: 1,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: {
      has_more_before: false,
      has_more_after: false,
      bounds: { kind: PAGE_BOUNDS.bounded, before: "m0", after: "m99" }
    },
    turn_shells: []
  }
  return { ...base, transcript: projectHistoryTranscript(base) }
}

it("keeps as many recent messages as fit once the transcript is counted", () => {
  const history = largeHistory()
  const bounded = boundConversationWindow(history, CAPACITY)
  expect(snapshotJsonBytes(bounded)).toBeLessThanOrEqual(CAPACITY)
  expect(bounded.messages.length).toBeGreaterThan(30)
  expect(bounded.messages.at(-1)?.message_id).toBe("m99")
  expect(bounded.transcript.rows.map((row) => row.id)).toEqual(
    bounded.messages.map((message) => message.message_id)
  )
  expect(bounded.page.has_more_before).toBe(true)
})
