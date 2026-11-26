import {
  DELIVERY_MODE,
  STEERING_MODE,
  type ModelCapabilities,
  type ProviderStreamRetry
} from "../../contracts/provider.js"
import { HttpStatusError, retryDelayMs } from "../kit/index.js"
import { isUnverifiableEncryptedReasoningRejection, RESPONSE_ERROR_CODE } from "./errors.js"
import { RESPONSE_EVENT_TYPE, type RawResponseEvent } from "./items.js"
import { hasEncryptedReasoning, type ResponsesPayload } from "./request.js"
import { responseCode, responseErrorType, responseMessage } from "./response.js"

export class ConnectionFailure extends Error {
  constructor(cause: unknown) {
    super("OpenAI WebSocket connection failed", { cause })
  }
}

export const isPortable = (capabilities: ModelCapabilities): boolean =>
  capabilities.steering !== STEERING_MODE.native && capabilities.asyncTools !== DELIVERY_MODE.native

export const isResponseProgressEvent = (eventType: string): boolean =>
  eventType.startsWith("response.") &&
  eventType !== RESPONSE_EVENT_TYPE.created &&
  eventType !== RESPONSE_EVENT_TYPE.failed

export const fallbackRetryDelayMs = (attempt: number, cause: unknown): number =>
  cause instanceof HttpStatusError && (cause.retryAfter !== null || cause.retryAfterMs !== null)
    ? retryDelayMs(attempt, cause)
    : 0

export const RECOVERED_REJECTION = {
  context: "context",
  missing: "missing",
  encryptedReasoning: "encrypted_reasoning"
} as const
export type RecoveredRejection = (typeof RECOVERED_REJECTION)[keyof typeof RECOVERED_REJECTION]

const RECOVERY_RETRY_REASON: Readonly<Record<RecoveredRejection, string | undefined>> = {
  [RECOVERED_REJECTION.context]: "turn context mismatch",
  [RECOVERED_REJECTION.missing]: undefined,
  [RECOVERED_REJECTION.encryptedReasoning]: "unverifiable encrypted reasoning"
}

export const websocketRecoveryRetry = (
  recovery: RecoveredRejection
): ProviderStreamRetry | undefined => {
  const reason = RECOVERY_RETRY_REASON[recovery]
  return reason === undefined
    ? undefined
    : { _tag: "ProviderStreamRetry", attempt: 1, maxAttempts: 2, delayMs: 0, reason }
}

export const createResponseEvent = (
  payload: ResponsesPayload,
  continuation?: {
    readonly previousResponseId: string
    readonly input: ResponsesPayload["input"]
  }
): Readonly<Record<string, unknown>> => {
  const { stream: _, ...body } = payload
  return {
    type: "response.create",
    ...body,
    ...(continuation === undefined
      ? {}
      : { previous_response_id: continuation.previousResponseId, input: continuation.input })
  }
}

export const classifyWebSocketRecovery = ({
  event,
  portable,
  automatic,
  progressed,
  hasDelta,
  payload,
  recoveredRejections
}: {
  readonly event: RawResponseEvent
  readonly portable: boolean
  readonly automatic: boolean
  readonly progressed: boolean
  readonly hasDelta: boolean
  readonly payload: ResponsesPayload
  readonly recoveredRejections: ReadonlySet<RecoveredRejection>
}): RecoveredRejection | undefined => {
  if (progressed) return undefined
  const code = responseCode(event)
  if (
    event.type === RESPONSE_EVENT_TYPE.error &&
    code === RESPONSE_ERROR_CODE.nativeTurnContextMismatch &&
    portable &&
    !automatic &&
    !recoveredRejections.has(RECOVERED_REJECTION.context)
  ) {
    return RECOVERED_REJECTION.context
  }
  if (
    event.type === RESPONSE_EVENT_TYPE.error &&
    code === RESPONSE_ERROR_CODE.previousResponseNotFound &&
    hasDelta &&
    !recoveredRejections.has(RECOVERED_REJECTION.missing)
  ) {
    return RECOVERED_REJECTION.missing
  }
  if (
    (event.type === RESPONSE_EVENT_TYPE.error || event.type === RESPONSE_EVENT_TYPE.failed) &&
    isUnverifiableEncryptedReasoningRejection({
      code,
      type: responseErrorType(event),
      message: responseMessage(event)
    }) &&
    !automatic &&
    !recoveredRejections.has(RECOVERED_REJECTION.encryptedReasoning) &&
    hasEncryptedReasoning(payload)
  ) {
    return RECOVERED_REJECTION.encryptedReasoning
  }
  return undefined
}
