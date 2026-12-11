import {
  MODEL_PROVIDER_PROTOCOL,
  MODEL_STREAM_ITEM_TAG,
  REASONING_EFFORT,
  ToolChoice,
  resolveModelCapabilities,
  type ModelProvider
} from "@arden-hq/loop"
import { HttpStatusError, retrying } from "@arden-hq/loop/provider-kit"
import { parseJsonBody } from "@arden-hq/protocol/common"
import {
  ELEVATED_SERVICE_TIER,
  SERVICE_TIER,
  type ElevatedServiceTier,
  type ServiceTier
} from "@arden-hq/protocol/models"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { retryAfterHints } from "@arden-hq/std/retry"
import { NodeHttpClient } from "@effect/platform-node"
import { Effect, Option, Predicate, Schema } from "effect"
import { HttpClient } from "effect/unstable/http/HttpClient"
import {
  bodyFormData,
  get as getRequest,
  post as postRequest,
  setHeaders,
  type HttpClientRequest
} from "effect/unstable/http/HttpClientRequest"
import { release } from "node:os"
import { OPENAI_IMAGE_INPUT } from "../../lib/prompt-image.js"
import type { ModelHost } from "../../models/host.js"
import type { StoredPlanCredits as PlanCredits } from "../../models/plan-limits-shape.js"
import type { PlanLimitsSource, PlanReading, PlanWindowReading } from "../../models/plan-limits.js"
import type { ApprovalReviewSource, TranscriptionSource } from "../../models/provider.js"
import { currentMillis } from "../../runtime/clock.js"
import {
  makeOpenAiResponsesProvider,
  type OpenAiCredentialSnapshot,
  type OpenAiCredentialSource,
  type OpenAiResponsesProviderOptions
} from "../openai-responses/index.js"
import {
  CODEX_SESSION_HEADER,
  CODEX_TURN_STATE_HEADER,
  CODEX_WEBSOCKET_HEADERS,
  CODEX_WEBSOCKET_POOL_OPTIONS,
  codexRequestHeaders,
  resolveCodexClientVersion,
  withCodexResidencyCredentials,
  withCodexResidencyHeader,
  withZstdResponsesFetch
} from "./wire.js"

const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex"
export const CODEX_MODEL_PREFIX = "openai-codex/"
const PROVIDER_ID = "openai-codex"
const PROVIDER = Object.freeze({ id: PROVIDER_ID, name: "OpenAI Codex" })
const CATALOG_TIMEOUT_MS = 15_000
const STARTUP_MAX_ATTEMPTS = 3
const WINDOWS = ["primary", "secondary"] as const
const HISTORY_MS = 8 * 24 * 3_600_000
const HISTORY_LIMIT = 2_000
const CHAT_MODEL_PREFERENCE = [
  "gpt-6.3-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-5.5"
] as const
const BACKGROUND_MODEL_PREFERENCE = [
  "gpt-6.3-sol",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-5.5"
] as const
const HELPER_MODEL_PREFERENCE = [
  "gpt-6.3-luna",
  "gpt-6.2-luna",
  "gpt-6.1-luna",
  "gpt-6-luna",
  "gpt-5.4-mini"
] as const

type HttpGet = (
  url: string,
  options: { readonly headers?: Readonly<Record<string, string>>; readonly signal?: AbortSignal }
) => Promise<Response>

class CodexAuthenticationError extends Error {}

interface CatalogModel {
  readonly slug: string
  readonly name: string
  readonly contextWindow: number
  readonly efforts: ReadonlyArray<string>
  readonly defaultEffort: string | null
  readonly serviceTiers: ReadonlyArray<ServiceTier>
  readonly priority: number
}

export interface OpenAiCodexRuntimeOptions {
  readonly credentials: OpenAiCredentialSource
  readonly initialCredential: OpenAiCredentialSnapshot
  readonly baseUrl?: string
  readonly httpGet?: HttpGet
  readonly fetch?: typeof globalThis.fetch
  readonly catalogTimeoutMs?: number
  readonly appVersion?: string
  readonly resolveClientVersion?: () => Promise<string>
  readonly versionCachePath?: string
  readonly retainUsageAttribution?: boolean
}

