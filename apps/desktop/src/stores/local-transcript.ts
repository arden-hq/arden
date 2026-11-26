import { UI_ROLE } from "@/stores/message-types";
import type { ActivityItemPatch } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { withMergedActivityItem } from "@/stores/transcript-rows";
import { activityItemsOf } from "@/stores/activity-item";
import { turnMeta } from "@/stores/turn-meta";

export interface LocalTranscript {
  readonly rows: ReadonlyMap<string, UiMessage>;
  readonly order: readonly string[];
  readonly itemPatches: ReadonlyMap<string, ActivityItemPatch>;
  readonly openedTurns: ReadonlyMap<string, { readonly runId: string; readonly startedAt: number }>;
  readonly hiddenAfter: string | null;
  readonly hiddenIds: ReadonlySet<string>;
  readonly replacementId: string | null;
}

export function emptyLocalTranscript(): LocalTranscript {
  return {
    rows: new Map(),
    order: [],
    itemPatches: new Map(),
    openedTurns: new Map(),
    hiddenAfter: null,
    hiddenIds: new Set(),
    replacementId: null
  };
}

export function withLocalOpenedTurn(
  local: LocalTranscript,
  row: UiMessage,
  runId: string
): LocalTranscript {
  const openedTurns = new Map(local.openedTurns);
  openedTurns.set(row.id, { runId, startedAt: row.turn?.startedAt ?? 0 });
  return { ...local, openedTurns };
}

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
  const rows = new Map(local.rows);
  rows.set(row.id, row);
  return {
    ...local,
    rows,
    order: local.rows.has(row.id) ? local.order : [...local.order, row.id],
    replacementId:
      local.hiddenAfter !== undefined &&
      local.replacementId === undefined &&
      row.role === UI_ROLE.user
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

export function withoutEditFence(local: LocalTranscript): LocalTranscript {
  if (local.hiddenAfter === null && local.replacementId === null) return local;
  return { ...local, hiddenAfter: null, hiddenIds: new Set(), replacementId: null };
}

export function overlayLocalRows(
  local: LocalTranscript,
  canonical: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  {
    previousOrder,
    activeRunId,
    historyComplete
  }: {
    previousOrder: readonly string[];
    activeRunId: string | null;
    historyComplete: boolean;
  }
): {
  readonly local: LocalTranscript;
  readonly rows: Map<string, UiMessage>;
  readonly order: string[];
} {
  const confirmsMessage = (id: string): boolean => {
    const row = canonical.get(id);
    return row !== undefined && !(row.role === UI_ROLE.user && row.turnShell === true);
  };
  const replacementAccepted = local.replacementId !== null && confirmsMessage(local.replacementId);
  const hiddenAt = local.hiddenAfter === null ? -1 : order.indexOf(local.hiddenAfter);
  const fenceResolved = replacementAccepted || (historyComplete && hiddenAt < 0);
  const canonicalOrder = fenceResolved ? order : fencedCanonicalOrder(local, order);
  const rows = new Map<string, UiMessage>();
  for (const id of canonicalOrder) {
    const row = canonical.get(id);
    if (row !== undefined) rows.set(id, row);
  }
  const nextLocalRows = new Map(local.rows);
  const nextLocalOrder: string[] = [];
  for (const id of local.order) {
    if (confirmsMessage(id)) {
      nextLocalRows.delete(id);
      continue;
    }
    const row = nextLocalRows.get(id);
    if (row === undefined) continue;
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
      continue;
    }
    if (!nextLocalRows.has(id)) continue;
    const group = after.get(predecessor) ?? [];
    group.push(id);
    after.set(predecessor, group);
    placed.add(id);
  }
  const unplaced = nextLocalOrder.filter((id) => !placed.has(id));
  const prefix = after.get(undefined) ?? [];
  const visibleOrder = [
    ...(firstSurvivor === undefined ? prefix : []),
    ...canonicalOrder.flatMap((id) => [
      ...(id === firstSurvivor ? prefix : []),
      id,
      ...(after.get(id) ?? [])
    ]),
    ...unplaced
  ];
  const { openedTurns } = applyOpenedTurns(local, rows, activeRunId);
  const itemPatches = new Map(local.itemPatches);
  if (itemPatches.size > 0) {
    const itemOwners = new Map<string, string>();
    for (const [id, row] of rows) {
      for (const item of activityItemsOf(row)) itemOwners.set(item.id, id);
    }
    for (const [itemId, patch] of itemPatches) {
      const id = itemOwners.get(itemId);
      if (id === undefined) continue;
      const row = rows.get(id);
      if (row === undefined) continue;
      const canonicalRow = canonical.get(id);
      if (
        canonicalRow !== undefined &&
        withMergedActivityItem(canonicalRow, itemId, patch) === canonicalRow
      ) {
        itemPatches.delete(itemId);
        continue;
      }
      const merged = withMergedActivityItem(row, itemId, patch);
      if (merged !== undefined) rows.set(id, merged);
    }
  }
  return {
    local: {
      rows: nextLocalRows,
      order: nextLocalOrder,
      itemPatches,
      openedTurns,
      hiddenAfter: fenceResolved ? null : local.hiddenAfter,
      hiddenIds: fenceResolved ? new Set() : local.hiddenIds,
      replacementId: fenceResolved ? null : local.replacementId
    },
    rows,
    order: visibleOrder.filter((id) => rows.has(id))
  };
}

/** Applies the local open-turn timing to an owned row map. */
export function applyOpenedTurns(
  local: LocalTranscript,
  rows: Map<string, UiMessage>,
  activeRunId: string | null,
  changed?: Set<string>
): LocalTranscript {
  let remaining: Map<string, { readonly runId: string; readonly startedAt: number }> | undefined;
  for (const [id, opened] of local.openedTurns) {
    const row = rows.get(id);
    if (row === undefined || opened.runId !== activeRunId) {
      remaining ??= new Map(local.openedTurns);
      remaining.delete(id);
      continue;
    }
    const turn = row.turn;
    if (turn?.startedAt != null && turn.endedAt === null && turn.durationMs === null) continue;
    rows.set(id, {
      ...row,
      turn: {
        ...(turn ?? turnMeta({ startedAt: opened.startedAt, endedAt: null, durationMs: null })),
        endedAt: null,
        durationMs: null
      }
    });
    changed?.add(id);
  }
  return remaining === undefined ? local : { ...local, openedTurns: remaining };
}

export function fencedCanonicalOrder(local: LocalTranscript, order: readonly string[]): string[] {
  const anchor = local.hiddenAfter;
  if (anchor === null) return [...order];
  const at = order.indexOf(anchor);
  const visible = at < 0 ? order : order.slice(0, at);
  return visible.filter((id) => !local.hiddenIds.has(id));
}
