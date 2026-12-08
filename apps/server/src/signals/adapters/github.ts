import { parseJsonBody } from "@arden-hq/protocol/common"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { parseRetryAfter, retryAfterHints } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Option, Schema } from "effect"
import { connectionItemUrl } from "../../persistence/connections/item-url.js"
import {
  CONNECTION_ITEM_KEEP_DAYS,
  type FetchedConnectionItem
} from "../../persistence/connections/store.js"
import {
  redactText,
  SignalFetchError,
  standardItemTriggerEvent,
  type SignalFetchOutcome,
  type SignalSourceAdapter
} from "../adapter.js"

const GITHUB_ACCOUNT = "github"
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 5
const SUBJECT_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)$/

const NotificationSchema = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
  updated_at: Schema.String,
  subject: Schema.Struct({
    title: Schema.String,
    url: Schema.NullOr(Schema.String),
    type: Schema.String
  }),
  repository: Schema.Struct({ full_name: Schema.String })
})

const GitHubCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    etag: Schema.optionalKey(Schema.String),
    lastModified: Schema.optionalKey(Schema.String),
    nextUrl: Schema.optionalKey(Schema.String),
    pendingSince: Schema.optionalKey(Schema.String),
    pendingEtag: Schema.optionalKey(Schema.String),
    pendingLastModified: Schema.optionalKey(Schema.String)
  })
)

interface GitHubCursor {
  readonly etag: string | undefined
  readonly lastModified: string | undefined
  readonly nextUrl: string | undefined
  readonly pendingSince: string | undefined
  readonly pendingEtag: string | undefined
  readonly pendingLastModified: string | undefined
}

const parseGitHubCursor = (raw: string | undefined): GitHubCursor => {
  if (raw === undefined || raw.trim() === "") {
    return {
      etag: undefined,
      lastModified: undefined,
      nextUrl: undefined,
      pendingSince: undefined,
      pendingEtag: undefined,
      pendingLastModified: undefined
    }
  }
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(GitHubCursorSchema)(raw))
  if (decoded !== undefined) {
    return {
      etag: decoded.etag,
      lastModified: decoded.lastModified,
      nextUrl: decoded.nextUrl,
      pendingSince: decoded.pendingSince,
      pendingEtag: decoded.pendingEtag,
      pendingLastModified: decoded.pendingLastModified
    }
  }
  return {
    etag: undefined,
    lastModified: raw,
    nextUrl: undefined,
    pendingSince: undefined,
    pendingEtag: undefined,
    pendingLastModified: undefined
  }
}

const serializeGitHubCursor = (cursor: GitHubCursor): string | undefined =>
  cursor.etag === undefined &&
  cursor.lastModified === undefined &&
  cursor.nextUrl === undefined &&
  cursor.pendingSince === undefined &&
  cursor.pendingEtag === undefined &&
  cursor.pendingLastModified === undefined
    ? undefined
    : JSON.stringify({
        ...(cursor.etag === undefined ? {} : { etag: cursor.etag }),
        ...(cursor.lastModified === undefined ? {} : { lastModified: cursor.lastModified }),
        ...(cursor.nextUrl === undefined ? {} : { nextUrl: cursor.nextUrl }),
        ...(cursor.pendingSince === undefined ? {} : { pendingSince: cursor.pendingSince }),
        ...(cursor.pendingEtag === undefined ? {} : { pendingEtag: cursor.pendingEtag }),
        ...(cursor.pendingLastModified === undefined
          ? {}
          : { pendingLastModified: cursor.pendingLastModified })
      })

const words = (value: string): string =>
  value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ")
const later = (left: string, right: string): boolean => Date.parse(left) > Date.parse(right)
const nextPage = (link: string | null): string | undefined =>
  /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1]

const githubSubjectWebUrl = (
  subjectUrl: string | null,
  subjectType: string
): string | undefined => {
  const match = SUBJECT_URL.exec(subjectUrl ?? "")
  if (match === null) return undefined
  const segment = subjectType === "PullRequest" ? "pull" : "issues"
  return `https://github.com/${match[1]}/${segment}/${match[2]}`
}

const rateLimitRetryAfterMs = (headers: Headers, nowMs: number): number | undefined => {
  const fromRetryAfter = parseRetryAfter(retryAfterHints(headers), nowMs)
  if (fromRetryAfter !== undefined) return fromRetryAfter
  const reset = Number(headers.get("x-ratelimit-reset"))
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1_000 - nowMs)
  return undefined
}

