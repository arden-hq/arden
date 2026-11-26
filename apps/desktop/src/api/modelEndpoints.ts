import {
  modelEndpointDecoders,
  modelEndpointRequests,
  modelEndpointRoutes,
  type ChatEndpointDraft,
  type ChatEndpointSaveResult,
  type DecisionSource,
  type DecisionStatus,
  type ModelEndpointDraft,
  type ModelEndpointKind,
  type ModelEndpoints,
  type ModelEndpointSaveResult
} from "@arden-hq/protocol/model-endpoints";

import { apiDecoded } from "@/api/core";

export const getModelEndpointsApi = (): Promise<ModelEndpoints> =>
  apiDecoded(modelEndpointRoutes.list, modelEndpointDecoders.endpoints);

export const saveModelEndpointApi = (
  kind: ModelEndpointKind,
  draft: ModelEndpointDraft
): Promise<ModelEndpointSaveResult> =>
  apiDecoded(modelEndpointRoutes.endpoint(kind), modelEndpointDecoders.save, {
    method: "PUT",
    body: modelEndpointRequests.draft(draft)
  });

export const getDecisionStatusApi = (): Promise<DecisionStatus> =>
  apiDecoded(modelEndpointRoutes.decisionStatus, modelEndpointDecoders.decisionStatus);

export const setDecisionSourceApi = (source: DecisionSource): Promise<DecisionStatus> =>
  apiDecoded(modelEndpointRoutes.decisionSource, modelEndpointDecoders.decisionStatus, {
    method: "PUT",
    body: modelEndpointRequests.decisionSource(source)
  });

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
