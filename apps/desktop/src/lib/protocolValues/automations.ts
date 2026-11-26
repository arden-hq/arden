import type { AutomationConditionInput, AutomationTrigger } from "@/api/types";
import type {
  AutomationCondition,
  AutomationEventType,
  AutomationTriggerInput
} from "@arden-hq/protocol/automations";
import type { AutomationConditionOperator } from "@arden-hq/protocol/automations";
import type {
  AutomationChatChoice,
  AutomationHistory,
  AutomationRunOutcome,
  AutomationWaitingOn
} from "@arden-hq/protocol/automations";

export const AUTOMATION_TRIGGER_TYPE = {
  event: "event",
  idle: "idle",
  count: "count",
  time: "time"
} as const satisfies Record<string, AutomationTrigger["type"] | AutomationTriggerInput["type"]>;

export const AUTOMATION_RUN_STATUS = {
  running: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  blocked: "blocked"
} as const;

export const AUTOMATION_STATE = {
  running: "running",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  blocked: "blocked",
  stopped: "stopped",
  askingConnection: "asking_connection",
  askingApproval: "asking_approval",
  neverRun: "never_run"
} as const;

export const AUTOMATION_CONDITION_KIND = {
  compare: "compare",
  and: "and",
  or: "or",
  not: "not"
} as const satisfies Record<string, AutomationCondition["kind"] | AutomationConditionInput["kind"]>;

export const AUTOMATION_EVENT_TYPE = {
  eventApproaching: "event_approaching",
  eventEnded: "event_ended",
  calendarChanged: "calendar.changed",
  wikiChanged: "wiki.changed",
  chatQuiet: "chat.quiet",
  emailReceived: "email.received",
  githubReceived: "github.received",
  taskChanged: "task.changed",
  captureArrived: "capture.arrived",
  automationRunEnded: "automation.run_ended",
  automationSystemRunEnded: "automation.system_run_ended",
  askWaiting: "ask.waiting",
  spaceProposalReviewRequested: "space.proposal_review_requested",
  mcpEvent: "mcp.event"
} as const satisfies Record<string, AutomationEventType>;

export const AUTOMATION_CATALOG_FIELD_TYPE = {
  list: "list",
  int: "int",
  float: "float",
  str: "str",
  bool: "bool"
} as const;

export const AUTOMATION_CONDITION_OPERATOR = {
  eq: "eq",
  ne: "ne",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  contains: "contains",
  startsWith: "starts_with",
  endsWith: "ends_with",
  in: "in",
  exists: "exists"
} as const satisfies Record<string, AutomationConditionOperator>;

export const AUTOMATION_EVENT_LINK_KIND = {
  task: "task",
  chat: "chat",
  connectionItem: "connection_item",
  memoryPage: "memory_page"
} as const;

export const AUTOMATION_WAITING_ON = {
  approval: "approval",
  connection: "connection"
} as const satisfies Record<string, AutomationWaitingOn>;

export const AUTOMATION_CHAT_CHOICE_KIND = { own: "own", yours: "yours" } as const satisfies Record<
  string,
  AutomationChatChoice["kind"]
>;

export const AUTOMATION_HISTORY = { chat: "chat", fresh: "fresh" } as const satisfies Record<
  string,
  AutomationHistory
>;

export const AUTOMATION_EVENT_DEFINITION_AUDIENCE = { user: "user", internal: "internal" } as const;

export const AUTOMATION_RUN_OUTCOME = {
  finished: "finished",
  noChange: "no_change",
  needsYou: "needs_you",
  blocked: "blocked",
  failed: "failed",
  interrupted: "interrupted",
  cancelled: "cancelled",
  superseded: "superseded",
  skippedPrefilter: "skipped:prefilter",
  skippedSpaceReviewGate: "skipped:space_review_gate"
} as const satisfies Record<string, AutomationRunOutcome>;

export const AUTOMATION_RUN_SKIP_BACKEND = { llm: "llm", endpoint: "endpoint" } as const;

export const AUTOMATION_PROGRESS_STATUS = { starting: "starting..." } as const;