const classifyGitHubResponseError = (
  response: Response,
  tokenSource: "token" | "oauth" | "app",
  nowMs: number
): SignalFetchError => {
  const hasRateLimit =
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.get("retry-after") !== null))
  if (hasRateLimit) {
    const retryAfterMs = rateLimitRetryAfterMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: `GitHub rate limit reached (HTTP ${response.status}).`,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  if (tokenSource === "app" && (response.status === 401 || response.status === 403)) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.unavailable,
      publicMessage: "GitHub notifications require a classic personal access token."
    })
  }
  if (response.status === 401) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "GitHub authorization expired. Sign in again or update your token."
    })
  }
  if (response.status === 403) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage:
        tokenSource === "oauth"
          ? "GitHub sign-in doesn’t include Notifications permission. Grant Notifications or use a personal access token."
          : "GitHub token doesn’t include the notifications permission."
    })
  }
  const retryAfterMs =
    response.status >= 500 ? rateLimitRetryAfterMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.github,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `GitHub answered ${response.status} for notifications`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
}

export const fetchGitHubNotifications = Effect.fn("Signals.fetchGitHub")(function* (input: {
  readonly token: string
  readonly tokenSource: "token" | "oauth" | "app"
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly maxPages?: number
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)
  const nowIso = DateTime.formatIso(now)
  const parsedCursor = parseGitHubCursor(input.cursor)
  const oldest = DateTime.formatIso(DateTime.subtract(now, { days: CONNECTION_ITEM_KEEP_DAYS }))
  const asked = input.since ?? DateTime.formatIso(DateTime.subtract(now, { days: 3 }))
  const since = later(asked, oldest) ? asked : oldest
  const resuming = input.baseline !== true && parsedCursor.nextUrl !== undefined

  const request = (url: string, conditional: boolean) =>
    Effect.tryPromise({
      try: (signal) =>
        fetcher(url, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(conditional && parsedCursor.etag !== undefined
              ? { "If-None-Match": parsedCursor.etag }
              : {}),
            ...(conditional && parsedCursor.lastModified !== undefined
              ? { "If-Modified-Since": parsedCursor.lastModified }
              : {})
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        }),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.github,
          kind:
            cause instanceof Error && cause.name === "TimeoutError"
              ? SIGNAL_ERROR_KIND.timeout
              : SIGNAL_ERROR_KIND.network,
          publicMessage: "GitHub could not be reached",
          cause
        })
    })

  const decodePage = Effect.fnUntraced(function* (response: Response) {
    if (!response.ok) return yield* classifyGitHubResponseError(response, input.tokenSource, nowMs)
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.github,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "GitHub sent invalid data",
          cause
        })
    })
    return yield* Schema.decodeUnknownEffect(Schema.Array(NotificationSchema))(body).pipe(
      Effect.mapError(
        (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.github,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "GitHub sent invalid data",
            cause
          })
      )
    )
  })

  const query =
    input.baseline === true
      ? new URLSearchParams({ participating: "true", per_page: "1" })
      : new URLSearchParams({ participating: "true", per_page: "50", since })
  const firstUrl =
    resuming && parsedCursor.nextUrl !== undefined
      ? parsedCursor.nextUrl
      : `https://api.github.com/notifications?${query}`
  const response = yield* request(firstUrl, input.baseline !== true && !resuming)
  const interval = Number(response.headers.get("x-poll-interval") ?? 60)
  const pollAfter = DateTime.formatIso(
    DateTime.add(now, { seconds: Number.isFinite(interval) && interval > 0 ? interval : 60 })
  )
  const responseEtag = resuming
    ? (parsedCursor.pendingEtag ?? parsedCursor.etag)
    : (response.headers.get("etag") ?? parsedCursor.etag)
  const responseLastModified = resuming
    ? (parsedCursor.pendingLastModified ?? parsedCursor.lastModified)
    : (response.headers.get("last-modified") ?? parsedCursor.lastModified)

  if (input.baseline === true) {
    if (!response.ok && response.status !== 304) {
      return yield* classifyGitHubResponseError(response, input.tokenSource, nowMs)
    }
    return {
      cursor: serializeGitHubCursor({
        etag: responseEtag,
        lastModified: responseLastModified,
        nextUrl: undefined,
        pendingSince: undefined,
        pendingEtag: undefined,
        pendingLastModified: undefined
      }),
      since: nowIso,
      pollAfter,
      items: []
    }
  }

  if (!resuming && response.status === 304) {
    return {
      cursor: serializeGitHubCursor({
        etag: responseEtag,
        lastModified: responseLastModified,
        nextUrl: undefined,
        pendingSince: undefined,
        pendingEtag: undefined,
        pendingLastModified: undefined
      }),
      since: input.since,
      pollAfter,
      items: []
    }
  }

  const notifications = [...(yield* decodePage(response))]
  let next = nextPage(response.headers.get("link"))
  for (let pages = 1; next !== undefined && pages < maxPages; pages += 1) {
    const more = yield* request(next, false)
    notifications.push(...(yield* decodePage(more)))
    next = nextPage(more.headers.get("link"))
  }

  const fresh = notifications.filter((n) => !later(since, n.updated_at))
  const batchNewest = fresh.reduce(
    (newest, n) => (later(n.updated_at, newest) ? n.updated_at : newest),
    parsedCursor.pendingSince ?? since
  )
  const items = fresh
    .filter((n) => n.reason !== "ci_activity")
    .map((n): FetchedConnectionItem => {
      const match = SUBJECT_URL.exec(n.subject.url ?? "")
      const repository = n.repository.full_name
      const url = githubSubjectWebUrl(n.subject.url, n.subject.type)
      return {
        source: "github",
        account: GITHUB_ACCOUNT,
        externalId: `${n.id}@${n.updated_at}`,
        threadKey: match === null ? `thread:${n.id}` : `${match[1]}#${match[2]}`,
        title: clipLine(`${repository}: ${redactText(n.subject.title, 300)}`, 300),
        sender: clipLine(repository, 200),
        receivedAt: n.updated_at,
        snippet: clipLine(`${words(n.subject.type)}, ${words(n.reason)}.`, 280),
        detail: {
          ...(url === undefined ? {} : { url }),
          reason: n.reason,
          subject_type: n.subject.type
        }
      }
    })

  if (next !== undefined) {
    return {
      cursor: serializeGitHubCursor({
        etag: parsedCursor.etag,
        lastModified: parsedCursor.lastModified,
        nextUrl: next,
        pendingSince: batchNewest,
        pendingEtag: responseEtag,
        pendingLastModified: responseLastModified
      }),
      since: input.since ?? since,
      pollAfter,
      items,
      hasMore: true
    }
  }

  return {
    cursor: serializeGitHubCursor({
      etag: responseEtag,
      lastModified: responseLastModified,
      nextUrl: undefined,
      pendingSince: undefined,
      pendingEtag: undefined,
      pendingLastModified: undefined
    }),
    since: batchNewest,
    pollAfter,
    items,
    hasMore: false
  }
})

