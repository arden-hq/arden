import {
  embeddingRequests,
  embeddingRoutes,
  type EmbeddingIndexStatus,
  type EmbeddingModelChoice
} from "@arden-hq/protocol/embeddings";

import { apiJson } from "@/api/core";

export const getEmbeddingStatusApi = (): Promise<EmbeddingIndexStatus> =>
  apiJson(embeddingRoutes.status);

export const setEmbeddingModelApi = (choice: EmbeddingModelChoice): Promise<EmbeddingIndexStatus> =>
  apiJson(embeddingRoutes.model, {
    method: "PUT",
    body: embeddingRequests.model(choice)
  });

export const controlEmbeddingIndexApi = (
  action: "pause" | "resume" | "cancel"
): Promise<EmbeddingIndexStatus> => apiJson(embeddingRoutes[action], { method: "POST" });
