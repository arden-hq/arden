import { PROVIDER_COST, type EventUsage } from "@arden-hq/protocol";
import { CONTEXT_SIZE, RUN_USAGE, RUN_STATUS, type ContextSize } from "@arden-hq/protocol/chat";
import { SESSION_ACTIVITY, SESSION_RUN } from "@arden-hq/protocol/sessions";
import { runActivityOf, sessionActivityOf } from "@/stores/background-agent-domain";
import type { ValueTable } from "@/lib/valueTable";
import { type UsageReading } from "@/stores/usage-types";
import { selectSettledSession } from "@/stores/session-sets";
import { approvalFromEvent } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromEvent } from "@/domain/approval/connectionSnapshot";
import { childAgentFromToolResultData } from "@/stores/child-agent-metadata";
import { activityItemsOf } from "@/stores/activity-item";
import { LIVE_WORK_TAIL_ITEMS } from "@/stores/transcript-projection-types";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  reduceRunActivity,
  runActivityView,
  runActivityProjection,
  isRunTerminalEvent
} from "@arden-hq/protocol/chat";
import { getState, setState } from "@/stores/index";
import { applyTranscriptUiEvent } from "@/stores/transcript-ui-event";
import { TOKEN_USAGE_SCOPE } from "@/lib/protocolValues/chat";
import {
  isCurrentRunIdentity,
  reduceRunCompleted,
  reduceRunFailed,
  reduceRunStarted,
  reduceReadingMessage,
  reduceRunThinking
} from "@/stores/run-lifecycle";
import { reduceSessionRenamed } from "@/stores/session-rows";
import { toolDataOf, type ToolResultEvent } from "@/stores/tool-result-event";
import { toolDisplay, type ToolFacts } from "@/domain/tool-display";
import { turnMeta } from "@/stores/turn-meta";
import { userRow } from "@/stores/ui-message";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { TOOL_DISPLAY_REFRESH } from "@/lib/protocolValues/tools";
import { DOCUMENT_VISIBILITY_STATE } from "@/lib/desktop/bridgeValues";
import { RUN_ACTIVITY_EVENT_TYPE } from "@/lib/protocolValues/chat";

export type ServerEventEffect =
  | { type: "mark_read"; sessionId: string }
  | { type: "refresh_automations" }
  | { type: "refresh_sessions" }
  | { type: "refresh_terminals"; sessionId: string }
  | {
      type: "desktop_tool";
      app: DesktopToolApp;
      toolCallId: string;
      sessionId: string | null;
      arguments: string | null;
    };

export const SERVER_EVENT_EFFECT_TYPE: ValueTable<ServerEventEffect["type"]> = {
  desktopTool: "desktop_tool",
  markRead: "mark_read",
  refreshAutomations: "refresh_automations",
  refreshSessions: "refresh_sessions",
  refreshTerminals: "refresh_terminals"
};

type DesktopToolApp = NonNullable<ToolFacts["app"]>;

const noEffects: readonly ServerEventEffect[] = [];

function provesRunProgressed(event: FramedChatProjectionEvent, runId: string | null): boolean {
  if (isRunTerminalEvent(event) || event.type === SERVER_EVENT_TYPE.thinking)
    return event.run_id === runId;
  return RUN_OUTPUT_TYPES.has(event.type);
}

const RUN_OUTPUT_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "TOOL_CALL_START"
] as const);

export { LIVE_WORK_TAIL_ITEMS };

function heldToolArguments(toolCallId: string): string | null {
  const state = getState();
  const owner = state.activityItemIndex.get(toolCallId);
  if (owner === undefined) return null;
  return (
    activityItemsOf(state.messages.get(owner)).find((item) => item.id === toolCallId)?.args ?? null
  );
}

function toolResultEffects(event: ToolResultEvent): readonly ServerEventEffect[] {
  const effects: ServerEventEffect[] = [];
  const display = toolDisplay(event.name);
  if (display.refresh === TOOL_DISPLAY_REFRESH.automations)
    effects.push({ type: "refresh_automations" });
  if (!event.replay && hasCanonicalChildSession(toolDataOf(event.data)))
    effects.push({ type: "refresh_sessions" });
  const sessionId = event.session_id ?? getState().currentSessionId;
  if (!event.replay && display.refresh === TOOL_DISPLAY_REFRESH.terminals && sessionId !== null)
    effects.push({ type: "refresh_terminals", sessionId });
  if (!event.replay && event.is_error !== true && display.app !== undefined)
    effects.push({
      type: "desktop_tool",
      app: display.app,
      toolCallId: event.tool_call_id,
      sessionId,
      arguments: heldToolArguments(event.tool_call_id)
    });
  return effects;
}

