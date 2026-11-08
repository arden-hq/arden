import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";
import type { LocalModelsStatus } from "@arden-hq/protocol/local-models";
import { getEmbeddingStatusApi } from "@/api/embeddings";
import { getLocalModelsApi } from "@/api/localModels";
import { getDecisionStatusApi, getModelEndpointsApi } from "@/api/modelEndpoints";
import { usePolledRead } from "@/hooks/usePolledRead";

const embeddingRunning = (status: EmbeddingIndexStatus): boolean => status.state === "indexing";
const downloading = (status: LocalModelsStatus): boolean =>
  status.models.some((model) => model.install.state === "downloading");

const embeddingEveryMs = (status: EmbeddingIndexStatus, movingMs: number): number =>
  status.state === "indexing" && (status.phase === "loading" || movingMs < 10_000) ? 500 : 1_500;

export const useEmbeddingStatus = () =>
  usePolledRead({
    read: getEmbeddingStatusApi,
    running: embeddingRunning,
    everyMs: embeddingEveryMs
  });

export const useLocalModels = () =>
  usePolledRead({ read: getLocalModelsApi, running: downloading, everyMs: 1_000 });

export const useModelEndpoints = () =>
  usePolledRead({ read: getModelEndpointsApi, running: never, everyMs: 0 });

export const useDecisionStatus = () =>
  usePolledRead({ read: getDecisionStatusApi, running: never, everyMs: 0 });

const never = (): boolean => false;
