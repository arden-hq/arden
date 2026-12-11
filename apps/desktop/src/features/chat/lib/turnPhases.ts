import type { MessageSegment } from "@/domain/chat/messageSegments";
import { turnAnswerId } from "@/domain/chat/turnAnswer";
import type { ActivityItem } from "@/stores";
import type { TurnMeta } from "@/stores/message-types";
import type {
  ConversationExtensionKey,
  ConversationExtensionMap
} from "@/stores/tool-result-extensions";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";

export interface ConversationCardOf<K extends ConversationExtensionKey> {
  readonly key: K;
  readonly id: string;
  readonly value: ConversationExtensionMap[K];
}

export type ConversationCard = ConversationCardOf<ConversationExtensionKey>;

export function conversationCardsOf(item: ActivityItem): ConversationCard[] {
  const cards: ConversationCard[] = [];
  if (item.capabilityProposal !== null)
    cards.push({ key: "capabilityProposal", id: item.id, value: item.capabilityProposal });
  if (item.navigationRequest !== null)
    cards.push({ key: "navigationRequest", id: item.id, value: item.navigationRequest });
  if (item.chatSent !== null) cards.push({ key: "chatSent", id: item.id, value: item.chatSent });
  return cards;
}

export interface TurnPhase {
  readonly key: string;
  readonly ownerId: string | null;
  readonly itemIds: readonly string[];
  readonly workIds: readonly string[];
  readonly entries: readonly (
    | { readonly kind: "message"; readonly id: string }
    | { readonly kind: "work"; readonly key: string; readonly ids: readonly string[] }
  )[];
}

export type PhaseRow = Pick<TranscriptDisplayMeta, "phaseRole">;

export const turnEnded = (physicalTurnDone: boolean, turn: TurnMeta | null | undefined): boolean =>
  physicalTurnDone && (turn == null || turn.endedAt !== null);

export function buildTurnPhases(
  turnId: string,
  ownerId: string | null,
  itemIds: readonly string[],
  rowOf: (id: string) => PhaseRow | undefined,
  { ended, answered }: { readonly ended: boolean; readonly answered: boolean }
): TurnPhase[] {
  type MutableEntry = { kind: "message"; id: string } | { kind: "work"; ids: string[] };
  let phase: { key: string; ownerId: string | null; itemIds: string[]; entries: MutableEntry[] } = {
    key: turnId,
    ownerId,
    itemIds: [],
    entries: []
  };
  const mutable = [phase];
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
      const prev = phase.entries.at(-1);
      if (prev?.kind === "work") prev.ids.push(id);
      else phase.entries.push({ kind: "work", ids: [id] });
    } else {
      phase.entries.push({ kind: "message", id });
    }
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

export function turnQuestionsPlace({
  done,
  stretchEnds,
  phaseCount
}: {
  readonly done: boolean;
  readonly stretchEnds: readonly number[];
  readonly phaseCount: number;
}): { readonly kind: "after" } | { readonly kind: "stretch"; readonly index: number } {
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
}): {
  readonly itemIds: readonly string[];
  readonly answering: boolean;
  readonly answerId: string | null;
} | null {
  if (!running || currentTurnId === null) return null;
  const segment = segments.find((item) => item.turnId === currentTurnId);
  if (!segment) return null;
  const rowOf = (id: string) => transcriptDisplay.get(id);
  const answerId = turnAnswerId(segment.childIds, rowOf);
  const phase = buildTurnPhases(currentTurnId, segment.userId, segment.childIds, rowOf, {
    ended: false,
    answered: answerId !== null
  }).at(-1);
  if (!phase) return null;
  const lastEntry = phase.entries.at(-1);
  const lastMeta = lastEntry?.kind === "message" ? rowOf(lastEntry.id) : undefined;
  const answering =
    lastEntry?.kind === "message" &&
    lastMeta?.hasAssistantText === true &&
    lastMeta.assistantPhase !== "commentary";
  return {
    itemIds: phase.itemIds,
    answering,
    answerId: answering ? lastEntry.id : null
  };
}
