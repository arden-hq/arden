import { UI_ROLE } from "@/stores/message-types";
import { type UsageReading } from "@/stores/usage-types";
import { selectSettledSession } from "@/stores/session-sets";
import { approvalFromEvent } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromEvent } from "@/domain/approval/connectionSnapshot";
import { childAgentFromToolResultData } from "@/stores/child-agent-metadata";
import { activityItemsOf } from "@/stores/activity-item";
import { LIVE_WORK_TAIL_ITEMS } from "@/stores/transcript-projection-types";
import type { ServerEvent } from "@arden-hq/protocol";
import {
  reduceRunActivity,
  runActivityView,
  runActivityProjection,
  isRunTerminalEvent
} from "@arden-hq/protocol/chat";
import { getState, setState } from "@/stores/index";
import { applyTranscriptUiEvent } from "@/stores/transcript-ui-event";
import {
  isCurrentRunIdentity,
  reduceRunCompleted,
  reduceRunFailed,
  reduceRunStarted,
  reduceReadingMessage,
  reduceRunThinking
} from "@/stores/run-lifecycle";
import { reduceSessionRenamed } from "@/stores/session-rows";
import type { ToolResultEvent } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";
import type { ToolDisplay } from "@arden-hq/protocol/tools";
import { turnMeta } from "@/stores/turn-meta";
import { userRow } from "@/stores/ui-message";

export type ServerEventEffect =
  | { type: "mark_read"; sessionId: string }
  | { type: "refresh_automations" }
  | { type: "refresh_sessions" }
  /** A command finished or was left running in this Chat: the list of
   *  commands Arden left running may have changed. */
  | { type: "refresh_terminals"; sessionId: string }
  /** A completed call of a tool the desktop itself answers (its
   *  `display.app`), with the arguments the open chat holds for it. */
  | {
      type: "desktop_tool";
      app: DesktopToolApp;
      toolCallId: string;
      sessionId: string | null;
      arguments: string | null;
    };

type DesktopToolApp = NonNullable<ToolDisplay["app"]>;
const noEffects: readonly ServerEventEffect[] = [];

function provesRunProgressed(event: ServerEvent, runId: string | null): boolean {
  if (isRunTerminalEvent(event) || event.type === "thinking") return event.run_id === runId;
  return RUN_OUTPUT_TYPES.has(event.type);
}