function applyRunFinishedUsage(
  event: Extract<FramedChatProjectionEvent, { readonly type: "RUN_FINISHED" }>
): void {
  const s = getState();
  if (event.usage.kind !== RUN_USAGE.metered || event.replay) return;
  if (
    !isCurrentRunIdentity(s, {
      runId: event.run_id,
      turnId: event.turn_id,
      sessionId: event.session_id ?? null
    })
  )
    return;
  s.accumulateUsage({
    ...usageReading(event.usage.usage),
    contextInputTokens: contextTokens(event.context),
    messageCount: event.message_count,
    scope: null
  });
}

const contextTokens = (context: ContextSize): number | null =>
  context.kind === CONTEXT_SIZE.measured ? context.input_tokens : null;

function usageReading(usage: EventUsage): UsageReading {
  return {
    prompt: usage.prompt,
    completion: usage.completion,
    total: usage.total,
    cache_read: usage.cache_read,
    cache_write: usage.cache_write,
    cost: usage.cost.kind === PROVIDER_COST.reported ? usage.cost.usd : null,
    exclusive_cost: null,
    contextInputTokens: null,
    messageCount: null,
    scope: null
  };
}

function applyTokenUsage(
  event: Extract<FramedChatProjectionEvent, { readonly type: "token_usage" }>
): void {
  const s = getState();
  if (s.currentRunId && s.currentRunId !== event.run_id) return;
  if (
    event.scope !== TOKEN_USAGE_SCOPE.tool &&
    event.session_id != null &&
    event.session_id !== s.currentSessionId
  )
    return;
  if (event.replay && event.scope === TOKEN_USAGE_SCOPE.tool) return;
  s.updateLiveUsage({
    ...usageReading(event.usage),
    contextInputTokens: contextTokens(event.context),
    messageCount: event.message_count,
    scope:
      event.scope === TOKEN_USAGE_SCOPE.run || event.scope === TOKEN_USAGE_SCOPE.tool
        ? event.scope
        : null
  });
}

