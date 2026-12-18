export const SESSION_RUN_TABLE = "chat_runs"

export const SESSION_OWNED_TABLES = [
  "automation_count_state",
  "chat_compactions",
  "chat_idempotency_keys",
  "session_context_collapses",
  "session_context_hidden",
  "session_context_pins",
  "session_context_tombstones",
  "session_context_vm",
  "session_event_checkpoints",
  "session_messages",
  "session_todos",
  "session_turns",
  "pending_approvals",
  "script_segments",
  "script_session_kv",
  "script_events",
  "terminal_notices",
  "tool_calls",
  SESSION_RUN_TABLE
] as const
