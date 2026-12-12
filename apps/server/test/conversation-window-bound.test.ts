import { expect, it } from "vitest"
import {
  ACTIVE_WORK,
  CANONICAL_TURN_WORK,
  CONTEXT_BLOCK,
  CONTEXT_LIMIT,
  CONTEXT_MODEL,
  CONTEXT_TEXT,
  FORWARDED_FROM,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  QUESTION_ANSWER_ROW,
  RUNTIME_RUN,
  SENT_FROM,
  STEER_STAMP,
  type HistoryMessage
} from "@arden-hq/protocol/chat"
import { RUN_STATUS } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  boundConversationWindow,
  snapshotJsonBytes,
  stripHistoryRawMessages,
  type FullHistoryResponse,
  type HistoryRows
} from "../src/chat/history.js"
import { projectHistoryTranscript } from "../src/chat/transcript-history.js"

const CAPACITY = 4 * 1024 * 1024

const userMessage = (index: number, size = 60_000, hiddenContextSize = 0): HistoryMessage => ({
  message_id: `m${index}`,
  turn_id: `m${index}`,
  role: ROLE.user,
  content: "x".repeat(size),
  seq: index + 1,
  created_at: "2026-01-01T00:00:01.000Z",
  client: { kind: MESSAGE_CLIENT.untracked },
  applied: { kind: STEER_STAMP.unstamped },
  context:
    hiddenContextSize > 0
      ? [
          {
            kind: CONTEXT_BLOCK.text,
            text_kind: CONTEXT_TEXT.attachment,
            content: "c".repeat(hiddenContextSize)
          }
        ]
      : [],
  reply_to: [],
  compact: false,
  images: [],
  question_answer: { kind: QUESTION_ANSWER_ROW.none },
  sent_from: { kind: SENT_FROM.typed },
  forwarded_from: { kind: FORWARDED_FROM.original },
  reactions: []
})

const historyFromMessages = (messages: ReadonlyArray<HistoryMessage>): HistoryRows => {
  const firstId = messages[0]?.message_id ?? ""
  const lastId = messages.at(-1)?.message_id ?? ""
  const base: Omit<HistoryRows, "transcript"> = {
    messages,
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
      bounds: { kind: PAGE_BOUNDS.bounded, before: firstId, after: lastId }
    },
    turn_shells: []
  }
  return { ...base, transcript: projectHistoryTranscript(base) }
}

const largeHistory = (): HistoryRows =>
  historyFromMessages(Array.from({ length: 100 }, (_, index) => userMessage(index)))

it("budgets against stripped payloads and retains over 60 messages under 4 MiB", () => {
  const history = largeHistory()
  const bounded = boundConversationWindow(history, CAPACITY)
  expect(snapshotJsonBytes(bounded)).toBeLessThanOrEqual(CAPACITY)
  expect("messages" in bounded).toBe(false)
  expect(bounded.transcript.rows.length).toBeGreaterThan(60)
  expect(bounded.transcript.rows.at(-1)?.id).toBe("m99")
  expect(bounded.page.has_more_before).toBe(true)
})

it("converges in O(log N) reprojections on mixed context-heavy and visible-heavy histories", () => {
  const mixedMessages = Array.from({ length: 100 }, (_, index) =>
    index < 50 ? userMessage(index, 20, 80_000) : userMessage(index, 120_000, 0)
  )
  const history = historyFromMessages(mixedMessages)
  let projections = 0
  const bounded = boundConversationWindow(history, CAPACITY, (input) => {
    projections += 1
    return projectHistoryTranscript(input)
  })
  expect(snapshotJsonBytes(bounded)).toBeLessThanOrEqual(CAPACITY)
  expect("messages" in bounded).toBe(false)
  expect(bounded.page.has_more_before).toBe(true)
  expect(bounded.transcript.rows.at(-1)?.id).toBe("m99")
  expect(projections).toBeGreaterThan(0)
  expect(projections).toBeLessThanOrEqual(8)
})