export function applyAcceptedServerEvent(
  event: FramedChatProjectionEvent
): readonly ServerEventEffect[] {
  const s = getState();
  if (!event.replay && s.compacting && provesRunProgressed(event, s.currentRunId)) {
    s.setCompacting(false);
  }
  if (s.inputTakenRunId !== null || event.type === SERVER_EVENT_TYPE.inputTaken) {
    setState((state) => reduceReadingMessage(state, event));
  }
  if (
    !event.replay &&
    s.runStatusLine !== null &&
    event.type !== SERVER_EVENT_TYPE.thinking &&
    provesRunProgressed(event, s.currentRunId)
  ) {
    setState({ runStatusLine: null });
  }
  const acceptedEffects = (accepted: FramedChatProjectionEvent): readonly ServerEventEffect[] => {
    if (accepted.type === SERVER_EVENT_TYPE.todoUpdated) {
      applyTranscriptUiEvent(
        {
          mergeActivityItem: () => {},
          upsertTodo: (message) => {
            const sessionId = getState().currentSessionId;
            if (sessionId !== null)
              getState().setSessionTodo(sessionId, { ...message.todo, edited: false });
          }
        },
        accepted
      );
    }
    if (accepted.replay || !isRunTerminalEvent(accepted)) return noEffects;
    const effects: ServerEventEffect[] = [];
    const sessionId = accepted.session_id ?? getState().currentSessionId;
    if (
      sessionId !== null &&
      sessionId === getState().currentSessionId &&
      document.visibilityState === DOCUMENT_VISIBILITY_STATE.visible &&
      document.hasFocus()
    ) {
      effects.push({ type: "mark_read", sessionId });
    }
    return effects;
  };

  switch (event.type) {
    case SERVER_EVENT_TYPE.streamRetry:
      return noEffects;
    case SERVER_EVENT_TYPE.inputTaken:
      return noEffects;
    case SERVER_EVENT_TYPE.runActivity:
      applyActivityEvent(event);
      return noEffects;
    case SERVER_EVENT_TYPE.thinking: {
      const runId = event.run_id;
      const sessionId = event.session_id;
      if (!runId || !sessionId) return noEffects;
      setState((state) => ({
        ...reduceRunThinking(state, {
          runId,
          sessionId
        }),
        ...(!event.replay && state.currentRunId === runId ? { runStatusLine: event.status } : {})
      }));
      return noEffects;
    }
    case SERVER_EVENT_TYPE.approvalNeeded:
      s.addPendingApproval(approvalFromEvent(event), event.replay === true);
      return noEffects;
    case SERVER_EVENT_TYPE.approvalResolved:
      s.resolvePendingApproval({ runId: event.run_id, toolId: event.tool_id });
      return noEffects;
    case SERVER_EVENT_TYPE.connectionNeeded:
      s.addPendingConnection(pendingConnectionFromEvent(event), event.replay === true);
      return noEffects;
    case SERVER_EVENT_TYPE.connectionResolved:
      s.resolvePendingConnection(event.run_id, event.tool_id, event.connection_id);
      return noEffects;
    case SERVER_EVENT_TYPE.tokenUsage:
      applyTokenUsage(event);
      return noEffects;
    case SERVER_EVENT_TYPE.messageIngested: {
      const queued = s.queuedMessages.find((item) => item.clientId === event.client_id);
      if (queued === undefined) return noEffects;
      s.removeQueuedMessage(event.client_id);
      if (!s.messages.has(event.client_id)) {
        s.appendLocalMessage(
          userRow({
            id: event.client_id,
            turnId: s.currentTurnId,
            sourceMessageId: event.client_id,
            content: queued.text,
            turn: turnMeta({
              startedAt: event.timestamp,
              endedAt: null,
              durationMs: null
            }),
            suppressEntryMotion: event.replay
          })
        );
      }
      return noEffects;
    }
    case SERVER_EVENT_TYPE.finalTextSuperseded:
      return noEffects;
    case SERVER_EVENT_TYPE.sessionUpdated:
      setState((state) => reduceSessionRenamed(state, event));
      return noEffects;
    case SERVER_EVENT_TYPE.RUN_FINISHED:
      applyRunFinishedUsage(event);
      if (!event.replay)
        setState((state) =>
          reduceRunCompleted(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      return acceptedEffects(event);
    case SERVER_EVENT_TYPE.compactionStarted:
      if (event.replay) return noEffects;
      if (event.run_id !== getState().currentRunId) return noEffects;
      s.setCompacting(true);
      return noEffects;
    case SERVER_EVENT_TYPE.compactionFinished:
      if (event.replay) return noEffects;
      if (event.run_id !== getState().currentRunId) return noEffects;
      s.setCompacting(false);
      return noEffects;
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
      return noEffects;
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
      applyActivityEvent(event);
      return [...acceptedEffects(event), ...toolResultEffects(event)];
    case SERVER_EVENT_TYPE.RUN_STARTED:
      if (!event.replay) {
        setState((state) =>
          reduceRunStarted(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      }
      return noEffects;
    case SERVER_EVENT_TYPE.runCancelled:
      if (!event.replay)
        setState((state) =>
          reduceRunCompleted(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      return acceptedEffects(event);
    case SERVER_EVENT_TYPE.RUN_ERROR:
      if (!event.replay)
        setState((state) =>
          reduceRunFailed(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      return acceptedEffects(event);
    case SERVER_EVENT_TYPE.modelResponseReset:
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
      applyActivityEvent(event);
      return noEffects;
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
    case SERVER_EVENT_TYPE.transcriptChanged:
    case SERVER_EVENT_TYPE.todoUpdated:
      return acceptedEffects(event);
  }
}

function hasCanonicalChildSession(data: unknown): boolean {
  try {
    return childAgentFromToolResultData(data) !== undefined;
  } catch {
    return false;
  }
}

function applyActivityEvent(
  event: Extract<
    FramedChatProjectionEvent,
    { type: "run_activity" | "TOOL_CALL_START" | "TOOL_CALL_RESULT" | "model_response_reset" }
  >
): void {
  const state = getState();
  if (!state.running || state.currentRunId === null || event.seq === undefined) return;
  if (event.session_id != null && event.session_id !== state.currentSessionId) return;
  if (event.type === RUN_ACTIVITY_EVENT_TYPE.runActivity && event.run_id !== state.currentRunId)
    return;
  const session = selectSettledSession(state);
  if (session === undefined) return;
  const activity = runActivityOf(session.current_activity);
  const current =
    activity?.run_id === state.currentRunId
      ? runActivityProjection(activity)
      : { runId: state.currentRunId, sequence: 0, purpose: null, operations: [] };
  const next = reduceRunActivity(current, {
    event,
    sequence: event.seq,
    fromOtherRun: false
  });
  if (next === current) return;
  const view = runActivityView(next);
  state.patchSession({
    ...session,
    run:
      state.currentTurnId === null
        ? session.run
        : {
            kind: SESSION_RUN.active,
            run_id: state.currentRunId,
            turn_id: state.currentTurnId,
            status: RUN_STATUS.running
          },
    current_activity: view === undefined ? { kind: SESSION_ACTIVITY.idle } : sessionActivityOf(view)
  });
}
