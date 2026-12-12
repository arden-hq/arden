import type {
  ChatProjectionEvent,
  FramedChatProjectionEvent,
  ToolCallResultEvent,
  ToolCallStartEvent
} from "@arden-hq/protocol";
import {
  ACTIVE_WORK,
  CONTEXT_LIMIT,
  PAGE_BOUNDS,
  RUNTIME_RUN,
  type HistoryResponse,
  type RuntimeApprovalSnapshot,
  type RuntimeConnectionSnapshot
} from "@arden-hq/protocol/chat";
import type { SessionListItem, SessionType } from "@arden-hq/protocol/sessions";

export const listedSession = (sessionId: string, sessionType: SessionType): SessionListItem => ({
  session_id: sessionId,
  public_ref: `ref-${sessionId}`,
  started_at: "2026-12-12T10:00:00.000Z",
  last_activity: "2026-12-12T10:00:00.000Z",
  name: { kind: "named", name: "Chat" },
  message_count: 1,
  space: { kind: "none" },
  chat_model: { kind: "inherited" },
  service_tier: { kind: "inherited" },
  session_type: sessionType,
  origin_automation: { kind: "none" },
  parent: { kind: "none" },
  presentation: { kind: "conversation", role: "topic" },
  current_activity: { kind: "idle" },
  has_unread: false,
  run: { kind: "none" },
  checkpoint_seq: 0,
  latest_event_seq: 0,
  pending_approvals_count: 0,
  pending_connections_count: 0,
  triage: { kind: "none" },
  fork: { kind: "none" },
  thread_source: { kind: "none" },
  origin: "ordinary"
});

export function idleHistory({
  sessionId,
  sequence = 0,
  pendingApprovals = [],
  pendingConnections = []
}: {
  sessionId: string;
  sequence?: number;
  pendingApprovals?: ReadonlyArray<RuntimeApprovalSnapshot>;
  pendingConnections?: ReadonlyArray<RuntimeConnectionSnapshot>;
}): HistoryResponse {
  return {
    messages: [],
    active_work_tail: { kind: ACTIVE_WORK.idle },
    runtime: {
      session_id: sessionId,
      latest_event_seq: sequence,
      checkpoint_seq: sequence,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: pendingApprovals,
      pending_connections: pendingConnections
    },
    page: { has_more_before: false, has_more_after: false, bounds: { kind: PAGE_BOUNDS.empty } },
    context_budget: {
      kind: CONTEXT_LIMIT.unresolved,
      model: { kind: "unselected" },
      input_tokens: 0,
      message_count: 0
    },
    turn_shells: [],
    transcript: { rows: [], active_activity_id: null }
  };
}

export function framed(
  payload: ChatProjectionEvent,
  frame: { sessionId: string; sequence: number }
): FramedChatProjectionEvent {
  return {
    ...payload,
    session_id: frame.sessionId,
    seq: frame.sequence,
    timestamp: frame.sequence,
    replay: false
  };
}

export const runStarted = (sessionId: string, runId: string, turnId = "turn"): ChatProjectionEvent => ({
  type: "RUN_STARTED",
  run_id: runId,
  session_id: sessionId,
  causes: [],
  turn_id: turnId
});

export const runFinished = (runId: string, turnId = "turn"): ChatProjectionEvent => ({
  type: "RUN_FINISHED",
  run_id: runId,
  turn_id: turnId,
  usage: { kind: "unmetered" },
  context: { kind: "unmeasured" },
  message_count: 0
});

export const toolStarted = (toolCallId: string, name: string): ToolCallStartEvent => ({
  type: "TOOL_CALL_START",
  tool_call_id: toolCallId,
  tool_call_name: name,
  parent: { kind: "root" },
  display_name: name,
  title: { kind: "untitled" },
  kind: "shell",
  icon: { kind: "plain" },
  noun: { kind: "unnamed" },
  source: { kind: "unsourced" },
  presentation: "work",
  execution: "runtime"
});

export const toolResulted = (
  toolCallId: string,
  name: string,
  content: string
): ToolCallResultEvent => ({
  type: "TOOL_CALL_RESULT",
  tool_call_id: toolCallId,
  name,
  content,
  preview: content,
  display_name: name,
  kind: "shell",
  is_error: false,
  retry: "unstated",
  duration_ms: 0,
  data: { kind: "none" },
  source_refs: [],
  gmail_send: { kind: "unconfirmed" },
  execution: "runtime"
});
