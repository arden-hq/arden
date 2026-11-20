import { UI_ROLE } from "@/stores/types";
import { runFailureText } from "@arden-hq/protocol/chat";
import { LIVE_WORK_TAIL_ITEMS } from "@/stores/transcript-projection-types";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import {
  mayCloseJsonContainer,
  projectToolCallArguments
} from "@/domain/activity/toolCallMetadata";
import type {
  ActivityItem,
  ActivityItemPatch,
  ActivityMessage,
  TodoListState,
  UiMessage
} from "@/stores/types";
import { activityItemOf } from "@/stores/activity-item";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { isHiddenUserRow, transcriptDisplayMeta } from "@/stores/transcript-display";
import {
  type PendingToolCall,
  type ProjectionContext,
  type TranscriptProjectionState,
  type TranscriptProjectionTarget
} from "@/stores/transcript-projection-types";
import { isRecord } from "@arden-hq/std/json";
import { toolDisplay } from "@/domain/tool-display";

export function turnErrorRow(
  turnId: string,
  failure: { readonly code: string | undefined; readonly message: string }
): UiMessage {
  const { text, detail } = runFailureText(failure.code, failure.message);
  return {
    id: `error:${turnId}`,
    role: UI_ROLE.error,
    turnId,
    content: text,
    ...(detail === undefined ? {} : { detail })
  };
}

export function isTodoToolName(name: string | null | undefined): boolean {
  return name != null && toolDisplay(name).trail === "plan";
}

export function reopenNewestHistoryActivity(
  items: UiMessage[],
  turnId: string | null = null
): void {
  const item = newestHistoryActivity(items, turnId);
  if (turnId !== null) {
    for (const each of items) {
      if (each === item || each.role !== UI_ROLE.activity || each.turnId !== turnId) continue;
      if (each.activity.items.every((activityItem) => activityItem.result != null)) continue;
      each.activity = {
        ...each.activity,
        items: each.activity.items.map((activityItem) =>
          activityItem.result == null
            ? { ...activityItem, status: "ongoing" as const }
            : activityItem
        )
      };
    }
  }
  if (item === null) return;
  item.activity = {
    ...item.activity,
    done: false,
    label: "Calling",
    items: item.activity.items.map((activityItem) =>
      activityItem.result == null ? { ...activityItem, status: "ongoing" as const } : activityItem
    )
  };
}

export function newestHistoryActivityId(
  items: UiMessage[],
  turnId: string | null = null
): string | null {
  return newestHistoryActivity(items, turnId)?.id ?? null;
}

function newestHistoryActivity(items: UiMessage[], turnId: string | null): ActivityMessage | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item === undefined) continue;
    if (turnId !== null && item.turnId !== turnId) continue;
    if (isActivityContinuationMessage(item)) continue;
    if (item.role === UI_ROLE.user && transcriptDisplayMeta(item).isCorrespondence) continue;
    return item.role === UI_ROLE.activity ? item : null;
  }
  return null;
}

export function todoStateFromArgs(argsJson: string): TodoListState | null {
  try {
    const parsed = JSON.parse(argsJson || "{}");
    if (!isRecord(parsed)) return null;
    const items = normalizeTodoItems(parsed.items);
    if (items.length === 0) return null;
    const explanation = parsed.explanation;
    return {
      items,
      explanation: typeof explanation === "string" ? explanation : null
    };
  } catch {
    return null;
  }
}

export function normalizeTodoItems(rawItems: unknown): TodoListState["items"] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.flatMap((item) => {
    if (!isRecord(item)) return [];
    const { content, status } = item;
    if (typeof content !== "string" || content.trim().length === 0) return [];
    if (status !== "pending" && status !== "in_progress" && status !== "completed") return [];
    return [{ content, status }];
  });
}

export function createProjectionContext(
  state: TranscriptProjectionState,
  getTarget: () => TranscriptProjectionTarget
): ProjectionContext {
  const context: ProjectionContext = {
    getTarget,
    state,
    update(next) {
      context.state = next;
      return next;
    }
  };
  return context;
}

export function assistantIdFrom(event: { message_id?: string }): string {
  return event.message_id || crypto.randomUUID();
}

function setActiveAssistantMessageId(
  context: ProjectionContext,
  activeAssistantMessageId: string | null
): void {
  context.update({ ...context.state, activeAssistantMessageId });
}