const RUN_OUTPUT_TYPES: ReadonlySet<ServerEvent["type"]> = new Set([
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
  if (display.refresh === "automations") effects.push({ type: "refresh_automations" });
  if (!event.replay && hasCanonicalChildSession(event.data))
    effects.push({ type: "refresh_sessions" });
  const sessionId = event.session_id ?? getState().currentSessionId;
  if (!event.replay && display.refresh === "terminals" && sessionId !== null)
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
  event: Extract<ServerEvent, { readonly type: "RUN_FINISHED" }>
): void {
  const s = getState();
  if (!event.usage || event.replay === true) return;
  if (
    !isCurrentRunIdentity(s, {
      runId: event.run_id,
      turnId: event.turn_id,
      sessionId: event.session_id ?? null
    })
  )
    return;
  s.accumulateUsage({
    ...usageReading(event.usage),
    contextInputTokens: event.context_input_tokens ?? null,
    messageCount: event.message_count ?? null,
    scope: null
  });
}

function usageReading(usage: {
  readonly prompt?: number;
  readonly completion?: number;
  readonly total?: number;
  readonly cache_read?: number;
  readonly cache_write?: number;
  readonly cost?: number;
  readonly exclusive_cost?: number;
}): UsageReading {
  return {
    prompt: usage.prompt ?? 0,
    completion: usage.completion ?? 0,
    total: usage.total ?? null,
    cache_read: usage.cache_read ?? null,
    cache_write: usage.cache_write ?? null,
    cost: usage.cost ?? null,
    exclusive_cost: usage.exclusive_cost ?? null,
    contextInputTokens: null,
    messageCount: null,
    scope: null
  };
}

function applyTokenUsage(event: Extract<ServerEvent, { readonly type: "token_usage" }>): void {
  const s = getState();
  if (s.currentRunId && s.currentRunId !== event.run_id) return;
  if (event.scope !== "tool" && event.session_id != null && event.session_id !== s.currentSessionId)
    return;
  if (event.replay === true && event.scope === "tool") return;
  s.updateLiveUsage({
    ...usageReading(event.usage),
    cost: event.cost ?? null,
    exclusive_cost: null,
    contextInputTokens: event.context_input_tokens ?? null,
    messageCount: event.message_count ?? null,
    scope: event.scope === "run" || event.scope === "tool" ? event.scope : null
  });
}

export function applyAcceptedServerEvent(event: ServerEvent): readonly ServerEventEffect[] {
  const s = getState();
  if (!event.replay && s.compacting && provesRunProgressed(event, s.currentRunId)) {
    s.setCompacting(false);
  }
  if (s.inputTakenRunId !== null || event.type === "input_taken") {
    setState((state) => reduceReadingMessage(state, event));
  }
  if (
    !event.replay &&
    s.runStatusLine !== null &&
    event.type !== "thinking" &&
    provesRunProgressed(event, s.currentRunId)
  ) {
    setState({ runStatusLine: null });
  }
  const acceptedEffects = (accepted: ServerEvent): readonly ServerEventEffect[] => {
    if (accepted.type === "todo_updated") {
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
      document.visibilityState === "visible" &&
      document.hasFocus()
    ) {
      effects.push({ type: "mark_read", sessionId });
    }
    return effects;
  };

  switch (event.type) {
    case "stream_snapshot":
    case "stream_live":
    case "stream_overflow":
    case "stream_keepalive":
      return noEffects;
    case "stream_retry":
      return noEffects;
    case "input_taken":
      return noEffects;
    case "run_activity":
      applyActivityEvent(event);
      return noEffects;
    case "thinking": {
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
    case "approval_needed":
      s.addPendingApproval(approvalFromEvent(event), event.replay === true);
      return noEffects;
    case "approval_resolved":
      s.resolvePendingApproval({ runId: event.run_id, toolId: event.tool_id });
      return noEffects;
    case "connection_needed":
      s.addPendingConnection(pendingConnectionFromEvent(event), event.replay === true);
      return noEffects;
    case "connection_resolved":
      s.resolvePendingConnection(event.run_id, event.tool_id, event.connection_id);
      return noEffects;
    case "token_usage":
      applyTokenUsage(event);
      return noEffects;
    case "message_ingested": {
      const appliedAt = event.applied_at ? Date.parse(event.applied_at) : undefined;
      const held = s.messages.get(event.client_id);
      if (
        appliedAt !== undefined &&
        held?.role === UI_ROLE.user &&
        held.turn &&
        held.startsTurn === false
      ) {
        s.appendLocalMessage({
          ...held,
          turn: { ...held.turn, startedAt: appliedAt }
        });
      }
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
              startedAt: event.timestamp ?? Date.now(),
              endedAt: null,
              durationMs: null
            }),
            suppressEntryMotion: event.replay === true
          })
        );
      }
      return noEffects;
    }
    case "final_text_superseded":
      return noEffects;
    case "session_updated":
      setState((state) => reduceSessionRenamed(state, event));
      return noEffects;
    case "RUN_FINISHED":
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
    case "compaction_started":
      if (event.replay) return noEffects;
      if (event.run_id !== getState().currentRunId) return noEffects;
      s.setCompacting(true);
      return noEffects;
    case "compaction_finished":
      if (event.replay) return noEffects;
      if (event.run_id !== getState().currentRunId) return noEffects;
      s.setCompacting(false);
      return noEffects;
    case "focus_updated":
    case "focus_cleared":
      return noEffects;
    case "TOOL_CALL_RESULT":
      applyActivityEvent(event);
      return [...acceptedEffects(event), ...toolResultEffects(event)];
    case "RUN_STARTED":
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
    case "run_cancelled":
      if (!event.replay)
        setState((state) =>
          reduceRunCompleted(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      return acceptedEffects(event);
    case "RUN_ERROR":
      if (!event.replay)
        setState((state) =>
          reduceRunFailed(state, {
            runId: event.run_id,
            turnId: event.turn_id,
            sessionId: event.session_id ?? null
          })
        );
      return acceptedEffects(event);
    case "model_response_reset":
    case "TOOL_CALL_START":
      applyActivityEvent(event);
      return noEffects;
    case "TEXT_MESSAGE_START":
    case "TEXT_MESSAGE_CONTENT":
    case "TEXT_MESSAGE_END":
    case "TEXT_MESSAGE_PHASE":
    case "REASONING_MESSAGE_START":
    case "REASONING_MESSAGE_CONTENT":
    case "REASONING_MESSAGE_END":
    case "TOOL_CALL_ARGS":
    case "TOOL_CALL_OUTPUT_DELTA":
    case "TOOL_CALL_PROGRESS":
    case "TOOL_CALL_WAITING":
    case "TOOL_CALL_END":
    case "transcript_changed":
    case "todo_updated":
    case "chat_input_committed":
    case "automation_progress":
    case "automation_finished":
    case "record_told":
    case "session_created":
    case "session_activity":
    case "session_blocking_work":
    case "navigation_requested":
    case "mcp_server_changed":
    case "entity_changed":
    case "work_changed":
    case "task_proposal_changed":
    case "focus_choice_changed":
    case "task_work_changed":
    case "task_visibility_changed":
    case "question_changed":
    case "stream_reset":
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
    ServerEvent,
    { type: "run_activity" | "TOOL_CALL_START" | "TOOL_CALL_RESULT" | "model_response_reset" }
  >
): void {
  const state = getState();
  if (!state.running || state.currentRunId === null || event.seq === undefined) return;
  if (event.session_id != null && event.session_id !== state.currentSessionId) return;
  if (event.type === "run_activity" && event.run_id !== state.currentRunId) return;
  const session = selectSettledSession(state);
  if (session === undefined) return;
  const activity = session.current_activity;
  const current =
    activity?.run_id === state.currentRunId
      ? runActivityProjection(activity)
      : { runId: state.currentRunId, sequence: 0, purpose: null, operations: [] };
  const next = reduceRunActivity(current, {
    event,
    sequence: event.seq,
    runId: state.currentRunId
  });
  if (next === current) return;
  state.patchSession({
    ...session,
    active_run_id: state.currentRunId,
    active_turn_id: state.currentTurnId,
    is_active: true,
    run_status: "running",
    current_activity: runActivityView(next) ?? null
  });
}
