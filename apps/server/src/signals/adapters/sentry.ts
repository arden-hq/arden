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

const SENTRY_ACCOUNT = "sentry"
const DEFAULT_SENTRY_BASE_URL = "https://sentry.io"
const REQUEST_TIMEOUT_MS = 15_000
const MAX_ORGS = 5

const opt = Schema.optionalKey
const nullStr = Schema.NullOr(Schema.String)

const SentryOrgSchema = Schema.Struct({
  slug: Schema.String,
  name: opt(nullStr)
})

const SentryIssueSchema = Schema.Struct({
  id: Schema.String,
  shortId: opt(nullStr),
  title: Schema.String,
  culprit: opt(nullStr),
  permalink: opt(nullStr),
  level: opt(nullStr),
  status: opt(nullStr),
  count: opt(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  userCount: opt(Schema.NullOr(Schema.Number)),
  firstSeen: opt(nullStr),
  lastSeen: Schema.String,
  project: opt(
    Schema.NullOr(
      Schema.Struct({
        id: opt(nullStr),
        slug: Schema.String,
        name: opt(nullStr)
      })
    )
  ),
  metadata: opt(
    Schema.NullOr(
      Schema.Struct({
        type: opt(nullStr),
        value: opt(nullStr)
      })
    )
  )
})

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/u, "")

const later = (left: string, right: string): boolean => Date.parse(left) > Date.parse(right)

const parseResetMs = (headers: Headers, nowMs: number): number | undefined => {
  const retryAfter = parseRetryAfter(retryAfterHints(headers), nowMs)
  if (retryAfter !== undefined) return retryAfter
  const raw = headers.get("x-sentry-rate-limit-reset") ?? headers.get("x-ratelimit-reset")
  if (raw === null) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const resetAtMs = value > 1e12 ? value : value * 1_000
  return Math.max(0, resetAtMs - nowMs)
}

const pollAfterFromHeaders = (headers: Headers, nowMs: number): string | undefined => {
  const remaining = headers.get("x-sentry-rate-limit-remaining")
  if (remaining !== "0") return undefined
  const resetMs = parseResetMs(headers, nowMs)
  return resetMs === undefined ? undefined : iso(nowMs + resetMs)
}

const classifySentryResponseError = (response: Response, nowMs: number): SignalFetchError => {
  if (response.status === 401) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.sentry,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Sentry authorization expired. Reconnect Sentry in Settings."
    })
  }
  if (response.status === 403) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.sentry,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage: "Sentry authorization does not allow reading issues."
    })
  }
  if (response.status === 429) {
    const retryAfterMs = parseResetMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.sentry,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: "Sentry rate limit reached (HTTP 429).",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  return new SignalFetchError({
    source: SIGNAL_SOURCE.sentry,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `Sentry answered ${response.status} for issues`
  })
}

