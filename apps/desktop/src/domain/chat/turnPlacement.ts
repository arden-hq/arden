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
