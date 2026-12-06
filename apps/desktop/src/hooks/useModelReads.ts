import type { ModelEndpoints } from "@arden-hq/protocol/model-endpoints";
import type { LocalModelsStatus } from "@arden-hq/protocol/local-models";
import { getLocalModelsApi } from "@/api/localModels";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { usePolledRead, type PolledRead } from "@/hooks/usePolledRead";

const downloading = (status: LocalModelsStatus): boolean =>
  status.models.some((model) => model.install.state === "downloading");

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

const never = (): boolean => false;
