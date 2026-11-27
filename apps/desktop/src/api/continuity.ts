import {
  spaceContinuityRequests,
  spaceContinuityRoutes,
  type AcknowledgeSpaceContinuityRequest,
  type SpaceContinuitySeenState,
  type SpaceContinuityStateResponse,
  type RenderedContinuityRecord
} from "@arden-hq/protocol/spaces/continuity";
import { apiJson } from "@/api/core";

export type {
  AcknowledgeSpaceContinuityRequest,
  SpaceContinuitySeenState,
  SpaceContinuityStateResponse,
  RenderedContinuityRecord
};

export function fetchSpaceContinuity(spaceId: string): Promise<SpaceContinuityStateResponse> {
  return apiJson<SpaceContinuityStateResponse>(spaceContinuityRoutes.state(spaceId));
}

export function acknowledgeSpaceContinuity(
  spaceId: string,
  request: AcknowledgeSpaceContinuityRequest
): Promise<SpaceContinuitySeenState> {
  return apiJson<SpaceContinuitySeenState>(spaceContinuityRoutes.acknowledge(spaceId), {
    method: "POST",
    body: spaceContinuityRequests.acknowledge(request)
  });
}
