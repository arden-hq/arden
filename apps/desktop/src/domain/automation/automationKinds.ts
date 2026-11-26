import type {
  Automation,
  AutomationActivity,
  AutomationDescription,
  AutomationLastResult,
  AutomationLastRun,
  AutomationModel,
  AutomationNextRun,
  AutomationPendingApprovals,
  AutomationRun,
  AutomationRunChat,
  AutomationRunOutput,
  AutomationSkipRunWithEvent,
  SystemAutomationChat
} from "@arden-hq/protocol/automations";
import type { ValueTable } from "@/lib/valueTable";

export const AUTOMATION_KIND: ValueTable<Automation["kind"]> = { user: "user", system: "system" };

export const LAST_RUN_KIND: ValueTable<AutomationLastRun["kind"]> = { never: "never", ran: "ran" };

export const NEXT_RUN_KIND: ValueTable<AutomationNextRun["kind"]> = {
  unscheduled: "unscheduled",
  scheduled: "scheduled"
};

export const LAST_RESULT_KIND: ValueTable<AutomationLastResult["kind"]> = {
  none: "none",
  text: "text"
};

export const PENDING_APPROVALS_KIND: ValueTable<AutomationPendingApprovals["kind"]> = {
  none: "none",
  pending: "pending"
};

export const ACTIVITY_KIND: ValueTable<AutomationActivity["kind"]> = {
  idle: "idle",
  running: "running",
  waiting: "waiting"
};

export const DESCRIPTION_KIND: ValueTable<AutomationDescription["kind"]> = {
  none: "none",
  manual: "manual",
  generated: "generated"
};

export const MODEL_KIND: ValueTable<AutomationModel["kind"]> = {
  inherited: "inherited",
  chosen: "chosen"
};

export const CHAT_KIND: ValueTable<SystemAutomationChat["kind"]> = {
  none: "none",
  own: "own",
  yours: "yours"
};

export const RUN_STATUS: ValueTable<AutomationRun["status"]> = {
  running: "running",
  completed: "completed",
  blocked: "blocked",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  skipped: "skipped"
};

export const RUN_CHAT_KIND: ValueTable<AutomationRunChat["kind"]> = {
  none: "none",
  chat: "chat",
  chatRun: "chat_run"
};

export const RUN_OUTPUT_KIND: ValueTable<AutomationRunOutput["kind"]> = {
  none: "none",
  result: "result",
  error: "error",
  resultAndError: "result_and_error"
};

export const RUN_WITH_EVENT_KIND: ValueTable<AutomationSkipRunWithEvent["kind"]> = {
  notAsked: "not_asked",
  queued: "queued",
  started: "started",
  cancelled: "cancelled"
};
