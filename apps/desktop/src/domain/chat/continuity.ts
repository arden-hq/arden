import { isInternalWorkMessage } from "@arden-hq/protocol/views";
import type { CommunicationEnvelope } from "@arden-hq/protocol/chat";
import type {
  SpaceContinuityStateResponse,
  RenderedContinuityRecord
} from "@arden-hq/protocol/spaces/continuity";
import { settledQuestionDrawn, type RunQuestion } from "@arden-hq/protocol/runs";
import type { DrawnPlace, DrawnQuestion } from "@/lib/navigation/chatLanding";
import type { UiMessage } from "@/stores/types";
import { formatClock, formatDayClock } from "@arden-hq/std/time";
import type {
  FocusChoice,
  ResolveFocusChoiceInput
} from "@arden-hq/protocol/sessions/focus-choices";
import { canonicalJson } from "@arden-hq/std/json";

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
  readonly resolution:
    | Pick<NonNullable<RunQuestion["resolution"]>, "client_id" | "answer">
    | undefined;
  readonly continuation:
    | Extract<NonNullable<RunQuestion["continuation"]>, { kind: "withdrawn" }>
    | undefined;
};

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
  const expected = {
    ...focusOutcomeForNews(question),
    status: "resolved",
    focus_choice: { space_id: choice.space_id, revision: choice.revision + 1, status: "settled" },
    resolution: { client_id: clientId, answer: { kind: "choice", choice_id: decision } },
    continuation: undefined
  } satisfies FocusOutcomeForNews;
  return canonicalJson(expected, { lenient: true });
}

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
    resolution:
      question.resolution === null
        ? undefined
        : {
            client_id: question.resolution.client_id,
            answer: question.resolution.answer
          },
    continuation: question.continuation?.kind === "withdrawn" ? question.continuation : undefined
  };
}

function renderedRecord(envelope: CommunicationEnvelope): RenderedContinuityRecord {
  return { kind: "arrival", arrival_id: envelope.arrival.arrival_id };
}

export function recordKey(record: RenderedContinuityRecord): string {
  switch (record.kind) {
    case "arrival":
      return `arrival:${record.arrival_id}`;
    case "question":
      return `question:${record.question_id}:${record.revision}`;
  }
}

function isUnseen(envelope: CommunicationEnvelope, state: SpaceContinuityStateResponse): boolean {
  return envelope.arrival.source_sequence > state.seen.seen_through.arrivals_through;
}

export function questionRecord(question: RunQuestion): RenderedContinuityRecord | null {
  return question.continuity_revision === null
    ? null
    : {
        kind: "question",
        question_id: question.question_id,
        revision: question.continuity_revision
      };
}

function isUnseenQuestion(question: RunQuestion, state: SpaceContinuityStateResponse): boolean {
  return (
    question.continuity_revision !== null &&
    question.continuity_revision > state.seen.seen_through.question_changes_through
  );
}

type RecordedDrawnQuestion = DrawnQuestion & { readonly record: RenderedContinuityRecord };

type SourceLane = "communication" | "question";
function sourceLane(record: RenderedContinuityRecord): SourceLane {
  switch (record.kind) {
    case "arrival":
      return "communication";
    case "question":
      return "question";
  }
}

export type LanePlace = DrawnPlace;

export interface LaneRecord {
  readonly place: LanePlace;
  readonly messageId: string;
  readonly key: string;
  readonly record: RenderedContinuityRecord;
}

export const laneTurnId = (message: UiMessage | undefined): string | undefined | null =>
  message === undefined ? null : message.turnId;

