import type { ModelEndpoints } from "@arden-hq/protocol/model-endpoints";
import { getModelEndpointsApi } from "@/api/modelEndpoints";
import { usePolledRead, type PolledRead } from "@/hooks/usePolledRead";

export type UseModelEndpointsResult = {
  readonly state: PolledRead<ModelEndpoints>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<ModelEndpoints>) => Promise<void>;
};

export const useModelEndpoints = (): UseModelEndpointsResult =>
  usePolledRead({ read: getModelEndpointsApi, running: never, everyMs: 0 });

const never = (): boolean => false;