export function ensureAssistantMessage(
  context: ProjectionContext,
  id: string,
  startedAt: number,
  suppressEntryMotion?: boolean
): void {
  const state = context.getTarget();
  setActiveAssistantMessageId(context, id);
  const existing = state.messages.get(id);
  if (existing?.role === UI_ROLE.assistant) {
    if (
      !existing.sourceMessageId ||
      (!existing.turnId && state.currentTurnId) ||
      existing.turn?.endedAt != null
    ) {
      state.mutateMessage(id, {
        sourceMessageId: existing.sourceMessageId ?? id,
        ...(existing.turn ? { turn: { ...existing.turn, endedAt: null, durationMs: null } } : {}),
        ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId })
      });
    }
    return;
  }

  state.appendMessage({
    id,
    role: UI_ROLE.assistant,
    ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId }),
    sourceMessageId: id,
    content: "",
    turn: { startedAt, endedAt: null, durationMs: null },
    suppressEntryMotion
  });
}

export function appendAssistantDelta(
  context: ProjectionContext,
  id: string,
  delta: string,
  startedAt: number,
  suppressEntryMotion?: boolean
): void {
  const state = context.getTarget();
  setActiveAssistantMessageId(context, id);
  const existing = state.messages.get(id);
  if (existing?.role === UI_ROLE.assistant) {
    if (existing.content.trim().length === 0 && delta.trim().length > 0) {
      endActivity(state);
    }
    state.mutateMessage(id, {
      content: existing.content + delta,
      ...(existing.turn?.endedAt != null
        ? { turn: { ...existing.turn, endedAt: null, durationMs: null } }
        : {}),
      sourceMessageId: existing.sourceMessageId ?? id,
      ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId })
    });
    return;
  }

  endActivity(state);
  state.appendMessage({
    id,
    role: UI_ROLE.assistant,
    ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId }),
    sourceMessageId: id,
    content: delta,
    turn: { startedAt, endedAt: null, durationMs: null },
    suppressEntryMotion
  });
}

export function reconcileAssistantContent(
  context: ProjectionContext,
  id: string,
  content: string,
  startedAt: number,
  suppressEntryMotion?: boolean
): void {
  const state = context.getTarget();
  setActiveAssistantMessageId(context, id);
  const existing = state.messages.get(id);
  if (existing?.role === UI_ROLE.assistant) {
    if (existing.content.trim().length === 0 && content.trim().length > 0) {
      endActivity(state);
    }
    if (
      existing.content !== content ||
      !existing.sourceMessageId ||
      (!existing.turnId && state.currentTurnId)
    ) {
      state.mutateMessage(id, {
        content,
        sourceMessageId: existing.sourceMessageId ?? id,
        ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId })
      });
    }
    return;
  }
  if (content.length === 0) return;

  endActivity(state);
  state.appendMessage({
    id,
    role: UI_ROLE.assistant,
    ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId }),
    sourceMessageId: id,
    content,
    turn: { startedAt, endedAt: null, durationMs: null },
    suppressEntryMotion
  });
}

export function activityGroupId(firstItemId: string): string {
  return `activity:${firstItemId}`;
}

export function conversationPresentation(
  presentation: string | undefined
): "conversation" | "status" | undefined {
  return presentation === "conversation" || presentation === "status" ? presentation : undefined;
}

export function activityInsertAnchor(context: ProjectionContext): string | null {
  const state = context.getTarget();
  let assistantId = context.state.activeAssistantMessageId;
  if (!assistantId || state.messages.get(assistantId)?.role !== UI_ROLE.assistant) {
    assistantId = null;
    for (let i = state.order.length - 1; i >= 0; i--) {
      const id = state.order[i];
      if (id === undefined) continue;
      const message = state.messages.get(id);
      if (message?.role !== UI_ROLE.assistant) continue;
      assistantId = id;
      break;
    }
  }
  if (!assistantId) return null;
  const message = state.messages.get(assistantId);
  if (message?.role !== UI_ROLE.assistant) return null;
  if (message.content.trim().length !== 0) return null;
  if (!onCurrentPhase(context, assistantId)) return null;
  setActiveAssistantMessageId(context, assistantId);
  return assistantId;
}

