import type { CommunicationEnvelope } from "@arden-hq/protocol/chat";
import {
  FOCUS_CHOICE_OFFER,
  QUESTION_PART,
  QUESTION_RESOLUTION,
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND,
  settledQuestionDrawn,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import type {
  FocusChoice,
  ResolveFocusChoiceInput
} from "@arden-hq/protocol/sessions/focus-choices";
import {
  SEEN_ACKNOWLEDGEMENT,
  type RenderedContinuityRecord,
  type SpaceContinuityStateResponse
} from "@arden-hq/protocol/spaces/continuity";
import { canonicalJson } from "@arden-hq/std/json";
import { formatClock, formatDayClock } from "@arden-hq/std/time";
import type { DrawnPlace, DrawnQuestion } from "@/lib/navigation/chatLanding";

type FocusOutcomeForNews = Pick<
  RunQuestion,
  | "question_id"
  | "run_id"
  | "turn_id"
  | "session_id"
  | "destination_session_id"
  | "context"
  | "content"
  | "status"
  | "focus_choice"
  // oxlint-disable-next-line arden/source-contracts -- a field of the question that shares a tool's name, not a tool check
  | "permission_offer"
> & {
  readonly contract_proposal: RunQuestion["contract_proposal"];
} & Partial<{
    readonly resolution: Pick<
      Extract<RunQuestion["resolution"], { readonly kind: "resolved" }>,
      "kind" | "client_id" | "answer"
    >;
    readonly continuation: Extract<RunQuestion["continuation"], { kind: "withdrawn" }>;
  }>;

function focusOutcomeForNews(question: RunQuestion): FocusOutcomeForNews {
  return {
    question_id: question.question_id,
    run_id: question.run_id,
    turn_id: question.turn_id,
    session_id: question.session_id,
    destination_session_id: question.destination_session_id,
    context: question.context,
    content: question.content,
    status: question.status,
    focus_choice: question.focus_choice,
    permission_offer: question.permission_offer,
    contract_proposal: question.contract_proposal,
    ...(question.resolution.kind === QUESTION_RESOLUTION.unresolved
      ? {}
      : {
          resolution: {
            kind: question.resolution.kind,
            client_id: question.resolution.client_id,
            answer: question.resolution.answer
          }
        }),
    ...(question.continuation.kind === RUN_QUESTION_CONTINUATION_KIND.withdrawn
      ? { continuation: question.continuation }
      : {})
  };
}

export function expectedFocusOutcome({
  question,
  choice,
  decision,
  clientId
}: {
  readonly question: RunQuestion;
  readonly choice: FocusChoice;
  readonly decision: ResolveFocusChoiceInput["decision"];
  readonly clientId: string;
}): string {
  return canonicalJson(
    {
      ...focusOutcomeForNews(question),
      status: "resolved",
      focus_choice: {
        kind: QUESTION_PART.present,
        space_id: choice.space_id,
        revision: choice.revision + 1,
        status: FOCUS_CHOICE_OFFER.settled
      },
      resolution: {
        kind: QUESTION_RESOLUTION.resolved,
        client_id: clientId,
        answer: { kind: RUN_QUESTION_ANSWER_KIND.choice, choice_id: decision }
      }
    } satisfies FocusOutcomeForNews,
    { lenient: true }
  );
}

export const recordKey = (record: RenderedContinuityRecord): string =>
  record.kind === "arrival"
    ? `arrival:${record.arrival_id}`
    : `question:${record.question_id}:${record.revision}`;

export const questionRecord = (question: RunQuestion): RenderedContinuityRecord | null =>
  question.continuity.kind === QUESTION_PART.none
    ? null
    : {
        kind: "question",
        question_id: question.question_id,
        revision: question.continuity.revision
      };

type RecordedDrawnQuestion = DrawnQuestion & { readonly record: RenderedContinuityRecord };
export type LanePlace = DrawnPlace;
export interface LaneRecord {
  readonly place: LanePlace;
  readonly messageId: string;
  readonly key: string;
  readonly record: RenderedContinuityRecord;
}

const EMPTY_STATE: SpaceContinuityStateResponse = {
  seen: {
    state_version: 0,
    seen_through: { arrivals_through: 0, question_changes_through: 0 },
    acknowledgement: { kind: SEEN_ACKNOWLEDGEMENT.never }
  }
};

export function continuityLane(
  order: readonly string[],
  turnIds: readonly (string | undefined | null)[],
  envelopes: readonly (CommunicationEnvelope | undefined)[],
  state: SpaceContinuityStateResponse | null,
  drawn: readonly DrawnQuestion[] = [],
  ownFocusOutcomes: ReadonlyMap<string, string> = new Map()
): {
  readonly rows: readonly LaneRecord[];
  readonly unseen: readonly LaneRecord[];
  readonly news: readonly LaneRecord[];
} {
  const [rows, unseen] = [[] as LaneRecord[], [] as LaneRecord[]];
  const seenState = state ?? EMPTY_STATE;
  const push = (row: LaneRecord, isNew: boolean) => {
    rows.push(row);
    if (state !== null && isNew) unseen.push(row);
  };
  const questionRow = ({ question, place, record }: RecordedDrawnQuestion): LaneRecord => ({
    place,
    messageId: `question:${question.question_id}`,
    key: recordKey(record),
    record
  });
  const unseenQ = (q: RunQuestion) =>
    q.continuity.kind === QUESTION_PART.present &&
    q.continuity.revision > seenState.seen.seen_through.question_changes_through;

  const records = drawn.flatMap((item): RecordedDrawnQuestion[] => {
    if (!settledQuestionDrawn(item.question)) return [];
    const record = questionRecord(item.question);
    return record === null ? [] : [{ ...item, record }];
  });
  for (const item of records)
    if (item.place.kind === "head") push(questionRow(item), unseenQ(item.question));

  const [byTurn, byRequest, after] = [
    new Map<string, number>(),
    new Map<string, number>(),
    new Map<number, RecordedDrawnQuestion[]>()
  ];
  order.forEach((id, index) => {
    const turnId = turnIds[index];
    if (turnId === null) return;
    byRequest.set(id, index);
    if (turnId) byTurn.set(turnId, index);
  });
  for (const item of records) {
    if (item.place.kind !== "segment") continue;
    const at =
      byTurn.get(item.place.turnKey) ??
      (item.viaRequest ? byRequest.get(item.place.turnKey) : undefined);
    if (at !== undefined) after.set(at, [...(after.get(at) ?? []), item]);
  }
  order.forEach((id, index) => {
    const envelope = envelopes[index];
    if (envelope !== undefined) {
      const record: RenderedContinuityRecord = {
        kind: "arrival",
        arrival_id: envelope.arrival.arrival_id
      };
      push(
        {
          place: { kind: "segment", turnKey: turnIds[index] ?? id },
          messageId: id,
          key: recordKey(record),
          record
        },
        envelope.arrival.source_sequence > seenState.seen.seen_through.arrivals_through
      );
    }
    for (const item of after.get(index) ?? []) push(questionRow(item), unseenQ(item.question));
  });

  const ownQuestions = new Set(
    records.flatMap(({ question }) => {
      const expected =
        question.resolution.kind === QUESTION_RESOLUTION.unresolved
          ? undefined
          : ownFocusOutcomes.get(question.resolution.client_id);
      return expected !== undefined &&
        canonicalJson(focusOutcomeForNews(question), { lenient: true }) === expected
        ? [question.question_id]
        : [];
    })
  );
  return {
    rows,
    unseen,
    news: unseen.filter(
      (row) => row.record.kind !== "question" || !ownQuestions.has(row.record.question_id)
    )
  };
}

export const laneIdentity = (row: LaneRecord): string =>
  row.record.kind === "question" ? `question:${row.record.question_id}` : row.key;

export type Landing =
  | { readonly kind: "row"; readonly index: number }
  | { readonly kind: "mounted" }
  | { readonly kind: "none" };
export function landingSegment(
  place: LanePlace,
  segmentIndexByTurn: ReadonlyMap<string, number>,
  lastIndex: number
): Landing {
  if (place.kind === "head") return lastIndex < 0 ? { kind: "mounted" } : { kind: "row", index: 0 };
  const index = segmentIndexByTurn.get(place.turnKey);
  return index === undefined ? { kind: "none" } : { kind: "row", index };
}

export function seenPrefix(
  unseen: readonly LaneRecord[],
  seen: ReadonlySet<string>
): readonly LaneRecord[] {
  const communications = unseen.filter((r) => r.record.kind === "arrival");
  const questions = unseen
    .filter(
      (r): r is LaneRecord & { record: Extract<RenderedContinuityRecord, { kind: "question" }> } =>
        r.record.kind === "question"
    )
    .sort((a, b) => a.record.revision - b.record.revision);
  const prefix: LaneRecord[] = [];
  for (const lane of [communications, questions]) {
    for (const row of lane) {
      if (!seen.has(row.key)) break;
      prefix.push(row);
    }
  }
  return prefix;
}

const SEEN_VISIBLE_FRACTION = 0.5;
export function visibleContinuityKeys(
  root: HTMLElement,
  fraction: number = SEEN_VISIBLE_FRACTION
): ReadonlySet<string> {
  const box = root.getBoundingClientRect();
  const keys = new Set<string>();
  for (const node of root.querySelectorAll<HTMLElement>("[data-continuity-record]")) {
    const drawn = node.dataset.continuityRecord?.split(" ").filter(Boolean) ?? [];
    const rect = node.getBoundingClientRect();
    if (drawn.length === 0 || rect.height <= 0) continue;
    const shown = Math.max(0, Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top));
    if (shown > 0 && shown >= Math.min(rect.height * fraction, box.height))
      for (const key of drawn) keys.add(key);
  }
  return keys;
}

const sameDay = (left: Date, right: Date): boolean =>
  left.getFullYear() === right.getFullYear() &&
  left.getMonth() === right.getMonth() &&
  left.getDate() === right.getDate();

export function newLineLabel(state: SpaceContinuityStateResponse, now: Date = new Date()): string {
  const acknowledged = state.seen.acknowledgement;
  if (acknowledged.kind === SEEN_ACKNOWLEDGEMENT.never) return "New";
  const at = new Date(acknowledged.at);
  return `New since ${sameDay(at, now) ? formatClock(at) : formatDayClock(at, now)}`;
}
