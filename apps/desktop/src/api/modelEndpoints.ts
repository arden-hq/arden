import {
  modelEndpointDecoders,
  modelEndpointRequests,
  modelEndpointRoutes,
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
