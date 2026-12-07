import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  AUTOMATION_PROMPT,
  FORWARDED_FROM,
  MESSAGE_CLOSURE,
  RUN_CAUSE,
  RUN_FAILURE_TEXT,
  SENT_FROM,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE,
  isRunTerminalEvent,
  isRetryableRunFailure,
  runFailureText,
  type HistoryResponse,
  type InteractionSender,
  type RunCause
} from "@arden-hq/protocol/chat";
import { TODO_EXPLANATION } from "@arden-hq/protocol/sessions/todos";
import { isSenderArrival, parseCallArgs } from "@arden-hq/protocol/views";
import { isRecord } from "@arden-hq/std/json";
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { continuesArdenWork } from "@/domain/chat/chatGroups";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import {
  mayCloseJsonContainer,
  projectToolCallArguments
} from "@/domain/activity/toolCallMetadata";
import { appendLiveToolOutput } from "@/domain/activity/toolOutput";
import { toolDisplay } from "@/domain/tool-display";
import { activityItemOf, semanticKindOf, withMergedActivityItem } from "@/stores/activity-item";
import {
  ACTIVITY_ITEM_PRESENTATION,
  type ActivityItem,
  type ActivityItemPatch,
  type ActivityLabel
} from "@/stores/activity-types";
import { nextCodeModeTrace } from "@/stores/code-mode";
import { UI_ROLE, type TodoListState, type UiMessage } from "@/stores/message-types";
import { foregroundActiveRunId, foregroundActiveTurnId } from "@/stores/runtime-snapshot";
import { mergeSourceRefs, normalizeSourceRefs } from "@/stores/sourceRefs";
import { toolDataOf, toolResultOf } from "@/stores/tool-result-event";
import { decodeToolResultExtensions } from "@/stores/tool-result-extensions";
import { isHiddenUserRow } from "@/stores/transcript-display";
import {
  activityRow,
  assistantRow,
  automationRow,
  errorRow,
  reasoningRow,
  todoRow,
  turnMeta,
  userRow
} from "@/stores/ui-message";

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

const activityToolId = (id: string, execution: unknown): string =>
  execution === "provider" ? `provider:${id}` : id;
const openTurn = (startedAt: number) => turnMeta({ startedAt, endedAt: null, durationMs: null });
const causeOf = <K extends RunCause["kind"]>(causes: ReadonlyArray<RunCause>, kind: K) =>
  causes.find((c): c is Extract<RunCause, { readonly kind: K }> => c.kind === kind);

export function normalizeTodoItems(rawItems: unknown): TodoListState["items"] {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.flatMap((item): TodoListState["items"] => {
    if (!isRecord(item) || typeof item.content !== "string" || !item.content.trim()) return [];
    const s = item.status;
    return s === "pending" || s === "in_progress" || s === "completed"
      ? [{ content: item.content, status: s }]
      : [];
  });
}

function formatCallTarget(name: string, argsJson: string, displayName?: string): string {
  const label = displayName || name;
  const args = mayCloseJsonContainer(argsJson)
    ? parseCallArgs(projectToolCallArguments(argsJson).args)
    : null;
  const entries = args ? Object.entries(args) : [];
  return entries.length === 0
    ? label
    : `${label}(${entries.map(([k, v]) => `${k}=${JSON.stringify(v) ?? String(v)}`).join(", ")})`;
}

