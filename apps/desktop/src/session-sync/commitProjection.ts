import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { type SessionUiCursor } from "@/session-sync/uiProjection";
import type { SessionSyncState } from "@/session-sync/stateMachineTypes";
import { setState, type UiMessage } from "@/stores";
import {
  changedRowIds,
  commitChanged,
  commitRebuilt,
  commitTranscript,
  sameOrder
} from "@/stores/transcript-commit";
import { applyOpenedTurns, overlayLocalRows } from "@/stores/local-transcript";

export type RendererSyncState = SessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>;

function projectedActiveActivityId(
  changes: ReturnType<SessionUiCursor["takeChanges"]>,
  current: string | null,
  rows: ReadonlyMap<string, unknown>
): string | null {
  if (!changes.activityChanged) return current;
  const id = changes.activeActivityId;
  return id !== null && rows.has(id) ? id : null;
}

export function commitProjectedRows(
  state: RendererSyncState,
  changes: ReturnType<SessionUiCursor["takeChanges"]> | undefined
): void {
  if (
    changes === undefined ||
    (changes.changed.size === 0 &&
      changes.removed.size === 0 &&
      changes.inserted.length === 0 &&
      !changes.activityChanged)
  )
    return;
  setState((current) => {
    if (current.currentSessionId !== state.sessionId) return {};
    const rowsChanged =
      changes.changed.size > 0 || changes.removed.size > 0 || changes.inserted.length > 0;
    if (!rowsChanged) {
      const activeActivityId = projectedActiveActivityId(
        changes,
        current.activeActivityId,
        current.messages
      );
      return activeActivityId === current.activeActivityId ? {} : { activeActivityId };
    }
    const local = current.localTranscript;
    const hasStructuralOverlay =
      local.rows.size > 0 || local.itemPatches.size > 0 || local.hiddenAfter !== null;

    if (
      !hasStructuralOverlay &&
      local.openedTurns.size > 0 &&
      changes.removed.size === 0 &&
      changes.inserted.length === 0 &&
      current.messages.size === current.order.length
    ) {
      const messages = new Map<string, UiMessage>();
      const changed = new Set<string>();
      for (const id of current.order) {
        const previous = current.messages.get(id);
        if (previous === undefined) continue;
        const row = changes.changed.get(id) ?? previous;
        messages.set(id, row);
        if (row !== previous) changed.add(id);
      }
      if (messages.size === current.messages.size) {
        const localTranscript = applyOpenedTurns(local, messages, current.currentRunId, changed);
        return {
          localTranscript,
          activeActivityId: projectedActiveActivityId(changes, current.activeActivityId, messages),
          ...commitChanged(current, messages, changed)
        };
      }
    }
    const messages = new Map(current.messages);
    const insertedIds = new Set(changes.inserted.map((entry) => entry.id));
    const visibleChanged: string[] = [];
    let order = current.order;
    if (changes.removed.size > 0) {
      for (const id of changes.removed) messages.delete(id);
      order = order.filter((id) => !changes.removed.has(id));
    }
    for (const [id, row] of changes.changed) {
      if (!current.messages.has(id) && !insertedIds.has(id)) continue;
      messages.set(id, row);
      visibleChanged.push(id);
    }
    for (const insertion of changes.inserted) {
      if (!messages.has(insertion.id)) continue;
      if (order.includes(insertion.id)) continue;
      const at = insertion.beforeId === null ? -1 : order.indexOf(insertion.beforeId);
      if (order === current.order) order = [...order];
      if (at < 0) order.push(insertion.id);
      else order.splice(at, 0, insertion.id);
    }
    if (hasStructuralOverlay || local.openedTurns.size > 0) {
      for (const id of local.rows.keys()) {
        if (!changes.changed.has(id)) messages.delete(id);
      }
      const overlaid = overlayLocalRows(
        local,
        messages,
        order.filter((id) => messages.has(id)),
        {
          previousOrder: current.order,
          activeRunId: current.currentRunId,
          historyComplete: false
        }
      );
      return {
        localTranscript: overlaid.local,
        activeActivityId: projectedActiveActivityId(
          changes,
          current.activeActivityId,
          overlaid.rows
        ),
        ...(sameOrder(overlaid.order, current.order)
          ? commitChanged(current, overlaid.rows, changedRowIds(overlaid.rows, current.messages))
          : commitRebuilt(current, overlaid.rows, overlaid.order))
      };
    }
    const activeActivityId = projectedActiveActivityId(changes, current.activeActivityId, messages);
    return {
      activeActivityId,
      ...commitTranscript(current, {
        messages,
        order: order === current.order ? null : order,
        changed: changes.removed.size > 0 ? null : visibleChanged
      })
    };
  });
}
