import type { ModelProviderRequest } from "@arden-hq/loop"
import { parseJsonBody, parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { SERVICE_TIER, type ServiceTier } from "@arden-hq/protocol/models"
import { writeAtomic } from "@arden-hq/std/atomic-file"
import { isRecord } from "@arden-hq/std/json"
import { ardenCliDir } from "@arden-hq/std/paths"
import { Encoding, Option, Result, Schema } from "effect"
import { mkdir, readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { zstdCompressSync } from "node:zlib"
import { isErrnoCode } from "../../fs/private-store.js"
import type { OpenAiCredentialSnapshot, OpenAiCredentialSource } from "../openai-responses/index.js"
import { codexHome } from "./cli-login.js"

export const CODEX_SESSION_HEADER = "session-id"
export const CODEX_TURN_STATE_HEADER = "x-codex-turn-state"
const CODEX_RESIDENCY_HEADER = "x-openai-internal-codex-residency"
export const CODEX_WEBSOCKET_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "OpenAI-Beta": "responses_websockets=2026-02-06"
})
const CODEX_EXCLUDED_STREAM_FIELDS = "delta.sequence_number,reasoning.added.encrypted_content"
export const CODEX_WEBSOCKET_POOL_OPTIONS = Object.freeze({
  maxAgeMs: 55 * 60_000,
  idleTimeoutMs: 5 * 60_000
})

const VERSION_CACHE_FILE = "codex-client-version.json"
const VersionSchema = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/))
const CacheVersionSchema = Schema.fromJsonString(Schema.Struct({ client_version: VersionSchema }))
const PackageVersionSchema = Schema.Struct({ version: VersionSchema })

const residencyValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "no_constraint") return undefined
  return trimmed
}

const extractCodexResidency = (accessToken: string): string | undefined => {
  const parts = accessToken.split(".")
  if (parts.length !== 3) return undefined
  const decoded = Encoding.decodeBase64UrlString(parts[1] ?? "")
  if (Result.isFailure(decoded)) return undefined
  const claims = parseJsonTextOrUndefined(decoded.success)
  if (!isRecord(claims)) return undefined
  const auth = claims["https://api.openai.com/auth"]
  const nested = isRecord(auth)
    ? (residencyValue(auth["chatgpt_data_residency"]) ??
      residencyValue(auth["chatgpt_compute_residency"]))
    : undefined
  return (
    nested ??
    residencyValue(claims["chatgpt_data_residency"]) ??
    residencyValue(claims["chatgpt_compute_residency"])
  )
}

const hasHeaderCaseInsensitive = (
  headers: Readonly<Record<string, string>> | undefined,
  name: string
): boolean => {
  if (headers === undefined) return false
  const lower = name.toLowerCase()
  return Object.keys(headers).some((key) => key.toLowerCase() === lower)
}

export const withCodexResidencyHeader = (
  credential: OpenAiCredentialSnapshot
): OpenAiCredentialSnapshot => {
  if (hasHeaderCaseInsensitive(credential.headers, CODEX_RESIDENCY_HEADER)) return credential
  const residency = extractCodexResidency(credential.accessToken)
  if (residency === undefined) return credential
  return {
    ...credential,
    headers: {
      ...credential.headers,
      [CODEX_RESIDENCY_HEADER]: residency
    }
  }
}

export const withCodexResidencyCredentials = (
  credentials: OpenAiCredentialSource
): OpenAiCredentialSource => ({
  get: async (options) => withCodexResidencyHeader(await credentials.get(options))
})

const wireServiceTier = (tier: ServiceTier): "priority" | "ultrafast" | undefined => {
  switch (tier) {
    case SERVICE_TIER.fast:
      return "priority"
    case SERVICE_TIER.ultrafast:
      return "ultrafast"
    case SERVICE_TIER.standard:
      return undefined
  }
}

export const codexRequestHeaders = (
  request: Pick<ModelProviderRequest, "model" | "serviceTier" | "cacheScope">,
  options: {
    readonly modelPrefix: string
    readonly retainUsageAttribution: boolean
    readonly includeStreamExclusions?: boolean
    readonly includeRoutingHint?: boolean
  }
): Readonly<Record<string, string>> => {
  const slug =
    options.modelPrefix.length > 0 && request.model.startsWith(options.modelPrefix)
      ? request.model.slice(options.modelPrefix.length)
      : request.model
  const wireTier =
    request.serviceTier === undefined ? undefined : wireServiceTier(request.serviceTier)
  const routingHint = wireTier === undefined ? `model=${slug}` : `model=${slug};tier=${wireTier}`
  return {
    ...(request.cacheScope === undefined
      ? {}
      : {
          [CODEX_SESSION_HEADER]: request.cacheScope,
          "thread-id": request.cacheScope,
          "x-client-request-id": request.cacheScope
        }),
    ...(options.includeRoutingHint === false ? {} : { "x-codex-routing-hint": routingHint }),
    ...(options.includeStreamExclusions === false
      ? {}
      : {
          "x-codex-exclude": options.retainUsageAttribution ? "tools" : "tools,usage.attribution",
          "x-codex-exclude-stream-fields": CODEX_EXCLUDED_STREAM_FIELDS
        })
  }
}