export const fetchSentryIssues = Effect.fn("Signals.fetchSentry")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const baseUrl = stripTrailingSlash(input.baseUrl ?? DEFAULT_SENTRY_BASE_URL)
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)
  const nowIso = DateTime.formatIso(now)

  const getJson = Effect.fnUntraced(function* <S extends Schema.Top>(url: string, schema: S) {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetcher(url, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden"
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        }),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.sentry,
          kind:
            cause instanceof Error && cause.name === "TimeoutError"
              ? SIGNAL_ERROR_KIND.timeout
              : SIGNAL_ERROR_KIND.network,
          publicMessage: "Sentry could not be reached",
          cause
        })
    })
    if (!response.ok) return yield* classifySentryResponseError(response, nowMs)
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.sentry,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "Sentry sent invalid JSON",
          cause
        })
    })
    const decoded = yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.sentry,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "Sentry sent unexpected issue data",
            cause
          })
      )
    )
    return { decoded, headers: response.headers }
  })

  const { decoded: orgs, headers: orgHeaders } = yield* getJson(
    `${baseUrl}/api/0/organizations/`,
    Schema.Array(SentryOrgSchema)
  )
  const boundedOrgs = orgs.slice(0, MAX_ORGS)
  let pollAfter = pollAfterFromHeaders(orgHeaders, nowMs)

  if (input.baseline === true) {
    let newest: string | undefined
    for (const org of boundedOrgs) {
      const query = new URLSearchParams({
        query: "is:unresolved",
        sort: "date",
        limit: "1"
      })
      const { decoded: issues, headers } = yield* getJson(
        `${baseUrl}/api/0/organizations/${encodeURIComponent(org.slug)}/issues/?${query}`,
        Schema.Array(SentryIssueSchema)
      )
      const nextPollAfter = pollAfterFromHeaders(headers, nowMs)
      if (nextPollAfter !== undefined) pollAfter = nextPollAfter
      const top = issues[0]
      if (top !== undefined && (newest === undefined || later(top.lastSeen, newest))) {
        newest = top.lastSeen
      }
    }
    const head = newest ?? nowIso
    return {
      cursor: head,
      since: head,
      pollAfter,
      items: []
    }
  }

  const cutoff = input.since ?? input.cursor ?? nowIso
  const collected: Array<{
    readonly orgSlug: string
    readonly issue: typeof SentryIssueSchema.Type
  }> = []

  for (const org of boundedOrgs) {
    const query = new URLSearchParams({
      query: "is:unresolved",
      sort: "date",
      limit: "25"
    })
    const { decoded: issues, headers } = yield* getJson(
      `${baseUrl}/api/0/organizations/${encodeURIComponent(org.slug)}/issues/?${query}`,
      Schema.Array(SentryIssueSchema)
    )
    const nextPollAfter = pollAfterFromHeaders(headers, nowMs)
    if (nextPollAfter !== undefined) pollAfter = nextPollAfter
    for (const issue of issues) {
      if (!later(issue.lastSeen, cutoff)) continue
      collected.push({ orgSlug: org.slug, issue })
    }
  }

  const nextSince = collected.reduce(
    (newest, entry) => (later(entry.issue.lastSeen, newest) ? entry.issue.lastSeen : newest),
    cutoff
  )

  const items: ReadonlyArray<FetchedConnectionItem> = collected.map(({ orgSlug, issue }) => {
    const projectSlug = issue.project?.slug ?? issue.project?.name ?? orgSlug
    const shortId = issue.shortId ?? undefined
    const level = issue.level ?? undefined
    const permalink = issue.permalink ?? undefined
    const title = shortId === undefined ? issue.title : `${shortId}: ${issue.title}`
    const detailText = issue.metadata?.value ?? issue.culprit ?? ""
    const countText = issue.count == null ? undefined : `${String(issue.count)} events`
    const usersText = issue.userCount == null ? undefined : `${issue.userCount} users`
    const stats = [countText, usersText].filter((part): part is string => part !== undefined)
    const snippetParts = [
      ...(level === undefined ? [] : [`[${level}]`]),
      ...(detailText.trim() === "" ? [] : [detailText.trim()]),
      ...(stats.length === 0 ? [] : [`(${stats.join(", ")})`])
    ]
    return {
      source: "sentry",
      account: SENTRY_ACCOUNT,
      externalId: `${issue.id}@${issue.lastSeen}`,
      threadKey: shortId ?? `issue:${issue.id}`,
      title: clipLine(redactText(title, 300), 300),
      sender: clipLine(projectSlug, 200),
      receivedAt: issue.lastSeen,
      snippet: clipLine(redactText(snippetParts.join(" ") || "Unresolved Sentry issue.", 280), 280),
      detail: {
        organization: orgSlug,
        project: projectSlug,
        ...(permalink === undefined || permalink === "" ? {} : { url: permalink }),
        ...(level === undefined ? {} : { level }),
        ...(shortId === undefined ? {} : { short_id: shortId }),
        ...(issue.count == null ? {} : { count: String(issue.count) })
      }
    }
  })

  return {
    cursor: nextSince,
    since: nextSince,
    pollAfter,
    items
  }
})

const readSentryToken = (mcp: {
  readonly presetAccessToken: (presetId: "sentry") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("sentry").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.sentry,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "Sentry token could not be read",
          cause
        })
    )
  )

export const makeSentrySignalAdapter = (options?: {
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): SignalSourceAdapter<"sentry"> => ({
  source: "sentry",
  eventType: "sentry.received",
  policy: {
    transport: "remote",
    baseIntervalMs: 120_000,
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
        server.preset.id === MCP_PRESET_ID.sentry &&
        server.enabled &&
        server.status === MCP_CONNECTION_STATUS.connected
    ),
  listTargets: Effect.fn("Signals.sentry.listTargets")(function* (deps) {
    const access = yield* readSentryToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: SENTRY_ACCOUNT,
            cursorAccount: SENTRY_ACCOUNT,
            label: access.account ?? "Sentry"
          }
        ]
  }),
  baseline: Effect.fn("Signals.sentry.baseline")(function* (deps) {
    const access = yield* readSentryToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.sentry,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Sentry is not connected"
      })
    }
    return yield* fetchSentryIssues({
      token: access.token,
      cursor: undefined,
      since: undefined,
      baseline: true,
      ...(options?.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      fetch: options?.fetch ?? deps.fetch
    })
  }),
  poll: Effect.fn("Signals.sentry.poll")(function* (deps, _target, cursor) {
    const access = yield* readSentryToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.sentry,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Sentry is not connected"
      })
    }
    return yield* fetchSentryIssues({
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
    const level = typeof row.detail?.["level"] === "string" ? row.detail["level"] : undefined
    const organization =
      typeof row.detail?.["organization"] === "string" ? row.detail["organization"] : undefined
    const itemFields = {
      ...(url === undefined ? {} : { url }),
      ...(level === undefined ? {} : { level }),
      ...(organization === undefined ? {} : { organization })
    }
    return standardItemTriggerEvent(
      "sentry.received",
      row,
      item,
      Object.keys(itemFields).length === 0 ? undefined : { itemFields }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.sentry,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.sentry,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined
      ? "Read the stored preview with connection_item_read, or inspect it with Sentry's MCP tools."
      : `Open the issue in Sentry at ${url}, read the stored preview with connection_item_read, or inspect it with Sentry's MCP tools.`
  },
  sourceListingHint: "recent Sentry issues with connection_items_state()"
})

export const sentrySignalAdapter: SignalSourceAdapter<"sentry"> = makeSentrySignalAdapter()