export interface OpenAiCodexRuntime {
  readonly modelHost: ModelHost
  readonly provider: ModelProvider
  readonly refreshModelHost: () => Promise<ModelHost>
  readonly approvalReview: ApprovalReviewSource
  readonly planLimits: PlanLimitsSource
  readonly transcription: TranscriptionSource
}

const isTimeoutError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" || /aborted due to timeout/i.test(error.message))

const startupGet = (
  httpGet: HttpGet,
  url: string,
  headers: Readonly<Record<string, string>> | undefined,
  timeoutMs: number
): Promise<Response> =>
  retrying(
    async () => {
      try {
        const response = await httpGet(url, {
          ...(headers === undefined ? {} : { headers }),
          signal: AbortSignal.timeout(timeoutMs)
        })
        if (response.status === 429 || response.status >= 500) {
          throw new HttpStatusError(`Codex startup request failed (HTTP ${response.status})`, {
            status: response.status,
            ...retryAfterHints(response.headers),
            code: "provider_unavailable"
          })
        }
        return response
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new Error("Request timeout", { cause: error })
        }
        throw error
      }
    },
    undefined,
    STARTUP_MAX_ATTEMPTS
  )

const finite = (value: string | null): number | undefined => {
  if (value === null || value.trim() === "") return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const CreditsSchema = Schema.Struct({
  has_credits: Schema.Boolean,
  unlimited: Schema.Boolean,
  balance: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number])))
})

const readCredits = (body: unknown): PlanCredits | undefined => {
  const decoded = Schema.decodeUnknownOption(CreditsSchema)(body)
  if (Option.isNone(decoded)) return undefined
  const credits = decoded.value
  if (credits.unlimited) return { kind: "unlimited" }
  const balance = finite(credits.balance == null ? null : String(credits.balance))
  return {
    kind: "limited",
    available: credits.has_credits,
    balance: balance !== undefined && balance >= 0 ? balance : null
  }
}

const headerBoolean = (value: string | null): boolean | undefined => {
  const token = value?.trim().toLowerCase()
  if (token === "true" || token === "1") return true
  if (token === "false" || token === "0") return false
  return undefined
}

const resetTime = (
  resetAt: number | null | undefined,
  resetAfterSeconds: number | null | undefined,
  now: number
): number | undefined => {
  if (resetAt != null) return resetAt * 1000
  if (resetAfterSeconds != null) return now + resetAfterSeconds * 1000
  return undefined
}

const shortestFirst = (windows: ReadonlyArray<PlanWindowReading>) =>
  [...windows].sort((left, right) => left.windowSeconds - right.windowSeconds)

const WindowSchema = Schema.Struct({
  used_percent: Schema.Number,
  limit_window_seconds: Schema.Number,
  reset_at: Schema.optional(Schema.NullOr(Schema.Number)),
  reset_after_seconds: Schema.optional(Schema.NullOr(Schema.Number))
})

const UsageSchema = Schema.Struct({
  plan_type: Schema.optional(Schema.NullOr(Schema.String)),
  credits: Schema.optional(Schema.Unknown),
  rate_limit: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        primary_window: Schema.optional(Schema.NullOr(WindowSchema)),
        secondary_window: Schema.optional(Schema.NullOr(WindowSchema))
      })
    )
  )
})

const EventWindowSchema = Schema.Struct({
  used_percent: Schema.Number,
  window_minutes: Schema.optional(Schema.NullOr(Schema.Number)),
  reset_at: Schema.optional(Schema.NullOr(Schema.Number))
})

const RateLimitEventSchema = Schema.Struct({
  type: Schema.Literal("codex.rate_limits"),
  plan_type: Schema.optional(Schema.NullOr(Schema.String)),
  credits: Schema.optional(Schema.Unknown),
  metered_limit_name: Schema.optional(Schema.NullOr(Schema.String)),
  limit_name: Schema.optional(Schema.NullOr(Schema.String)),
  rate_limits: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        primary: Schema.optional(Schema.NullOr(EventWindowSchema)),
        secondary: Schema.optional(Schema.NullOr(EventWindowSchema))
      })
    )
  )
})

