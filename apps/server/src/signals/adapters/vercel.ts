import { parseJsonBody } from "@arden-hq/protocol/common"
import { MCP_CONNECTION_STATUS, MCP_PRESET_ID } from "@arden-hq/protocol/mcp"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { parseRetryAfter, retryAfterHints } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Schema } from "effect"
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
const ACTIONABLE_STATES = new Set(["ERROR", "READY"])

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
  deployments: Schema.Array(VercelDeploymentSchema)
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

const parseCursorMs = (
  cursor: string | undefined,
  since: string | undefined,
  fallbackMs: number
): number => {
  if (cursor !== undefined) {
    const numeric = Number(cursor)
    if (Number.isFinite(numeric) && numeric > 0) return numeric
    const parsed = Date.parse(cursor)
    if (Number.isFinite(parsed)) return parsed
  }
  if (since !== undefined) {
    const parsed = Date.parse(since)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallbackMs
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
  return new SignalFetchError({
    source: SIGNAL_SOURCE.vercel,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `Vercel answered ${response.status} for deployments`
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
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const baseUrl = stripTrailingSlash(input.baseUrl ?? DEFAULT_VERCEL_BASE_URL)
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)

  const cutoffMs = parseCursorMs(input.cursor, input.since, nowMs)
  const query = new URLSearchParams({
    limit: "25",
    ...(input.baseline === true ? {} : { since: String(cutoffMs) })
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
  const pollAfter = pollAfterFromHeaders(response.headers, nowMs)

  if (input.baseline === true) {
    const headMs = decoded.deployments.reduce(
      (max, deployment) => Math.max(max, deploymentTimestampMs(deployment)),
      0
    )
    const baselineMs = headMs > 0 ? headMs : nowMs
    return {
      cursor: String(baselineMs),
      since: iso(baselineMs),
      pollAfter,
      items: []
    }
  }

  const actionable = decoded.deployments.filter((deployment) => {
    const state = deploymentStateOf(deployment)
    return ACTIONABLE_STATES.has(state) && deploymentTimestampMs(deployment) > cutoffMs
  })

  const nextMs = actionable.reduce(
    (max, deployment) => Math.max(max, deploymentTimestampMs(deployment)),
    cutoffMs
  )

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

  return {
    cursor: String(nextMs),
    since: iso(nextMs),
    pollAfter,
    items
  }
})

const readVercelToken = (mcp: {
  readonly presetAccessToken: (presetId: "vercel") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth"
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
