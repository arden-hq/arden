import { type TranscriptDisplayMeta } from "@/stores/transcript-display";
import type { TurnMeta } from "@/stores/message-types";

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
