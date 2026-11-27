import {
  modelEndpointRequests,
  modelEndpointRoutes,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type ModelEndpointDraft,
  type ModelEndpointKind,
  type ModelEndpoints,
  type ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";

import { apiJson } from "@/api/core";

export const getModelEndpointsApi = (): Promise<ModelEndpoints> =>
  apiJson(modelEndpointRoutes.list);

export const saveModelEndpointApi = (
  kind: ModelEndpointKind,
  draft: ModelEndpointDraft
): Promise<ModelEndpointSaveResult> =>
  apiJson(modelEndpointRoutes.endpoint(kind), {
    method: "PUT",
    body: modelEndpointRequests.draft(draft)
  });

const SERVER_CHECK_TIMEOUT_MS = 90_000;

export const addModelServerApi = (draft: ChatEndpointDraft): Promise<ChatEndpointSaveResult> =>
  apiJson(modelEndpointRoutes.chatServers, {
    method: "POST",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

export const replaceModelServerApi = (
  id: string,
  draft: ChatEndpointDraft
): Promise<ChatEndpointSaveResult> =>
  apiJson(modelEndpointRoutes.chatServer(id), {
    method: "PUT",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

export const removeModelServerApi = (id: string): Promise<ModelEndpoints> =>
  apiJson(modelEndpointRoutes.chatServer(id), {
    method: "DELETE"
  });
