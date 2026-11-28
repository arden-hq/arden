import {
  MODEL_ENDPOINT_RESULT,
  modelEndpointDecoders,
  modelEndpointRequests,
  modelEndpointRoutes,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type ModelEndpointDraft,
  type ModelEndpointKind,
  type ModelEndpoints,
  type ModelEndpointSaveResponseSchema,
  type ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";

import { apiDecoded, apiJson } from "@/api/core";

type ModelEndpointSaveWire = (typeof ModelEndpointSaveResponseSchema)["Type"];

const saveResultOf = (wire: ModelEndpointSaveWire): ModelEndpointSaveResult =>
  wire.result === MODEL_ENDPOINT_RESULT.saved
    ? {
        result: wire.result,
        endpoint: {
          kind: wire.endpoint.kind,
          baseUrl: wire.endpoint.base_url,
          format: wire.endpoint.format,
          model: wire.endpoint.model,
          input: wire.endpoint.input,
          auth: wire.endpoint.auth,
          health: wire.endpoint.health
        }
      }
    : wire;

export const getModelEndpointsApi = (): Promise<ModelEndpoints> =>
  apiDecoded(modelEndpointRoutes.list, modelEndpointDecoders.endpoints);

export const saveModelEndpointApi = (
  kind: ModelEndpointKind,
  draft: ModelEndpointDraft
): Promise<ModelEndpointSaveResult> =>
  apiJson<ModelEndpointSaveWire>(modelEndpointRoutes.endpoint(kind), {
    method: "PUT",
    body: modelEndpointRequests.draft(draft)
  }).then(saveResultOf);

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
