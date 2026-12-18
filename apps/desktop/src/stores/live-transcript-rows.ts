import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  AUTOMATION_PROMPT,
  FORWARDED_FROM,
  RUN_CAUSE,
  SENT_FROM,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_RETRY,
  TOOL_SOURCE,
  TOOL_TITLE,
  type InteractionSender,
  type RunCause
} from "@arden-hq/protocol/chat";
import { actionCallView, isSenderArrival, parseCallArgs } from "@arden-hq/protocol/views";
import { isRecord } from "@arden-hq/std/json";
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary";
import { isActivityContinuationMessage } from "@/domain/chat/messageVisibility";
import {
  mayCloseJsonContainer,
  projectToolCallArguments
} from "@/domain/activity/toolCallMetadata";
import { activityItemOf, semanticKindOf } from "@/stores/activity-item";
import {
  ACTIVITY_ITEM_PRESENTATION,
  type ActivityItem,
  type ActivityItemPatch
} from "@/stores/activity-types";
import { UI_ROLE, type TodoListState, type UiMessage } from "@/stores/message-types";
import { normalizeSourceRefs } from "@/stores/sourceRefs";
import { toolDataOf, toolResultOf } from "@/stores/tool-result-event";
import { decodeToolResultExtensions } from "@/stores/tool-result-extensions";
import { automationRow, turnMeta, userRow } from "@/stores/ui-message";

export const openTurn = (startedAt: number): ReturnType<typeof turnMeta> =>
  turnMeta({ startedAt, endedAt: null, durationMs: null });

export const causeOf = <K extends RunCause["kind"]>(
  causes: ReadonlyArray<RunCause>,
  kind: K
): Extract<RunCause, { readonly kind: K }> | undefined =>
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

export function formatCallTarget(
  name: string,
  projectedArgsJson: string,
  displayName?: string
): string {
  const label = displayName || name;
  const args = mayCloseJsonContainer(projectedArgsJson) ? parseCallArgs(projectedArgsJson) : null;
  const entries = args ? Object.entries(args) : [];
  return entries.length === 0
    ? label
    : `${label}(${entries.map(([k, v]) => `${k}=${JSON.stringify(v) ?? String(v)}`).join(", ")})`;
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
    if (
      droppedRows.has(id) ||
      (message.sourceMessageId !== null && droppedRows.has(message.sourceMessageId))
    ) {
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
  wire: Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_RESULT" }>,
  item?: ActivityItem
): ActivityItemPatch {
  const event = toolResultOf(wire);
  const action = actionCallView(event.name, event.tool_call_id, toolDataOf(event.data));
  const name = action?.name ?? event.name;
  const args =
    action === undefined || item?.args == null || item.toolCallId === action.tool_call_id
      ? undefined
      : JSON.stringify(parseCallArgs(item.args)?.["input"] ?? {});
  const sourceRefs = normalizeSourceRefs(event.source_refs);
  const semanticKind = semanticKindOf(event.kind, name);
  const extensions = decodeToolResultExtensions(
    action === undefined
      ? wire
      : {
          ...wire,
          name,
          tool_call_id: action.tool_call_id
        }
  );
  const resolvedKind = extensions.semanticKind ?? semanticKind ?? undefined;
  return {
    result: event.content === "" ? event.preview : event.content,
    ...(event.preview === "" ? {} : { preview: event.preview }),
    status: "executed",
    waiting: null,
    liveOutput: null,
    liveOutputTruncated: null,
    ...(sourceRefs.length > 0 ? { sourceRefs } : {}),
    ...(event.display_name && event.kind === "tool" ? { displayName: event.display_name } : {}),
    ...(action === undefined
      ? {}
      : {
          kind: name,
          toolCallId: action.tool_call_id,
          displayName: action.display_name,
          ...(args === undefined
            ? {}
            : { args, target: formatCallTarget(name, args, action.display_name) })
        }),
    ...(event.is_error ? { error: true } : {}),
    ...(event.retry !== TOOL_RETRY.unstated
      ? { retryable: event.retry === TOOL_RETRY.retryable }
      : {}),
    ...(event.duration_ms > 0 ? { durationMs: event.duration_ms } : {}),
    ...extensions.fields,
    ...(resolvedKind === undefined ? {} : { semanticKind: resolvedKind })
  };
}

export function startedTurnRow(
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

export function buildStartedToolItem(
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

export function openActivityRowId(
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
