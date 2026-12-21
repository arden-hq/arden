import {
  CONTEXT_SIZE,
  RUN_STATUS,
  RUN_USAGE,
  type ContextSize,
  isRunTerminalEvent,
  reduceRunActivity,
  runActivityProjection,
  runActivityView,
  stripBubbleBreaks
} from "@arden-hq/protocol/chat";
import { PROVIDER_COST, type EventUsage, type FramedChatProjectionEvent } from "@arden-hq/protocol";
import { SESSION_ACTIVITY, SESSION_RUN } from "@arden-hq/protocol/sessions";
import { TOOL_DISPLAY_REFRESH } from "@arden-hq/protocol/tools";
import { approvalFromEvent } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromEvent } from "@/domain/approval/connectionSnapshot";
import { toolDisplay, type ToolFacts } from "@/domain/tool-display";
import { getState, setState } from "@/stores/index";
import { activityItemsOf } from "@/stores/activity-item";
import { codeModeCallsFromToolResultData, codeModeTraceFromData } from "@/stores/code-mode";
import {
  isStaleLiveSessionActivity,
  recordLiveSessionActivity,
  runActivityOf,
  sessionActivityOf
} from "@/stores/background-agent-domain";
import { LIVE_WORK_TAIL_ITEMS } from "@/stores/live-transcript";
import {
  isCurrentRunIdentity,
  reduceReadingMessage,
  reduceRunCompleted,
  reduceRunFailed,
  reduceRunStarted,
  reduceRunThinking
} from "@/stores/run-lifecycle";
import { selectSettledSession } from "@/stores/session-sets";
import { reduceSessionRenamed } from "@/stores/session-rows";
import { toolDataOf, type ToolResultEvent } from "@/stores/tool-result-event";
import { childAgentFromToolResultData } from "@/stores/tool-result-extensions";
import type { UsageReading } from "@/stores/types";
import { turnMeta, userRow } from "@/stores/ui-message";

export type ServerEventEffect =
  | { type: "mark_read"; sessionId: string }
  | { type: "refresh_automations" }
  | { type: "refresh_sessions" }
  | { type: "refresh_terminals"; sessionId: string }
  | {
      type: "desktop_tool";
      app: NonNullable<ToolFacts["app"]>;
      toolCallId: string;
      sessionId: string | null;
      arguments: string | null;
    };

export { LIVE_WORK_TAIL_ITEMS };

const noEffects: readonly ServerEventEffect[] = [];
const RUN_OUTPUT_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "TOOL_CALL_START"
]);
const provesRunProgressed = (event: FramedChatProjectionEvent, runId: string | null) => {
  if (isRunTerminalEvent(event) || event.type === "thinking") return event.run_id === runId;
  if (event.type === "TEXT_MESSAGE_CONTENT")
    return stripBubbleBreaks(event.delta).trim().length > 0;
  if (event.type === "TEXT_MESSAGE_END")
    return (
      event.closure.kind === "complete" &&
      stripBubbleBreaks(event.closure.content).trim().length > 0
    );
  return RUN_OUTPUT_TYPES.has(event.type);
};
const contextTokens = (context: ContextSize): number | null =>
  context.kind === CONTEXT_SIZE.measured ? context.input_tokens : null;

const usageReading = (usage: EventUsage, extra: Partial<UsageReading> = {}): UsageReading => ({
  prompt: usage.prompt,
  completion: usage.completion,
  total: usage.total,
  cache_read: usage.cache_read,
  cache_write: usage.cache_write,
  cost: usage.cost.kind === PROVIDER_COST.reported ? usage.cost.usd : null,
  exclusive_cost: null,
  contextInputTokens: null,
  messageCount: null,
  scope: null,
  ...extra
});

function refreshEffectsFor(
  names: ReadonlyArray<string>,
  replay: boolean | undefined,
  sessionId: string | null
): ServerEventEffect[] {
  const effects: ServerEventEffect[] = [];
  let automations = false;
  let terminals = false;
  for (const name of names) {
    const refresh = toolDisplay(name).refresh;
    if (refresh === TOOL_DISPLAY_REFRESH.automations) automations = true;
    if (refresh === TOOL_DISPLAY_REFRESH.terminals) terminals = true;
  }
  if (automations) effects.push({ type: "refresh_automations" });
  if (!replay && terminals && sessionId !== null)
    effects.push({ type: "refresh_terminals", sessionId });
  return effects;
}

const MAX_TRACKED_PROGRESS_CALLS = 64;
const seenNestedToolStates = new Map<string, Map<string, string>>();

