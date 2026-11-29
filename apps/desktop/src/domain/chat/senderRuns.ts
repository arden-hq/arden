import { replaceEqualDeep } from "@/lib/data/structuralSharing";

export interface SenderRun {
  readonly key: string;
  readonly indexes: readonly [number];
}

export function drawnRowOrder(
  runs: readonly SenderRun[],
  blocks: readonly { readonly userId: string | null; readonly childIds: readonly string[] }[],
  visibleOrder: readonly string[]
): readonly string[] {
  const drawnBlocks = new Set(runs.flatMap((run) => [...run.indexes]));
  const quiet = new Set(
    blocks.flatMap((block, at) => (drawnBlocks.has(at) ? [] : [block.userId, ...block.childIds]))
  );
  return quiet.size === 0 ? visibleOrder : visibleOrder.filter((id) => !quiet.has(id));
}

export function createSenderRunsSelector(): (
  entries: readonly { readonly key: string }[]
) => SenderRun[] {
  let previous: SenderRun[] = [];
  return (entries: readonly { readonly key: string }[]): SenderRun[] => {
    const byKey = new Map(previous.map((run) => [run.key, run]));
    const next = entries.map((entry, index) =>
      replaceEqualDeep(byKey.get(entry.key), {
        key: entry.key,
        indexes: [index]
      } satisfies SenderRun)
    );
    if (next.length !== previous.length || next.some((run, index) => run !== previous[index])) {
      previous = next;
    }
    return previous;
  };
}
