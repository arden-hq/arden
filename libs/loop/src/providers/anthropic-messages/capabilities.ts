import { PROVIDER_ERROR_CODE } from "../../errors.js"
import { HttpStatusError, ProviderError } from "../kit/index.js"

export const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01"
export const ADVANCED_TOOL_USE_BETA = "advanced-tool-use-2025-11-20"
export const FAST_MODE_BETA = "fast-mode-2026-02-01"

const CLAUDE_VERSION_RE =
  /claude-(?:([a-z]+)-)?(\d+)(?:[.-](\d{1,2}))?(?:-([a-z]+))?(?:[.@[/:-]|$)/iu

interface ClaudeVersion {
  readonly major: number
  readonly minor: number
  readonly family: string | undefined
}

const claudeVersion = (model: string): ClaudeVersion | undefined => {
  const match = CLAUDE_VERSION_RE.exec(model)
  if (match === null) return undefined
  return {
    major: Number(match[2]),
    minor: Number(match[3] ?? 0),
    family: (match[1] ?? match[4])?.toLowerCase()
  }
}

export const supportsThinkingBlockBinding = (model: string): boolean => {
  const version = claudeVersion(model)
  if (version === undefined) return false
  if (version.major === 5 && version.minor === 1 && version.family === "mythos") return false
  return version.major > 5 || (version.major === 5 && version.minor >= 1)
}

export const supportsToolReference = (model: string): boolean => {
  if (/haiku/iu.test(model)) return false
  const version = claudeVersion(model)
  if (version === undefined) return false
  return version.major >= 4
}

export const supportsFastMode = (model: string): boolean => {
  const version = claudeVersion(model)
  if (version === undefined) return false
  if (version.family !== "opus") return false
  return version.major >= 5 || (version.major === 4 && version.minor === 6)
}

export const needsFastModeBeta = (model: string): boolean => {
  const version = claudeVersion(model)
  if (version === undefined) return false
  return version.family === "opus" && version.major === 4 && version.minor === 6
}

export const hasMandatoryThinking = (model: string): boolean => {
  if (/haiku/iu.test(model)) return false
  const version = claudeVersion(model)
  if (version === undefined) return false
  return version.major > 5 || (version.major === 5 && version.minor >= 5)
}

export const anthropicThinkingMode = (model: string): "adaptive" | "budget" | "none" => {
  const version = claudeVersion(model)
  if (version === undefined) return "none"
  if (version.major >= 5 || (version.major === 4 && version.minor >= 6)) return "adaptive"
  if (version.major === 4 || (version.major === 3 && version.minor >= 7)) return "budget"
  return "none"
}

const INVALID_THINKING_PROSE =
  /invalid\s+[`'"]?signature[`'"]?\s+in\s+[`'"]?(?:redacted_)?thinking[`'"]?\s+block|[`'"]?(?:redacted_)?thinking[`'"]?\s+block\b.{0,120}\b(?:invalid|signature|different conversation|cannot be modified|corrupt)/i
const UNSUPPORTED_BLOCK_BINDING_PROSE =
  /\bblock_binding\b|\bprefix_mismatch_behavior\b|\bthinking-binding-controls-2026-08-01\b/i
const UNSUPPORTED_TOOL_REFERENCE_PROSE =
  /\btool_reference\b|\bdefer_loading\b|\badvanced-tool-use-2025-11-20\b/i
const UNSUPPORTED_FAST_MODE_PROSE =
  /\bfast-mode-2026-02-01\b|\bfast mode\b|\bspeed\b.{0,80}\b(?:fast|extra inputs|not permitted|unexpected|unsupported|invalid)\b|\b(?:extra inputs|not permitted|unexpected|unsupported|invalid)\b.{0,80}\bspeed\b/i
const UNSUPPORTED_CACHE_TTL_PROSE = /\bcache_control\b.{0,80}\bttl\b|\bttl\b.{0,40}\b1h\b/i

export const isInvalidThinkingSignatureError = (error: unknown): boolean =>
  error instanceof ProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  INVALID_THINKING_PROSE.test(error.message)

export const isUnsupportedBlockBindingError = (error: unknown): boolean =>
  error instanceof ProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  !INVALID_THINKING_PROSE.test(error.message) &&
  UNSUPPORTED_BLOCK_BINDING_PROSE.test(error.message)

export const isUnsupportedToolReferenceError = (error: unknown): boolean =>
  error instanceof ProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  !INVALID_THINKING_PROSE.test(error.message) &&
  UNSUPPORTED_TOOL_REFERENCE_PROSE.test(error.message)

export const isUnsupportedFastModeError = (error: unknown): boolean =>
  error instanceof ProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  !INVALID_THINKING_PROSE.test(error.message) &&
  UNSUPPORTED_FAST_MODE_PROSE.test(error.message)

export const isFastModeCapacityError = (error: unknown): boolean => {
  if (error instanceof HttpStatusError) return error.status === 429 || error.status === 529
  return (
    error instanceof ProviderError &&
    (error.code === PROVIDER_ERROR_CODE.rateLimited ||
      error.code === PROVIDER_ERROR_CODE.providerUnavailable)
  )
}

export const isUnsupportedCacheTtlError = (error: unknown): boolean =>
  error instanceof ProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  !INVALID_THINKING_PROSE.test(error.message) &&
  UNSUPPORTED_CACHE_TTL_PROSE.test(error.message)

export const withBetaHeaders = (
  headers: Readonly<Record<string, string>>,
  options: { readonly add: ReadonlyArray<string>; readonly remove?: ReadonlyArray<string> }
): Readonly<Record<string, string>> => {
  const removed = new Set(options.remove ?? [])
  if (options.add.length === 0 && removed.size === 0) return headers
  const existingKey = Object.keys(headers).find((key) => key.toLowerCase() === "anthropic-beta")
  const existing =
    existingKey === undefined
      ? []
      : (headers[existingKey] ?? "")
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
  const kept = existing.filter((entry) => !removed.has(entry))
  const merged = [...new Set([...kept, ...options.add])]
  if (existingKey === undefined && merged.length === 0) return headers
  if (existingKey !== undefined && merged.length === 0) {
    const next: Record<string, string> = {}
    for (const [key, value] of Object.entries(headers)) {
      if (key !== existingKey) next[key] = value
    }
    return next
  }
  if (
    existingKey !== undefined &&
    merged.length === existing.length &&
    merged.every((entry, index) => entry === existing[index])
  ) {
    return headers
  }
  return { ...headers, [existingKey ?? "anthropic-beta"]: merged.join(",") }
}
