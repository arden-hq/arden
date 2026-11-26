export const DOM_EXCEPTION_NAME = Object.freeze({
  abortError: "AbortError",
  timeoutError: "TimeoutError",
  notAllowedError: "NotAllowedError",
  securityError: "SecurityError"
});

export const FETCH_ERROR_MESSAGE = Object.freeze({ failedToFetch: "Failed to fetch" });

export function isAbortError(error: unknown): error is Error {
  return error instanceof Error && error.name === DOM_EXCEPTION_NAME.abortError;
}
