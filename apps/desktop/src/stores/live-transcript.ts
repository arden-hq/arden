import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  MESSAGE_CLOSURE,
  RUN_CAUSE,
  RUN_FAILURE_TEXT,
  isRunTerminalEvent,
  isRetryableRunFailure,
  runFailureText,
  type HistoryResponse,
  type InteractionSender,
  type MessageReaction
} from "@arden-hq/protocol/chat";
import { TODO_EXPLANATION } from "@arden-hq/protocol/sessions/todos";
import { actionToolCallId, parseCallArgs } from "@arden-hq/protocol/views";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import { projectToolCallArguments } from "@/domain/activity/toolCallMetadata";
import { appendLiveToolOutput } from "@/domain/activity/toolOutput";
import { toolDisplay } from "@/domain/tool-display";
import { mergeActivityItem, patchActivityItemDelta } from "@/stores/activity-item";
import {
  type ActivityItem,
  type ActivityItemPatch,
  type ActivityLabel
} from "@/stores/activity-types";
import { nextCodeModeTrace } from "@/stores/code-mode";
import {
  buildStartedToolItem,
  causeOf,
  endTurnInMessages,
  formatCallTarget,
  normalizeTodoItems,
  openActivityRowId,
  openTurn,
  startedTurnRow,
  toolResultPatchFrom,
  withActivityClosedBy,
  withoutDiscarded
} from "@/stores/live-transcript-rows";
import { UI_ROLE, type ActivityMessage, type UiMessage } from "@/stores/message-types";
import { reactedRows } from "@/stores/reaction-holder";
import { foregroundActiveRunId, foregroundActiveTurnId } from "@/stores/runtime-snapshot";
import { mergeSourceRefs } from "@/stores/sourceRefs";
import { toolDataOf } from "@/stores/tool-result-event";
import { isHiddenUserRow } from "@/stores/transcript-display";
import { activityRow, assistantRow, errorRow, reasoningRow, todoRow } from "@/stores/ui-message";

export { endTurnInMessages, toolResultPatchFrom, withActivityClosedBy };

export const LIVE_WORK_TAIL_ITEMS = 200;

export interface LiveTranscriptState {
  readonly messages: Map<string, UiMessage>;
  readonly order: string[];
  readonly activeActivityId: string | null;
  readonly activityItemIndex: Map<string, string>;
  readonly currentTurnId: string | null;
  readonly currentRunId: string | null;
  readonly pendingResultPatches: Map<string, ActivityItemPatch>;
  readonly pendingToolCalls: Map<string, string>;
  readonly reasoningMessageIds: Map<string, string>;
  readonly activeAssistantMessageId: string | null;
}

export interface LiveTranscriptStep {
  readonly state: LiveTranscriptState;
  readonly changed: ReadonlyArray<string>;
  readonly orderChanged: boolean;
}

export interface LiveTranscriptBatch {
  readonly apply: (
    event: FramedChatProjectionEvent,
    options?: { readonly replacesAnswer: boolean }
  ) => void;
  readonly markBeingFixed: (messageIds: ReadonlyArray<string>) => void;
  readonly clearBeingFixed: () => void;
  readonly discardMessages: (messageIds: ReadonlyArray<string>) => void;
  readonly setReactions: (ownerId: string, reactions: ReadonlyArray<MessageReaction>) => void;
  readonly hasActivityItem: (itemId: string) => boolean;
  readonly hasPendingToolCall: (itemId: string) => boolean;
  readonly getMessage: (id: string) => UiMessage | undefined;
  readonly order: () => readonly string[];
  readonly finish: () => LiveTranscriptStep;
}

const rowItemPositions = new WeakMap<readonly ActivityItem[], Map<string, number>>();

function indexActivityItems(items: readonly ActivityItem[]): Map<string, number> {
  const positions = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item !== undefined) positions.set(item.id, i);
  }
  rowItemPositions.set(items, positions);
  return positions;
}

function positionsForItems(items: readonly ActivityItem[]): Map<string, number> {
  return rowItemPositions.get(items) ?? indexActivityItems(items);
}

