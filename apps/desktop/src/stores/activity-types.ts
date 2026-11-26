import type { ValueTable } from "@/lib/valueTable";
import type { ApprovalNeededEvent, ConnectionAction, ConnectionState } from "@arden-hq/protocol";
import type {
  AgentMode,
  ApprovalActionsDescriptor,
  ApprovalPresentation
} from "@arden-hq/protocol/chat";
import type { RuleSavedIn, RunApprovalWork } from "@arden-hq/protocol/runs";
import type { AgentExtensionMap, CallExtensionMap } from "@/stores/tool-result-extensions";
import { HISTORY_TOOL_CALL_EXECUTION } from "@/lib/protocolValues/chat";
import { RUN_APPROVAL_DECISION_DELIVERY } from "@/lib/protocolValues/runs";

export const BACKGROUND_AGENT_STATUS = {
  running: "running",
  waiting: "waiting",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  cancelRequested: "cancel_requested"
} as const;
export type BackgroundAgentStatus =
  (typeof BACKGROUND_AGENT_STATUS)[keyof typeof BACKGROUND_AGENT_STATUS];

export interface BackgroundAgent {
  currentActivity: import("@arden-hq/protocol/chat").RunActivity | null;
  taskId: string;
  activeRunId: string | null;
  latestRunId: string | null;
  latestEventSequence: number | null;
  spaceId: string | null;
  agentRef: string | null;
  sessionId: string;
  childSessionId: string;
  command: string;
  status: BackgroundAgentStatus;
  parentToolCallId: string | null;
  parentStepToolCallId: string | null;
  parentRunId: string | null;
  parentTurnId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ChildAgentRef {
  sessionRef: string;
  mode: AgentMode;
  childRunId: string;
  childSessionId: string;
  status: string;
}

export interface SourceRef {
  provider: string;
  kind: string;
  ref: string;
  title: string;
}

export type Nullable<T> = { [K in keyof T]: T[K] | null };

interface ActivityItemBase extends Nullable<CallExtensionMap> {
  id: string;
  presentation: ActivityItemPresentation | null;
  toolCallId: string | null;
  toolExecution: ActivityItemToolExecution | null;
  kind: string;
  displayName: string | null;
  displayTitle: string | null;
  icon: string | null;
  noun: string | null;
  source: string | null;
  target: string;
  args: string | null;
  result: string | null;
  preview: string | null;
  compact: boolean | null;
  historyAddress: { sessionId: string; turnId: string; toolCallId: string } | null;
  liveOutput: string | null;
  liveOutputTruncated: boolean | null;
  status: ActivityItemStatus;
  waiting: boolean | null;
  startedAt: number | null;
  runId: string | null;
  parentToolId: string | null;
  error: boolean | null;
  retryable: boolean | null;
  durationMs: number | null;
  sourceRefs: SourceRef[];
}

export const ACTIVITY_ITEM_STATUS = { ongoing: "ongoing", executed: "executed" } as const;
type ActivityItemStatus = (typeof ACTIVITY_ITEM_STATUS)[keyof typeof ACTIVITY_ITEM_STATUS];

type ActivityItemToolExecution =
  (typeof HISTORY_TOOL_CALL_EXECUTION)[keyof typeof HISTORY_TOOL_CALL_EXECUTION];

export const ACTIVITY_ITEM_PRESENTATION = {
  work: "work",
  conversation: "conversation",
  status: "status"
} as const;
type ActivityItemPresentation =
  (typeof ACTIVITY_ITEM_PRESENTATION)[keyof typeof ACTIVITY_ITEM_PRESENTATION];

interface ToolCallItem extends ActivityItemBase {
  semanticKind: null;
}

export const ACTIVITY_ITEM_TASK_STATUS = {
  running: "running",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  completed: "completed"
} as const;
type ActivityItemTaskStatus =
  (typeof ACTIVITY_ITEM_TASK_STATUS)[keyof typeof ACTIVITY_ITEM_TASK_STATUS];

export interface AgentCallItem extends ActivityItemBase, Nullable<AgentExtensionMap> {
  semanticKind: "agent";
  taskStatus: ActivityItemTaskStatus | null;
}

export interface ScriptCallItem extends ActivityItemBase {
  semanticKind: "code";
}

export type ActivityItem = ToolCallItem | AgentCallItem | ScriptCallItem;

export type SemanticKind = NonNullable<ActivityItem["semanticKind"]>;

export const SEMANTIC_KIND: ValueTable<SemanticKind> = { code: "code", agent: "agent" };

type ActivityItemFields = ActivityItemBase &
  Partial<Omit<AgentCallItem, keyof ActivityItemBase | "semanticKind">> & {
    semanticKind: SemanticKind | null;
  };

type ActivityItemIdentity = "id" | "kind" | "target" | "semanticKind";

export type ActivityItemDraft = Pick<ActivityItemFields, ActivityItemIdentity> &
  Partial<Omit<ActivityItemFields, ActivityItemIdentity>>;

export type ActivityItemPatch = Partial<ActivityItemFields>;

export const ACTIVITY_LABEL = { calling: "Calling", called: "Called", stopped: "Stopped" } as const;
export type ActivityLabel = (typeof ACTIVITY_LABEL)[keyof typeof ACTIVITY_LABEL];

export interface ActivityState {
  items: ActivityItem[];
  label: ActivityLabel;
  done: boolean;
}

type ApprovalSource = NonNullable<ApprovalNeededEvent["decision_route"]>["source_kind"];

export interface ApprovalState {
  toolId: string;
  toolName: string;
  presentation: ApprovalPresentation | null;
  path: string | null;
  diff: string | null;
  preview: string | null;
  status: "pending";
  source: ApprovalSource | null;
  askedAt: string | null;
  runId: string | null;
  sessionId: string | null;
  action: string;
  rulePlaces: ReadonlyArray<RuleSavedIn>;
  canAttachFolderToSpace: boolean;
  work: RunApprovalWork | null;
  actions: ApprovalActionsDescriptor;
}

export interface PendingConnection {
  runId: string;
  decisionDelivery: PendingConnectionDecisionDelivery;
  sessionId: string | null;
  toolId: string;
  integrationId: string;
  connectionId: string;
  label: string;
  reason: ConnectionState;
  detail: string;
  capability: string;
  action: ConnectionAction;
  settingsTab: string;
  requiredScopes: string[];
  source: PendingConnectionSource;
  accountRef: string | null;
}

type PendingConnectionDecisionDelivery =
  (typeof RUN_APPROVAL_DECISION_DELIVERY)[keyof typeof RUN_APPROVAL_DECISION_DELIVERY];

export const PENDING_CONNECTION_SOURCE = {
  recovery: "recovery",
  suggestion: "suggestion"
} as const;
type PendingConnectionSource =
  (typeof PENDING_CONNECTION_SOURCE)[keyof typeof PENDING_CONNECTION_SOURCE];