const readGitHubToken = (mcp: {
  readonly presetAccessToken: (presetId: "github") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth" | "app"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("github").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.github,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "GitHub token could not be read",
          cause
        })
    )
  )

export const githubSignalAdapter: SignalSourceAdapter<"github"> = {
  source: "github",
  eventType: "github.received",
  policy: {
    transport: "remote",
    baseIntervalMs: 60_000,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    cycleDeadlineMs: 45_000,
    minBackoffMs: 30_000,
    maxBackoffMs: 30 * 60_000,
    jitter: 0.15,
    respectsRetryAfter: true,
    maxTargetConcurrency: 1
  },
  available: ({ githubConnected }) => githubConnected,
  listTargets: Effect.fn("Signals.github.listTargets")(function* (deps) {
    const access = yield* readGitHubToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: GITHUB_ACCOUNT,
            cursorAccount: GITHUB_ACCOUNT,
            label: access.account ?? "GitHub"
          }
        ]
  }),
  baseline: Effect.fn("Signals.github.baseline")(function* (deps) {
    const access = yield* readGitHubToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.github,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "GitHub is not connected"
      })
    }
    return yield* fetchGitHubNotifications({
      token: access.token,
      tokenSource: access.source,
      cursor: undefined,
      since: undefined,
      baseline: true,
      fetch: deps.fetch
    })
  }),
  poll: Effect.fn("Signals.github.poll")(function* (deps, _target, cursor) {
    const access = yield* readGitHubToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.github,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "GitHub is not connected"
      })
    }
    return yield* fetchGitHubNotifications({
      token: access.token,
      tokenSource: access.source,
      cursor: cursor.cursor,
      since: cursor.since,
      fetch: deps.fetch
    })
  }),
  toTriggerEvent: (row, item) => {
    const url = connectionItemUrl({
      source: row.source,
      threadKey: row.threadKey,
      detail: row.detail
    })
    return standardItemTriggerEvent(
      "github.received",
      row,
      item,
      url === undefined ? undefined : { itemFields: { url } }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.github,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.github,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined ? undefined : `Open the whole item at ${url}.`
  },
  sourceListingHint: "recent GitHub notifications with connection_items_state()"
}
