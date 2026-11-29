import {
  spaceContinuityDecoders,
  spaceContinuityRequests,
  spaceContinuityRoutes,
  type AcknowledgeSpaceContinuityRequest,
  type SpaceContinuitySeenState,
  type SpaceContinuityStateResponse,
  type RenderedContinuityRecord
} from "@arden-hq/protocol/spaces/continuity";
import { apiDecoded } from "@/api/core";

export type {
  AcknowledgeSpaceContinuityRequest,
  SpaceContinuitySeenState,
  SpaceContinuityStateResponse,
  RenderedContinuityRecord
};

export function fetchSpaceContinuity(spaceId: string): Promise<SpaceContinuityStateResponse> {
  return apiDecoded(spaceContinuityRoutes.state(spaceId), spaceContinuityDecoders.state);
}

export function acknowledgeSpaceContinuity(
  spaceId: string,
  request: AcknowledgeSpaceContinuityRequest
): Promise<SpaceContinuitySeenState> {
  return apiDecoded(spaceContinuityRoutes.acknowledge(spaceId), spaceContinuityDecoders.seen, {
    method: "POST",
    body: spaceContinuityRequests.acknowledge(request)
  });
}
