import type { StoreSet } from "@/stores/store-set";
import type { Actions } from "@/stores/types";
import { initialUsage } from "@/stores/session-cache";
import { TOKEN_USAGE_SCOPE } from "@/lib/protocolValues/chat";

function contextReading(next: number | null, current: number): number {
  return next ?? current;
}

type UsageActions = Pick<Actions, "resetUsage" | "accumulateUsage" | "updateLiveUsage">;

export function createUsageActions(set: StoreSet): UsageActions {
  return {
    resetUsage: () =>
      set((state) => ({
        usage: { ...initialUsage, contextBudget: state.usage.contextBudget }
      })),
    accumulateUsage: (usage) =>
      set((state) => ({
        usage: {
          contextInputTokens: contextReading(
            usage.contextInputTokens,
            state.usage.contextInputTokens
          ),
          contextCachedTokens:
            usage.contextInputTokens == null ||
            usage.contextInputTokens === state.usage.contextInputTokens
              ? state.usage.contextCachedTokens
              : null,
          observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
          observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
          observedCacheReadTokens: state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
          observedCacheWriteTokens: state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
          totalTokens:
            state.usage.totalTokens +
            (usage.total ??
              usage.prompt + usage.completion + (usage.cache_read ?? 0) + (usage.cache_write ?? 0)),
          totalCost: state.usage.totalCost + (usage.exclusive_cost ?? usage.cost ?? 0),
          messageCount: usage.messageCount ?? state.usage.messageCount,
          contextBudget: state.usage.contextBudget
        }
      })),
    updateLiveUsage: (usage) =>
      set((state) => ({
        usage:
          usage.scope === TOKEN_USAGE_SCOPE.tool
            ? {
                ...state.usage,
                observedPromptTokens: state.usage.observedPromptTokens + usage.prompt,
                observedCompletionTokens: state.usage.observedCompletionTokens + usage.completion,
                observedCacheReadTokens:
                  state.usage.observedCacheReadTokens + (usage.cache_read ?? 0),
                observedCacheWriteTokens:
                  state.usage.observedCacheWriteTokens + (usage.cache_write ?? 0),
                totalTokens:
                  state.usage.totalTokens +
                  (usage.total ??
                    usage.prompt +
                      usage.completion +
                      (usage.cache_read ?? 0) +
                      (usage.cache_write ?? 0)),
                totalCost: state.usage.totalCost + (usage.cost ?? 0)
              }
            : {
                ...state.usage,
                contextInputTokens: contextReading(
                  usage.contextInputTokens,
                  state.usage.contextInputTokens
                ),
                contextCachedTokens:
                  usage.contextInputTokens == null
                    ? state.usage.contextCachedTokens
                    : (usage.cache_read ?? null),
                messageCount: usage.messageCount ?? state.usage.messageCount
              }
      }))
  };
}
