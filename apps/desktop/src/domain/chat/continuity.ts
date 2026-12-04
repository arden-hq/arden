import {
  QUESTION_PART,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND,
  settledQuestionDrawn,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import {
  SEEN_ACKNOWLEDGEMENT,
  type RenderedContinuityRecord,
  type SpaceContinuityStateResponse
} from "@arden-hq/protocol/spaces/continuity";
import { formatClock, formatDayClock } from "@arden-hq/std/time";
import type { DrawnPlace, DrawnQuestion } from "@/lib/navigation/chatLanding";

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
  state: SpaceContinuityStateResponse | null,
  drawn: readonly DrawnQuestion[] = []
): {
  readonly rows: readonly LaneRecord[];
  readonly unseen: readonly LaneRecord[];
  readonly news: readonly LaneRecord[];
} {
  const rows: LaneRecord[] = [];
  const unseen: LaneRecord[] = [];
  const news: LaneRecord[] = [];
  const seenState = state ?? EMPTY_STATE;
  const push = (row: LaneRecord, isUnseen: boolean, isNews: boolean) => {
    rows.push(row);
    if (state !== null && isUnseen) {
      unseen.push(row);
      if (isNews) news.push(row);
    }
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
  const newsQ = (q: RunQuestion) =>
    q.continuation.kind === RUN_QUESTION_CONTINUATION_KIND.withdrawn;

  const records = drawn.flatMap((item): RecordedDrawnQuestion[] => {
    if (!settledQuestionDrawn(item.question)) return [];
    const record = questionRecord(item.question);
    return record === null ? [] : [{ ...item, record }];
  });
  for (const item of records) {
    if (item.place.kind === "head")
      push(questionRow(item), unseenQ(item.question), newsQ(item.question));
  }

  const byTurn = new Map<string, number>();
  const byRequest = new Map<string, number>();
  const after = new Map<number, RecordedDrawnQuestion[]>();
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
  order.forEach((_id, index) => {
    for (const item of after.get(index) ?? [])
      push(questionRow(item), unseenQ(item.question), newsQ(item.question));
  });

  return { rows, unseen, news };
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
  for (const row of communications) {
    if (!seen.has(row.key)) break;
    prefix.push(row);
  }
  for (const row of questions) {
    if (seen.has(row.key)) prefix.push(row);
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
