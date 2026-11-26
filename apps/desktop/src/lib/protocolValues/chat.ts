import type { ApprovalNeededEvent } from "@arden-hq/protocol";
import type { ToolOutcome } from "@arden-hq/protocol";
import type { InteractionSender } from "@arden-hq/protocol/chat";
import type { RuntimeRunStatus } from "@arden-hq/protocol";
import type { CapabilityCandidate } from "@arden-hq/protocol/chat";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { ConnectionArrival } from "@arden-hq/protocol/chat";
import type { ChatProjectionEvent } from "@arden-hq/protocol";
import type { ChatSentFrom } from "@arden-hq/protocol/chat";
import type { ChatReceiptStatus } from "@arden-hq/protocol/chat";
import type { ChangeEntry } from "@arden-hq/protocol/chat";
import type { ToolResultValueResponse } from "@arden-hq/protocol/chat";

export const INTERACTION_SENDER_KIND = {
  message: "message",
  assignment: "assignment",
  instruction: "instruction",
  event: "event",
  completion: "completion"
} as const satisfies Record<string, InteractionSender["kind"]>;

export const INTERACTION_REFERENCE_TYPE = {
  run: "run",
  workflow: "workflow",
  message: "message",
  toolCall: "tool_call"
} as const;

export const DECISION_ROUTE_SOURCE_KIND = {
  run: "run",
  deferred: "deferred"
} as const satisfies Record<
  string,
  NonNullable<ApprovalNeededEvent["decision_route"]>["source_kind"]
>;

export const ASSISTANT_TEXT_PHASE = {
  commentary: "commentary",
  finalAnswer: "final_answer"
} as const;

export const TOOL_OUTCOME_STATUS = {
  failed: "failed",
  succeeded: "succeeded",
  denied: "denied",
  uncertain: "uncertain"
} as const satisfies Record<string, ToolOutcome["status"]>;

export const RUNTIME_RUN_STATUS = {
  running: "running",
  pending: "pending",
  cancelled: "cancelled",
  interrupted: "interrupted",
  error: "error",
  completed: "completed"
} as const satisfies Record<string, RuntimeRunStatus>;

export const HISTORY_TOOL_CALL_EXECUTION = { runtime: "runtime", provider: "provider" } as const;

export const HISTORY_ASSISTANT_OUTPUT_PART_TYPE = {
  text: "text",
  reasoning: "reasoning",
  toolCall: "tool_call"
} as const;

export const RUN_ACTIVITY_EVENT_TYPE = {
  runActivity: "run_activity",
  modelResponseReset: "model_response_reset",
  TOOL_CALL_START: "TOOL_CALL_START",
  TOOL_CALL_RESULT: "TOOL_CALL_RESULT"
} as const;

export const CAPABILITY_CANDIDATE_KIND = {
  mcpPreset: "mcp_preset",
  mcpCustom: "mcp_custom"
} as const satisfies Record<string, CapabilityCandidate["kind"]>;

export const RUN_FINISHED_EVENT_TYPE = {
  RUN_FINISHED: "RUN_FINISHED",
  runCancelled: "run_cancelled",
  RUN_ERROR: "RUN_ERROR"
} as const;

export const APPROVAL_ATTACHMENT_KIND = { file: "file", link: "link" } as const;

export const CHAT_APPROVAL_MODE = {
  readOnly: "read_only",
  ask: "ask",
  safe: "safe",
  allow: "allow"
} as const satisfies Record<string, ChatApprovalMode>;

export const HISTORY_IMAGE_MEDIA_TYPE = { imagePng: "image/png", imageJpeg: "image/jpeg" } as const;

export const CONNECTION_ARRIVAL_OUTCOME = {
  connected: "connected",
  declined: "declined"
} as const satisfies Record<string, ConnectionArrival["outcome"]>;

export const CHAT_PROJECTION_EVENT_TYPE = {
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
  todoUpdated: "todo_updated"
} as const satisfies Record<string, ChatProjectionEvent["type"]>;

export const TOOL_CALL_RESULT_KIND = { tool: "tool" } as const;

export const CHAT_SENT_FROM = {
  visualization: "visualization",
  answer: "answer",
  cli: "cli"
} as const satisfies Record<string, ChatSentFrom>;

export const TOOL_CALL_OUTPUT_STREAM = {
  stdout: "stdout",
  stderr: "stderr"
} as const satisfies Record<
  string,
  Extract<ChatProjectionEvent, { readonly type: "TOOL_CALL_OUTPUT_DELTA" }>["stream"]
>;

export const TOKEN_USAGE_SCOPE = { run: "run", tool: "tool" } as const;

export const CHAT_RECEIPT_STATUS = { queued: "queued" } as const satisfies Record<
  string,
  ChatReceiptStatus
>;

export const CHANGE_ENTRY_OUTCOME = {
  applied: "applied",
  noOp: "no_op",
  failed: "failed",
  unconfirmed: "unconfirmed",
  unknown: "unknown"
} as const satisfies Record<string, ChangeEntry["outcome"]>;

export const CHANGE_ENTRY_VERSION_KIND = {
  absent: "absent",
  version: "version",
  unrecorded: "unrecorded"
} as const satisfies Record<string, ChangeEntry["before"]["kind"]>;

export const TOOL_RESULT_VALUE_STATUS = {
  value: "value",
  unavailable: "unavailable"
} as const satisfies Record<string, ToolResultValueResponse["status"]>;