const makeCodexPlanLimits = (fetchUsage: (signal: AbortSignal) => Promise<unknown>) => {
  let latest: PlanReading | undefined
  let kept: ReadonlyArray<PlanReading> = []
  const listeners = new Set<() => void>()

  const keep = (reading: PlanReading | undefined) => {
    if (reading === undefined || (latest !== undefined && reading.observedAt < latest.observedAt))
      return latest
    const moved =
      latest === undefined ||
      reading.windows.length !== latest.windows.length ||
      reading.windows.some((w, i) => w.usedPercent !== latest?.windows[i]?.usedPercent)
    if (moved) {
      kept = [
        ...kept.filter((old) => old.observedAt >= reading.observedAt - HISTORY_MS),
        reading
      ].slice(-HISTORY_LIMIT)
    }
    latest = reading
    for (const listener of listeners) listener()
    return latest
  }

  const observe = (reading: PlanReading | undefined) => {
    if (reading === undefined) return
    keep({
      ...reading,
      windows: reading.windows.length > 0 ? reading.windows : (latest?.windows ?? []),
      credits: reading.credits ?? latest?.credits
    })
  }

  const observeHeaders = (headers: Headers) => {
    const now = currentMillis()
    const windows = WINDOWS.flatMap((name): ReadonlyArray<PlanWindowReading> => {
      const used = finite(headers.get(`x-codex-${name}-used-percent`))
      const minutes = finite(headers.get(`x-codex-${name}-window-minutes`))
      const resetsAt = resetTime(
        finite(headers.get(`x-codex-${name}-reset-at`)),
        finite(headers.get(`x-codex-${name}-reset-after-seconds`)),
        now
      )
      return used === undefined || minutes === undefined || minutes <= 0 || resetsAt === undefined
        ? []
        : [{ usedPercent: used, windowSeconds: minutes * 60, resetsAt }]
    })
    const credits = readCredits({
      has_credits: headerBoolean(headers.get("x-codex-credits-has-credits")),
      unlimited: headerBoolean(headers.get("x-codex-credits-unlimited")),
      balance: headers.get("x-codex-credits-balance")
    })
    if (windows.length > 0 || credits !== undefined) {
      observe({
        provider: PROVIDER_ID,
        plan: latest?.plan,
        windows: shortestFirst(windows),
        credits,
        observedAt: now
      })
    }
  }

  const observeEvent = (body: unknown) => {
    const decoded = Schema.decodeUnknownOption(RateLimitEventSchema)(body)
    if (Option.isNone(decoded)) return
    const event = decoded.value
    const limit = event.metered_limit_name ?? event.limit_name
    if (limit != null && limit !== "codex") return
    const windows = [event.rate_limits?.primary, event.rate_limits?.secondary].flatMap(
      (w): ReadonlyArray<PlanWindowReading> =>
        w?.window_minutes != null && w.window_minutes > 0 && w.reset_at != null
          ? [
              {
                usedPercent: w.used_percent,
                windowSeconds: w.window_minutes * 60,
                resetsAt: w.reset_at * 1000
              }
            ]
          : []
    )
    const credits = readCredits(event.credits)
    if (windows.length > 0 || credits !== undefined) {
      observe({
        provider: PROVIDER_ID,
        plan: event.plan_type ?? latest?.plan,
        windows: shortestFirst(windows),
        credits,
        observedAt: currentMillis()
      })
    }
  }

  return {
    latest: () => latest,
    history: () => kept,
    onReading: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh: async (signal: AbortSignal) => {
      const body = await fetchUsage(signal)
      const decoded = Schema.decodeUnknownOption(UsageSchema)(body)
      if (Option.isNone(decoded)) return latest
      const now = currentMillis()
      const usage = decoded.value
      const windows = [
        usage.rate_limit?.primary_window,
        usage.rate_limit?.secondary_window
      ].flatMap((w): ReadonlyArray<PlanWindowReading> => {
        if (w == null || w.limit_window_seconds <= 0) return []
        const resetsAt = resetTime(w.reset_at, w.reset_after_seconds, now)
        return resetsAt === undefined
          ? []
          : [{ usedPercent: w.used_percent, windowSeconds: w.limit_window_seconds, resetsAt }]
      })
      return keep({
        provider: PROVIDER_ID,
        plan: usage.plan_type ?? undefined,
        windows: shortestFirst(windows),
        credits: readCredits(usage.credits),
        observedAt: now
      })
    },
    observeHeaders,
    observeEvent,
    observingFetch:
      (fetch: typeof globalThis.fetch): typeof globalThis.fetch =>
      async (input, init) => {
        const response = await fetch(input, init)
        observeHeaders(response.headers)
        return response
      }
  }
}

