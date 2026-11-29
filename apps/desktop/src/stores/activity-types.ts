import type { ApprovalNeededEvent, ConnectionAction, ConnectionState } from "@arden-hq/protocol";
import type {
  ApprovalActionsDescriptor,
  ApprovalPresentation,
  RunActivity,
  TranscriptActivityItem,
  TranscriptAgentCallItem,
  TranscriptChildAgentRef,
  TranscriptScriptCallItem,
  TranscriptSourceRef
} from "@arden-hq/protocol/chat";
import type { RuleSavedIn, RunApprovalWork } from "@arden-hq/protocol/runs";
import type { AgentExtensionMap, CallExtensionMap } from "@/stores/tool-result-extensions";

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
  currentActivity: RunActivity | null;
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

export type ChildAgentRef = TranscriptChildAgentRef;
export type SourceRef = TranscriptSourceRef;

type Nullable<T> = { [K in keyof T]: T[K] | null };

export const ACTIVITY_ITEM_STATUS = { ongoing: "ongoing", executed: "executed" } as const;
type ActivityItemStatus = (typeof ACTIVITY_ITEM_STATUS)[keyof typeof ACTIVITY_ITEM_STATUS];
export const ACTIVITY_ITEM_PRESENTATION = {
  work: "work",
  conversation: "conversation",
  status: "status"
} as const;
type ActivityItemPresentation =
  (typeof ACTIVITY_ITEM_PRESENTATION)[keyof typeof ACTIVITY_ITEM_PRESENTATION];
export const ACTIVITY_ITEM_TASK_STATUS = {
  running: "running",
  failed: "failed",
  cancelled: "cancelled",
  interrupted: "interrupted",
  completed: "completed"
} as const;
type ActivityItemTaskStatus =
  (typeof ACTIVITY_ITEM_TASK_STATUS)[keyof typeof ACTIVITY_ITEM_TASK_STATUS];
export const ACTIVITY_LABEL = { calling: "Calling", called: "Called", stopped: "Stopped" } as const;
export type ActivityLabel = (typeof ACTIVITY_LABEL)[keyof typeof ACTIVITY_LABEL];

export type AgentCallItem = TranscriptAgentCallItem;
export type ScriptCallItem = TranscriptScriptCallItem;
export type ActivityItem = TranscriptActivityItem;
export type SemanticKind = NonNullable<ActivityItem["semanticKind"]>;

type ActivityItemFields = {
  -readonly [K in keyof Omit<Extract<ActivityItem, { semanticKind: null }>, "semanticKind">]: Omit<
    Extract<ActivityItem, { semanticKind: null }>,
    "semanticKind"
  >[K];
} & Partial<Nullable<CallExtensionMap>> &
  Partial<Nullable<AgentExtensionMap>> & {
    semanticKind: SemanticKind | null;
    status: ActivityItemStatus;
    presentation: ActivityItemPresentation | null;
    taskStatus: ActivityItemTaskStatus | null;
  };

type ActivityItemIdentity = "id" | "kind" | "target" | "semanticKind";

export type ActivityItemDraft = Pick<ActivityItemFields, ActivityItemIdentity> &
  Partial<Omit<ActivityItemFields, ActivityItemIdentity>>;

export type ActivityItemPatch = Partial<ActivityItemFields>;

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

type PendingConnectionDecisionDelivery = "deferred" | "blocking";

export const PENDING_CONNECTION_SOURCE = {
  recovery: "recovery",
  suggestion: "suggestion"
} as const;
type PendingConnectionSource =
  (typeof PENDING_CONNECTION_SOURCE)[keyof typeof PENDING_CONNECTION_SOURCE];
