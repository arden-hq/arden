import type { TaskProposal } from "@arden-hq/protocol/proposals";

export const PROPOSAL_PLACE_KIND = { turn: "turn", head: "head" } as const;

export type ProposalPlace =
  | { readonly kind: typeof PROPOSAL_PLACE_KIND.head }
  | { readonly kind: typeof PROPOSAL_PLACE_KIND.turn; readonly turnKey: string };

export interface PlacedProposals {
  readonly key: string;
  readonly place: ProposalPlace;
  readonly proposals: readonly TaskProposal[];
}

export interface TurnStart {
  readonly turnKey: string;
  readonly at: number;
}

export function turnStarts(
  rows: readonly { readonly turnId: string | null; readonly at: number | null }[]
): TurnStart[] {
  const seen = new Set<string>();
  const starts: TurnStart[] = [];
  for (const row of rows) {
    if (row.turnId === null || row.at === null || seen.has(row.turnId)) continue;
    seen.add(row.turnId);
    starts.push({ turnKey: row.turnId, at: row.at });
  }
  return starts;
}

export function turnAt(turns: readonly TurnStart[], iso: string): string | undefined {
  const at = Date.parse(iso);
  let turnKey: string | undefined;
  for (const turn of turns) if (turn.at <= at) turnKey = turn.turnKey;
  return turnKey;
}

export function placeProposals(
  proposals: readonly TaskProposal[],
  turns: readonly TurnStart[]
): PlacedProposals[] {
  const byTurn = new Map<string, TaskProposal[]>();
  const head: TaskProposal[] = [];
  for (const proposal of proposals) {
    const turnKey = turnAt(turns, proposal.created_at);
    if (turnKey === undefined) head.push(proposal);
    else byTurn.set(turnKey, [...(byTurn.get(turnKey) ?? []), proposal]);
  }
  const placed: PlacedProposals[] = [];
  if (head.length > 0) placed.push({ key: "head", place: { kind: "head" }, proposals: head });
  for (const turn of turns) {
    const rows = byTurn.get(turn.turnKey);
    if (rows)
      placed.push({
        key: `turn:${turn.turnKey}`,
        place: { kind: "turn", turnKey: turn.turnKey },
        proposals: rows
      });
  }
  return placed;
}
