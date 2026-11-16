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

/**
 * A model server's check asks its model list (up to 15 s) and sends one chat request (up to
 * 60 s: a llama.cpp router loads the model first), so it may outlast the default timeout.
 */
const SERVER_CHECK_TIMEOUT_MS = 90_000;

/** Adds a model server; the engine checks it first and saves only one that works. */
export const addModelServerApi = (draft: ChatEndpointDraft): Promise<ChatEndpointSaveResult> =>
  apiDecoded(modelEndpointRoutes.chatServers, modelEndpointDecoders.chatSave, {
    method: "POST",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

/** Replaces the saved model server `id` after the same check. */
export const replaceModelServerApi = (
  id: string,
  draft: ChatEndpointDraft
): Promise<ChatEndpointSaveResult> =>
  apiDecoded(modelEndpointRoutes.chatServer(id), modelEndpointDecoders.chatSave, {
    method: "PUT",
    body: modelEndpointRequests.chatDraft(draft),
    timeout: SERVER_CHECK_TIMEOUT_MS
  });

/** Removes the saved model server `id` and its key. */
export const removeModelServerApi = (id: string): Promise<ModelEndpoints> =>
  apiDecoded(modelEndpointRoutes.chatServer(id), modelEndpointDecoders.endpoints, {
    method: "DELETE"
  });
