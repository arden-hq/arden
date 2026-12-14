import { expect, test } from "bun:test";
import {
  QUESTION_PART,
  QUESTION_RESOLUTION,
  QUESTION_TEXT,
  QUESTION_TIMER_FALLBACK,
  RUN_ORIGIN,
  RUN_QUESTION_ANSWER,
  RUN_QUESTION_CONTINUATION,
  RUN_QUESTION_STATUS,
  RUN_QUESTION_TIMER_STATUS,
  RUN_TASK_BINDING,
  type RunQuestion,
  type RunQuestionAnswerValue
} from "@arden-hq/protocol/runs";
import { settledOutcome } from "@/components/domain/askAnswers";
import { joinsChatSurfaces, sameChatGroup } from "@/domain/chat/chatGroups";
import { messageChatGroupMark } from "@/stores/transcript-display";
import { assistantRow } from "@/stores/ui-message";
import { questionGroupMark } from "@/domain/run/answeredStretches";

function settledQuestion({
  id,
  turnId,
  createdAt,
  resolvedAt,
  answer
}: {
  readonly id: string;
  readonly turnId: string;
  readonly createdAt: string;
  readonly resolvedAt: string;
  readonly answer: RunQuestionAnswerValue;
}): RunQuestion {
  return {
    question_id: id,
    run_id: `run-${turnId}`,
    turn_id: turnId,
    session_id: "session",
    destination_session_id: "session",
    context: {
      origin: { kind: RUN_ORIGIN.chat, session_id: "session", turn_id: turnId, chain_depth: 0 },
      task: { kind: RUN_TASK_BINDING.none },
      belongs_to: { kind: "own" }
    },
    content: {
      prompt: "Want me to look at which sites you use most?",
      detail: { kind: QUESTION_TEXT.none },
      choices: [
        { id: "look", label: "Look at my browser history", detail: { kind: QUESTION_TEXT.none } },
        { id: "skip", label: "Skip for now", detail: { kind: QUESTION_TEXT.none } }
      ],
      multiple: false
    },
    status: RUN_QUESTION_STATUS.resolved,
    resolution: {
      kind: QUESTION_RESOLUTION.resolved,
      client_id: "client",
      resolved_at: resolvedAt,
      answer
    },
    continuation: { kind: RUN_QUESTION_CONTINUATION.none },
    focus_choice: { kind: QUESTION_PART.none },
    permission_offer: { kind: QUESTION_PART.none },
    contract_proposal: { kind: QUESTION_PART.none },
    source_title: { kind: QUESTION_PART.none },
    continuity: { kind: QUESTION_PART.none },
    created_at: createdAt,
    timer: { kind: QUESTION_PART.none }
  };
}

const DISMISS: RunQuestionAnswerValue = { kind: RUN_QUESTION_ANSWER.dismiss };

const onboarding = [
  settledQuestion({
    id: "q1",
    turnId: "t1",
    createdAt: "2026-12-07T10:00:00.000Z",
    resolvedAt: "2026-12-07T10:40:00.000Z",
    answer: DISMISS
  }),
  settledQuestion({
    id: "q2",
    turnId: "t2",
    createdAt: "2026-12-07T10:40:05.000Z",
    resolvedAt: "2026-12-07T10:41:00.000Z",
    answer: DISMISS
  }),
  settledQuestion({
    id: "q3",
    turnId: "t3",
    createdAt: "2026-12-07T10:41:05.000Z",
    resolvedAt: "2026-12-07T10:42:00.000Z",
    answer: DISMISS
  })
] as const;

test("settled cards asked by turns that continue the answer join into one stack", () => {
  const [q1, q2, q3] = onboarding;
  const marks = [
    questionGroupMark(q1, false),
    questionGroupMark(q2, true),
    questionGroupMark(q3, true)
  ];
  expect(joinsChatSurfaces("system", "system", marks[0], marks[1])).toBe(true);
  expect(joinsChatSurfaces("system", "system", marks[1], marks[2])).toBe(true);
});

test("the continuation window runs from the answer, not from when the question was asked", () => {
  const [q1, q2] = onboarding;
  expect(sameChatGroup(questionGroupMark(q1, false), questionGroupMark(q2, true))).toBe(true);
  const asked = { ...questionGroupMark(q1, false), until: null };
  expect(sameChatGroup(asked, questionGroupMark(q2, true))).toBe(false);
});

test("a settled card from a fresh turn starts its own stack", () => {
  const [q1, q2] = onboarding;
  expect(sameChatGroup(questionGroupMark(q1, false), questionGroupMark(q2, false))).toBe(false);
});

test("settled cards from one run join", () => {
  const [q1] = onboarding;
  const sibling = { ...q1, question_id: "q1b", created_at: "2026-12-07T10:00:01.000Z" };
  expect(sameChatGroup(questionGroupMark(q1, false), questionGroupMark(sibling, false))).toBe(true);
});

test("a settled card joins the assistant bubble of its turn that asked it", () => {
  const [q1] = onboarding;
  const bubble = {
    runId: null,
    turnId: "t1",
    at: Date.parse("2026-12-07T09:59:58.000Z"),
    until: Date.parse("2026-12-07T10:00:02.000Z"),
    continues: false
  };
  expect(joinsChatSurfaces("agent", "system", bubble, questionGroupMark(q1, false))).toBe(true);
});

