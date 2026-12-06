import { MODEL_ENDPOINT_RESULT } from "@arden-hq/protocol/model-endpoints"

export type EndpointFailureReason = "key_refused" | "wrong_format" | "unreachable"

export const failureForStatus = (status: number): EndpointFailureReason => {
  if (status === 401 || status === 403) return "key_refused"
  return [400, 404, 405, 415, 422].includes(status) ? "wrong_format" : "unreachable"
}

export const runtimeFailure = (reason: EndpointFailureReason): "key_refused" | "unreachable" =>
  reason === MODEL_ENDPOINT_RESULT.keyRefused
    ? MODEL_ENDPOINT_RESULT.keyRefused
    : MODEL_ENDPOINT_RESULT.unreachable
