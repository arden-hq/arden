import { parseJsonBody } from "@arden-hq/protocol/common"
import { MCP_CONNECTION_STATUS, MCP_PRESET_ID } from "@arden-hq/protocol/mcp"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { parseRetryAfter, retryAfterHints } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Option, Schema } from "effect"
import { connectionItemUrl } from "../../persistence/connections/item-url.js"
import type { FetchedConnectionItem } from "../../persistence/connections/store.js"
import { iso } from "../../runtime/clock.js"
import {
  redactText,
  SignalFetchError,
  standardItemTriggerEvent,
  type SignalFetchOutcome,
  type SignalSourceAdapter
} from "../adapter.js"

const VERCEL_ACCOUNT = "vercel"
const DEFAULT_VERCEL_BASE_URL = "https://api.vercel.com"
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 10
const LOOKBACK_MS = 60 * 60_000
const IN_FLIGHT_MAX_AGE_MS = 24 * 60 * 60_000
const MAX_SEEN_IDS = 500
const ACTIONABLE_STATES = new Set(["ERROR", "READY"])
const TERMINAL_STATES = new Set(["ERROR", "READY", "CANCELED"])

const opt = Schema.optionalKey
const nullStr = Schema.NullOr(Schema.String)

const VercelDeploymentSchema = Schema.Struct({
  uid: Schema.String,
  name: Schema.String,
  url: opt(nullStr),
  inspectorUrl: opt(nullStr),
  state: opt(nullStr),
  readyState: opt(nullStr),
  target: opt(nullStr),
  created: Schema.Number,
  ready: opt(Schema.NullOr(Schema.Number)),
  creator: opt(
    Schema.NullOr(
      Schema.Struct({
        username: opt(nullStr),
        email: opt(nullStr)
      })
    )
  ),
  meta: opt(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))
})

const VercelDeploymentsResponseSchema = Schema.Struct({
  deployments: Schema.Array(VercelDeploymentSchema),
  pagination: opt(
    Schema.NullOr(
      Schema.Struct({
        count: opt(Schema.Number),
        next: opt(Schema.NullOr(Schema.Number)),
        prev: opt(Schema.NullOr(Schema.Number))
      })
    )
  )
})

const VercelInFlightSchema = Schema.Struct({
  uid: Schema.String,
  created: Schema.Number
})

const VercelCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    watermarkMs: Schema.Number,
    seenIds: opt(Schema.Array(Schema.String)),
    inFlight: opt(Schema.Array(VercelInFlightSchema)),
    until: opt(Schema.Number),
    pendingWatermarkMs: opt(Schema.Number)
  })
)

interface VercelCursor {
  readonly watermarkMs: number
  readonly seenIds: ReadonlyArray<string>
  readonly inFlight: ReadonlyArray<{ readonly uid: string; readonly created: number }>
  readonly until: number | undefined
  readonly pendingWatermarkMs: number | undefined
}

const parseVercelCursor = (
  raw: string | undefined,
  since: string | undefined,
  fallbackMs: number
): VercelCursor => {
  if (raw !== undefined && raw.trim() !== "") {
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(VercelCursorSchema)(raw))
    if (decoded !== undefined) {
      return {
        watermarkMs: decoded.watermarkMs,
        seenIds: decoded.seenIds ?? [],
        inFlight: decoded.inFlight ?? [],
        until: decoded.until,
        pendingWatermarkMs: decoded.pendingWatermarkMs
      }
    }
    const numeric = Number(raw)
    if (Number.isFinite(numeric) && numeric > 0) {
      return {
        watermarkMs: numeric,
        seenIds: [],
        inFlight: [],
        until: undefined,
        pendingWatermarkMs: undefined
      }
    }
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) {
      return {
        watermarkMs: parsed,
        seenIds: [],
        inFlight: [],
        until: undefined,
        pendingWatermarkMs: undefined
      }
    }
  }
  if (since !== undefined) {
    const parsed = Date.parse(since)
    if (Number.isFinite(parsed)) {
      return {
        watermarkMs: parsed,
        seenIds: [],
        inFlight: [],
        until: undefined,
        pendingWatermarkMs: undefined
      }
    }
  }
  return {
    watermarkMs: fallbackMs,
    seenIds: [],
    inFlight: [],
    until: undefined,
    pendingWatermarkMs: undefined
  }
}

const serializeVercelCursor = (cursor: VercelCursor): string =>
  JSON.stringify({
    watermarkMs: cursor.watermarkMs,
    ...(cursor.seenIds.length === 0 ? {} : { seenIds: cursor.seenIds.slice(-MAX_SEEN_IDS) }),
    ...(cursor.inFlight.length === 0 ? {} : { inFlight: cursor.inFlight }),
    ...(cursor.until === undefined ? {} : { until: cursor.until }),
    ...(cursor.pendingWatermarkMs === undefined
      ? {}
      : { pendingWatermarkMs: cursor.pendingWatermarkMs })
  })

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/u, "")

