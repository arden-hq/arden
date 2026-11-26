import { UI_ROLE } from "@/stores/message-types";
import type { ServerEvent } from "@arden-hq/protocol";
import type { ActivityItem, ActivityItemPatch } from "@/stores/activity-types";
import type { ReasoningMessage, TodoMessage } from "@/stores/message-types";
import { activityItemsOf, semanticKindOf } from "@/stores/activity-item";
import { projectToolCallArguments } from "@/domain/activity/toolCallMetadata";
import { appendLiveToolOutput } from "@/domain/activity/toolOutput";
import { nextCodeModeTrace } from "@/stores/code-mode";
import { applyTranscriptUiEvent } from "@/stores/transcript-ui-event";
import { reasoningRow } from "@/stores/ui-message";
import {
  activityInsertAnchor,
  activityItemFromPending,
  activityPatchFromPending,
  appendActivityItemImmediately,
  appendAssistantDelta,
  assistantIdFrom,
  createProjectionContext,
  endActivity,
  ensureAssistantMessage,
  conversationPresentation,
  mergeOrBufferActivityPatch,
  onCurrentPhase,
  reconcileAssistantContent,
  takePendingResultPatch
} from "@/stores/transcript-projection-helpers";
import type {
  PendingToolCall,
  ProjectionContext,
  TranscriptProjectionResult,
  TranscriptProjectionState,
  TranscriptProjectionTarget
} from "@/stores/transcript-projection-types";
import { toolDisplay } from "@/domain/tool-display";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { formatCallTarget } from "@/stores/tool-call-target";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";

const toolExecution = (value: unknown): "runtime" | "provider" =>
  value === HISTORY_TOOL_CALL_EXECUTION.provider
    ? HISTORY_TOOL_CALL_EXECUTION.provider
    : HISTORY_TOOL_CALL_EXECUTION.runtime;
const activityToolId = (id: string, execution: unknown): string =>
  toolExecution(execution) === HISTORY_TOOL_CALL_EXECUTION.provider ? `provider:${id}` : id;

function insertReasoningMessage(context: ProjectionContext, message: ReasoningMessage): void {
  const state = context.getTarget();
  const assistantId = context.state.activeAssistantMessageId;
  const beforeId =
    assistantId &&
    state.messages.get(assistantId)?.role === UI_ROLE.assistant &&
    state.messages.get(assistantId)?.content.trim().length === 0 &&
    onCurrentPhase(context, assistantId)
      ? assistantId
      : null;
  state.insertMessageBefore(
    context.state.activeAssistantMessageId && !message.sourceMessageId
      ? {
          ...message,
          sourceMessageId: context.state.activeAssistantMessageId,
          ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId })
        }
      : {
          ...message,
          ...(state.currentTurnId === null ? {} : { turnId: state.currentTurnId })
        },
    beforeId
  );
}

function activityItemById(
  target: Pick<TranscriptProjectionTarget, "activityItemIndex" | "messages">,
  itemId: string
): ActivityItem | undefined {
  const messageId = target.activityItemIndex.get(itemId);
  return messageId
    ? activityItemsOf(target.messages.get(messageId)).find((candidate) => candidate.id === itemId)
    : undefined;
}

