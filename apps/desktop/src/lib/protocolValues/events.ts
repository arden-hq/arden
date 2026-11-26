import type { AutomationEvent, ServerEvent } from "@arden-hq/protocol";
import type { TaskWorkChangedEvent } from "@arden-hq/protocol";

export const SERVER_EVENT_TYPE = {
  approvalNeeded: "approval_needed",
  approvalResolved: "approval_resolved",
  connectionNeeded: "connection_needed",
  connectionResolved: "connection_resolved",
  REASONING_MESSAGE_START: "REASONING_MESSAGE_START",
  REASONING_MESSAGE_CONTENT: "REASONING_MESSAGE_CONTENT",
  REASONING_MESSAGE_END: "REASONING_MESSAGE_END",
  RUN_STARTED: "RUN_STARTED",
  sessionUpdated: "session_updated",
  RUN_FINISHED: "RUN_FINISHED",
  runCancelled: "run_cancelled",
  RUN_ERROR: "RUN_ERROR",
  tokenUsage: "token_usage",
  thinking: "thinking",
  runActivity: "run_activity",
  streamRetry: "stream_retry",
  inputTaken: "input_taken",
  modelResponseReset: "model_response_reset",
  finalTextSuperseded: "final_text_superseded",
  TEXT_MESSAGE_START: "TEXT_MESSAGE_START",
  TEXT_MESSAGE_CONTENT: "TEXT_MESSAGE_CONTENT",
  TEXT_MESSAGE_END: "TEXT_MESSAGE_END",
  TEXT_MESSAGE_PHASE: "TEXT_MESSAGE_PHASE",
  TOOL_CALL_START: "TOOL_CALL_START",
  TOOL_CALL_ARGS: "TOOL_CALL_ARGS",
  TOOL_CALL_OUTPUT_DELTA: "TOOL_CALL_OUTPUT_DELTA",
  TOOL_CALL_PROGRESS: "TOOL_CALL_PROGRESS",
  TOOL_CALL_WAITING: "TOOL_CALL_WAITING",
  TOOL_CALL_END: "TOOL_CALL_END",
  TOOL_CALL_RESULT: "TOOL_CALL_RESULT",
  messageIngested: "message_ingested",
  transcriptChanged: "transcript_changed",
  compactionStarted: "compaction_started",
  compactionFinished: "compaction_finished",
  focusUpdated: "focus_updated",
  focusCleared: "focus_cleared",
  todoUpdated: "todo_updated",
  streamKeepalive: "stream_keepalive",
  streamSnapshot: "stream_snapshot",
  streamLive: "stream_live",
  streamOverflow: "stream_overflow",
  automationProgress: "automation_progress",
  automationFinished: "automation_finished",
  recordTold: "record_told",
  sessionCreated: "session_created",
  sessionActivity: "session_activity",
  chatInputCommitted: "chat_input_committed",
  sessionBlockingWork: "session_blocking_work",
  navigationRequested: "navigation_requested",
  mcpServerChanged: "mcp_server_changed",
  entityChanged: "entity_changed",
  workChanged: "work_changed",
  taskProposalChanged: "task_proposal_changed",
  focusChoiceChanged: "focus_choice_changed",
  taskVisibilityChanged: "task_visibility_changed",
  questionChanged: "question_changed",
  streamReset: "stream_reset",
  taskWorkChanged: "task_work_changed"
} as const satisfies Record<string, ServerEvent["type"]>;

export const RECORD_TOLD_STATUS = {
  failed: "failed",
  cancelled: "cancelled",
  finished: "finished",
  blocked: "blocked",
  paused: "paused",
  silent: "silent",
  waiting: "waiting",
  done: "done",
  posted: "posted"
} as const;

export const AUTOMATION_EVENT_TYPE_2 = {
  streamKeepalive: "stream_keepalive",
  automationProgress: "automation_progress",
  automationFinished: "automation_finished",
  recordTold: "record_told",
  sessionCreated: "session_created",
  sessionActivity: "session_activity",
  chatInputCommitted: "chat_input_committed",
  sessionBlockingWork: "session_blocking_work",
  navigationRequested: "navigation_requested",
  mcpServerChanged: "mcp_server_changed",
  entityChanged: "entity_changed",
  workChanged: "work_changed",
  taskProposalChanged: "task_proposal_changed",
  focusChoiceChanged: "focus_choice_changed",
  taskVisibilityChanged: "task_visibility_changed",
  questionChanged: "question_changed",
  streamReset: "stream_reset",
  taskWorkChanged: "task_work_changed"
} as const satisfies Record<string, AutomationEvent["type"]>;

export const TASK_WORK_CHANGED_EVENT_STATE = {
  running: "running",
  ended: "ended"
} as const satisfies Record<string, TaskWorkChangedEvent["state"]>;

export const NAVIGATION_REQUESTED_EVENT_MODE = { open: "open", offer: "offer" } as const;
