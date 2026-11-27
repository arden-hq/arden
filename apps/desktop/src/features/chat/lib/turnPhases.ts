import { type TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { TurnMeta } from "@/stores/message-types";
import type { ActivityItem } from "@/stores";
import type { Nullable } from "@/stores/activity-types";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import { turnAnswerId } from "@/domain/chat/turnAnswer";
import type {
  ConversationExtensionKey,
  ConversationExtensionMap
} from "@/stores/tool-result-extensions";

export interface ConversationCardOf<K extends ConversationExtensionKey> {
  readonly key: K;
  readonly id: string;
  readonly value: ConversationExtensionMap[K];
}

export type ConversationCard = ConversationCardOf<ConversationExtensionKey>;

const CONVERSATION_CARD_KEYS: ReadonlyArray<ConversationExtensionKey> = [
  "capabilityProposal",
  "navigationRequest",
  "chatSent"
];

function cardOf<K extends ConversationExtensionKey>(
  item: ActivityItem,
  key: K
): ConversationCardOf<K> | undefined {
  const extensions: Nullable<ConversationExtensionMap> = item;
  const value = extensions[key];
  return value === null ? undefined : { key, id: item.id, value };
}

export function conversationCardsOf(item: ActivityItem): ConversationCard[] {
  return CONVERSATION_CARD_KEYS.flatMap((key) => cardOf(item, key) ?? []);
}

export interface TurnPhase {
  readonly key: string;
  readonly ownerId: string | null;
  readonly itemIds: readonly string[];
  readonly workIds: readonly string[];
  readonly entries: readonly TurnPhaseEntry[];
}

type TurnPhaseEntry =
  | { readonly kind: "message"; readonly id: string }
  | { readonly kind: "work"; readonly key: string; readonly ids: readonly string[] };

export type PhaseRow = Pick<TranscriptDisplayMeta, "phaseRole">;

export function turnEnded(physicalTurnDone: boolean, turn: TurnMeta | null | undefined): boolean {
  return physicalTurnDone && (turn == null || turn.endedAt !== null);
}

export function buildTurnPhases(
  turnId: string,
  ownerId: string | null,
  itemIds: readonly string[],
  rowOf: (id: string) => PhaseRow | undefined,
  { ended, answered }: { readonly ended: boolean; readonly answered: boolean }
): TurnPhase[] {
  type MutableEntry = { kind: "message"; id: string } | { kind: "work"; ids: string[] };
  type MutablePhase = {
    key: string;
    ownerId: string | null;
    itemIds: string[];
    entries: MutableEntry[];
  };
  let phase: MutablePhase = { key: turnId, ownerId, itemIds: [], entries: [] };
  const mutable: MutablePhase[] = [phase];
  const lastId = itemIds.findLast((id) => rowOf(id)?.phaseRole !== "card");
  const outcomeId =
    ended && !answered && lastId !== undefined && rowOf(lastId)?.phaseRole === "report"
      ? lastId
      : undefined;

  for (const id of itemIds) {
    const role = rowOf(id)?.phaseRole ?? "message";
    if (role === "card") continue;
    let phaseRole = role;
    if (id === outcomeId) phaseRole = "input";
    else if (role === "report") phaseRole = "work";
    if (phaseRole === "input") {
      phase = { key: id, ownerId: id, itemIds: [], entries: [] };
      mutable.push(phase);
      continue;
    }
    phase.itemIds.push(id);
    if (phaseRole === "work") {
      const previous = phase.entries.at(-1);
      if (previous?.kind === "work") previous.ids.push(id);
      else phase.entries.push({ kind: "work", ids: [id] });
      continue;
    }
    phase.entries.push({ kind: "message", id });
  }

  return mutable.map((each) => ({
    key: each.key,
    ownerId: each.ownerId,
    itemIds: each.itemIds,
    workIds: each.entries.flatMap((entry) => (entry.kind === "work" ? entry.ids : [])),
    entries: each.entries.map((entry, index) =>
      entry.kind === "message"
        ? entry
        : { ...entry, key: `${each.key}:work:${entry.ids[0] ?? index}` }
    )
  }));
}

type TurnQuestionsPlace =
  | { readonly kind: "after" }
  | { readonly kind: "stretch"; readonly index: number };

export function turnQuestionsPlace({
  done,
  stretchEnds,
  phaseCount
}: {
  readonly done: boolean;
  readonly stretchEnds: readonly number[];
  readonly phaseCount: number;
}): TurnQuestionsPlace {
  const index = stretchEnds.findIndex((to) => to === phaseCount - 1);
  return done || index < 0 ? { kind: "after" } : { kind: "stretch", index };
}

export function liveTurnPhase({
  running,
  currentTurnId,
  segments,
  transcriptDisplay
}: {
  readonly running: boolean;
  readonly currentTurnId: string | null;
  readonly segments: readonly MessageSegment[];
  readonly transcriptDisplay: ReadonlyMap<string, TranscriptDisplayMeta>;
}): { readonly itemIds: readonly string[]; readonly answering: boolean } | null {
  if (!running || currentTurnId === null) return null;
  const segment = segments.find((item) => item.turnId === currentTurnId);
  if (segment === undefined) return null;
  const rowOf = (id: string) => transcriptDisplay.get(id);
  const answerId = turnAnswerId(segment.childIds, rowOf);
  const phase = buildTurnPhases(currentTurnId, segment.userId, segment.childIds, rowOf, {
    ended: false,
    answered: answerId !== null
  }).at(-1);
  return phase === undefined
    ? null
    : {
        itemIds: phase.itemIds,
        answering: phase.entries.some((entry) => entry.kind === "message" && entry.id === answerId)
      };
}
