import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"
import { classifyRejection, httpRejection } from "../kit/index.js"

export type GeminiThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh"

export interface GeminiInteractionsCapabilities {
  readonly supportsInteractions: boolean
  readonly supportsToolSearch: boolean
  readonly supportsSystemInput: boolean
  readonly thinkingLevels: ReadonlyArray<GeminiThinkingLevel>
}

export const SKIP_THOUGHT_SIGNATURE_VALIDATOR = "skip_thought_signature_validator"

const GEMINI_VERSION_RE = /^gemini-(\d+)(?:\.(\d+))?(?:-|$)/iu
const GEMINI_4_XHIGH_RE = /(?:^|-)hydrogen(?:$|-)|(?:^|-)neon(?:$|-)/iu
const LITE_VARIANT_RE = /-lite(?:$|-)/iu
const FLASH_VARIANT_RE = /-flash(?:$|-)/iu
const PRO_VARIANT_RE = /-pro(?:$|-)/iu

interface GeminiVersion {
  readonly major: number
  readonly minor: number
  readonly bare: string
}

export const bareModelId = (model: string): string =>
  model.startsWith("models/") ? model.slice("models/".length) : model

const geminiVersion = (model: string): GeminiVersion | undefined => {
  const bare = bareModelId(model).trim()
  const match = GEMINI_VERSION_RE.exec(bare)
  if (match === null) return undefined
  return {
    major: Number(match[1]),
    minor: match[2] === undefined ? 0 : Number(match[2]),
    bare
  }
}

export const usesInteractionsApi = (model: string): boolean => {
  const version = geminiVersion(model)
  if (version === undefined) return false
  return version.major >= 4 || (version.major === 3 && version.minor >= 5)
}

export const interactionsCapabilities = (model: string): GeminiInteractionsCapabilities => {
  const version = geminiVersion(model)
  if (version === undefined || version.major < 3) {
    return {
      supportsInteractions: false,
      supportsToolSearch: false,
      supportsSystemInput: false,
      thinkingLevels: []
    }
  }
  if (version.major >= 4) {
    const supportsXhigh = version.major > 4 || GEMINI_4_XHIGH_RE.test(version.bare)
    return {
      supportsInteractions: true,
      supportsToolSearch: true,
      supportsSystemInput: true,
      thinkingLevels: supportsXhigh ? ["low", "medium", "high", "xhigh"] : ["low", "medium", "high"]
    }
  }
  if (version.minor >= 5) {
    const isLite = LITE_VARIANT_RE.test(version.bare)
    return {
      supportsInteractions: true,
      supportsToolSearch: !(version.minor === 5 && isLite),
      supportsSystemInput: false,
      thinkingLevels:
        version.minor <= 6 ? ["minimal", "low", "medium", "high"] : ["low", "medium", "high"]
    }
  }
  if (version.minor === 0 && PRO_VARIANT_RE.test(version.bare)) {
    return {
      supportsInteractions: true,
      supportsToolSearch: false,
      supportsSystemInput: false,
      thinkingLevels: ["low", "high"]
    }
  }
  return {
    supportsInteractions: true,
    supportsToolSearch: false,
    supportsSystemInput: false,
    thinkingLevels: FLASH_VARIANT_RE.test(version.bare)
      ? ["minimal", "low", "medium", "high"]
      : ["low", "medium", "high"]
  }
}

const isThinkingLevel = (value: string): value is GeminiThinkingLevel =>
  value === "minimal" ||
  value === "low" ||
  value === "medium" ||
  value === "high" ||
  value === "xhigh"

export const normalizeThinkingLevel = (
  model: string,
  effort: string | undefined
): GeminiThinkingLevel | undefined => {
  if (effort === undefined || effort === "none") return undefined
  const allowed = interactionsCapabilities(model).thinkingLevels
  if (allowed.length === 0) return undefined
  if (isThinkingLevel(effort) && allowed.includes(effort)) return effort
  if (effort === "max" || effort === "xhigh") {
    if (allowed.includes("xhigh")) return "xhigh"
    if (allowed.includes("high")) return "high"
    return undefined
  }
  if (effort === "minimal" && allowed.includes("low")) return "low"
  if (effort === "medium" && allowed.includes("high")) return "high"
  return undefined
}

const DECLARED_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  UNAUTHENTICATED: "provider_auth",
  PERMISSION_DENIED: "provider_auth",
  NOT_FOUND: "model_unavailable",
  RESOURCE_EXHAUSTED: "rate_limited",
  UNAVAILABLE: "provider_unavailable",
  DEADLINE_EXCEEDED: "provider_unavailable",
  INTERNAL: "provider_unavailable",
  unauthenticated: "provider_auth",
  permission_denied: "provider_auth",
  not_found: "model_unavailable",
  resource_exhausted: "rate_limited",
  rate_limit_exceeded: "rate_limited",
  unavailable: "provider_unavailable",
  deadline_exceeded: "provider_unavailable",
  internal: "provider_unavailable",
  server_error: "provider_unavailable"
}

export const statusFailureCode = (
  status: number,
  detail: string | undefined
): ProviderErrorCode => {
  const rejection = httpRejection(status, detail)
  const classified = classifyRejection(rejection, DECLARED_CODES)
  if (classified !== PROVIDER_ERROR_CODE.providerError) return classified
  if (rejection.code === "invalid_request" && status === 400) {
    return PROVIDER_ERROR_CODE.requestInvalid
  }
  return classified
}

export const declaredInteractionCodes = DECLARED_CODES
