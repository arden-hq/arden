import type { ModelEndpoints, DecisionStatus } from "@arden-hq/protocol/model-endpoints";
import type { EmbeddingIndexStatus } from "@arden-hq/protocol/embeddings";
import type { LocalModelsStatus } from "@arden-hq/protocol/local-models";
import { getEmbeddingStatusApi } from "@/api/embeddings";
import { getLocalModelsApi } from "@/api/localModels";
import { getDecisionStatusApi, getModelEndpointsApi } from "@/api/modelEndpoints";
import { usePolledRead, type PolledRead } from "@/hooks/usePolledRead";

const embeddingRunning = (status: EmbeddingIndexStatus): boolean => status.state === "indexing";
const downloading = (status: LocalModelsStatus): boolean =>
  status.models.some((model) => model.install.state === "downloading");

const embeddingEveryMs = (status: EmbeddingIndexStatus, movingMs: number): number =>
  status.state === "indexing" && (status.phase === "loading" || movingMs < 10_000) ? 500 : 1_500;

export type UseEmbeddingStatusResult = {
  readonly state: PolledRead<EmbeddingIndexStatus>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<EmbeddingIndexStatus>) => Promise<void>;
};

export const useEmbeddingStatus = (): UseEmbeddingStatusResult =>
  usePolledRead({
    read: getEmbeddingStatusApi,
    running: embeddingRunning,
    everyMs: embeddingEveryMs
  });

export type UseLocalModelsResult = {
  readonly state: PolledRead<LocalModelsStatus>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<LocalModelsStatus>) => Promise<void>;
};

export const useLocalModels = (): UseLocalModelsResult =>
  usePolledRead({ read: getLocalModelsApi, running: downloading, everyMs: 1_000 });

export type UseModelEndpointsResult = {
  readonly state: PolledRead<ModelEndpoints>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<ModelEndpoints>) => Promise<void>;
};

export const useModelEndpoints = (): UseModelEndpointsResult =>
  usePolledRead({ read: getModelEndpointsApi, running: never, everyMs: 0 });

export type UseDecisionStatusResult = {
  readonly state: PolledRead<DecisionStatus>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<DecisionStatus>) => Promise<void>;
};

export const useDecisionStatus = (): UseDecisionStatusResult =>
  usePolledRead({ read: getDecisionStatusApi, running: never, everyMs: 0 });

const never = (): boolean => false;
