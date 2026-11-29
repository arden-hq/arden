import { activityItemsOf, withMergedActivityItem } from "@/stores/activity-item";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import type { ActivityItemPatch } from "@/stores/activity-types";
import { turnMeta } from "@/stores/ui-message";

export interface LocalTranscript {
  readonly rows: ReadonlyMap<string, UiMessage>;
  readonly order: readonly string[];
  readonly itemPatches: ReadonlyMap<string, ActivityItemPatch>;
  readonly openedTurns: ReadonlyMap<string, { readonly runId: string; readonly startedAt: number }>;
  readonly hiddenAfter: string | null;
  readonly hiddenIds: ReadonlySet<string>;
  readonly replacementId: string | null;
}

export const emptyLocalTranscript = (): LocalTranscript => ({
  rows: new Map(),
  order: [],
  itemPatches: new Map(),
  openedTurns: new Map(),
  hiddenAfter: null,
  hiddenIds: new Set(),
  replacementId: null
});

export const withLocalOpenedTurn = (
  local: LocalTranscript,
  row: UiMessage,
  runId: string
): LocalTranscript => ({
  ...local,
  openedTurns: new Map(local.openedTurns).set(row.id, {
    runId,
    startedAt: row.turn?.startedAt ?? 0
  })
});

export function withLocalItemPatch(
  local: LocalTranscript,
  itemId: string,
  patch: ActivityItemPatch
): LocalTranscript {
  const itemPatches = new Map(local.itemPatches);
  itemPatches.set(itemId, { ...itemPatches.get(itemId), ...patch });
  return { ...local, itemPatches };
}

export function withLocalRow(local: LocalTranscript, row: UiMessage): LocalTranscript {
  const rows = new Map(local.rows).set(row.id, row);
  return {
    ...local,
    rows,
    order: local.rows.has(row.id) ? local.order : [...local.order, row.id],
    replacementId:
      local.hiddenAfter !== null && local.replacementId === null && row.role === UI_ROLE.user
        ? row.id
        : local.replacementId
  };
}

export function withoutLocalRow(local: LocalTranscript, id: string): LocalTranscript {
  if (!local.rows.has(id)) return local;
  const rows = new Map(local.rows);
  rows.delete(id);
  return { ...local, rows, order: local.order.filter((rowId) => rowId !== id) };
}

export const withoutEditFence = (local: LocalTranscript): LocalTranscript =>
  local.hiddenAfter === null && local.replacementId === null
    ? local
    : { ...local, hiddenAfter: null, hiddenIds: new Set(), replacementId: null };

export function overlayLocalRows(
  local: LocalTranscript,
  canonical: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  {
    previousOrder,
    activeRunId,
    historyComplete
  }: { previousOrder: readonly string[]; activeRunId: string | null; historyComplete: boolean }
): {
  readonly local: LocalTranscript;
  readonly rows: Map<string, UiMessage>;
  readonly order: string[];
} {
  const confirms = (id: string) => {
    const row = canonical.get(id);
    return row !== undefined && !(row.role === UI_ROLE.user && row.turnShell === true);
  };
  const replacementAccepted = local.replacementId !== null && confirms(local.replacementId);
  const fenceResolved =
    replacementAccepted ||
    (historyComplete && (local.hiddenAfter === null || !order.includes(local.hiddenAfter)));
  const canonicalOrder = fenceResolved ? order : fencedCanonicalOrder(local, order);
  const rows = new Map<string, UiMessage>();
  for (const id of canonicalOrder) {
    const row = canonical.get(id);
    if (row) rows.set(id, row);
  }
  const nextLocalRows = new Map(local.rows);
  const nextLocalOrder: string[] = [];
  for (const id of local.order) {
    if (confirms(id)) {
      nextLocalRows.delete(id);
      continue;
    }
    const row = nextLocalRows.get(id);
    if (!row) continue;
    const persisted = canonical.get(id);
    const visible = persisted?.turn ? { ...row, turn: { ...row.turn, ...persisted.turn } } : row;
    rows.set(id, visible);
    nextLocalRows.set(id, visible);
    nextLocalOrder.push(id);
  }
  const canonicalIds = new Set(canonicalOrder);
  const after = new Map<string | undefined, string[]>();
  const placed = new Set(canonicalOrder);
  let predecessor: string | undefined;
  let firstSurvivor: string | undefined;
  for (const id of previousOrder) {
    if (canonicalIds.has(id)) {
      firstSurvivor ??= id;
      predecessor = id;
    } else if (nextLocalRows.has(id)) {
      after.set(predecessor, [...(after.get(predecessor) ?? []), id]);
      placed.add(id);
    }
  }
  const prefix = after.get(undefined) ?? [];
  const visibleOrder = [
    ...(firstSurvivor === undefined ? prefix : []),
    ...canonicalOrder.flatMap((id) => [
      ...(id === firstSurvivor ? prefix : []),
      id,
      ...(after.get(id) ?? [])
    ]),
    ...nextLocalOrder.filter((id) => !placed.has(id))
  ];
  const remainingTurns = new Map(local.openedTurns);
  for (const [id, opened] of local.openedTurns) {
    const row = rows.get(id);
    if (!row || opened.runId !== activeRunId) {
      remainingTurns.delete(id);
      continue;
    }
    if (row.turn?.startedAt != null && row.turn.endedAt === null && row.turn.durationMs === null)
      continue;
    rows.set(id, {
      ...row,
      turn: {
        ...(row.turn ?? turnMeta({ startedAt: opened.startedAt, endedAt: null, durationMs: null })),
        endedAt: null,
        durationMs: null
      }
    });
  }
  const itemPatches = new Map(local.itemPatches);
  if (itemPatches.size > 0) {
    const owners = new Map<string, string>();
    for (const [id, row] of rows) for (const item of activityItemsOf(row)) owners.set(item.id, id);
    for (const [itemId, patch] of itemPatches) {
      const id = owners.get(itemId);
      const row = id ? rows.get(id) : undefined;
      if (!id || !row) continue;
      const canonicalRow = canonical.get(id);
      if (canonicalRow && withMergedActivityItem(canonicalRow, itemId, patch) === canonicalRow) {
        itemPatches.delete(itemId);
        continue;
      }
      const merged = withMergedActivityItem(row, itemId, patch);
      if (merged) rows.set(id, merged);
    }
  }
  return {
    local: {
      rows: nextLocalRows,
      order: nextLocalOrder,
      itemPatches,
      openedTurns: remainingTurns,
      hiddenAfter: fenceResolved ? null : local.hiddenAfter,
      hiddenIds: fenceResolved ? new Set() : local.hiddenIds,
      replacementId: fenceResolved ? null : local.replacementId
    },
    rows,
    order: visibleOrder.filter((id) => rows.has(id))
  };
}

export function fencedCanonicalOrder(local: LocalTranscript, order: readonly string[]): string[] {
  if (local.hiddenAfter === null) return [...order];
  const at = order.indexOf(local.hiddenAfter);
  return (at < 0 ? order : order.slice(0, at)).filter((id) => !local.hiddenIds.has(id));
}
