export interface SessionContextBudget {
  model: string;
  hardLimit: number;
  compactionTrigger: number;
}

export interface UsageReading {
  readonly prompt: number;
  readonly completion: number;
  readonly total: number | null;
  readonly cache_read: number | null;
  readonly cache_write: number | null;
  readonly cost: number | null;
  readonly exclusive_cost: number | null;
  readonly contextInputTokens: number | null;
  readonly messageCount: number | null;
  readonly scope: "run" | "tool" | null;
}

export interface UsageSnapshot {
  readonly contextInputTokens: number;
  readonly messageCount: number | null;
  readonly contextBudget: SessionContextBudget | null;
}

export interface SessionUsage {
  contextInputTokens: number;
  contextCachedTokens: number | null;
  observedPromptTokens: number;
  observedCompletionTokens: number;
  observedCacheReadTokens: number;
  observedCacheWriteTokens: number;
  totalTokens: number;
  totalCost: number;
  messageCount: number | null;
  contextBudget: SessionContextBudget | null;
}
