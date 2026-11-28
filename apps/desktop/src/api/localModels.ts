import { localModelsRoutes, type LocalModelsStatus } from "@arden-hq/protocol/local-models";

import { apiJson } from "@/api/core";

export const getLocalModelsApi = (): Promise<LocalModelsStatus> =>
  apiJson<LocalModelsStatus>(localModelsRoutes.status);

export const installLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiJson<LocalModelsStatus>(localModelsRoutes.install(id), { method: "POST" });

export const stopLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiJson<LocalModelsStatus>(localModelsRoutes.stop(id), { method: "POST" });

export const removeLocalModelApi = (id: string): Promise<LocalModelsStatus> =>
  apiJson<LocalModelsStatus>(localModelsRoutes.remove(id), { method: "DELETE" });