const requestUrlString = (input: Parameters<typeof globalThis.fetch>[0]): string => {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}

const isResponsesPost = (
  input: Parameters<typeof globalThis.fetch>[0],
  init: RequestInit | undefined
): boolean => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
  if (method !== "POST") return false
  try {
    const pathname = new URL(requestUrlString(input)).pathname.replace(/\/+$/, "")
    return pathname.endsWith("/responses")
  } catch {
    return false
  }
}

export const withZstdResponsesFetch =
  (baseFetch: typeof globalThis.fetch): typeof globalThis.fetch =>
  async (input, init) => {
    if (!isResponsesPost(input, init)) return baseFetch(input, init)
    const body = init?.body
    if (typeof body !== "string" && !(body instanceof Uint8Array)) return baseFetch(input, init)
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined)
    )
    if (headers.has("content-encoding")) return baseFetch(input, init)
    const compressed = zstdCompressSync(typeof body === "string" ? Buffer.from(body, "utf8") : body)
    headers.set("content-encoding", "zstd")
    return baseFetch(input, {
      ...init,
      headers,
      body: compressed
    })
  }

const readCachedVersion = async (filePath: string): Promise<string | undefined> => {
  const raw = await readFile(filePath, "utf8").catch((cause: unknown) => {
    if (isErrnoCode(cause, "ENOENT")) return undefined
    throw cause
  })
  if (raw === undefined) return undefined
  const decoded = Schema.decodeUnknownOption(CacheVersionSchema)(raw)
  return Option.isSome(decoded) ? decoded.value.client_version : undefined
}

const persistCachedVersion = async (filePath: string, version: string): Promise<void> => {
  try {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
    await writeAtomic(filePath, `${JSON.stringify({ client_version: version })}\n`, { mode: 0o600 })
  } catch (cause: unknown) {
    if (isErrnoCode(cause, "EACCES") || isErrnoCode(cause, "EROFS") || isErrnoCode(cause, "EPERM"))
      return
    throw cause
  }
}

const parseSemver = (
  version: string
): {
  readonly core: readonly [number, number, number]
  readonly prerelease: string | undefined
} => {
  const dash = version.indexOf("-")
  const corePart = dash === -1 ? version : version.slice(0, dash)
  const [major, minor, patch] = corePart.split(".").map(Number)
  return {
    core: [major ?? 0, minor ?? 0, patch ?? 0],
    prerelease: dash === -1 ? undefined : version.slice(dash + 1)
  }
}

const newerVersion = (left: string | undefined, right: string | undefined): string | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  const a = parseSemver(left)
  const b = parseSemver(right)
  for (let i = 0; i < 3; i += 1) {
    const diff = (a.core[i] ?? 0) - (b.core[i] ?? 0)
    if (diff !== 0) return diff > 0 ? left : right
  }
  if (a.prerelease === undefined && b.prerelease !== undefined) return left
  if (a.prerelease !== undefined && b.prerelease === undefined) return right
  if (a.prerelease !== undefined && b.prerelease !== undefined && a.prerelease !== b.prerelease) {
    return a.prerelease.localeCompare(b.prerelease) >= 0 ? left : right
  }
  return left
}

export const resolveCodexClientVersion = async (options: {
  readonly startupGet: (url: string) => Promise<Response>
  readonly codexCachePath?: string
  readonly fallbackCachePath?: string
}): Promise<string> => {
  const codexCachePath = options.codexCachePath ?? join(codexHome(), "models_cache.json")
  const fallbackCachePath = options.fallbackCachePath ?? join(ardenCliDir(), VERSION_CACHE_FILE)
  const codexVersion = await readCachedVersion(codexCachePath).catch(() => undefined)
  try {
    const response = await options.startupGet("https://registry.npmjs.org/@openai/codex/latest")
    if (!response.ok) {
      throw new Error(`Could not discover Codex client version (HTTP ${response.status})`)
    }
    const npmVersion = Schema.decodeUnknownSync(PackageVersionSchema)(
      await parseJsonBody(response)
    ).version
    const chosen = newerVersion(npmVersion, codexVersion) ?? npmVersion
    await persistCachedVersion(fallbackCachePath, chosen)
    return chosen
  } catch (cause: unknown) {
    const fallbackVersion = await readCachedVersion(fallbackCachePath).catch(() => undefined)
    const cached = newerVersion(codexVersion, fallbackVersion)
    if (cached !== undefined) return cached
    throw cause
  }
}
