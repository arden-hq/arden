import {
  localModelsDecoders,
  localModelsRoutes,
  type LocalModelsStatus
} from "@arden-hq/protocol/local-models";

import { apiDecoded } from "@/api/core";

export const getLocalModelsApi = (): Promise<LocalModelsStatus> =>
  apiDecoded(localModelsRoutes.status, localModelsDecoders.status);

export const installLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiDecoded(localModelsRoutes.install(id), localModelsDecoders.status, { method: "POST" });

export const stopLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiDecoded(localModelsRoutes.stop(id), localModelsDecoders.status, { method: "POST" });

export const removeLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiDecoded(localModelsRoutes.remove(id), localModelsDecoders.status, { method: "DELETE" });