const makeCodexApprovalReview = (options: OpenAiResponsesProviderOptions): ApprovalReviewSource => {
  const provider = makeOpenAiResponsesProvider({
    ...options,
    providerId: options.providerId ?? PROVIDER_ID,
    headers: { ...options.headers, "x-codex-guardian": "reviewer" },
    requestHeaders: (request) =>
      codexRequestHeaders(request, {
        modelPrefix: CODEX_MODEL_PREFIX,
        retainUsageAttribution: false,
        includeStreamExclusions: false,
        includeRoutingHint: false
      }),
    instructionsPlacement: "input_developer",
    omitMaxOutputTokens: true,
    cacheScopeHeader: CODEX_SESSION_HEADER
  })
  const modelId = "openai-codex/codex-auto-review"
  return {
    modelId,
    complete: async ({ system, user, responseFormat, cacheScope, signal }) => {
      signal.throwIfAborted()
      for await (const item of await provider.stream({
        messages: [
          { role: ROLE.system, content: system },
          { role: ROLE.user, content: user }
        ],
        model: modelId,
        reasoningEffort: "low",
        ...(cacheScope === undefined ? {} : { cacheScope }),
        tools: [],
        deferredTools: [],
        toolChoice: ToolChoice.NONE,
        responseFormat,
        renderInteraction: () => {
          throw new Error("Approval review has no interactions")
        },
        signal
      })) {
        if (item._tag === MODEL_STREAM_ITEM_TAG.completed) return item
      }
      throw new Error("Approval review completed without an assessment")
    }
  }
}

const nodeHttp = (
  request: HttpClientRequest,
  signal: AbortSignal | undefined
): Promise<Response> => {
  const program = Effect.gen(function* () {
    const client = yield* HttpClient
    const response = yield* client.execute(request)
    return new Response(yield* response.text, {
      status: response.status,
      headers: response.headers
    })
  }).pipe(Effect.provide(NodeHttpClient.layerNodeHttp))
  if (signal === undefined) return Effect.runPromise(program)
  return Effect.runPromise(program, { signal }).catch((error: unknown) => {
    throw signal.aborted ? signal.reason : error
  })
}

const nodeHttpGet: HttpGet = (url, options) =>
  nodeHttp(getRequest(url).pipe(setHeaders(options.headers ?? {})), options.signal)

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0

const positiveInt = (value: unknown): value is number =>
  Number.isSafeInteger(value) && typeof value === "number" && value > 0

const codexServiceTiers = (raw: Readonly<Record<string, unknown>>): ReadonlyArray<ServiceTier> => {
  const tiers = new Set<ServiceTier>()
  const add = (value: unknown) => {
    if (value === "priority" || value === "fast") tiers.add(SERVICE_TIER.fast)
    else if (value === "ultrafast") tiers.add(SERVICE_TIER.ultrafast)
  }
  if (Array.isArray(raw.service_tiers)) {
    for (const entry of raw.service_tiers) {
      if (Predicate.isObject(entry)) add(entry.id)
      else add(entry)
    }
  }
  if (tiers.size === 0 && Array.isArray(raw.additional_speed_tiers)) {
    for (const entry of raw.additional_speed_tiers) add(entry)
  }
  if (tiers.size === 0) return []
  return [
    SERVICE_TIER.standard,
    ...(tiers.has(SERVICE_TIER.fast) ? [SERVICE_TIER.fast] : []),
    ...(tiers.has(SERVICE_TIER.ultrafast) ? [SERVICE_TIER.ultrafast] : [])
  ]
}

const SUPPORTED_CODEX_EFFORTS: ReadonlySet<string> = new Set(
  Object.values(REASONING_EFFORT).filter((effort) => effort !== REASONING_EFFORT.ultra)
)