export function onCurrentPhase(context: ProjectionContext, id: string): boolean {
  const state = context.getTarget();
  const at = state.order.indexOf(id);
  if (at < 0) return false;
  for (let i = state.order.length - 1; i > at; i -= 1) {
    const id = state.order[i];
    const message = id === undefined ? undefined : state.messages.get(id);
    if (!message) continue;
    if (
      (message.role === UI_ROLE.user && !isHiddenUserRow(message)) ||
      message.role === UI_ROLE.automation
    ) {
      return false;
    }
  }
  return true;
}

export function activityItemFromPending(id: string, pending: PendingToolCall): ActivityItem {
  const projected = projectToolCallArguments(pending.argsBuffer, pending.displayTitle);
  return activityItemOf({
    id,
    toolCallId: pending.toolCallId,
    toolExecution: pending.execution,
    ...(pending.presentation === undefined ? {} : { presentation: pending.presentation }),
    kind: pending.name,
    semanticKind: pending.semanticKind,
    displayName: pending.displayName,
    displayTitle: projected.displayTitle,
    target: formatCallTarget(pending.name, projected.args || "{}", pending.displayName),
    args: projected.args,
    status: "ongoing",
    result: undefined,
    startedAt: pending.startedAt,
    parentToolId: pending.parentId ?? undefined,
    icon: pending.icon,
    noun: pending.noun,
    source: pending.source
  });
}

export function activityPatchFromPending(pending: PendingToolCall): ActivityItemPatch {
  const projected = projectToolCallArguments(pending.argsBuffer, pending.displayTitle);
  const patch: ActivityItemPatch = {
    target: formatCallTarget(pending.name, projected.args || "{}", pending.displayName),
    args: projected.args,
    displayTitle: projected.displayTitle,
    startedAt: pending.startedAt,
    parentToolId: pending.parentId ?? undefined
  };
  if (pending.semanticKind) patch.semanticKind = pending.semanticKind;
  if (pending.displayName) patch.displayName = pending.displayName;
  return patch;
}

function activityPatchFromItem(item: ActivityItem): ActivityItemPatch {
  const patch: ActivityItemPatch = {
    target: item.target,
    args: item.args,
    displayTitle: item.displayTitle,
    parentToolId: item.parentToolId,
    semanticKind: item.semanticKind,
    childAgent: item.semanticKind === "agent" ? item.childAgent : undefined,
    sourceRefs: item.sourceRefs
  };
  if (item.displayName) patch.displayName = item.displayName;
  return patch;
}

export function appendActivityItemImmediately(
  context: ProjectionContext,
  item: ActivityItem,
  suppressEntryMotion?: boolean
): void {
  const state = context.getTarget();
  const pendingPatch = takePendingResultPatch(context, item.id);
  const nextItem = pendingPatch ? activityItemOf({ ...item, ...pendingPatch }) : item;
  const mergePatch = pendingPatch
    ? { ...activityPatchFromItem(nextItem), ...pendingPatch }
    : activityPatchFromItem(nextItem);
  if (state.mergeActivityItem(nextItem.id, mergePatch)) {
    return;
  }

  const activityId = activeActivityIdForToolAppend(context, state.activeActivityId);
  if (!activityId) {
    const newId = activityGroupId(nextItem.id);
    state.insertMessageBefore(
      {
        id: newId,
        role: UI_ROLE.activity,
        ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId }),
        ...(context.state.activeAssistantMessageId
          ? { sourceMessageId: context.state.activeAssistantMessageId }
          : {}),
        content: "",
        activity: { items: [nextItem], label: "Calling", done: false },
        suppressEntryMotion
      },
      activityInsertAnchor(context)
    );
    state.setActiveActivityId(newId);
    return;
  }

  if (activityId !== state.activeActivityId) state.setActiveActivityId(activityId);
  state.appendActivityItem(activityId, nextItem);
}

function activeActivityIdForToolAppend(
  context: ProjectionContext,
  activeActivityId: string | null
): string | null {
  const state = context.getTarget();
  const active = activeActivityId ? state.messages.get(activeActivityId) : null;
  if (active?.role === UI_ROLE.activity) {
    return activeActivityId;
  }

  for (let i = state.order.length - 1; i >= 0; i -= 1) {
    const id = state.order[i];
    const message = id === undefined ? undefined : state.messages.get(id);
    if (!message) continue;
    if (message.role === UI_ROLE.activity) {
      return message.id;
    }
    if (isActivityContinuationMessage(message)) continue;
    return null;
  }
  return null;
}