const deploymentStateOf = (deployment: typeof VercelDeploymentSchema.Type): string =>
  (deployment.state ?? deployment.readyState ?? "").toUpperCase()

const deploymentTimestampMs = (deployment: typeof VercelDeploymentSchema.Type): number =>
  deployment.ready != null && Number.isFinite(deployment.ready)
    ? Math.max(deployment.created, deployment.ready)
    : deployment.created

const normalizeDeploymentUrl = (raw: string | null | undefined): string | undefined => {
  if (raw == null) return undefined
  const trimmed = raw.trim()
  if (trimmed === "") return undefined
  return /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`
}

const parseResetMs = (headers: Headers, nowMs: number): number | undefined => {
  const retryAfter = parseRetryAfter(retryAfterHints(headers), nowMs)
  if (retryAfter !== undefined) return retryAfter
  const raw = headers.get("x-ratelimit-reset")
  if (raw === null) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const resetAtMs = value > 1e12 ? value : value * 1_000
  return Math.max(0, resetAtMs - nowMs)
}

const pollAfterFromHeaders = (headers: Headers, nowMs: number): string | undefined => {
  const remaining = headers.get("x-ratelimit-remaining")
  if (remaining !== "0") return undefined
  const resetMs = parseResetMs(headers, nowMs)
  return resetMs === undefined ? undefined : iso(nowMs + resetMs)
}

const classifyVercelResponseError = (response: Response, nowMs: number): SignalFetchError => {
  if (response.status === 401) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.vercel,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Vercel authorization expired. Reconnect Vercel in Settings."
    })
  }
  if (response.status === 403) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.vercel,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage: "Vercel authorization does not allow reading deployments."
    })
  }
  if (response.status === 429) {
    const retryAfterMs = parseResetMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.vercel,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: "Vercel rate limit reached (HTTP 429).",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  const retryAfterMs = response.status >= 500 ? parseResetMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.vercel,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `Vercel answered ${response.status} for deployments`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
}

const metaString = (
  meta: Readonly<Record<string, unknown>> | null | undefined,
  keys: ReadonlyArray<string>
): string | undefined => {
  if (meta == null) return undefined
  for (const key of keys) {
    const value = meta[key]
    if (typeof value === "string" && value.trim() !== "") return value.trim()
  }
  return undefined
}

export const fetchVercelDeployments = Effect.fn("Signals.fetchVercel")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly maxPages?: number
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const baseUrl = stripTrailingSlash(input.baseUrl ?? DEFAULT_VERCEL_BASE_URL)
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)

  const fetchPage = Effect.fnUntraced(function* (params: {
    readonly sinceMs?: number
    readonly untilMs?: number
  }) {
    const query = new URLSearchParams({
      limit: "25",
      ...(params.sinceMs === undefined ? {} : { since: String(params.sinceMs) }),
      ...(params.untilMs === undefined ? {} : { until: String(params.untilMs) })
    })
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetcher(`${baseUrl}/v6/deployments?${query}`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden"
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        }),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.vercel,
          kind:
            cause instanceof Error && cause.name === "TimeoutError"
              ? SIGNAL_ERROR_KIND.timeout
              : SIGNAL_ERROR_KIND.network,
          publicMessage: "Vercel could not be reached",
          cause
        })
    })
    if (!response.ok) return yield* classifyVercelResponseError(response, nowMs)
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.vercel,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "Vercel sent invalid JSON",
          cause
        })
    })
    const decoded = yield* Schema.decodeUnknownEffect(VercelDeploymentsResponseSchema)(body).pipe(
      Effect.mapError(
        (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.vercel,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "Vercel sent unexpected deployment data",
            cause
          })
      )
    )
    return { decoded, pollAfter: pollAfterFromHeaders(response.headers, nowMs) }
  })

  if (input.baseline === true) {
    const { decoded, pollAfter } = yield* fetchPage({})
    const headMs = decoded.deployments.reduce(
      (max, deployment) => Math.max(max, deploymentTimestampMs(deployment)),
      0
    )
    const baselineMs = headMs > 0 ? headMs : nowMs
    const seenIds: Array<string> = []
    const inFlight: Array<{ readonly uid: string; readonly created: number }> = []
    for (const deployment of decoded.deployments) {
      const state = deploymentStateOf(deployment)
      if (TERMINAL_STATES.has(state)) {
        seenIds.push(`${deployment.uid}@${state}`)
      } else {
        inFlight.push({ uid: deployment.uid, created: deployment.created })
      }
    }
    return {
      cursor: serializeVercelCursor({
        watermarkMs: baselineMs,
        seenIds,
        inFlight,
        until: undefined,
        pendingWatermarkMs: undefined
      }),
      since: iso(baselineMs),
      pollAfter,
      items: []
    }
  }

  const parsedCursor = parseVercelCursor(input.cursor, input.since, nowMs)
  const activeInFlight = parsedCursor.inFlight.filter(
    (entry) => nowMs - entry.created <= IN_FLIGHT_MAX_AGE_MS
  )
  const oldestInFlight = activeInFlight.reduce<number | undefined>(
    (min, entry) => (min === undefined ? entry.created : Math.min(min, entry.created)),
    undefined
  )
  const lookbackStart = Math.max(0, parsedCursor.watermarkMs - LOOKBACK_MS)
  const sinceMs =
    oldestInFlight === undefined
      ? lookbackStart
      : Math.min(lookbackStart, Math.max(0, oldestInFlight - 1))

  const allDeployments: Array<typeof VercelDeploymentSchema.Type> = []
  let pollAfter: string | undefined
  let untilMs: number | undefined = parsedCursor.until
  let hasMorePages = false

  for (let page = 0; page < maxPages; page += 1) {
    const result = yield* fetchPage({
      sinceMs,
      ...(untilMs === undefined ? {} : { untilMs })
    })
    if (result.pollAfter !== undefined) pollAfter = result.pollAfter
    allDeployments.push(...result.decoded.deployments)
    const nextCursor = result.decoded.pagination?.next ?? undefined
    if (
      nextCursor === undefined ||
      nextCursor <= sinceMs ||
      result.decoded.deployments.length === 0
    ) {
      hasMorePages = false
      untilMs = undefined
      break
    }
    untilMs = nextCursor
    hasMorePages = true
  }

  const seenSet = new Set(parsedCursor.seenIds)
  const previouslyInFlight = new Set(activeInFlight.map((entry) => entry.uid))
  const nextInFlight = new Map<string, number>(
    activeInFlight.map((entry) => [entry.uid, entry.created])
  )
  const actionable: Array<typeof VercelDeploymentSchema.Type> = []
  let pendingWatermarkMs = parsedCursor.pendingWatermarkMs ?? parsedCursor.watermarkMs

  for (const deployment of allDeployments) {
    const state = deploymentStateOf(deployment)
    const key = `${deployment.uid}@${state}`
    const eventMs = deploymentTimestampMs(deployment)
    if (ACTIONABLE_STATES.has(state)) {
      nextInFlight.delete(deployment.uid)
      if (
        !seenSet.has(key) &&
        (previouslyInFlight.has(deployment.uid) ||
          eventMs > parsedCursor.watermarkMs ||
          deployment.created > parsedCursor.watermarkMs)
      ) {
        seenSet.add(key)
        actionable.push(deployment)
        pendingWatermarkMs = Math.max(pendingWatermarkMs, eventMs)
      }
      continue
    }
    if (TERMINAL_STATES.has(state)) {
      nextInFlight.delete(deployment.uid)
      seenSet.add(key)
      continue
    }
    nextInFlight.set(deployment.uid, deployment.created)
  }

  const items: ReadonlyArray<FetchedConnectionItem> = actionable.map((deployment) => {
    const state = deploymentStateOf(deployment)
    const target = deployment.target ?? "preview"
    const eventMs = deploymentTimestampMs(deployment)
    const deploymentUrl = normalizeDeploymentUrl(deployment.url)
    const inspectorUrl = normalizeDeploymentUrl(deployment.inspectorUrl)
    const primaryUrl =
      state === "ERROR" ? (inspectorUrl ?? deploymentUrl) : (deploymentUrl ?? inspectorUrl)
    const commitMessage = metaString(deployment.meta, [
      "githubCommitMessage",
      "gitlabCommitMessage",
      "bitbucketCommitMessage"
    ])
    const branch = metaString(deployment.meta, [
      "githubCommitRef",
      "gitlabCommitRef",
      "bitbucketCommitRef"
    ])
    const creator = deployment.creator?.username ?? deployment.creator?.email ?? undefined
    const stateWord = state === "ERROR" ? "failed" : "ready"
    const title = `${deployment.name} (${target}) ${stateWord}${branch === undefined ? "" : ` on ${branch}`}`
    const snippetParts = [
      `Deployment ${state} for ${target}`,
      ...(creator === undefined ? [] : [`by ${creator}`]),
      ...(commitMessage === undefined ? [] : [`— ${commitMessage}`])
    ]
    return {
      source: "vercel",
      account: VERCEL_ACCOUNT,
      externalId: `${deployment.uid}@${state}`,
      threadKey: deployment.uid,
      title: clipLine(redactText(title, 300), 300),
      sender: clipLine(deployment.name, 200),
      receivedAt: iso(eventMs),
      snippet: clipLine(redactText(snippetParts.join(" "), 280), 280),
      detail: {
        state,
        target,
        ...(primaryUrl === undefined ? {} : { url: primaryUrl }),
        ...(deploymentUrl === undefined ? {} : { deployment_url: deploymentUrl }),
        ...(inspectorUrl === undefined ? {} : { inspector_url: inspectorUrl }),
        ...(branch === undefined ? {} : { branch })
      }
    }
  })

  const nextInFlightList = [...nextInFlight.entries()].map(([uid, created]) => ({ uid, created }))
  if (hasMorePages && untilMs !== undefined) {
    return {
      cursor: serializeVercelCursor({
        watermarkMs: parsedCursor.watermarkMs,
        seenIds: [...seenSet],
        inFlight: nextInFlightList,
        until: untilMs,
        pendingWatermarkMs
      }),
      since: iso(parsedCursor.watermarkMs),
      pollAfter,
      items,
      hasMore: true
    }
  }

  return {
    cursor: serializeVercelCursor({
      watermarkMs: pendingWatermarkMs,
      seenIds: [...seenSet],
      inFlight: nextInFlightList,
      until: undefined,
      pendingWatermarkMs: undefined
    }),
    since: iso(pendingWatermarkMs),
    pollAfter,
    items,
    hasMore: false
  }
})

const readVercelToken = (mcp: {
  readonly presetAccessToken: (presetId: "vercel") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth" | "app"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("vercel").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.vercel,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "Vercel token could not be read",
          cause
        })
    )
  )

export const makeVercelSignalAdapter = (options?: {
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): SignalSourceAdapter<"vercel"> => ({
  source: "vercel",
  eventType: "vercel.received",
  policy: {
    transport: "remote",
    baseIntervalMs: 90_000,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    cycleDeadlineMs: 45_000,
    minBackoffMs: 15_000,
    maxBackoffMs: 20 * 60_000,
    jitter: 0.15,
    respectsRetryAfter: true,
    maxTargetConcurrency: 1
  },
  available: ({ mcpServers }) =>
    mcpServers.some(
      (server) =>
        server.preset.kind === "preset" &&
        server.preset.id === MCP_PRESET_ID.vercel &&
        server.enabled &&
        server.status === MCP_CONNECTION_STATUS.connected
    ),
  listTargets: Effect.fn("Signals.vercel.listTargets")(function* (deps) {
    const access = yield* readVercelToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: VERCEL_ACCOUNT,
            cursorAccount: VERCEL_ACCOUNT,
            label: access.account ?? "Vercel"
          }
        ]
  }),
  baseline: Effect.fn("Signals.vercel.baseline")(function* (deps) {
    const access = yield* readVercelToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.vercel,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Vercel is not connected"
      })
    }
    return yield* fetchVercelDeployments({
      token: access.token,
      cursor: undefined,
      since: undefined,
      baseline: true,
      ...(options?.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      fetch: options?.fetch ?? deps.fetch
    })
  }),
  poll: Effect.fn("Signals.vercel.poll")(function* (deps, _target, cursor) {
    const access = yield* readVercelToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.vercel,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Vercel is not connected"
      })
    }
    return yield* fetchVercelDeployments({
      token: access.token,
      cursor: cursor.cursor,
      since: cursor.since,
      ...(options?.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      fetch: options?.fetch ?? deps.fetch
    })
  }),
  toTriggerEvent: (row, item) => {
    const url = connectionItemUrl({
      source: row.source,
      threadKey: row.threadKey,
      detail: row.detail
    })
    const state = typeof row.detail?.["state"] === "string" ? row.detail["state"] : undefined
    const target = typeof row.detail?.["target"] === "string" ? row.detail["target"] : undefined
    const itemFields = {
      ...(url === undefined ? {} : { url }),
      ...(state === undefined ? {} : { state }),
      ...(target === undefined ? {} : { target })
    }
    return standardItemTriggerEvent(
      "vercel.received",
      row,
      item,
      Object.keys(itemFields).length === 0 ? undefined : { itemFields }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.vercel,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.vercel,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined
      ? "Read the stored preview with connection_item_read, or inspect it with Vercel's MCP tools."
      : `Open the deployment in Vercel at ${url}, read the stored preview with connection_item_read, or inspect it with Vercel's MCP tools.`
  },
  sourceListingHint: "recent Vercel deployments with connection_items_state()"
})

export const vercelSignalAdapter: SignalSourceAdapter<"vercel"> = makeVercelSignalAdapter()
