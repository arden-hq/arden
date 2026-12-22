const OUT_OF_MEMORY_PATTERN = /^(?:InternalError: )?(?:out of memory|string too long)$/i

export const CPU_LIMIT_MESSAGE = "Code Mode exceeded CPU limit (tight synchronous loop)"

export const isOutOfMemoryError = (message: string): boolean =>
  OUT_OF_MEMORY_PATTERN.test(message.trim())

export const readableRuntimeError = (message: string): string =>
  isOutOfMemoryError(message)
    ? "Result too large: the script ran out of memory. Fetch or read less data, narrow it before parsing, or process it in pieces."
    : message

export const guestErrorMessage = (dumped: unknown): string => {
  if (
    typeof dumped === "object" &&
    dumped !== null &&
    "message" in dumped &&
    typeof dumped.message === "string"
  ) {
    return "name" in dumped && typeof dumped.name === "string"
      ? `${dumped.name}: ${dumped.message}`
      : dumped.message
  }
  return JSON.stringify(dumped) ?? String(dumped)
}

export const guestFailure = (message: string): string =>
  JSON.stringify({ ok: false, error: { message } })