function changedNestedToolNames(toolCallId: string, data: unknown): ReadonlyArray<string> {
  const trace = codeModeTraceFromData(data);
  if (trace === undefined || trace.tools.length === 0) return [];
  let seen = seenNestedToolStates.get(toolCallId);
  if (seen === undefined) {
    seen = new Map<string, string>();
    seenNestedToolStates.set(toolCallId, seen);
    while (seenNestedToolStates.size > MAX_TRACKED_PROGRESS_CALLS) {
      const oldest = seenNestedToolStates.keys().next().value;
      if (oldest === undefined) break;
      seenNestedToolStates.delete(oldest);
    }
  }
  const changed: string[] = [];
  for (const tool of trace.tools) {
    if (seen.get(tool.toolCallId) !== tool.status) {
      seen.set(tool.toolCallId, tool.status);
      changed.push(tool.name);
    }
  }
  return changed;
}

function nestedToolNames(data: unknown): ReadonlyArray<string> {
  const calls = codeModeCallsFromToolResultData(data) ?? [];
  const traced = codeModeTraceFromData(data)?.tools.map((tool) => tool.name) ?? [];
  return [...calls, ...traced];
}

function toolResultEffects(event: ToolResultEvent): readonly ServerEventEffect[] {
  const display = toolDisplay(event.name);
  const data = toolDataOf(event.data);
  const sessionId = event.session_id ?? getState().currentSessionId;
  const effects = refreshEffectsFor(
    [event.name, ...nestedToolNames(data)],
    event.replay,
    sessionId
  );
  if (!event.replay) {
    try {
      if (childAgentFromToolResultData(data) !== undefined)
        effects.push({ type: "refresh_sessions" });
    } catch {}
  }
  if (!event.replay && event.is_error !== true && display.app !== undefined) {
    const owner = getState().activityItemIndex.get(event.tool_call_id);
    const args =
      owner === undefined
        ? null
        : (activityItemsOf(getState().messages.get(owner)).find((i) => i.id === event.tool_call_id)
            ?.args ?? null);
    effects.push({
      type: "desktop_tool",
      app: display.app,
      toolCallId: event.tool_call_id,
      sessionId,
      arguments: args
    });
  }
  return effects;
}

function terminalMarkReadEffect(event: FramedChatProjectionEvent): readonly ServerEventEffect[] {
  if (event.replay || !isRunTerminalEvent(event)) return noEffects;
  const sessionId = event.session_id ?? getState().currentSessionId;
  return sessionId !== null &&
    sessionId === getState().currentSessionId &&
    document.visibilityState === "visible" &&
    document.hasFocus()
    ? [{ type: "mark_read", sessionId }]
    : noEffects;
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
  if (event.type === "run_activity" && event.run_id !== state.currentRunId) return;
  const session = selectSettledSession(state);
  if (!session) return;
  if (isStaleLiveSessionActivity(session.session_id, state.currentRunId, event.seq)) return;
  const activity = runActivityOf(session.current_activity);
  const current =
    activity?.run_id === state.currentRunId
      ? runActivityProjection(activity)
      : { runId: state.currentRunId, sequence: 0, purpose: null, operations: [] };
  const next = reduceRunActivity(current, { event, sequence: event.seq, fromOtherRun: false });
  if (next === current) return;
  const view = runActivityView(next);
  const liveUpdate =
    view === undefined
      ? { kind: SESSION_ACTIVITY.idle, run_id: state.currentRunId, sequence: event.seq }
      : sessionActivityOf(view);
  recordLiveSessionActivity(session.session_id, liveUpdate);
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
    current_activity:
      liveUpdate.kind === SESSION_ACTIVITY.running ? liveUpdate : { kind: SESSION_ACTIVITY.idle }
  });
}

