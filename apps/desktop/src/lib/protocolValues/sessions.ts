import type { SessionListItem } from "@arden-hq/protocol/sessions";
import type { SessionOwner } from "@arden-hq/protocol";
import type { HandCaptureResponse } from "@arden-hq/protocol/sessions";
import type { SessionTriageDecision } from "@arden-hq/protocol/sessions";
import type { SessionTerminal } from "@arden-hq/protocol/sessions/terminals";
import type { FocusChoice } from "@arden-hq/protocol/sessions/focus-choices";
import type { TerminalInputResponse } from "@arden-hq/protocol/sessions/terminals";
import type { ChatSearchChat } from "@arden-hq/protocol/sessions";
import type { TodoStatus } from "@arden-hq/protocol";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import type { ValueTable } from "@/lib/valueTable";

export const SESSION_PRESENTATION_KIND = {
  conversation: "conversation",
  execution: "execution"
} as const;

export const SESSION_TYPE = { chat: "chat", agent: "agent", channel: "channel" } as const;

export const SESSION_LIST_ITEM_ORIGIN = {
  capture: "capture",
  onboarding: "onboarding"
} as const satisfies Record<string, SessionListItem["origin"]>;

export const SESSION_PRESENTATION_ROLE = { space: "space", topic: "topic" } as const;

export const SESSION_OWNER_KIND = {
  task: "task",
  space: "space",
  session: "session",
  automation: "automation"
} as const satisfies Record<string, SessionOwner["kind"]>;

export const HAND_CAPTURE_RESPONSE_KIND = {
  moved: "moved",
  kept: "kept"
} as const satisfies Record<string, HandCaptureResponse["kind"]>;

export const SESSION_TRIAGE_DECISION = {
  none: "none",
  create: "create",
  move: "move",
  moved: "moved"
} as const satisfies Record<string, SessionTriageDecision["decision"]>;

export const SESSION_TERMINAL_STATE = {
  running: "running",
  exited: "exited"
} as const satisfies Record<string, SessionTerminal["state"]>;

export const SESSION_TERMINAL_ACCESS = {
  sandbox: "sandbox",
  network: "network",
  host: "host"
} as const satisfies Record<string, SessionTerminal["access"]>;

export const FOCUS_CHOICE_STATUS = {
  offered: "offered",
  settled: "settled"
} as const satisfies Record<string, FocusChoice["status"]>;

export const FOCUS_CHOICE_TARGET_KIND = { create: "create", existing: "existing" } as const;

export const TERMINAL_INPUT_RESPONSE_STATUS = {
  sent: "sent",
  exited: "exited",
  stdinClosed: "stdin_closed"
} as const satisfies Record<string, TerminalInputResponse["status"]>;

export const CHAT_SEARCH_CHAT_MATCH = {
  name: "name",
  message: "message"
} as const satisfies Record<string, ChatSearchChat["match"]>;

export const TODO_STATUS = {
  pending: "pending",
  inProgress: "in_progress",
  completed: "completed",
  cancelled: "cancelled"
} as const satisfies Record<string, TodoStatus>;

export const SESSION_EXPORT_FORMAT: ValueTable<SessionExportFormat> = {
  archive: "archive",
  markdown: "markdown",
  json: "json",
  jsonl: "jsonl"
};
