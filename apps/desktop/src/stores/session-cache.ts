import type { SessionUsage, UsageSnapshot } from "@/stores/types";
import type { State } from "@/stores/types";
import { emptyLocalTranscript } from "@/stores/local-transcript";

export const initialUsage: SessionUsage = {
  contextInputTokens: 0,
  contextCachedTokens: null,
  observedPromptTokens: 0,
  observedCompletionTokens: 0,
  observedCacheReadTokens: 0,
  observedCacheWriteTokens: 0,
  totalTokens: 0,
  totalCost: 0,
  messageCount: null,
  contextBudget: null
};

export function reduceUsageSnapshot(usage: SessionUsage, snapshot: UsageSnapshot): SessionUsage {
  return {
    ...usage,
    contextInputTokens: snapshot.contextInputTokens,
    contextCachedTokens:
      snapshot.contextInputTokens === usage.contextInputTokens ? usage.contextCachedTokens : null,
    messageCount: snapshot.messageCount,
    contextBudget: snapshot.contextBudget
  };
}

const SESSION_SCOPED_KEYS = [
  "messages",
  "order",
  "localTranscript",
  "running",
  "blockingWork",
  "currentRunId",
  "currentTurnId",
  "usage",
  "editingId",
  "activeActivityId",
  "compacting",
  "pendingApprovals",
  "pendingConnections",
  "focusedApproval",
  "queuedMessages",
  "stoppingRunId"
] as const satisfies readonly (keyof State)[];

type SessionScopedKey = (typeof SESSION_SCOPED_KEYS)[number];

export type SessionScoped = Pick<State, SessionScopedKey>;

export function pickSessionScoped(source: SessionScoped): SessionScoped {
  const picked: Partial<SessionScoped> = {};
  for (const key of SESSION_SCOPED_KEYS) copyScoped(picked, source, key);
  return picked as SessionScoped;
}

function copyScoped<K extends SessionScopedKey>(
  target: Partial<SessionScoped>,
  source: SessionScoped,
  key: K
): void {
  target[key] = source[key];
}

export function blankSessionView(): SessionScoped {
  return {
    messages: new Map(),
    order: [],
    localTranscript: emptyLocalTranscript(),
    running: false,
    blockingWork: false,
    currentRunId: null,
    currentTurnId: null,
    usage: initialUsage,
    editingId: null,
    activeActivityId: null,
    compacting: false,
    pendingApprovals: [],
    pendingConnections: [],
    focusedApproval: null,
    queuedMessages: [],
    stoppingRunId: null
  };
}