export function applyAcceptedServerEvent(
  event: FramedChatProjectionEvent
): readonly ServerEventEffect[] {
  const s = getState();
  if (!event.replay && s.compacting && provesRunProgressed(event, s.currentRunId))
    s.setCompacting(false);
  if (s.inputTakenRunId !== null || event.type === "input_taken")
    setState((state) => reduceReadingMessage(state, event));
  if (
    !event.replay &&
    s.runStatusLine !== null &&
    event.type !== "thinking" &&
    provesRunProgressed(event, s.currentRunId)
  )
    setState({ runStatusLine: null });

  if (
    event.type === "run_activity" ||
    event.type === "TOOL_CALL_START" ||
    event.type === "model_response_reset"
  ) {
    applyActivityEvent(event);
    return noEffects;
  }
  if (event.type === "TOOL_CALL_PROGRESS") {
    const data = toolDataOf(event.data);
    const sessionId = event.session_id ?? s.currentSessionId;
    return refreshEffectsFor(
      changedNestedToolNames(event.tool_call_id, data),
      event.replay,
      sessionId
    );
  }
  if (event.type === "TOOL_CALL_RESULT") {
    seenNestedToolStates.delete(event.tool_call_id);
    applyActivityEvent(event);
    return [...terminalMarkReadEffect(event), ...toolResultEffects(event)];
  }
  if (event.type === "thinking") {
    if (event.run_id && event.session_id)
      setState((state) => ({
        ...reduceRunThinking(state, { runId: event.run_id, sessionId: event.session_id }),
        ...(!event.replay && state.currentRunId === event.run_id
          ? { runStatusLine: event.status }
          : {})
      }));
    return noEffects;
  }
  if (event.type === "approval_needed") {
    s.addPendingApproval(approvalFromEvent(event), event.replay === true);
    return noEffects;
  }
  if (event.type === "approval_resolved") {
    s.resolvePendingApproval({ runId: event.run_id, toolId: event.tool_id });
    return noEffects;
  }
  if (event.type === "connection_needed") {
    s.addPendingConnection(pendingConnectionFromEvent(event), event.replay === true);
    return noEffects;
  }
  if (event.type === "connection_resolved") {
    s.resolvePendingConnection(event.run_id, event.tool_id, event.connection_id);
    return noEffects;
  }
  if (event.type === "token_usage") {
    if (s.currentRunId && s.currentRunId !== event.run_id) return noEffects;
    if (
      event.scope !== "tool" &&
      event.session_id != null &&
      event.session_id !== s.currentSessionId
    )
      return noEffects;
    if (event.replay && event.scope === "tool") return noEffects;
    s.updateLiveUsage(
      usageReading(event.usage, {
        contextInputTokens: contextTokens(event.context),
        messageCount: event.message_count,
        scope: event.scope === "run" || event.scope === "tool" ? event.scope : null
      })
    );
    return noEffects;
  }
  if (event.type === "message_ingested") {
    const queued = s.queuedMessages.find((item) => item.clientId === event.client_id);
    if (!queued) return noEffects;
    s.removeQueuedMessage(event.client_id);
    if (!s.messages.has(event.client_id))
      s.appendLocalMessage(
        userRow({
          id: event.client_id,
          turnId: s.currentTurnId,
          sourceMessageId: event.client_id,
          content: queued.text,
          turn: turnMeta({ startedAt: event.timestamp, endedAt: null, durationMs: null }),
          suppressEntryMotion: event.replay
        })
      );
    return noEffects;
  }
  if (event.type === "message_reactions_updated") {
    s.setMessageReactions(event.session_id, event.message_id, event.reactions);
    return noEffects;
  }
  if (event.type === "session_updated") {
    setState((state) => reduceSessionRenamed(state, event));
    return noEffects;
  }
  if (event.type === "compaction_started" || event.type === "compaction_finished") {
    if (!event.replay && event.run_id === getState().currentRunId)
      s.setCompacting(event.type === "compaction_started");
    return noEffects;
  }
  if (event.type === "RUN_STARTED") {
    if (!event.replay)
      setState((state) =>
        reduceRunStarted(state, {
          runId: event.run_id,
          turnId: event.turn_id,
          sessionId: event.session_id ?? null
        })
      );
    return noEffects;
  }
  if (
    event.type === "RUN_FINISHED" ||
    event.type === "run_cancelled" ||
    event.type === "RUN_ERROR"
  ) {
    if (
      event.type === "RUN_FINISHED" &&
      event.usage.kind === RUN_USAGE.metered &&
      !event.replay &&
      isCurrentRunIdentity(s, {
        runId: event.run_id,
        turnId: event.turn_id,
        sessionId: event.session_id ?? null
      })
    ) {
      s.accumulateUsage(
        usageReading(event.usage.usage, {
          contextInputTokens: contextTokens(event.context),
          messageCount: event.message_count
        })
      );
    }
    if (!event.replay) {
      const reducer = event.type === "RUN_ERROR" ? reduceRunFailed : reduceRunCompleted;
      setState((state) =>
        reducer(state, {
          runId: event.run_id,
          turnId: event.turn_id,
          sessionId: event.session_id ?? null
        })
      );
    }
    return terminalMarkReadEffect(event);
  }
  return terminalMarkReadEffect(event);
}