export function liveTranscriptFromHistory(history: HistoryResponse): LiveTranscriptState {
  const rows = history.transcript.rows;
  const activityItemIndex = new Map<string, string>();
  for (const row of rows) {
    if (row.role === UI_ROLE.activity) {
      for (const item of row.activity.items) activityItemIndex.set(item.id, row.id);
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

export function withActivityClosedBy(
  open: UiMessage | undefined,
  appended: UiMessage
): UiMessage | undefined {
  if (
    open?.role !== UI_ROLE.activity ||
    open.activity.done ||
    isActivityContinuationMessage(appended)
  )
    return undefined;
  return { ...open, activity: { ...open.activity, done: true, label: "Called" } };
}

export function withoutDiscarded(
  messages: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  messageIds: readonly string[],
  activityItemIds: readonly string[]
): { messages: Map<string, UiMessage>; order: string[] } | undefined {
  const [droppedRows, droppedItems] = [new Set(messageIds), new Set(activityItemIds)];
  const next = new Map(messages);
  let touched = false;
  for (const [id, message] of messages) {
    if (droppedRows.has(id)) {
      next.delete(id);
      touched = true;
      continue;
    }
    if (message.role !== UI_ROLE.activity) continue;
    const kept = message.activity.items.filter((item) => !droppedItems.has(item.id));
    if (kept.length === message.activity.items.length) continue;
    touched = true;
    if (kept.length === 0) next.delete(id);
    else next.set(id, { ...message, activity: { ...message.activity, items: kept } });
  }
  return touched ? { messages: next, order: order.filter((id) => next.has(id)) } : undefined;
}

export function endTurnInMessages(
  messages: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  input: { readonly endedAt: number; readonly turnId: string | null }
): { readonly messages: Map<string, UiMessage>; readonly changed: string[] } | null {
  if (input.turnId === null) return null;
  const hasWorkRows = order.some((id) => {
    const row = messages.get(id);
    return (
      row?.turnId === input.turnId &&
      (row.role === UI_ROLE.activity || row.role === UI_ROLE.reasoning)
    );
  });
  let next: Map<string, UiMessage> | null = null;
  const changed: string[] = [];
  for (let i = order.length - 1; i >= 0; i--) {
    const msg = messages.get(order[i] ?? "");
    if (
      (msg?.role !== UI_ROLE.user && msg?.role !== UI_ROLE.automation) ||
      msg.turnId !== input.turnId ||
      !msg.turn
    )
      continue;
    const ended = msg.turn.endedAt == null;
    const clearWork = msg.turn.hasWork && !hasWorkRows;
    if (!ended && !clearWork) continue;
    next ??= new Map(messages);
    next.set(msg.id, {
      ...msg,
      turn: {
        ...msg.turn,
        ...(ended
          ? { endedAt: input.endedAt, durationMs: Math.max(0, input.endedAt - msg.turn.startedAt) }
          : {}),
        ...(clearWork ? { hasWork: false } : {})
      }
    });
    changed.push(msg.id);
  }
  return next === null ? null : { messages: next, changed };
}

export function toolResultPatchFrom(
  wire: Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_RESULT" }>
): ActivityItemPatch {
  const event = toolResultOf(wire);
  const sourceRefs = normalizeSourceRefs(event.source_refs);
  const semanticKind = semanticKindOf(event.kind, event.name);
  const extensions = decodeToolResultExtensions(wire);
  const resolvedKind = extensions.semanticKind ?? semanticKind ?? undefined;
  return {
    result: event.content === "" ? event.preview : event.content,
    ...(event.preview === "" ? {} : { preview: event.preview }),
    status: "executed",
    liveOutput: null,
    liveOutputTruncated: null,
    ...(sourceRefs.length > 0 ? { sourceRefs } : {}),
    ...(event.display_name && event.kind === "tool" ? { displayName: event.display_name } : {}),
    ...(event.is_error ? { error: true } : {}),
    ...(event.retry !== TOOL_RETRY.unstated
      ? { retryable: event.retry === TOOL_RETRY.retryable }
      : {}),
    ...(event.duration_ms > 0 ? { durationMs: event.duration_ms } : {}),
    ...extensions.fields,
    ...(resolvedKind === undefined ? {} : { semanticKind: resolvedKind })
  };
}

function startedTurnRow(
  event: Extract<FramedChatProjectionEvent, { readonly type: "RUN_STARTED" }>,
  continues: boolean,
  sender: InteractionSender | null
): UiMessage {
  const userMessage = causeOf(event.causes, RUN_CAUSE.userMessage);
  const questionAnswer = causeOf(event.causes, RUN_CAUSE.questionAnswer);
  const reported = causeOf(event.causes, RUN_CAUSE.agentResult)?.agent_result;
  const interaction = causeOf(event.causes, RUN_CAUSE.interaction)?.interaction;
  const update = causeOf(event.causes, RUN_CAUSE.update)?.update;
  const automation = causeOf(event.causes, RUN_CAUSE.automation);
  const awaiting =
    reported === undefined &&
    sender?.kind === INTERACTION_KIND.message &&
    sender.from.source === INTERACTION_SOURCE.agent;
  const arrival = isSenderArrival(sender ?? undefined);
  const opened = {
    id: event.turn_id,
    turnId: event.turn_id,
    turn: openTurn(event.timestamp),
    suppressEntryMotion: event.replay,
    sender: awaiting ? null : sender
  };
  if (automation !== undefined) {
    const promptText =
      automation.prompt.kind === AUTOMATION_PROMPT.own ? automation.prompt.text : "";
    return automationRow({
      ...opened,
      content: promptText,
      automation: {
        taskId: automation.task_id,
        name: automation.name,
        prompt: promptText,
        contextMode: automation.context_mode
      }
    });
  }
  if (userMessage !== undefined) {
    return userRow({
      ...opened,
      sourceMessageId: event.turn_id,
      continuesWork: continues,
      content: userMessage.content,
      replyTo:
        userMessage.reply_to.length === 0
          ? null
          : userMessage.reply_to.map((quoted) => ({
              messageId: quoted.message_id,
              role: quoted.role,
              content: quoted.content
            })),
      sentFrom:
        userMessage.sent_from.kind === SENT_FROM.surface ? userMessage.sent_from.surface : null,
      forwardedFrom:
        userMessage.forwarded_from.kind === FORWARDED_FROM.forwarded
          ? {
              sessionId: userMessage.forwarded_from.session_id,
              sessionRef: userMessage.forwarded_from.session_ref,
              messageId: userMessage.forwarded_from.message_id
            }
          : null,
      turnShell: false
    });
  }
  if (questionAnswer !== undefined) {
    return userRow({
      ...opened,
      sourceMessageId: event.turn_id,
      continuesWork: continues,
      content: "",
      questionAnswerId: questionAnswer.question_id,
      turnShell: false
    });
  }
  const content = awaiting
    ? ""
    : (reported?.content ?? update?.line ?? (arrival ? (interaction?.content ?? "") : ""));
  return userRow({
    ...opened,
    continuesWork: continues,
    content,
    turnShell: awaiting || (reported === undefined && update === undefined && !arrival),
    agentResult: reported ?? null,
    update: update ?? null
  });
}

function buildStartedToolItem(
  event: Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_START" }>,
  itemId: string,
  pendingPatch: ActivityItemPatch | undefined
): ActivityItem {
  const projected = projectToolCallArguments(
    "",
    event.title.kind === TOOL_TITLE.titled ? event.title.text : null
  );
  return activityItemOf({
    id: itemId,
    toolCallId: event.tool_call_id,
    toolExecution: event.execution === "provider" ? "provider" : "runtime",
    ...(event.presentation === ACTIVITY_ITEM_PRESENTATION.conversation ||
    event.presentation === ACTIVITY_ITEM_PRESENTATION.status
      ? { presentation: event.presentation }
      : {}),
    kind: event.tool_call_name,
    semanticKind: semanticKindOf(event.kind, event.tool_call_name),
    displayName: event.display_name,
    displayTitle: projected.displayTitle,
    target: formatCallTarget(event.tool_call_name, "{}", event.display_name ?? undefined),
    args: projected.args,
    status: "ongoing",
    startedAt: event.timestamp,
    parentToolId: event.parent.kind === TOOL_PARENT.child ? event.parent.parent_id : null,
    icon: event.icon.kind === TOOL_ICON.icon ? event.icon.name : null,
    noun: event.noun.kind === TOOL_NOUN.noun ? event.noun.text : null,
    source: event.source.kind === TOOL_SOURCE.source ? event.source.name : null,
    ...pendingPatch
  });
}

function openActivityRowId(
  messages: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  activeActivityId: string | null
): string | null {
  if (activeActivityId && messages.get(activeActivityId)?.role === UI_ROLE.activity)
    return activeActivityId;
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const row = messages.get(order[i] ?? "");
    if (!row) continue;
    if (row.role === UI_ROLE.activity) return row.id;
    if (!isActivityContinuationMessage(row)) break;
  }
  return null;
}

export function applyLiveTranscriptEvent(
  initial: LiveTranscriptState,
  event: FramedChatProjectionEvent,
  replacesAnswer = false
): LiveTranscriptStep {
  let { messages, order, activeActivityId, currentTurnId, currentRunId, activeAssistantMessageId } =
    initial;
  let messagesOwned = false;
  let orderOwned = false;
  let activityItemIndex = initial.activityItemIndex;
  let activityItemIndexOwned = false;
  let pendingResultPatches = initial.pendingResultPatches;
  let pendingResultPatchesOwned = false;
  let pendingToolCalls = initial.pendingToolCalls;
  let pendingToolCallsOwned = false;
  let reasoningMessageIds = initial.reasoningMessageIds;
  let reasoningMessageIdsOwned = false;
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
  const ts = event.timestamp;
  const replay = event.replay;

  const setMsg = (message: UiMessage) => {
    editMessages().set(message.id, message);
    changed.add(message.id);
  };
  const endActivity = (label: ActivityLabel = "Called", interrupted = label === "Stopped") => {
    const held = activeActivityId === null ? undefined : messages.get(activeActivityId);
    activeActivityId = null;
    if (held?.role !== UI_ROLE.activity) return;
    setMsg({
      ...held,
      activity: {
        ...held.activity,
        done: true,
        label,
        items: held.activity.items.map((item) => ({
          ...item,
          status: "executed",
          ...(interrupted && item.result == null ? { error: true } : {})
        }))
      }
    });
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
  const itemById = (itemId: string): ActivityItem | undefined => {
    const msg = messages.get(activityItemIndex.get(itemId) ?? "");
    return msg?.role === UI_ROLE.activity
      ? msg.activity.items.find((i) => i.id === itemId)
      : undefined;
  };
  const mergeItem = (itemId: string, patch: ActivityItemPatch): boolean => {
    const held = messages.get(activityItemIndex.get(itemId) ?? "");
    const next = held && withMergedActivityItem(held, itemId, patch);
    if (!held || !next) return false;
    if (next !== held) setMsg(next);
    return true;
  };
  const upsertText = (
    role: typeof UI_ROLE.assistant | typeof UI_ROLE.reasoning,
    rawId: string,
    mode: "start" | "delta" | "replace",
    text: string
  ) => {
    const id = role === UI_ROLE.reasoning ? (reasoningMessageIds.get(rawId) ?? rawId) : rawId;
    if (role === UI_ROLE.reasoning) {
      if (reasoningMessageIds.get(rawId) !== id) editReasoningMessageIds().set(rawId, id);
    } else activeAssistantMessageId = id;
    const existing = messages.get(id);
    const isAsst = role === UI_ROLE.assistant;
    if (
      mode !== "start" &&
      (isAsst
        ? (existing?.content.trim().length ?? 0) === 0 && text.trim().length > 0
        : (existing?.content ?? "").length === 0 && text.length > 0)
    )
      endActivity();
    if (!existing) {
      if (!isAsst) {
        insertRow(
          reasoningRow({
            id,
            turnId: currentTurnId,
            sourceMessageId: activeAssistantMessageId,
            content: text,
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
            content: text,
            turn: openTurn(ts),
            suppressEntryMotion: replay,
            ...(replacesAnswer ? { replacesAnswer: true } : {})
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
    const updated = {
      ...existing,
      ...(mode === "start" ? {} : { content: nextContent }),
      ...(reopen && existing.turn
        ? { turn: { ...existing.turn, endedAt: null, durationMs: null } }
        : {}),
      sourceMessageId: existing.sourceMessageId ?? id,
      ...(currentTurnId === null ? {} : { turnId: currentTurnId }),
      ...(replacesAnswer ? { replacesAnswer: true } : {})
    };
    if (
      mode === "delta" ||
      existing.content !== updated.content ||
      existing.sourceMessageId !== updated.sourceMessageId ||
      existing.turnId !== updated.turnId ||
      existing.turn !== updated.turn ||
      existing.replacesAnswer !== updated.replacesAnswer
    )
      setMsg(updated);
  };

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
      event.run_id === currentRunId && (currentTurnId === null || event.turn_id === currentTurnId);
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
    if (closes) {
      endActivity(
        event.type === "run_cancelled" ? "Stopped" : "Called",
        event.type !== "RUN_FINISHED"
      );
      currentRunId = null;
      currentTurnId = null;
    }
    if (errRow) insertRow(errRow, closes ? undefined : activeActivityId);
    const settled = endTurnInMessages(messages, order, { endedAt: ts ?? 0, turnId: event.turn_id });
    if (settled) {
      messages = settled.messages;
      for (const id of settled.changed) changed.add(id);
    }
  } else if (event.type === "TEXT_MESSAGE_START") {
    upsertText(UI_ROLE.assistant, event.message_id || crypto.randomUUID(), "start", "");
  } else if (event.type === "TEXT_MESSAGE_CONTENT") {
    upsertText(UI_ROLE.assistant, event.message_id || crypto.randomUUID(), "delta", event.delta);
  } else if (event.type === "TEXT_MESSAGE_END") {
    const id = event.message_id || crypto.randomUUID();
    if (event.closure.kind === MESSAGE_CLOSURE.complete)
      upsertText(UI_ROLE.assistant, id, "replace", event.closure.content);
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
    upsertText(UI_ROLE.reasoning, event.message_id, "start", "");
  } else if (event.type === "REASONING_MESSAGE_CONTENT") {
    upsertText(UI_ROLE.reasoning, event.message_id, "delta", event.delta);
  } else if (event.type === "REASONING_MESSAGE_END") {
    if (event.closure.kind === MESSAGE_CLOSURE.complete)
      upsertText(UI_ROLE.reasoning, event.message_id, "replace", event.closure.content);
  } else if (event.type === "model_response_reset") {
    const droppedTools = event.tool_call_ids.flatMap((id) => [id, activityToolId(id, "provider")]);
    const droppedMsgs = event.message_ids.flatMap((id) => {
      const p = reasoningMessageIds.get(id);
      return p && p !== id ? [id, p] : [id];
    });
    const updated = withoutDiscarded(messages, order, droppedMsgs, droppedTools);
    if (updated) {
      ({ messages, order } = updated);
      messagesOwned = true;
      orderOwned = true;
      const nextActivityIndex = editActivityItemIndex();
      nextActivityIndex.clear();
      for (const [id, msg] of messages)
        if (msg.role === UI_ROLE.activity)
          for (const item of msg.activity.items) nextActivityIndex.set(item.id, id);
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
          setMsg({
            ...target,
            activity: {
              ...target.activity,
              done: false,
              label: "Calling",
              items: [...target.activity.items, item]
            }
          });
          editActivityItemIndex().set(item.id, targetId);
          activeActivityId = targetId;
        } else {
          const groupId = `activity:${item.id}`;
          insertRow(
            activityRow({
              id: groupId,
              turnId: currentTurnId,
              sourceMessageId: activeAssistantMessageId,
              content: "",
              activity: { items: [item], label: "Calling", done: false },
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
    const [prevArgs, item] = [pendingToolCalls.get(itemId), itemById(itemId)];
    if (prevArgs !== undefined && item) {
      const argsBuffer = event.type === "TOOL_CALL_ARGS" ? prevArgs + event.delta : prevArgs;
      if (event.type === "TOOL_CALL_ARGS") editPendingToolCalls().set(itemId, argsBuffer);
      else editPendingToolCalls().delete(itemId);
      const projected = projectToolCallArguments(argsBuffer, item.displayTitle);
      mergeItem(itemId, {
        args: projected.args,
        displayTitle: projected.displayTitle,
        target: formatCallTarget(item.kind, projected.args || "{}", item.displayName ?? undefined)
      });
    }
  } else if (event.type === "TOOL_CALL_OUTPUT_DELTA") {
    const itemId = activityToolId(event.tool_call_id, event.execution);
    const item = itemById(itemId);
    const next = appendLiveToolOutput(item?.liveOutput ?? undefined, event.delta, event.stream);
    mergeItem(itemId, {
      liveOutput: next.output,
      liveOutputTruncated: next.truncated || (item?.liveOutputTruncated ?? null)
    });
  } else if (event.type === "TOOL_CALL_PROGRESS") {
    const itemId = activityToolId(event.tool_call_id, event.execution);
    const data = toolDataOf(event.data);
    const trace =
      data === undefined
        ? undefined
        : nextCodeModeTrace(itemById(itemId)?.codeModeTrace ?? undefined, data);
    if (trace !== undefined) mergeItem(itemId, { codeModeTrace: trace });
  } else if (event.type === "TOOL_CALL_RESULT") {
    if (toolDisplay(event.name).trail === undefined) {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const patch = toolResultPatchFrom(event);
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

  return {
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
  };
}
