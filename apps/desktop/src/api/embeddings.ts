import {
  embeddingDecoders,
  embeddingRequests,
  embeddingRoutes,
  type EmbeddingIndexStatus,
  type EmbeddingModelChoice
} from "@arden-hq/protocol/embeddings";

import { apiDecoded } from "@/api/core";

export const getEmbeddingStatusApi = (): Promise<EmbeddingIndexStatus> =>
  apiDecoded(embeddingRoutes.status, embeddingDecoders.status);

export const setEmbeddingModelApi = (choice: EmbeddingModelChoice): Promise<EmbeddingIndexStatus> =>
  apiDecoded(embeddingRoutes.model, embeddingDecoders.status, {
    method: "PUT",
    body: embeddingRequests.model(choice)
  });

export const controlEmbeddingIndexApi = (
  action: "pause" | "resume" | "cancel"
): Promise<EmbeddingIndexStatus> =>
  apiDecoded(embeddingRoutes[action], embeddingDecoders.status, { method: "POST" });