function isBlank(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 127) return text.trim().length === 0;
    if (code > 32) return false;
    if (code !== 32 && (code < 9 || code > 13)) return false;
  }
  return true;
}

const activityToolId = (id: string, execution: unknown): string =>
  execution === "provider" ? `provider:${id}` : id;

export function liveTranscriptFromHistory(history: HistoryResponse): LiveTranscriptState {
  const rows = history.transcript.rows;
  const activityItemIndex = new Map<string, string>();
  for (const row of rows) {
    if (row.role === UI_ROLE.activity) {
      const positions = indexActivityItems(row.activity.items);
      for (const itemId of positions.keys()) activityItemIndex.set(itemId, row.id);
    }
  }
  return {
    messages: new Map(rows.map((row) => [row.id, row] as const)),
    order: rows.map((row) => row.id),
    activeActivityId: history.transcript.active_activity_id,
    activityItemIndex,
    currentTurnId: foregroundActiveTurnId(history.runtime),
    currentRunId: foregroundActiveRunId(history.runtime),
    pendingResultPatches: new Map(),
    pendingToolCalls: new Map(),
    reasoningMessageIds: new Map(),
    activeAssistantMessageId: null
  };
}

export function beginLiveTranscriptBatch(
  initial: LiveTranscriptState,
  options: { readonly owned: boolean } = { owned: false }
): LiveTranscriptBatch {
  const owned = options.owned;
  let { messages, order, activeActivityId, currentTurnId, currentRunId, activeAssistantMessageId } =
    initial;
  let messagesOwned = owned;
  let orderOwned = owned;
  let activityItemIndex = initial.activityItemIndex;
  let activityItemIndexOwned = owned;
  let pendingResultPatches = initial.pendingResultPatches;
  let pendingResultPatchesOwned = owned;
  let pendingToolCalls = initial.pendingToolCalls;
  let pendingToolCallsOwned = owned;
  let reasoningMessageIds = initial.reasoningMessageIds;
  let reasoningMessageIdsOwned = owned;
  const ownedActivityRows = new Map<string, ActivityItem[]>();
  const ownedPositionMaps = new WeakSet<readonly ActivityItem[]>();
  const editMessages = (): Map<string, UiMessage> => {
    if (!messagesOwned) {
      messages = new Map(messages);
      messagesOwned = true;
    }
    return messages;
  };
  const editOrder = (): string[] => {
    if (!orderOwned) {
      order = order.slice();
      orderOwned = true;
    }
    return order;
  };
  const editActivityItemIndex = (): Map<string, string> => {
    if (!activityItemIndexOwned) {
      activityItemIndex = new Map(activityItemIndex);
      activityItemIndexOwned = true;
    }
    return activityItemIndex;
  };
  const editPendingResultPatches = (): Map<string, ActivityItemPatch> => {
    if (!pendingResultPatchesOwned) {
      pendingResultPatches = new Map(pendingResultPatches);
      pendingResultPatchesOwned = true;
    }
    return pendingResultPatches;
  };
  const editPendingToolCalls = (): Map<string, string> => {
    if (!pendingToolCallsOwned) {
      pendingToolCalls = new Map(pendingToolCalls);
      pendingToolCallsOwned = true;
    }
    return pendingToolCalls;
  };
  const editReasoningMessageIds = (): Map<string, string> => {
    if (!reasoningMessageIdsOwned) {
      reasoningMessageIds = new Map(reasoningMessageIds);
      reasoningMessageIdsOwned = true;
    }
    return reasoningMessageIds;
  };
  const changed = new Set<string>();
  let orderChanged = false;

  const setMsg = (message: UiMessage) => {
    editMessages().set(message.id, message);
    changed.add(message.id);
  };
  const closeActivityGroup = () => {
    const held = activeActivityId === null ? undefined : messages.get(activeActivityId);
    activeActivityId = null;
    if (held?.role !== UI_ROLE.activity || held.activity.done) return;
    setMsg({
      ...held,
      activity: {
        ...held.activity,
        done: true,
        label: "Called"
      }
    });
  };
  const settleActivityRow = (held: ActivityMessage, label: ActivityLabel, interrupted: boolean) => {
    const nextItems = held.activity.items.map((item) => ({
      ...item,
      status: "executed" as const,
      ...(interrupted && item.result == null ? { error: true } : {})
    }));
    rowItemPositions.set(nextItems, positionsForItems(held.activity.items));
    ownedActivityRows.set(held.id, nextItems);
    setMsg({
      ...held,
      activity: {
        ...held.activity,
        done: true,
        label,
        items: nextItems
      }
    });
  };
  const endActivity = (
    label: ActivityLabel = "Called",
    interrupted = label === "Stopped",
    turnId: string | null = null
  ) => {
    const activeId = activeActivityId;
    activeActivityId = null;
    if (activeId !== null) {
      const held = messages.get(activeId);
      if (held?.role === UI_ROLE.activity) settleActivityRow(held, label, interrupted);
    }
    if (turnId === null) return;
    for (const [rowId, row] of messages) {
      if (rowId === activeId || row.role !== UI_ROLE.activity || row.turnId !== turnId) continue;
      if (row.activity.items.some((item) => item.status !== "executed")) {
        settleActivityRow(row, label, interrupted);
      }
    }
  };
  const insertRow = (message: UiMessage, beforeId: string | null | undefined) => {
    const existing = messages.has(message.id);
    if (!existing && beforeId === undefined) {
      const closed = withActivityClosedBy(
        activeActivityId === null ? undefined : messages.get(activeActivityId),
        message
      );
      if (closed) {
        setMsg(closed);
        activeActivityId = null;
      }
    }
    setMsg(message);
    if (existing) return;
    const idx = beforeId == null ? -1 : order.indexOf(beforeId);
    const nextOrder = editOrder();
    if (idx === -1) nextOrder.push(message.id);
    else nextOrder.splice(idx, 0, message.id);
    orderChanged = true;
  };
  const activityAnchor = (): string | null => {
    const id =
      activeAssistantMessageId && messages.get(activeAssistantMessageId)?.role === UI_ROLE.assistant
        ? activeAssistantMessageId
        : (order.findLast((rowId) => messages.get(rowId)?.role === UI_ROLE.assistant) ?? null);
    const msg = id === null ? undefined : messages.get(id);
    if (!id || msg?.role !== UI_ROLE.assistant || msg.content.trim().length !== 0) return null;
    const at = order.indexOf(id);
    if (at < 0) return null;
    for (let i = order.length - 1; i > at; i -= 1) {
      const c = messages.get(order[i] ?? "");
      if (c && ((c.role === UI_ROLE.user && !isHiddenUserRow(c)) || c.role === UI_ROLE.automation))
        return null;
    }
    activeAssistantMessageId = id;
    return id;
  };
  const itemLocation = (
    itemId: string
  ):
    | {
        readonly rowId: string;
        readonly msg: ActivityMessage;
        readonly index: number;
        readonly item: ActivityItem;
      }
    | undefined => {
    const rowId = activityItemIndex.get(itemId);
    if (rowId === undefined) return undefined;
    const msg = messages.get(rowId);
    if (msg?.role !== UI_ROLE.activity) return undefined;
    const items = msg.activity.items;
    const cachedIndex = positionsForItems(items).get(itemId);
    const cachedItem = cachedIndex === undefined ? undefined : items[cachedIndex];
    if (cachedIndex !== undefined && cachedItem?.id === itemId)
      return { rowId, msg, index: cachedIndex, item: cachedItem };
    const rebuiltIndex = indexActivityItems(items).get(itemId);
    if (rebuiltIndex === undefined) return undefined;
    const rebuiltItem = items[rebuiltIndex];
    if (rebuiltItem?.id !== itemId) return undefined;
    return { rowId, msg, index: rebuiltIndex, item: rebuiltItem };
  };
  const writeActivityItem = (
    loc: {
      readonly rowId: string;
      readonly msg: ActivityMessage;
      readonly index: number;
      readonly item: ActivityItem;
    },
    nextItem: ActivityItem
  ): void => {
    if (nextItem === loc.item) return;
    const ownedItems = ownedActivityRows.get(loc.rowId);
    if (ownedItems !== undefined) {
      ownedItems[loc.index] = nextItem;
      changed.add(loc.rowId);
      return;
    }
    const items = loc.msg.activity.items.slice();
    rowItemPositions.set(items, positionsForItems(loc.msg.activity.items));
    items[loc.index] = nextItem;
    ownedActivityRows.set(loc.rowId, items);
    setMsg({ ...loc.msg, activity: { ...loc.msg.activity, items } });
  };
  const itemById = (itemId: string): ActivityItem | undefined => itemLocation(itemId)?.item;
  const mergeItem = (itemId: string, patch: ActivityItemPatch): boolean => {
    const loc = itemLocation(itemId);
    if (loc === undefined) return false;
    writeActivityItem(loc, mergeActivityItem(loc.item, patch));
    return true;
  };
  const rebuildActivityIndex = (): void => {
    ownedActivityRows.clear();
    const nextActivityIndex = editActivityItemIndex();
    nextActivityIndex.clear();
    for (const [id, msg] of messages) {
      if (msg.role !== UI_ROLE.activity) continue;
      const positions = indexActivityItems(msg.activity.items);
      for (const itemId of positions.keys()) nextActivityIndex.set(itemId, id);
    }
  };
  const upsertText = (
    role: typeof UI_ROLE.assistant | typeof UI_ROLE.reasoning,
    rawId: string,
    mode: "start" | "delta" | "replace",
    text: string,
    ts: number,
    replay: boolean,
    replacesAnswer: boolean,
    recordId?: string,
    singleBubble = false
  ): void => {
    const id = role === UI_ROLE.reasoning ? (reasoningMessageIds.get(rawId) ?? rawId) : rawId;
    if (role === UI_ROLE.reasoning) {
      if (reasoningMessageIds.get(rawId) !== id) editReasoningMessageIds().set(rawId, id);
    } else activeAssistantMessageId = id;
    const existing = messages.get(id);
    const isAsst = role === UI_ROLE.assistant;
    if (
      mode !== "start" &&
      activeActivityId !== null &&
      (isAsst
        ? (existing === undefined || isBlank(existing.content)) && !isBlank(text)
        : (existing?.content ?? "").length === 0 && text.length > 0)
    )
      closeActivityGroup();
    if (!existing) {
      if (!isAsst) {
        insertRow(
          reasoningRow({
            id,
            turnId: currentTurnId,
            sourceMessageId: activeAssistantMessageId,
            content: text,
            turn: openTurn(ts),
            suppressEntryMotion: replay
          }),
          activityAnchor()
        );
      } else if (mode !== "replace" || text) {
        insertRow(
          assistantRow({
            id,
            turnId: currentTurnId,
            sourceMessageId: id,
            reactionMessageId: recordId ?? id,
            content: text,
            turn: openTurn(ts),
            suppressEntryMotion: replay,
            ...(replacesAnswer ? { replacesAnswer: true } : {}),
            ...(singleBubble ? { singleBubble: true } : {})
          }),
          undefined
        );
      }
      return;
    }
    let nextContent = existing.content;
    if (mode === "delta") nextContent = existing.content + text;
    else if (mode === "replace") nextContent = text;
    if (existing.role === UI_ROLE.reasoning) {
      if (mode !== "start") setMsg({ ...existing, content: nextContent });
      return;
    }
    if (existing.role !== UI_ROLE.assistant) return;
    const reopen = mode !== "replace" && existing.turn?.endedAt != null;
    if (
      mode === "delta" &&
      !reopen &&
      existing.sourceMessageId !== null &&
      (currentTurnId === null || existing.turnId === currentTurnId) &&
      (!replacesAnswer || existing.replacesAnswer === true) &&
      (!singleBubble || existing.singleBubble)
    ) {
      setMsg({ ...existing, content: nextContent });
      return;
    }
    const updated = {
      ...existing,
      ...(mode === "start" ? {} : { content: nextContent }),
      ...(reopen && existing.turn
        ? { turn: { ...existing.turn, endedAt: null, durationMs: null } }
        : {}),
      sourceMessageId: existing.sourceMessageId ?? id,
      ...(currentTurnId === null ? {} : { turnId: currentTurnId }),
      ...(replacesAnswer ? { replacesAnswer: true } : {}),
      ...(singleBubble ? { singleBubble: true } : {})
    };
    if (
      mode === "delta" ||
      existing.content !== updated.content ||
      existing.sourceMessageId !== updated.sourceMessageId ||
      existing.turnId !== updated.turnId ||
      existing.turn !== updated.turn ||
      existing.replacesAnswer !== updated.replacesAnswer ||
      existing.singleBubble !== updated.singleBubble
    )
      setMsg(updated);
  };
  const apply = (
    event: FramedChatProjectionEvent,
    options: { readonly replacesAnswer: boolean } = { replacesAnswer: false }
  ): void => {
    const replacesAnswer = options.replacesAnswer;
    const ts = event.timestamp;
    const replay = event.replay;

    if (event.type === "RUN_STARTED") {
      activeAssistantMessageId = null;
      endActivity();
      currentRunId = event.run_id;
      currentTurnId = event.turn_id;
      const existing = messages.get(event.turn_id);
      const interaction = causeOf(event.causes, RUN_CAUSE.interaction)?.interaction;
      const sender: InteractionSender | null =
        interaction === undefined ? null : (({ content: _c, ...rest }) => rest)(interaction);
      const continues = continuesArdenWork({
        question_answer: causeOf(event.causes, RUN_CAUSE.questionAnswer)?.question_id,
        agent_result: causeOf(event.causes, RUN_CAUSE.agentResult)?.agent_result,
        sender
      });
      if (existing === undefined) {
        insertRow(startedTurnRow(event, continues, sender), undefined);
      } else if (existing.role === UI_ROLE.user && existing.turnShell) {
        const hydrated = startedTurnRow(event, continues, sender);
        const turn = { ...(existing.turn ?? openTurn(ts)), endedAt: null, durationMs: null };
        setMsg(hydrated.role === UI_ROLE.user ? { ...hydrated, turn } : hydrated);
      } else if (existing.role === UI_ROLE.user || existing.role === UI_ROLE.automation) {
        const turn = { ...(existing.turn ?? openTurn(ts)), endedAt: null, durationMs: null };
        setMsg(
          existing.role === UI_ROLE.user
            ? { ...existing, ...(continues ? { continuesWork: true } : {}), turn }
            : { ...existing, turn }
        );
      }
    } else if (isRunTerminalEvent(event)) {
      const closes =
        event.run_id === currentRunId &&
        (currentTurnId === null || event.turn_id === currentTurnId);
      activeAssistantMessageId = null;
      let errRow: UiMessage | undefined;
      if (event.type === "RUN_ERROR") {
        const failed = runFailureText(event.code ?? undefined, event.message);
        errRow = errorRow({
          id: `error:${event.turn_id}`,
          turnId: event.turn_id,
          content: failed.text,
          detail: failed.kind === RUN_FAILURE_TEXT.explained ? failed.detail : null,
          retryable: isRetryableRunFailure(event.code ?? undefined),
          suppressEntryMotion: replay
        });
      }
      const terminalLabel: ActivityLabel = event.type === "run_cancelled" ? "Stopped" : "Called";
      const interrupted = event.type !== "RUN_FINISHED";
      if (closes) {
        endActivity(terminalLabel, interrupted, event.turn_id);
        currentRunId = null;
        currentTurnId = null;
      } else {
        for (const [, row] of messages) {
          if (row.role !== UI_ROLE.activity || row.turnId !== event.turn_id) continue;
          if (row.activity.items.some((item) => item.status !== "executed")) {
            settleActivityRow(row, terminalLabel, interrupted);
          }
        }
      }
      if (errRow) insertRow(errRow, closes ? undefined : activeActivityId);
      const settled = endTurnInMessages(messages, order, {
        endedAt: ts ?? 0,
        turnId: event.turn_id
      });
      if (settled) {
        messages = settled.messages;
        messagesOwned = true;
        for (const id of settled.changed) changed.add(id);
      }
    } else if (event.type === "TEXT_MESSAGE_START") {
      upsertText(
        UI_ROLE.assistant,
        event.message_id || crypto.randomUUID(),
        "start",
        "",
        ts,
        replay,
        replacesAnswer,
        event.record.kind === "unowned" ? undefined : event.record.record_id,
        event.record.kind === "bubble"
      );
    } else if (event.type === "TEXT_MESSAGE_CONTENT") {
      upsertText(
        UI_ROLE.assistant,
        event.message_id || crypto.randomUUID(),
        "delta",
        event.delta,
        ts,
        replay,
        replacesAnswer
      );
    } else if (event.type === "TEXT_MESSAGE_END") {
      const id = event.message_id || crypto.randomUUID();
      if (event.closure.kind === MESSAGE_CLOSURE.complete)
        upsertText(
          UI_ROLE.assistant,
          id,
          "replace",
          event.closure.content,
          ts,
          replay,
          replacesAnswer
        );
      const msg = messages.get(id);
      if (msg?.role === UI_ROLE.assistant && msg.turn && msg.turn.endedAt === null)
        setMsg({
          ...msg,
          turn: { ...msg.turn, endedAt: ts, durationMs: Math.max(0, ts - msg.turn.startedAt) }
        });
    } else if (event.type === "TEXT_MESSAGE_PHASE") {
      const msg = messages.get(event.message_id);
      if (msg?.role === UI_ROLE.assistant)
        insertRow({ ...msg, assistantPhase: event.phase }, undefined);
    } else if (event.type === "REASONING_MESSAGE_START") {
      upsertText(UI_ROLE.reasoning, event.message_id, "start", "", ts, replay, replacesAnswer);
    } else if (event.type === "REASONING_MESSAGE_CONTENT") {
      upsertText(
        UI_ROLE.reasoning,
        event.message_id,
        "delta",
        event.delta,
        ts,
        replay,
        replacesAnswer
      );
    } else if (event.type === "REASONING_MESSAGE_END") {
      if (event.closure.kind === MESSAGE_CLOSURE.complete)
        upsertText(
          UI_ROLE.reasoning,
          event.message_id,
          "replace",
          event.closure.content,
          ts,
          replay,
          replacesAnswer
        );
      const id = reasoningMessageIds.get(event.message_id) ?? event.message_id;
      const msg = messages.get(id);
      if (msg?.role === UI_ROLE.reasoning) {
        const turn = msg.turn ?? openTurn(ts);
        if (turn.endedAt === null) {
          setMsg({
            ...msg,
            turn: { ...turn, endedAt: ts, durationMs: Math.max(0, ts - turn.startedAt) }
          });
        }
      }
    } else if (event.type === "model_response_reset") {
      const droppedTools = event.tool_call_ids.flatMap((id) => [
        id,
        activityToolId(id, "provider")
      ]);
      const droppedMsgs = event.message_ids.flatMap((id) => {
        const p = reasoningMessageIds.get(id);
        return p && p !== id ? [id, p] : [id];
      });
      const updated = withoutDiscarded(messages, order, droppedMsgs, droppedTools);
      if (updated) {
        ({ messages, order } = updated);
        messagesOwned = true;
        orderOwned = true;
        rebuildActivityIndex();
        orderChanged = true;
      }
      activeActivityId = null;
      for (const id of droppedTools) {
        if (pendingToolCalls.has(id)) editPendingToolCalls().delete(id);
        if (pendingResultPatches.has(id)) editPendingResultPatches().delete(id);
      }
      for (const id of event.message_ids) {
        if (reasoningMessageIds.has(id)) editReasoningMessageIds().delete(id);
      }
      activeAssistantMessageId = null;
    } else if (event.type === "TOOL_CALL_START") {
      if (toolDisplay(event.tool_call_name).trail === undefined) {
        const itemId = activityToolId(event.tool_call_id, event.execution);
        editPendingToolCalls().set(itemId, "");
        const pendingPatch = pendingResultPatches.get(itemId);
        if (pendingPatch !== undefined) editPendingResultPatches().delete(itemId);
        const item = buildStartedToolItem(event, itemId, pendingPatch);
        if (!mergeItem(item.id, { ...item, ...pendingPatch })) {
          const targetId = openActivityRowId(messages, order, activeActivityId);
          const target = targetId === null ? undefined : messages.get(targetId);
          if (target?.role === UI_ROLE.activity && targetId !== null) {
            const ownedItems = ownedActivityRows.get(targetId);
            let items: ActivityItem[];
            let positions: Map<string, number>;
            if (ownedItems !== undefined) {
              items = ownedItems;
              positions = positionsForItems(items);
              if (!ownedPositionMaps.has(items)) {
                positions = new Map(positions);
                rowItemPositions.set(items, positions);
                ownedPositionMaps.add(items);
              }
              items.push(item);
            } else {
              items = [...target.activity.items, item];
              positions = new Map(positionsForItems(target.activity.items));
              rowItemPositions.set(items, positions);
              ownedActivityRows.set(targetId, items);
              ownedPositionMaps.add(items);
            }
            positions.set(item.id, items.length - 1);
            setMsg({
              ...target,
              activity: {
                ...target.activity,
                done: false,
                label: "Calling",
                items
              }
            });
            editActivityItemIndex().set(item.id, targetId);
            activeActivityId = targetId;
          } else {
            const groupId = `activity:${item.id}`;
            const items = [item];
            rowItemPositions.set(items, new Map([[item.id, 0]]));
            ownedActivityRows.set(groupId, items);
            ownedPositionMaps.add(items);
            insertRow(
              activityRow({
                id: groupId,
                turnId: currentTurnId,
                sourceMessageId: activeAssistantMessageId,
                content: "",
                activity: { items, label: "Calling", done: false },
                suppressEntryMotion: replay
              }),
              activityAnchor()
            );
            editActivityItemIndex().set(item.id, groupId);
            activeActivityId = groupId;
          }
        }
        if (itemById(itemId)?.waiting) mergeItem(itemId, { waiting: false });
      }
    } else if (event.type === "TOOL_CALL_WAITING") {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      if (itemById(itemId)?.result == null) mergeItem(itemId, { waiting: true });
    } else if (event.type === "TOOL_CALL_ARGS" || event.type === "TOOL_CALL_END") {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const prevArgs = pendingToolCalls.get(itemId);
      const loc = prevArgs === undefined ? undefined : itemLocation(itemId);
      if (prevArgs !== undefined && loc !== undefined) {
        const argsBuffer = event.type === "TOOL_CALL_ARGS" ? prevArgs + event.delta : prevArgs;
        if (event.type === "TOOL_CALL_ARGS") editPendingToolCalls().set(itemId, argsBuffer);
        else editPendingToolCalls().delete(itemId);
        const action = actionToolCallId(event.tool_call_id, loc.item.kind) === loc.item.toolCallId;
        const args =
          action && event.type === "TOOL_CALL_END"
            ? JSON.stringify(parseCallArgs(argsBuffer)?.["input"] ?? {})
            : argsBuffer;
        const projected = projectToolCallArguments(args, loc.item.displayTitle);
        writeActivityItem(
          loc,
          patchActivityItemDelta(loc.item, {
            kind: "args",
            args: projected.args,
            displayTitle: projected.displayTitle,
            target: formatCallTarget(
              loc.item.kind,
              projected.args || "{}",
              loc.item.displayName ?? undefined
            )
          })
        );
      }
    } else if (event.type === "TOOL_CALL_OUTPUT_DELTA") {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const loc = itemLocation(itemId);
      if (loc !== undefined) {
        const next = appendLiveToolOutput(
          loc.item.liveOutput ?? undefined,
          event.delta,
          event.stream
        );
        writeActivityItem(
          loc,
          patchActivityItemDelta(loc.item, {
            kind: "output",
            liveOutput: next.output,
            liveOutputTruncated: next.truncated || (loc.item.liveOutputTruncated ?? null)
          })
        );
      }
    } else if (event.type === "TOOL_CALL_PROGRESS") {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const data = toolDataOf(event.data);
      const loc = data === undefined ? undefined : itemLocation(itemId);
      const trace =
        loc === undefined
          ? undefined
          : nextCodeModeTrace(loc.item.codeModeTrace ?? undefined, data);
      if (loc !== undefined && trace !== undefined)
        writeActivityItem(
          loc,
          patchActivityItemDelta(loc.item, { kind: "progress", codeModeTrace: trace })
        );
    } else if (event.type === "TOOL_CALL_RESULT") {
      if (toolDisplay(event.name).trail === undefined) {
        const itemId = activityToolId(event.tool_call_id, event.execution);
        const patch = toolResultPatchFrom(event, itemById(itemId));
        if (!mergeItem(itemId, patch)) {
          const prev = pendingResultPatches.get(itemId);
          const sourceRefs = mergeSourceRefs(prev?.sourceRefs, patch.sourceRefs);
          const nextPatches = editPendingResultPatches();
          nextPatches.set(itemId, {
            ...prev,
            ...patch,
            ...(sourceRefs === undefined ? {} : { sourceRefs })
          });
          if (nextPatches.size > LIVE_WORK_TAIL_ITEMS) {
            const oldest = nextPatches.keys().next().value;
            if (oldest !== undefined) nextPatches.delete(oldest);
          }
        }
      }
    } else if (event.type === "todo_updated" && (!currentRunId || currentRunId === event.run_id)) {
      const todo = todoRow({
        id: `todo:${event.tool_call_id}`,
        turnId: currentTurnId,
        content: "",
        todo: {
          items: normalizeTodoItems(event.items),
          explanation:
            event.explanation.kind === TODO_EXPLANATION.given ? event.explanation.text : null
        },
        suppressEntryMotion: replay
      });
      if (messages.has(todo.id)) setMsg(todo);
      else insertRow(todo, activityAnchor());
    }
  };

  return {
    apply,
    markBeingFixed: (messageIds) => {
      const sentBack = new Set(messageIds);
      for (const [id, msg] of messages) {
        if (
          msg.role === UI_ROLE.assistant &&
          (sentBack.has(id) ||
            (msg.sourceMessageId !== null && sentBack.has(msg.sourceMessageId)) ||
            (msg.reactionMessageId !== null && sentBack.has(msg.reactionMessageId)))
        )
          setMsg({ ...msg, beingFixed: true });
      }
    },
    clearBeingFixed: () => {
      for (const [, msg] of messages) {
        if (msg.role === UI_ROLE.assistant && msg.beingFixed) {
          setMsg({ ...msg, beingFixed: false });
        }
      }
    },
    discardMessages: (messageIds) => {
      const discarded = withoutDiscarded(messages, order, messageIds, []);
      if (!discarded) return;
      ({ messages, order } = discarded);
      messagesOwned = true;
      orderOwned = true;
      rebuildActivityIndex();
      orderChanged = true;
    },
    setReactions: (ownerId, reactions) => {
      for (const row of reactedRows({ messages, order }, ownerId, reactions)) setMsg(row);
    },
    hasActivityItem: (itemId) => activityItemIndex.has(itemId),
    hasPendingToolCall: (itemId) => pendingToolCalls.has(itemId),
    getMessage: (id) => messages.get(id),
    order: () => order,
    finish: () => ({
      state: {
        messages,
        order,
        activeActivityId,
        activityItemIndex,
        currentTurnId,
        currentRunId,
        pendingResultPatches,
        pendingToolCalls,
        reasoningMessageIds,
        activeAssistantMessageId
      },
      changed: [...changed],
      orderChanged
    })
  };
}

export function applyLiveTranscriptEvents(
  initial: LiveTranscriptState,
  events: ReadonlyArray<FramedChatProjectionEvent>,
  options: { readonly replacesAnswer: boolean } = { replacesAnswer: false }
): LiveTranscriptStep {
  if (events.length === 0) return { state: initial, changed: [], orderChanged: false };
  const batch = beginLiveTranscriptBatch(initial);
  for (const event of events) batch.apply(event, options);
  return batch.finish();
}
