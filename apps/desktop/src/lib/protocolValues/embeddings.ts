import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";

export const EMBEDDING_INDEX_STATUS_STATE = {
  failed: "failed",
  paused: "paused",
  off: "off",
  unavailable: "unavailable",
  done: "done",
  indexing: "indexing"
} as const satisfies Record<string, EmbeddingIndexStatus["state"]>;

export const EMBEDDING_INDEX_STATUS_PHASE = {
  loading: "loading",
  pages: "pages"
} as const satisfies Record<string, Extract<EmbeddingIndexStatus, { phase: unknown }>["phase"]>;