function bufferActivityPatch(context: ProjectionContext, itemId: string, patch: ActivityItemPatch) {
  const pendingResultPatches = new Map(context.state.pendingResultPatches);
  const existing = pendingResultPatches.get(itemId);
  const sourceRefs = mergeSourceRefs(existing?.sourceRefs, patch.sourceRefs);
  pendingResultPatches.set(itemId, {
    ...existing,
    ...patch,
    ...(sourceRefs === undefined ? {} : { sourceRefs })
  });
  if (pendingResultPatches.size > LIVE_WORK_TAIL_ITEMS) {
    const oldest = pendingResultPatches.keys().next().value;
    if (oldest !== undefined) pendingResultPatches.delete(oldest);
  }
  context.update({ ...context.state, pendingResultPatches });
}

export function mergeOrBufferActivityPatch(
  context: ProjectionContext,
  itemIds: Array<string | null | undefined>,
  patch: ActivityItemPatch
) {
  const uniqueIds = Array.from(new Set(itemIds.filter((id): id is string => !!id)));
  const state = context.getTarget();
  for (const itemId of uniqueIds) {
    if (state.mergeActivityItem(itemId, patch)) return;
  }
  for (const itemId of uniqueIds) bufferActivityPatch(context, itemId, patch);
}

export function takePendingResultPatch(
  context: ProjectionContext,
  itemId: string
): ActivityItemPatch | undefined {
  const pendingPatch = context.state.pendingResultPatches.get(itemId);
  if (!pendingPatch) return undefined;
  const pendingResultPatches = new Map(context.state.pendingResultPatches);
  pendingResultPatches.delete(itemId);
  context.update({ ...context.state, pendingResultPatches });
  return pendingPatch;
}

export function endActivity(
  s: TranscriptProjectionTarget,
  label: "Called" | "Stopped" = "Called",
  options: { readonly interrupted?: boolean } = {}
) {
  if (s.activeActivityId) {
    s.finalizeActivity(s.activeActivityId, label, {
      interrupted: options.interrupted ?? label === "Stopped"
    });
    s.setActiveActivityId(null);
  }
}

export function endTurn(
  s: TranscriptProjectionTarget,
  input: { endedAt: number; turnId: string | null }
): void {
  if (input.turnId === null) return;
  const hasWorkRows = s.order.some((id) => {
    const row = s.messages.get(id);
    return (
      row?.turnId === input.turnId &&
      (row.role === UI_ROLE.activity || row.role === UI_ROLE.reasoning)
    );
  });
  for (let i = s.order.length - 1; i >= 0; i--) {
    const id = s.order[i];
    if (id === undefined) continue;
    const msg = s.messages.get(id);
    if (msg?.role !== UI_ROLE.user && msg?.role !== UI_ROLE.automation) continue;
    if (msg.turnId !== input.turnId) continue;
    if (!msg.turn) continue;
    const settled =
      msg.turn.endedAt == null
        ? {
            endedAt: input.endedAt,
            durationMs: Math.max(0, input.endedAt - msg.turn.startedAt)
          }
        : {};
    const work = msg.turn.hasWork === true && !hasWorkRows ? { hasWork: false } : {};
    if (Object.keys(settled).length === 0 && Object.keys(work).length === 0) continue;
    s.mutateMessage(id, { turn: { ...msg.turn, ...settled, ...work } });
  }
}

function toolLabel(name: string, displayName?: string): string {
  return displayName || name;
}

function renderArgValue(value: unknown): string {
  const rendered = JSON.stringify(value);
  return rendered === undefined ? String(value) : rendered;
}

export function formatCallTarget(name: string, argsJson: string, displayName?: string): string {
  const label = toolLabel(name, displayName);
  if (!mayCloseJsonContainer(argsJson)) return label;
  try {
    const projected = projectToolCallArguments(argsJson);
    const parsed = JSON.parse(projected.args || "{}");
    if (parsed && typeof parsed === "object") {
      const args = parsed as Record<string, unknown>;
      const entries = Object.entries(args);
      if (entries.length === 0) return label;
      const parts = entries.map(([key, value]) => {
        return `${key}=${renderArgValue(value)}`;
      });
      return `${label}(${parts.join(", ")})`;
    }
  } catch {}
  return label;
}
