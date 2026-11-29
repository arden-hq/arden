import {
  decodeServerEvent,
  type AutomationEvent as AutomationEventBody,
  type ServerEvent
} from "@arden-hq/protocol";

export type AutomationEvent = Extract<ServerEvent, { readonly type: AutomationEventBody["type"] }>;

export type RecordTold = Extract<AutomationEvent, { readonly type: "record_told" }>;

const AUTOMATION_EVENT_TYPES: Record<AutomationEventBody["type"], true> = {
  automation_progress: true,
  automation_finished: true,
  record_told: true,
  session_created: true,
  session_activity: true,
  chat_input_committed: true,
  session_blocking_work: true,
  navigation_requested: true,
  mcp_server_changed: true,
  entity_changed: true,
  task_visibility_changed: true,
  work_changed: true,
  task_work_changed: true,
  question_changed: true,
  task_proposal_changed: true,
  focus_choice_changed: true,
  stream_keepalive: true,
  stream_reset: true
};

function isAutomationEvent(event: ServerEvent): event is AutomationEvent {
  return Object.hasOwn(AUTOMATION_EVENT_TYPES, event.type);
}

export function decodeAutomationEvent(value: unknown): AutomationEvent {
  const event = decodeServerEvent(value);
  if (isAutomationEvent(event)) return event;
  throw new Error(`unsupported automation event type: ${event.type}`);
}
