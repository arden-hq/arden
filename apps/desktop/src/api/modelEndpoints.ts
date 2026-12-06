import {
  modelEndpointDecoders,
  modelEndpointRequests,
  modelEndpointRoutes,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type ModelEndpoints
} from "@arden-hq/protocol/model-endpoints";

import { apiDecoded } from "@/api/core";

export const getModelEndpointsApi = (): Promise<ModelEndpoints> =>
  apiDecoded(modelEndpointRoutes.list, modelEndpointDecoders.endpoints);

const SERVER_CHECK_TIMEOUT_MS = 90_000;

export const addModelServerApi = (draft: ChatEndpointDraft): Promise<ChatEndpointSaveResult> =>
  apiDecoded(modelEndpointRoutes.chatServers, modelEndpointDecoders.chatSave, {
    method: "POST",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

export const replaceModelServerApi = (
  id: string,
  draft: ChatEndpointDraft
): Promise<ChatEndpointSaveResult> =>
  apiDecoded(modelEndpointRoutes.chatServer(id), modelEndpointDecoders.chatSave, {
    method: "PUT",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

export const removeModelServerApi = (id: string): Promise<ModelEndpoints> =>
  apiDecoded(modelEndpointRoutes.chatServer(id), modelEndpointDecoders.endpoints, {
    method: "DELETE"
  });