export function applyTranscriptOutput(
  state: TranscriptProjectionState,
  event: ServerEvent,
  getTarget: () => TranscriptProjectionTarget
): TranscriptProjectionResult {
  const context = createProjectionContext(state, getTarget);
  const s = getTarget();
  const ts = event.timestamp ?? 0;
  const suppressEntryMotion = event.replay === true;
  const effects: Array<{ type: "todo_updated"; message: TodoMessage }> = [];
  const uiTarget = {
    mergeActivityItem: (ids: ReadonlyArray<string | null | undefined>, patch: ActivityItemPatch) =>
      mergeOrBufferActivityPatch(context, [...ids], patch),
    upsertTodo: (message: TodoMessage) => {
      const projected = {
        ...message,
        ...(s.currentTurnId === null ? {} : { turnId: s.currentTurnId })
      };
      s.upsertTodoList(projected, activityInsertAnchor(context));
      effects.push({ type: "todo_updated", message: projected });
    }
  };
  switch (event.type) {
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
      ensureAssistantMessage(context, assistantIdFrom(event.message_id), ts, suppressEntryMotion);
      break;

    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
      appendAssistantDelta(
        context,
        assistantIdFrom(event.message_id),
        event.delta,
        ts,
        suppressEntryMotion
      );
      break;

    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END: {
      if (event.content !== undefined) {
        reconcileAssistantContent(
          context,
          assistantIdFrom(event.message_id),
          event.content,
          ts,
          suppressEntryMotion
        );
      }
      const id = assistantIdFrom(event.message_id);
      const message = getTarget().messages.get(id);
      if (message?.turn && message.turn.endedAt === null) {
        getTarget().mutateMessage(id, {
          turn: {
            ...message.turn,
            endedAt: ts,
            durationMs: Math.max(0, ts - message.turn.startedAt)
          }
        });
      }
      break;
    }

    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE: {
      const message = s.messages.get(assistantIdFrom(event.message_id));
      if (message?.role === UI_ROLE.assistant)
        s.appendMessage({ ...message, assistantPhase: event.phase });
      break;
    }

    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END: {
      if (event.content === undefined) break;
      const messageId = context.state.reasoningMessageIds.get(event.message_id) ?? event.message_id;
      if (event.content.length > 0 && (s.messages.get(messageId)?.content ?? "").length === 0)
        endActivity(s);
      if (s.messages.has(messageId)) {
        s.mutateMessage(messageId, { content: event.content });
      } else {
        const reasoningMessageIds = new Map(context.state.reasoningMessageIds);
        reasoningMessageIds.set(event.message_id, messageId);
        context.update({ ...context.state, reasoningMessageIds });
        insertReasoningMessage(
          context,
          reasoningRow({
            id: messageId,
            content: event.content,
            suppressEntryMotion
          })
        );
      }
      break;
    }

    case SERVER_EVENT_TYPE.modelResponseReset: {
      const discardedToolIds = event.tool_call_ids.flatMap((id) => [
        id,
        activityToolId(id, "provider")
      ]);
      const discardedMessageIds = event.message_ids.flatMap((id) => {
        const projected = context.state.reasoningMessageIds.get(id);
        return projected === undefined || projected === id ? [id] : [id, projected];
      });
      s.discardMessagesAndActivityItems(discardedMessageIds, discardedToolIds);
      s.setActiveActivityId(null);
      const discardedTools = new Set(discardedToolIds);
      context.update({
        ...context.state,
        pendingToolCalls: new Map(
          [...context.state.pendingToolCalls].filter(([id]) => !discardedTools.has(id))
        ),
        pendingResultPatches: new Map(
          [...context.state.pendingResultPatches].filter(([id]) => !discardedTools.has(id))
        ),
        reasoningMessageIds: new Map(
          [...context.state.reasoningMessageIds].filter(([id]) => !event.message_ids.includes(id))
        ),
        activeAssistantMessageId: null
      });
      break;
    }

    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START: {
      const messageId = context.state.reasoningMessageIds.get(event.message_id) ?? event.message_id;
      const reasoningMessageIds = new Map(context.state.reasoningMessageIds);
      reasoningMessageIds.set(event.message_id, messageId);
      context.update({ ...context.state, reasoningMessageIds });
      insertReasoningMessage(
        context,
        reasoningRow({
          id: messageId,
          content: "",
          suppressEntryMotion
        })
      );
      break;
    }

    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT: {
      const messageId = context.state.reasoningMessageIds.get(event.message_id) ?? event.message_id;
      if (event.delta.length > 0 && (s.messages.get(messageId)?.content ?? "").length === 0) {
        endActivity(s);
      }
      const message = s.messages.get(messageId);
      if (message) {
        s.mutateMessage(messageId, { content: message.content + event.delta });
      } else {
        const reasoningMessageIds = new Map(context.state.reasoningMessageIds);
        reasoningMessageIds.set(event.message_id, messageId);
        context.update({ ...context.state, reasoningMessageIds });
        insertReasoningMessage(
          context,
          reasoningRow({
            id: messageId,
            content: event.delta,
            suppressEntryMotion
          })
        );
      }
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_START: {
      if (toolDisplay(event.tool_call_name).trail !== undefined) break;
      const execution = toolExecution(event.execution);
      const itemId = activityToolId(event.tool_call_id, execution);
      const pending: PendingToolCall = {
        toolCallId: event.tool_call_id,
        execution,
        name: event.tool_call_name,
        displayName: event.display_name ?? null,
        displayTitle: event.display_title ?? null,
        argsBuffer: "",
        parentId: typeof event.parent_id === "string" ? event.parent_id : null,
        semanticKind: semanticKindOf(event.kind, event.tool_call_name),
        presentation: conversationPresentation(event.presentation),
        startedAt: ts,
        icon: event.icon ?? null,
        noun: event.noun ?? null,
        source: event.source ?? null
      };
      const pendingToolCalls = new Map(context.state.pendingToolCalls);
      pendingToolCalls.set(itemId, pending);
      context.update({ ...context.state, pendingToolCalls });
      appendActivityItemImmediately(
        context,
        activityItemFromPending(itemId, pending),
        suppressEntryMotion
      );
      if (activityItemById(s, itemId)?.waiting) s.mergeActivityItem(itemId, { waiting: false });
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING: {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      if (activityItemById(s, itemId)?.result == null) {
        s.mergeActivityItem(itemId, { waiting: true });
      }
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS: {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const pending = context.state.pendingToolCalls.get(itemId);
      if (!pending) break;
      const argsBuffer = pending.argsBuffer + event.delta;
      const projected = projectToolCallArguments(argsBuffer, pending.displayTitle);
      const pendingToolCalls = new Map(context.state.pendingToolCalls);
      pendingToolCalls.set(itemId, {
        ...pending,
        argsBuffer
      });
      context.update({ ...context.state, pendingToolCalls });
      s.mergeActivityItem(itemId, {
        args: projected.args,
        displayTitle: projected.displayTitle,
        target: formatCallTarget(
          pending.name,
          projected.args || "{}",
          pending.displayName ?? undefined
        )
      });
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA: {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const item = activityItemById(s, itemId);
      const next = appendLiveToolOutput(item?.liveOutput ?? undefined, event.delta, event.stream);
      s.mergeActivityItem(itemId, {
        liveOutput: next.output,
        liveOutputTruncated: next.truncated || (item?.liveOutputTruncated ?? null)
      });
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS: {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const codeModeTrace =
        event.data === undefined
          ? undefined
          : nextCodeModeTrace(activityItemById(s, itemId)?.codeModeTrace ?? undefined, event.data);
      if (codeModeTrace !== undefined) s.mergeActivityItem(itemId, { codeModeTrace });
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_END: {
      const itemId = activityToolId(event.tool_call_id, event.execution);
      const pending = context.state.pendingToolCalls.get(itemId);
      const pendingToolCalls = new Map(context.state.pendingToolCalls);
      pendingToolCalls.delete(itemId);
      context.update({ ...context.state, pendingToolCalls });
      if (!pending) break;

      const item = activityItemFromPending(itemId, pending);
      const pendingPatch = takePendingResultPatch(context, item.id);
      const patch = pendingPatch
        ? { ...activityPatchFromPending(pending), ...pendingPatch }
        : activityPatchFromPending(pending);
      s.mergeActivityItem(item.id, patch);
      break;
    }

    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT: {
      if (toolDisplay(event.name).trail !== undefined) break;
      applyTranscriptUiEvent(uiTarget, event);
      break;
    }

    case SERVER_EVENT_TYPE.todoUpdated: {
      if (s.currentRunId && s.currentRunId !== event.run_id) break;
      applyTranscriptUiEvent(uiTarget, event);
      break;
    }

    case SERVER_EVENT_TYPE.RUN_STARTED:
    case SERVER_EVENT_TYPE.sessionUpdated:
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
    case SERVER_EVENT_TYPE.tokenUsage:
    case SERVER_EVENT_TYPE.runActivity:
    case SERVER_EVENT_TYPE.thinking:
    case SERVER_EVENT_TYPE.streamRetry:
    case SERVER_EVENT_TYPE.inputTaken:
    case SERVER_EVENT_TYPE.finalTextSuperseded:
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.approvalResolved:
    case SERVER_EVENT_TYPE.connectionNeeded:
    case SERVER_EVENT_TYPE.connectionResolved:
    case SERVER_EVENT_TYPE.messageIngested:
    case SERVER_EVENT_TYPE.transcriptChanged:
    case SERVER_EVENT_TYPE.compactionStarted:
    case SERVER_EVENT_TYPE.compactionFinished:
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
    case SERVER_EVENT_TYPE.streamKeepalive:
    case SERVER_EVENT_TYPE.streamSnapshot:
    case SERVER_EVENT_TYPE.streamLive:
    case SERVER_EVENT_TYPE.streamOverflow:
    case SERVER_EVENT_TYPE.chatInputCommitted:
    case SERVER_EVENT_TYPE.automationProgress:
    case SERVER_EVENT_TYPE.automationFinished:
    case SERVER_EVENT_TYPE.recordTold:
    case SERVER_EVENT_TYPE.sessionCreated:
    case SERVER_EVENT_TYPE.sessionActivity:
    case SERVER_EVENT_TYPE.sessionBlockingWork:
    case SERVER_EVENT_TYPE.navigationRequested:
    case SERVER_EVENT_TYPE.mcpServerChanged:
    case SERVER_EVENT_TYPE.entityChanged:
    case SERVER_EVENT_TYPE.workChanged:
    case SERVER_EVENT_TYPE.taskProposalChanged:
    case SERVER_EVENT_TYPE.focusChoiceChanged:
    case SERVER_EVENT_TYPE.taskWorkChanged:
    case SERVER_EVENT_TYPE.taskVisibilityChanged:
    case SERVER_EVENT_TYPE.questionChanged:
    case SERVER_EVENT_TYPE.streamReset:
      break;
  }
  return { state: context.state, effects };
}
