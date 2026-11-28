const CHAT_ROW_HEIGHTS_LIMIT = 20;

interface KeptChatRowHeights {
  readonly geometry: string;
  readonly heights: Map<string, number>;
}

export interface ChatRowHeights {
  readonly restore: (sessionId: string) => KeptChatRowHeights | undefined;
  readonly keep: (
    sessionId: string,
    kept: {
      readonly geometry: string;
      readonly heights: ReadonlyMap<string, number>;
      readonly liveKeys: readonly string[];
    }
  ) => void;
  readonly forget: (sessionId: string) => void;
}

function createChatRowHeights({ limit }: { readonly limit: number }): ChatRowHeights {
  const chats = new Map<string, KeptChatRowHeights>();
  const touch = (sessionId: string, kept: KeptChatRowHeights): void => {
    chats.delete(sessionId);
    chats.set(sessionId, kept);
    for (const oldest of chats.keys()) {
      if (chats.size <= limit) break;
      chats.delete(oldest);
    }
  };
  return {
    restore: (sessionId) => {
      const kept = chats.get(sessionId);
      if (kept === undefined) return undefined;
      touch(sessionId, kept);
      return { geometry: kept.geometry, heights: new Map(kept.heights) };
    },
    keep: (sessionId, { geometry, heights, liveKeys }) => {
      if (liveKeys.length === 0) return;
      const prior = chats.get(sessionId);
      const earlier = prior?.geometry === geometry ? prior.heights : undefined;
      const live = new Map<string, number>();
      for (const key of liveKeys) {
        const height = heights.get(key) ?? earlier?.get(key);
        if (height !== undefined) live.set(key, height);
      }
      touch(sessionId, { geometry, heights: live });
    },
    forget: (sessionId) => {
      chats.delete(sessionId);
    }
  };
}

export const chatRowHeights = createChatRowHeights({ limit: CHAT_ROW_HEIGHTS_LIMIT });
