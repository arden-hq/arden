import {
  embeddingRequests,
  embeddingRoutes,
  type EmbeddingIndexStatus,
  type EmbeddingModelChoice
} from "@arden-hq/protocol/embeddings";

import { apiJson } from "@/api/core";

export const getEmbeddingStatusApi = (): Promise<EmbeddingIndexStatus> =>
  apiJson<EmbeddingIndexStatus>(embeddingRoutes.status);

export const setEmbeddingModelApi = (choice: EmbeddingModelChoice): Promise<EmbeddingIndexStatus> =>
  apiJson<EmbeddingIndexStatus>(embeddingRoutes.model, {
    method: "PUT",
    body: embeddingRequests.model(choice)
  });

export const controlEmbeddingIndexApi = (
  action: "pause" | "resume" | "cancel"
): Promise<EmbeddingIndexStatus> =>
  apiJson<EmbeddingIndexStatus>(embeddingRoutes[action], { method: "POST" });