test("sequential singleBubble assistant messages in the same turn join into one stack", () => {
  const first = assistantRow({
    id: "asst-1",
    turnId: "t1",
    content: "First bubble.",
    singleBubble: true,
    turn: {
      startedAt: 1_000,
      endedAt: 1_050,
      durationMs: 50,
      hasWork: false,
      hasToolWork: false,
      toolCalls: [],
      workBefore: { known: false }
    }
  });
  const second = assistantRow({
    id: "asst-1-turn-1",
    turnId: "t1",
    content: "Second bubble.",
    singleBubble: true,
    turn: {
      startedAt: 4_500,
      endedAt: 4_550,
      durationMs: 50,
      hasWork: false,
      hasToolWork: false,
      toolCalls: [],
      workBefore: { known: false }
    }
  });
  expect(
    joinsChatSurfaces(
      "agent",
      "agent",
      messageChatGroupMark(first, false),
      messageChatGroupMark(second, false)
    )
  ).toBe(true);
});

test("a settled card shows only what was settled", () => {
  const [q1] = onboarding;
  expect(settledOutcome(q1)).toEqual({ kind: "quiet", words: "Skipped" });
  expect(
    settledOutcome({
      ...q1,
      resolution: { kind: QUESTION_RESOLUTION.unresolved },
      status: RUN_QUESTION_STATUS.closed
    })
  ).toEqual({ kind: "quiet", words: "Skipped" });
  const picked = settledQuestion({
    id: "q",
    turnId: "t",
    createdAt: "2026-12-07T10:00:00.000Z",
    resolvedAt: "2026-12-07T10:01:00.000Z",
    answer: { kind: RUN_QUESTION_ANSWER.choice, choice_id: "look" }
  });
  expect(settledOutcome(picked)).toEqual({
    kind: "picked",
    labels: ["Look at my browser history"],
    typed: null
  });
  expect(
    settledOutcome({
      ...picked,
      resolution: {
        kind: QUESTION_RESOLUTION.resolved,
        client_id: "client",
        resolved_at: "2026-12-07T10:01:00.000Z",
        answer: { kind: RUN_QUESTION_ANSWER.text, text: "  Product design.  " }
      }
    })
  ).toEqual({ kind: "typed", text: "Product design." });
  expect(
    settledOutcome({
      ...picked,
      resolution: {
        kind: QUESTION_RESOLUTION.resolved,
        client_id: "client",
        resolved_at: "2026-12-07T10:01:00.000Z",
        answer: { kind: RUN_QUESTION_ANSWER.hold }
      }
    })
  ).toEqual({ kind: "quiet", words: "Kept on hold" });
  expect(
    settledOutcome({
      ...picked,
      resolution: {
        kind: QUESTION_RESOLUTION.resolved,
        client_id: "client",
        resolved_at: "2026-12-07T10:01:00.000Z",
        answer: { kind: RUN_QUESTION_ANSWER.cancel }
      }
    })
  ).toEqual({ kind: "quiet", words: "Cancelled Task" });
});

test("a timer that took its fallback shows the fallback choice alone", () => {
  const [q1] = onboarding;
  const timed: RunQuestion = {
    ...q1,
    status: RUN_QUESTION_STATUS.closed,
    resolution: { kind: QUESTION_RESOLUTION.unresolved },
    timer: {
      kind: QUESTION_PART.present,
      expires_at: "2026-12-07T10:05:00.000Z",
      seconds: 300,
      fallback: { kind: QUESTION_TIMER_FALLBACK.choice, choice_id: "look" },
      status: RUN_QUESTION_TIMER_STATUS.elapsed
    }
  };
  expect(settledOutcome(timed)).toEqual({
    kind: "picked",
    labels: ["Look at my browser history"],
    typed: null
  });
  expect(questionGroupMark(timed, false).until).toBe(Date.parse("2026-12-07T10:05:00.000Z"));
});

test("an elapsed continue-without-answer timer shows a late answer instead of a fallback", () => {
  const [q1] = onboarding;
  const lateAnswered: RunQuestion = {
    ...q1,
    status: RUN_QUESTION_STATUS.resolved,
    resolution: {
      kind: QUESTION_RESOLUTION.resolved,
      client_id: "client",
      resolved_at: "2026-12-07T10:12:00.000Z",
      answer: { kind: RUN_QUESTION_ANSWER.choice, choice_id: "skip" }
    },
    timer: {
      kind: QUESTION_PART.present,
      expires_at: "2026-12-07T10:03:00.000Z",
      seconds: 180,
      fallback: { kind: QUESTION_TIMER_FALLBACK.continue },
      status: RUN_QUESTION_TIMER_STATUS.elapsed
    }
  };
  expect(settledOutcome(lateAnswered)).toEqual({
    kind: "picked",
    labels: ["Skip for now"],
    typed: null
  });
  expect(questionGroupMark(lateAnswered, false).until).toBe(Date.parse("2026-12-07T10:12:00.000Z"));

  const closedUnanswered: RunQuestion = {
    ...lateAnswered,
    status: RUN_QUESTION_STATUS.closed,
    resolution: { kind: QUESTION_RESOLUTION.unresolved }
  };
  expect(settledOutcome(closedUnanswered)).toEqual({ kind: "quiet", words: "Skipped" });
  expect(questionGroupMark(closedUnanswered, false).until).toBeNull();
});
