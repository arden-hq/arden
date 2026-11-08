import type {
  ActivityItem,
  ActivityItemPatch,
  ActivityLabel,
  SemanticKind,
  TodoMessage,
  UiMessage,
  UiMessagePatch
} from "@/stores/types";

export const LIVE_WORK_TAIL_ITEMS = 200;

export interface PendingToolCall {
  toolCallId: string;
  execution: "runtime" | "provider";
  name: string;
  displayName?: string | undefined;
  displayTitle?: string | undefined;
  argsBuffer: string;
  parentId: string | null;
  semanticKind: SemanticKind | undefined;
  presentation?: "work" | "conversation" | "status" | undefined;
  startedAt: number;
  startSeq?: number | undefined;
  icon?: string | undefined;
  noun?: string | undefined;
  source?: string | undefined;
}

export interface TranscriptProjectionState {
  pendingResultPatches: Map<string, ActivityItemPatch>;
  pendingToolCalls: Map<string, PendingToolCall>;
  reasoningMessageIds: Map<string, string>;
  activeAssistantMessageId: string | null;
}

export function createInitialTranscriptProjectionState(): TranscriptProjectionState {
  return {
    pendingResultPatches: new Map(),
    pendingToolCalls: new Map(),
    reasoningMessageIds: new Map(),
    activeAssistantMessageId: null
  };
}

export interface TranscriptProjectionResult {
  state: TranscriptProjectionState;
  effects: ReadonlyArray<{ readonly type: "todo_updated"; readonly message: TodoMessage }>;
}

export interface ProjectionContext {
  getTarget: () => TranscriptProjectionTarget;
  state: TranscriptProjectionState;
  update: (next: TranscriptProjectionState) => TranscriptProjectionState;
}

export interface TranscriptProjectionTarget {
  readonly messages: ReadonlyMap<string, UiMessage>;
  readonly order: readonly string[];
  readonly activeActivityId: string | null;
  readonly currentTurnId: string | null;
  readonly currentRunId: string | null;
  readonly activityItemIndex: ReadonlyMap<string, string>;
  appendMessage(message: UiMessage): void;
  insertMessageBefore(message: UiMessage, beforeId: string | null): void;
  mutateMessage(id: string, patch: UiMessagePatch): void;
  setActiveActivityId(id: string | null): void;
  appendActivityItem(activityId: string, item: ActivityItem): void;
  mergeActivityItem(itemId: string, patch: ActivityItemPatch): boolean;
  finalizeActivity(
    activityId: string,
    label?: ActivityLabel,
    options?: { readonly interrupted?: boolean }
  ): void;
  discardMessagesAndActivityItems(messageIds: string[], activityItemIds: string[]): void;
  upsertTodoList(message: TodoMessage, beforeId?: string | null): void;
}