it("finds the earliest fitting cursor when a long message ID makes window size non-monotonic", () => {
  const messages = Array.from({ length: 100 }, (_, index) => {
    const base = userMessage(index, 40)
    if (index === 50) {
      const longId = `m50-${"i".repeat(1_024)}`
      return { ...base, message_id: longId, turn_id: longId }
    }
    return base
  })
  const history = historyFromMessages(messages)
  const sizeAt = (start: number) => {
    const base = {
      ...history,
      messages: history.messages.slice(start),
      page: {
        ...history.page,
        bounds: {
          kind: PAGE_BOUNDS.bounded,
          before: messages[start]?.message_id ?? "",
          after: messages.at(-1)?.message_id ?? ""
        },
        has_more_before: true
      }
    }
    return snapshotJsonBytes({
      active_work_tail: base.active_work_tail,
      runtime: base.runtime,
      page: base.page,
      turn_shells: base.turn_shells,
      transcript: projectHistoryTranscript(base)
    })
  }
  const size49 = sizeAt(49)
  const size50 = sizeAt(50)
  expect(size50).toBeGreaterThan(size49)
  const tightCapacity = size49
  let projections = 0
  const bounded = boundConversationWindow(history, tightCapacity, (input) => {
    projections += 1
    return projectHistoryTranscript(input)
  })
  expect(snapshotJsonBytes(bounded)).toBeLessThanOrEqual(tightCapacity)
  expect(bounded.page.bounds.kind).toBe(PAGE_BOUNDS.bounded)
  if (bounded.page.bounds.kind === PAGE_BOUNDS.bounded) {
    expect(bounded.page.bounds.before).toBe("m49")
  }
  expect(bounded.transcript.rows[0]?.id).toBe("m49")
  expect(projections).toBeGreaterThan(0)
  expect(projections).toBeLessThanOrEqual(8)
})

it("stripHistoryRawMessages omits raw arrays while preserving turn_id, metadata, and transcript", () => {
  const workMessage = userMessage(1, 200)
  const base: Omit<HistoryRows, "transcript"> = {
    messages: [userMessage(0, 200)],
    active_work_tail: {
      kind: ACTIVE_WORK.running,
      work: {
        turn_id: "m0",
        messages: [workMessage],
        page: {
          has_more_before: false,
          has_more_after: false,
          bounds: { kind: PAGE_BOUNDS.bounded, before: "m1", after: "m1" }
        },
        transcript: { kind: CANONICAL_TURN_WORK.none }
      }
    },
    runtime: {
      session_id: "s",
      latest_event_seq: 2,
      checkpoint_seq: 1,
      active_run: {
        kind: RUNTIME_RUN.active,
        run: {
          run_id: "r1",
          turn_id: "m0",
          status: RUN_STATUS.running,
          waiting_tool_call_ids: []
        }
      },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: {
      has_more_before: false,
      has_more_after: false,
      bounds: { kind: PAGE_BOUNDS.bounded, before: "m0", after: "m0" }
    },
    turn_shells: []
  }
  const response: FullHistoryResponse = {
    ...base,
    transcript: projectHistoryTranscript(base),
    context_budget: {
      kind: CONTEXT_LIMIT.unresolved,
      model: { kind: CONTEXT_MODEL.unselected },
      input_tokens: 10,
      message_count: 1
    }
  }
  const stripped = stripHistoryRawMessages(response)
  expect("messages" in stripped).toBe(false)
  expect(stripped.active_work_tail.kind).toBe(ACTIVE_WORK.running)
  if (stripped.active_work_tail.kind === ACTIVE_WORK.running) {
    expect(stripped.active_work_tail.work.turn_id).toBe("m0")
    expect("messages" in stripped.active_work_tail.work).toBe(false)
  }
  expect(stripped.transcript).toEqual(response.transcript)
  expect(stripped.page).toEqual(response.page)
  expect(stripped.runtime).toEqual(response.runtime)
  expect(stripped.turn_shells).toEqual(response.turn_shells)
  expect(stripped.context_budget).toEqual(response.context_budget)

  const bounded = boundConversationWindow(response, CAPACITY)
  expect("messages" in bounded).toBe(false)
  expect(bounded.active_work_tail.kind).toBe(ACTIVE_WORK.running)
  if (bounded.active_work_tail.kind === ACTIVE_WORK.running) {
    expect(bounded.active_work_tail.work.turn_id).toBe("m0")
    expect("messages" in bounded.active_work_tail.work).toBe(false)
  }
})
