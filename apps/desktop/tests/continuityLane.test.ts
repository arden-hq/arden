import { expect, test } from "bun:test";
import {
  ANSWER_WITHDRAWAL_REASON,
  OFFER_SAVED,
  OFFER_TOOL,
  QUESTION_PART,
  QUESTION_RESOLUTION,
  QUESTION_TEXT,
  RUN_ORIGIN,
  RUN_QUESTION_ANSWER,
  RUN_QUESTION_CONTINUATION,
  RUN_QUESTION_STATUS,
  RUN_TASK_BINDING,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import {
  SEEN_ACKNOWLEDGEMENT,
  type SpaceContinuityStateResponse
} from "@arden-hq/protocol/spaces/continuity";
import { continuityLane, seenPrefix, type LaneRecord } from "@/domain/chat/continuity";
import type { DrawnQuestion } from "@/lib/navigation/chatLanding";

function resolvedQuestion({
  id,
  turnId,
  revision,
  clientId,
  choiceId = "space",
  withdrawn = false
}: {
  readonly id: string;
  readonly turnId: string;
  readonly revision: number;
  readonly clientId: string;
  readonly choiceId?: string;
  readonly withdrawn?: boolean;
}): RunQuestion {
  return {
    question_id: id,
    run_id: `run-${turnId}`,
    turn_id: turnId,
    session_id: "session-space",
    destination_session_id: "session-space",
    context: {
      origin: {
        kind: RUN_ORIGIN.chat,
        session_id: "session-space",
        turn_id: turnId,
        chain_depth: 0
      },
      task: { kind: RUN_TASK_BINDING.none },
      belongs_to: { kind: "own" }
    },
    content: {
      prompt: 'Always ask before "submitting job applications"?',
      detail: { kind: QUESTION_TEXT.none },
      choices: [
        { id: "space", label: "This Space", detail: { kind: QUESTION_TEXT.none } },
        { id: "everywhere", label: "Everywhere", detail: { kind: QUESTION_TEXT.none } }
      ],
      multiple: false
    },
    status: RUN_QUESTION_STATUS.resolved,
    resolution: {
      kind: QUESTION_RESOLUTION.resolved,
      client_id: clientId,
      resolved_at: "2026-12-03T15:13:00.000Z",
      answer: { kind: RUN_QUESTION_ANSWER.choice, choice_id: choiceId }
    },
    continuation: withdrawn
      ? {
          kind: RUN_QUESTION_CONTINUATION.withdrawn,
          reason: ANSWER_WITHDRAWAL_REASON.spacePolicyChanged,
          at: "2026-12-03T15:14:00.000Z"
        }
      : { kind: RUN_QUESTION_CONTINUATION.none },
    focus_choice: { kind: QUESTION_PART.none },
    permission_offer: {
      kind: QUESTION_PART.present,
      tool: { kind: OFFER_TOOL.other },
      saved: { kind: OFFER_SAVED.saved, place: { kind: "space", name: "Lab" } }
    },
    contract_proposal: { kind: QUESTION_PART.none },
    source_title: { kind: QUESTION_PART.none },
    continuity: { kind: QUESTION_PART.present, revision },
    created_at: "2026-12-03T15:12:30.000Z",
    timer: { kind: QUESTION_PART.none }
  };
}

const SEEN_STATE: SpaceContinuityStateResponse = {
  seen: {
    state_version: 2,
    seen_through: { arrivals_through: 5, question_changes_through: 100 },
    acknowledgement: { kind: SEEN_ACKNOWLEDGEMENT.acknowledged, at: "2026-12-03T15:12:00.000Z" }
  }
};

function drawnSegment(question: RunQuestion): DrawnQuestion {
  return {
    question,
    place: { kind: "segment", turnKey: question.turn_id },
    foreign: false,
    viaRequest: false
  };
}

test("seenPrefix acknowledges visible questions even when an earlier unseen question is off-screen", () => {
  const earlier = resolvedQuestion({
    id: "q-old",
    turnId: "turn-1",
    revision: 101,
    clientId: "client-old"
  });
  const visible = resolvedQuestion({
    id: "q-visible",
    turnId: "turn-2",
    revision: 105,
    clientId: "client-new"
  });
  const lane = continuityLane(["turn-1", "turn-2"], ["turn-1", "turn-2"], SEEN_STATE, [
    drawnSegment(earlier),
    drawnSegment(visible)
  ]);

  const prefix = seenPrefix(lane.unseen, new Set(["question:q-visible:105"]));
  expect(prefix.map((row) => row.record)).toEqual([
    { kind: "question", question_id: "q-visible", revision: 105 }
  ]);
});

test("seenPrefix still requires a contiguous visible prefix for arrival records", () => {
  const unseen: readonly LaneRecord[] = [
    {
      place: { kind: "segment", turnKey: "t-1" },
      messageId: "m-1",
      key: "arrival:a-1",
      record: { kind: "arrival", arrival_id: "a-1" }
    },
    {
      place: { kind: "segment", turnKey: "t-2" },
      messageId: "m-2",
      key: "arrival:a-2",
      record: { kind: "arrival", arrival_id: "a-2" }
    }
  ];

  expect(seenPrefix(unseen, new Set(["arrival:a-2"]))).toEqual([]);
  expect(seenPrefix(unseen, new Set(["arrival:a-1", "arrival:a-2"])).map((r) => r.key)).toEqual([
    "arrival:a-1",
    "arrival:a-2"
  ]);
});

test("continuityLane does not treat owner-resolved questions from any device as news, while keeping them acknowledgeable", () => {
  const desktopAnswered = resolvedQuestion({
    id: "q-desktop",
    turnId: "turn-1",
    revision: 105,
    clientId: "client-desktop"
  });
  const phoneAnswered = resolvedQuestion({
    id: "q-phone",
    turnId: "turn-2",
    revision: 106,
    clientId: "client-iphone"
  });

  const lane = continuityLane(["turn-1", "turn-2"], ["turn-1", "turn-2"], SEEN_STATE, [
    drawnSegment(desktopAnswered),
    drawnSegment(phoneAnswered)
  ]);

  expect(lane.unseen.map((row) => row.key)).toEqual([
    "question:q-desktop:105",
    "question:q-phone:106"
  ]);
  expect(lane.news).toEqual([]);
});

test("continuityLane surfaces a resolved question as news when its continuation was withdrawn", () => {
  const withdrawn = resolvedQuestion({
    id: "q-withdrawn",
    turnId: "turn-1",
    revision: 105,
    clientId: "client-iphone",
    withdrawn: true
  });

  const lane = continuityLane(["turn-1"], ["turn-1"], SEEN_STATE, [drawnSegment(withdrawn)]);

  expect(lane.unseen.map((row) => row.key)).toEqual(["question:q-withdrawn:105"]);
  expect(lane.news.map((row) => row.key)).toEqual(["question:q-withdrawn:105"]);
});