const decodeCatalog = (payload: unknown): ReadonlyArray<CatalogModel> => {
  if (!Predicate.isObject(payload) || !Array.isArray(payload.models))
    throw new Error("Invalid Codex model catalog")
  const seen = new Set<string>()
  const models: Array<CatalogModel> = []
  for (const raw of payload.models) {
    if (!Predicate.isObject(raw)) throw new Error("Invalid Codex model catalog entry")
    if (raw.visibility !== "list") continue
    let contextWindow: number | null = null
    if (positiveInt(raw.context_window)) contextWindow = raw.context_window
    else if (positiveInt(raw.max_context_window)) contextWindow = raw.max_context_window
    if (
      !nonEmpty(raw.slug) ||
      contextWindow === null ||
      !Array.isArray(raw.supported_reasoning_levels)
    ) {
      throw new Error("Invalid Codex model catalog entry")
    }
    if (seen.has(raw.slug)) throw new Error("Duplicate Codex model")
    seen.add(raw.slug)
    const efforts = raw.supported_reasoning_levels
      .flatMap((level) =>
        Predicate.isObject(level) && nonEmpty(level.effort) ? [level.effort] : []
      )
      .filter(
        (effort, index, all) => all.indexOf(effort) === index && SUPPORTED_CODEX_EFFORTS.has(effort)
      )
    const advertisedDefault =
      nonEmpty(raw.default_reasoning_level) && efforts.includes(raw.default_reasoning_level)
        ? raw.default_reasoning_level
        : null
    models.push({
      slug: raw.slug,
      name: nonEmpty(raw.display_name) ? raw.display_name : raw.slug,
      contextWindow,
      efforts,
      defaultEffort:
        advertisedDefault ?? (efforts.includes("medium") ? "medium" : (efforts[0] ?? null)),
      serviceTiers: codexServiceTiers(raw),
      priority:
        Number.isSafeInteger(raw.priority) && typeof raw.priority === "number"
          ? raw.priority
          : Number.MAX_SAFE_INTEGER
    })
  }
  return models.sort((left, right) => left.priority - right.priority)
}

const codexClientHeaders = (
  appVersion: string | undefined,
  clientVersion: string
): Readonly<Record<string, string>> => ({
  originator: "arden",
  version: clientVersion,
  "user-agent": `Arden/${appVersion ?? "development"} (${process.platform} ${release()}; ${process.arch})`
})

const requestHeaders = (
  credential: OpenAiCredentialSnapshot,
  appVersion: string | undefined,
  clientVersion: string
): Readonly<Record<string, string>> => ({
  ...codexClientHeaders(appVersion, clientVersion),
  ...credential.headers,
  authorization: `Bearer ${credential.accessToken}`
})

const fetchLiveCatalog = async (
  options: OpenAiCodexRuntimeOptions,
  baseUrl: string,
  clientVersion: string
): Promise<ReadonlyArray<CatalogModel>> => {
  const timeoutMs = options.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS
  const httpGet = options.httpGet ?? nodeHttpGet
  const url = new URL(`${baseUrl}/models`)
  url.searchParams.set("client_version", clientVersion)
  let credential = options.initialCredential
  let response = await startupGet(
    httpGet,
    url.href,
    requestHeaders(credential, options.appVersion, clientVersion),
    timeoutMs
  )
  if (response.status === 403) throw new CodexAuthenticationError()
  if (response.status === 401) {
    try {
      credential = await options.credentials.get({
        signal: AbortSignal.timeout(timeoutMs),
        forceRefresh: true
      })
      if (!nonEmpty(credential?.accessToken)) throw new Error("Invalid credential")
    } catch {
      throw new CodexAuthenticationError()
    }
    response = await startupGet(
      httpGet,
      url.href,
      requestHeaders(credential, options.appVersion, clientVersion),
      timeoutMs
    )
    if (response.status === 401 || response.status === 403) throw new CodexAuthenticationError()
  }
  if (!response.ok) throw new Error("Codex model catalog request failed")
  return decodeCatalog(await parseJsonBody(response))
}

