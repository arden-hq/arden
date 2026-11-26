import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"
import { classifyRejection, httpRejection, ProviderError } from "../kit/index.js"

export class OpenAiResponsesProviderError extends ProviderError {
  override readonly name = "OpenAiResponsesProviderError"

  constructor(message: string, code: ProviderErrorCode = PROVIDER_ERROR_CODE.providerError) {
    super(message, { code, retryable: false })
  }
}

export const RESPONSE_ERROR_CODE = {
  nativeTurnContextMismatch: "native_turn_context_mismatch",
  previousResponseNotFound: "previous_response_not_found"
} as const
type ResponseErrorCode = (typeof RESPONSE_ERROR_CODE)[keyof typeof RESPONSE_ERROR_CODE]
const RESPONSE_ERROR_CODES: ReadonlySet<string | null> = new Set(Object.values(RESPONSE_ERROR_CODE))
export const isResponseErrorCode = (value: string | null): value is ResponseErrorCode =>
  RESPONSE_ERROR_CODES.has(value)

export const INVALID_REQUEST_ERROR_TYPE = "invalid_request_error"
const ENCRYPTED_REASONING_ERROR_CODE = "invalid_encrypted_content"
const ENCRYPTED_REASONING_PROSE =
  /encrypted content\b.{0,120}\b(?:rs_|could not be verified|could not be decrypted|cannot be decrypted|invalid|unverifiable)|\binvalid encrypted content\b/i

export const TERMINAL_RESPONSE_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  bio_policy: "provider_error",
  content_filter: "provider_error",
  context_length_exceeded: "context_length_exceeded",
  cyber_policy: "provider_error",
  insufficient_quota: "rate_limited",
  invalid_encrypted_content: "request_invalid",
  invalid_prompt: "provider_error",
  invalid_request_error: "request_invalid",
  misalignment_policy_violation: "provider_error",
  model_not_found: "model_unavailable",
  usage_not_included: "provider_error"
}

const isEncryptedReasoningMessage = (message: string | null | undefined): boolean =>
  typeof message === "string" && ENCRYPTED_REASONING_PROSE.test(message)

export const isUnverifiableEncryptedReasoningRejection = ({
  code,
  type,
  message
}: {
  readonly code: string | null
  readonly type: string | null
  readonly message: string | null
}): boolean => {
  if (code === ENCRYPTED_REASONING_ERROR_CODE) return true
  return (
    (code === INVALID_REQUEST_ERROR_TYPE || type === INVALID_REQUEST_ERROR_TYPE || code === null) &&
    isEncryptedReasoningMessage(message)
  )
}

export const isUnverifiableEncryptedReasoningError = (error: unknown): boolean =>
  error instanceof OpenAiResponsesProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  (error.message.includes(ENCRYPTED_REASONING_ERROR_CODE) ||
    isEncryptedReasoningMessage(error.message))

export const statusFailureCode = (status: number, detail: string | null): ProviderErrorCode => {
  const rejection = httpRejection(status, detail ?? undefined)
  const classified = classifyRejection(rejection, TERMINAL_RESPONSE_CODES)
  if (
    classified === PROVIDER_ERROR_CODE.providerError &&
    status === 400 &&
    isEncryptedReasoningMessage(rejection.message)
  ) {
    return PROVIDER_ERROR_CODE.requestInvalid
  }
  return classified
}
