import { isRecord } from "@arden-hq/std/json"
import type { ModelProviderRequest } from "../../contracts/index.js"
import {
  ADVANCED_TOOL_USE_BETA,
  FAST_MODE_BETA,
  isFastModeCapacityError,
  isInvalidThinkingSignatureError,
  isUnsupportedBlockBindingError,
  isUnsupportedCacheTtlError,
  isUnsupportedFastModeError,
  isUnsupportedToolReferenceError,
  needsFastModeBeta,
  supportsToolReference,
  THINKING_BINDING_BETA
} from "./capabilities.js"

export const MAX_RECOVERY_ATTEMPTS = 4

export interface RequestProfile {
  readonly toolLoading: "deferred" | "inline"
  readonly blockBinding: boolean
  readonly fastMode: boolean
  readonly longCacheTtl: boolean
  readonly stripThinking: boolean
  readonly rejectedSignatures?: ReadonlySet<string>
}

export interface ProviderMemory {
  readonly rejectedToolRef: Set<string>
  readonly rejectedBlockBinding: Set<string>
  readonly rejectedFastMode: Set<string>
  readonly rejectedLongCacheTtl: Set<string>
  readonly rejectedSignatures: Set<string>
}

export const DEFAULT_PROFILE: RequestProfile = {
  toolLoading: "deferred",
  blockBinding: true,
  fastMode: true,
  longCacheTtl: true,
  stripThinking: false
}

const usesBlockBinding = (payload: Readonly<Record<string, unknown>>): boolean =>
  isRecord(payload["thinking"]) && payload["thinking"]["block_binding"] !== undefined

const usesFastMode = (payload: Readonly<Record<string, unknown>>): boolean =>
  payload["speed"] === "fast"

const hasLongCacheTtlEntry = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.some(
    (item) =>
      isRecord(item) && isRecord(item["cache_control"]) && item["cache_control"]["ttl"] === "1h"
  )

const usesLongCacheTtl = (payload: Readonly<Record<string, unknown>>): boolean =>
  hasLongCacheTtlEntry(payload["system"]) ||
  hasLongCacheTtlEntry(payload["tools"]) ||
  (Array.isArray(payload["messages"]) &&
    payload["messages"].some(
      (message) => isRecord(message) && hasLongCacheTtlEntry(message["content"])
    ))

export const requestBetas = (
  request: ModelProviderRequest,
  payload: Readonly<Record<string, unknown>>,
  profile: RequestProfile
): ReadonlyArray<string> => [
  ...(profile.toolLoading === "deferred" &&
  request.toolSearch !== undefined &&
  supportsToolReference(request.model)
    ? [ADVANCED_TOOL_USE_BETA]
    : []),
  ...(usesBlockBinding(payload) ? [THINKING_BINDING_BETA] : []),
  ...(usesFastMode(payload) && needsFastModeBeta(request.model) ? [FAST_MODE_BETA] : [])
]

export const removedBetas = (profile: RequestProfile): ReadonlyArray<string> => [
  ...(profile.toolLoading === "inline" ? [ADVANCED_TOOL_USE_BETA] : []),
  ...(!profile.blockBinding ? [THINKING_BINDING_BETA] : []),
  ...(!profile.fastMode ? [FAST_MODE_BETA] : [])
]

export const sentBetas = (headers: Readonly<Record<string, string>>): ReadonlyArray<string> => {
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === "anthropic-beta")
  if (key === undefined) return []
  return (headers[key] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

export const nextRecovery = (input: {
  readonly error: unknown
  readonly profile: RequestProfile
  readonly payload: Readonly<Record<string, unknown>>
  readonly hasThinkingBlocks: boolean
  readonly betas: ReadonlyArray<string>
}):
  | {
      readonly profile: RequestProfile
      readonly reason: string
      readonly remember:
        | "toolRef"
        | "blockBinding"
        | "fastMode"
        | "longCacheTtl"
        | "signatures"
        | "none"
    }
  | undefined => {
  if (
    input.profile.fastMode &&
    (usesFastMode(input.payload) || input.betas.includes(FAST_MODE_BETA)) &&
    isUnsupportedFastModeError(input.error)
  ) {
    return {
      profile: { ...input.profile, fastMode: false },
      reason: "unsupported fast mode",
      remember: "fastMode"
    }
  }
  if (
    input.profile.fastMode &&
    usesFastMode(input.payload) &&
    isFastModeCapacityError(input.error)
  ) {
    return {
      profile: { ...input.profile, fastMode: false },
      reason: "fast mode capacity fallback",
      remember: "none"
    }
  }
  if (
    input.profile.longCacheTtl &&
    usesLongCacheTtl(input.payload) &&
    isUnsupportedCacheTtlError(input.error)
  ) {
    return {
      profile: { ...input.profile, longCacheTtl: false },
      reason: "unsupported cache ttl",
      remember: "longCacheTtl"
    }
  }
  if (
    input.profile.toolLoading === "deferred" &&
    input.betas.includes(ADVANCED_TOOL_USE_BETA) &&
    isUnsupportedToolReferenceError(input.error)
  ) {
    return {
      profile: { ...input.profile, toolLoading: "inline" },
      reason: "unsupported tool reference",
      remember: "toolRef"
    }
  }
  if (
    input.profile.blockBinding &&
    (usesBlockBinding(input.payload) || input.betas.includes(THINKING_BINDING_BETA)) &&
    isUnsupportedBlockBindingError(input.error)
  ) {
    return {
      profile: { ...input.profile, blockBinding: false },
      reason: "unsupported thinking block binding",
      remember: "blockBinding"
    }
  }
  if (
    !input.profile.stripThinking &&
    input.hasThinkingBlocks &&
    isInvalidThinkingSignatureError(input.error)
  ) {
    return {
      profile: { ...input.profile, stripThinking: true },
      reason: "invalid thinking signature",
      remember: "signatures"
    }
  }
  return undefined
}