const sendSignedIn = async (
  options: OpenAiCodexRuntimeOptions,
  target: {
    readonly baseUrl: string
    readonly clientVersion: string
    readonly path: string
    readonly signal: AbortSignal
  },
  send: (url: string, headers: Readonly<Record<string, string>>) => Promise<Response>
): Promise<Response> => {
  const url = `${target.baseUrl.replace(/\/codex$/, "")}/${target.path}`
  const attempt = async (forceRefresh: boolean) => {
    const credential = await options.credentials.get({ signal: target.signal, forceRefresh })
    return send(url, requestHeaders(credential, options.appVersion, target.clientVersion))
  }
  const response = await attempt(false)
  return response.status === 401 ? attempt(true) : response
}

const modelId = (slug: string): string => `${CODEX_MODEL_PREFIX}${slug}`

const makeHost = (catalog: ReadonlyArray<CatalogModel>): ModelHost => {
  const models = catalog.map((model) => ({
    id: modelId(model.slug),
    name: model.name,
    provider: PROVIDER,
    reasoningEfforts: [...model.efforts],
    ...(model.serviceTiers.length === 0 ? {} : { serviceTiers: [...model.serviceTiers] }),
    context: {
      hardLimit: model.contextWindow,
      compactionTrigger: Math.floor(model.contextWindow * 0.76)
    }
  }))
  const ids = new Set(models.map((model) => model.id))
  const first = models[0]?.id ?? null
  const pick = (slugs: ReadonlyArray<string>): string | null =>
    slugs.map(modelId).find((id) => ids.has(id)) ?? first
  const chat = pick(CHAT_MODEL_PREFERENCE)
  const background = pick(BACKGROUND_MODEL_PREFERENCE)
  const small = pick(HELPER_MODEL_PREFERENCE)
  const chatModel = chat === null ? undefined : models.find((model) => model.id === chat)
  const chatServiceTier: ElevatedServiceTier | null =
    chatModel?.serviceTiers?.includes(ELEVATED_SERVICE_TIER.fast) === true
      ? ELEVATED_SERVICE_TIER.fast
      : null
  return {
    models,
    defaults: {
      chatModelId: chat,
      reasoningEfforts: Object.fromEntries(
        catalog.flatMap((m) =>
          m.defaultEffort === null ? [] : [[modelId(m.slug), m.defaultEffort]]
        )
      ),
      ...(chat !== null && chatServiceTier !== null
        ? { serviceTiers: { [chat]: chatServiceTier } }
        : {}),
      roles: {
        background: { modelId: background, reasoningEffort: null, serviceTier: null },
        helper: { modelId: small, reasoningEffort: null, serviceTier: null },
        aside: { modelId: chat, reasoningEffort: null, serviceTier: chatServiceTier }
      }
    }
  }
}

