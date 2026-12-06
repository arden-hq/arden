import {
  localModelsDecoders,
  localModelsRoutes,
  type LocalModelsStatus
} from "@arden-hq/protocol/local-models";

import { apiDecoded } from "@/api/core";

export const getLocalModelsApi = (): Promise<LocalModelsStatus> =>
  apiDecoded(localModelsRoutes.status, localModelsDecoders.status);