export const laneEnvelope = (message: UiMessage | undefined): CommunicationEnvelope | undefined =>
  message?.role === "user" && !isInternalWorkMessage(message) ? message.communication : undefined;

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
  const rows: LaneRecord[] = [];
  const unseen: LaneRecord[] = [];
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
  const records = drawn.flatMap((item): RecordedDrawnQuestion[] => {
    if (!settledQuestionDrawn(item.question)) return [];
    const record = questionRecord(item.question);
    return record === null ? [] : [{ ...item, record }];
  });
  for (const item of records)
    if (item.place.kind === "head")
      push(questionRow(item), isUnseenQuestion(item.question, state ?? EMPTY_STATE));
  const byTurn = new Map<string, number>();
  const byRequest = new Map<string, number>();
  order.forEach((id, index) => {
    const turnId = turnIds[index];
    if (turnId === null) return;
    byRequest.set(id, index);
    if (turnId) byTurn.set(turnId, index);
  });
  const after = new Map<number, RecordedDrawnQuestion[]>();
  for (const item of records) {
    if (item.place.kind !== "segment") continue;
    const at =
      byTurn.get(item.place.turnKey) ??
      (item.viaRequest ? byRequest.get(item.place.turnKey) : undefined);
    if (at === undefined) continue;
    after.set(at, [...(after.get(at) ?? []), item]);
  }
  order.forEach((id, index) => {
    const envelope = envelopes[index];
    if (envelope !== undefined) {
      const record = renderedRecord(envelope);
      push(
        {
          place: { kind: "segment", turnKey: turnIds[index] ?? id },
          messageId: id,
          key: recordKey(record),
          record
        },
        isUnseen(envelope, state ?? EMPTY_STATE)
      );
    }
    for (const item of after.get(index) ?? [])
      push(questionRow(item), isUnseenQuestion(item.question, state ?? EMPTY_STATE));
  });
  const ownQuestions = new Set(
    records.flatMap(({ question }) => {
      const expected =
        question.resolution === null
          ? undefined
          : ownFocusOutcomes.get(question.resolution.client_id);
      return expected !== undefined &&
        canonicalJson(focusOutcomeForNews(question), { lenient: true }) === expected
        ? [question.question_id]
        : [];
    })
  );
  const news = unseen.filter(
    (row) => row.record.kind !== "question" || !ownQuestions.has(row.record.question_id)
  );
  return { rows, unseen, news };
}

export function laneIdentity(row: LaneRecord): string {
  const record = row.record;
  switch (record.kind) {
    case "question":
      return `question:${record.question_id}`;
    case "arrival":
      return row.key;
  }
}

const EMPTY_STATE: SpaceContinuityStateResponse = {
  seen: {
    state_version: 0,
    seen_through: { arrivals_through: 0, question_changes_through: 0 },
    acknowledged_at: "1970-01-01T00:00:00.000Z"
  }
};

export type Landing =
  | { readonly kind: "row"; readonly index: number }
  | { readonly kind: "mounted" }
  | { readonly kind: "none" };
export function landingSegment(
  place: LanePlace,
  segmentIndexByTurn: ReadonlyMap<string, number>,
  lastIndex: number
): Landing {
  switch (place.kind) {
    case "segment": {
      const index = segmentIndexByTurn.get(place.turnKey);
      return index === undefined ? { kind: "none" } : { kind: "row", index };
    }
    case "head":
      return lastIndex < 0 ? { kind: "mounted" } : { kind: "row", index: 0 };
  }
}

function sourceOrder(rows: readonly LaneRecord[]): Record<SourceLane, LaneRecord[]> {
  const lanes: Record<SourceLane, LaneRecord[]> = { communication: [], question: [] };
  for (const row of rows) lanes[sourceLane(row.record)].push(row);
  lanes.question.sort(
    (left, right) =>
      (left.record as { revision: number }).revision -
      (right.record as { revision: number }).revision
  );
  return lanes;
}

export function seenPrefix(
  unseen: readonly LaneRecord[],
  seen: ReadonlySet<string>
): readonly LaneRecord[] {
  const prefix: LaneRecord[] = [];
  for (const rows of Object.values(sourceOrder(unseen))) {
    for (const row of rows) {
      if (seen.has(row.key)) {
        prefix.push(row);
        continue;
      }
      break;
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
    if (drawn.length === 0) continue;
    const rect = node.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const top = Math.max(rect.top, box.top);
    const bottom = Math.min(rect.bottom, box.bottom);
    const shown = Math.max(0, bottom - top);
    const needed = Math.min(rect.height * fraction, box.height);
    if (shown > 0 && shown >= needed) for (const key of drawn) keys.add(key);
  }
  return keys;
}

const sameDay = (left: Date, right: Date): boolean =>
  left.getFullYear() === right.getFullYear() &&
  left.getMonth() === right.getMonth() &&
  left.getDate() === right.getDate();

export function newLineLabel(state: SpaceContinuityStateResponse, now: Date = new Date()): string {
  const acknowledged = state.seen.acknowledged_at;
  if (acknowledged === null) return "New";
  const at = new Date(acknowledged);
  return `New since ${sameDay(at, now) ? formatClock(at) : formatDayClock(at, now)}`;
}