export const makeOpenAiCodexRuntime = async (
  options: OpenAiCodexRuntimeOptions
): Promise<OpenAiCodexRuntime | null> => {
  const credentials = withCodexResidencyCredentials(options.credentials)
  const initialCredential = withCodexResidencyHeader(options.initialCredential)
  const runtimeOptions: OpenAiCodexRuntimeOptions = {
    ...options,
    credentials,
    initialCredential
  }
  const baseUrl = (options.baseUrl ?? CODEX_BASE_URL).replace(/\/+$/, "")
  const httpGet = options.httpGet ?? nodeHttpGet
  const timeoutMs = options.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS
  const retainUsageAttribution = options.retainUsageAttribution === true
  const resolveVersion =
    options.resolveClientVersion ??
    (() =>
      resolveCodexClientVersion({
        startupGet: (url) => startupGet(httpGet, url, undefined, timeoutMs),
        ...(options.versionCachePath === undefined
          ? {}
          : { fallbackCachePath: options.versionCachePath })
      }))
  let clientVersion: string | undefined
  const planLimits = makeCodexPlanLimits(async (signal) => {
    const response = await sendSignedIn(
      runtimeOptions,
      {
        baseUrl,
        clientVersion: clientVersion ?? (await resolveVersion()),
        path: "wham/usage",
        signal
      },
      (url, headers) => httpGet(url, { headers, signal })
    )
    if (!response.ok) throw new Error(`Codex usage request failed (HTTP ${response.status})`)
    return parseJsonBody(response)
  })
  const baseFetch = options.fetch ?? globalThis.fetch
  const trackedFetch = withZstdResponsesFetch(planLimits.observingFetch(baseFetch))
  const discover = async (snapshot: OpenAiCredentialSnapshot) => {
    const version = await resolveVersion()
    clientVersion = version
    const catalog = await fetchLiveCatalog(
      { ...runtimeOptions, initialCredential: withCodexResidencyHeader(snapshot) },
      baseUrl,
      version
    )
    if (catalog.length === 0) throw new Error("Codex returned no visible models")
    return {
      modelHost: makeHost(catalog),
      approvalReview: makeCodexApprovalReview({
        baseUrl,
        providerId: PROVIDER_ID,
        credentials,
        modelPrefix: CODEX_MODEL_PREFIX,
        headers: codexClientHeaders(options.appVersion, version),
        fetch: trackedFetch
      }),
      provider: makeOpenAiResponsesProvider({
        baseUrl,
        providerId: PROVIDER_ID,
        credentials,
        modelPrefix: CODEX_MODEL_PREFIX,
        headers: codexClientHeaders(options.appVersion, version),
        websocketHeaders: CODEX_WEBSOCKET_HEADERS,
        websocketPool: CODEX_WEBSOCKET_POOL_OPTIONS,
        requestHeaders: (request) =>
          codexRequestHeaders(request, {
            modelPrefix: CODEX_MODEL_PREFIX,
            retainUsageAttribution
          }),
        instructionsPlacement: "input_developer",
        fetch: trackedFetch,
        transport: () => "websocket",
        observeWebSocketHeaders: planLimits.observeHeaders,
        observeWebSocketEvent: planLimits.observeEvent,
        capabilities: () => ({
          agentMessages: "native",
          asyncTools: "message",
          steering: "boundary",
          hostedTools: ["web_search"],
          structuredOutput: "native",
          toolSearch: "client",
          imageInput: { limits: OPENAI_IMAGE_INPUT }
        }),
        omitMaxOutputTokens: true,
        cacheScopeHeader: CODEX_SESSION_HEADER,
        turnStateHeader: CODEX_TURN_STATE_HEADER
      })
    }
  }
  const initial = await discover(initialCredential).catch((error: unknown) => {
    if (error instanceof CodexAuthenticationError) return null
    throw error
  })
  if (initial === null) return null
  let current = initial
  let pending: Promise<ModelHost> | undefined
  return {
    modelHost: initial.modelHost,
    approvalReview: {
      modelId: initial.approvalReview.modelId,
      complete: (input) => current.approvalReview.complete(input)
    },
    planLimits: {
      latest: planLimits.latest,
      history: planLimits.history,
      refresh: planLimits.refresh,
      onReading: planLimits.onReading
    },
    transcription: {
      transcribe: async (audio, signal) => {
        const version = clientVersion ?? (await resolveVersion())
        const extension = audio.mediaType.split(/[/;]/)[1] ?? "webm"
        const response = await retrying(async () => {
          const answer = await sendSignedIn(
            runtimeOptions,
            { baseUrl, clientVersion: version, path: "transcribe", signal },
            (url, headers) => {
              const form = new FormData()
              form.append(
                "file",
                new Blob([audio.bytes], { type: audio.mediaType }),
                `arden.${extension}`
              )
              return nodeHttp(
                postRequest(url).pipe(setHeaders(headers), bodyFormData(form)),
                signal
              )
            }
          )
          if (answer.ok) return answer
          throw new HttpStatusError(`Transcription failed (HTTP ${answer.status})`, {
            status: answer.status,
            ...retryAfterHints(answer.headers),
            code: "provider_unavailable"
          })
        }, signal)
        const body: unknown = await parseJsonBody(response)
        if (!Predicate.hasProperty(body, "text") || typeof body.text !== "string")
          throw new Error("Transcription returned no text")
        return body.text
      }
    },
    provider: {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: (model) => resolveModelCapabilities({ provider: current.provider, model }),
      openSession: () =>
        current.provider.openSession?.() ?? {
          stream: current.provider.stream,
          close: () => undefined
        },
      stream: (request) => current.provider.stream(request)
    },
    refreshModelHost: () => {
      pending ??= credentials
        .get({ signal: AbortSignal.timeout(options.catalogTimeoutMs ?? CATALOG_TIMEOUT_MS) })
        .then(discover)
        .then((next) => {
          current = next
          return next.modelHost
        })
        .finally(() => {
          pending = undefined
        })
      return pending
    }
  }
}
