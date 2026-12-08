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
const REPOSITORY_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/
const APP_SEARCH_PER_PAGE = 30
const APP_SEARCH_POLL_SECONDS = 60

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

const SearchIssueItemSchema = Schema.Struct({
  id: Schema.Number,
  number: Schema.Number,
  title: Schema.String,
  state: Schema.String,
  html_url: Schema.String,
  repository_url: Schema.String,
  updated_at: Schema.String,
  pull_request: Schema.optionalKey(Schema.Unknown),
  user: Schema.optionalKey(Schema.NullOr(Schema.Struct({ login: Schema.String })))
})

const SearchIssuesResponseSchema = Schema.Struct({
  items: Schema.Array(SearchIssueItemSchema)
})

const GitHubCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    etag: Schema.optionalKey(Schema.String),
    lastModified: Schema.optionalKey(Schema.String),
    nextUrl: Schema.optionalKey(Schema.String),
    pendingSince: Schema.optionalKey(Schema.String),
    pendingEtag: Schema.optionalKey(Schema.String),
    pendingLastModified: Schema.optionalKey(Schema.String),
    searchEtags: Schema.optionalKey(Schema.Record(Schema.String, Schema.String))
  })
)

interface GitHubCursor {
  readonly etag: string | undefined
  readonly lastModified: string | undefined
  readonly nextUrl: string | undefined
  readonly pendingSince: string | undefined
  readonly pendingEtag: string | undefined
  readonly pendingLastModified: string | undefined
  readonly searchEtags: Readonly<Record<string, string>> | undefined
}

const parseGitHubCursor = (raw: string | undefined): GitHubCursor => {
  if (raw === undefined || raw.trim() === "") {
    return {
      etag: undefined,
      lastModified: undefined,
      nextUrl: undefined,
      pendingSince: undefined,
      pendingEtag: undefined,
      pendingLastModified: undefined,
      searchEtags: undefined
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
      pendingLastModified: decoded.pendingLastModified,
      searchEtags: decoded.searchEtags
    }
  }
  return {
    etag: undefined,
    lastModified: raw,
    nextUrl: undefined,
    pendingSince: undefined,
    pendingEtag: undefined,
    pendingLastModified: undefined,
    searchEtags: undefined
  }
}

const serializeGitHubCursor = (cursor: GitHubCursor): string | undefined => {
  const hasSearchEtags =
    cursor.searchEtags !== undefined && Object.keys(cursor.searchEtags).length > 0
  return cursor.etag === undefined &&
    cursor.lastModified === undefined &&
    cursor.nextUrl === undefined &&
    cursor.pendingSince === undefined &&
    cursor.pendingEtag === undefined &&
    cursor.pendingLastModified === undefined &&
    !hasSearchEtags
    ? undefined
    : JSON.stringify({
        ...(cursor.etag === undefined ? {} : { etag: cursor.etag }),
        ...(cursor.lastModified === undefined ? {} : { lastModified: cursor.lastModified }),
        ...(cursor.nextUrl === undefined ? {} : { nextUrl: cursor.nextUrl }),
        ...(cursor.pendingSince === undefined ? {} : { pendingSince: cursor.pendingSince }),
        ...(cursor.pendingEtag === undefined ? {} : { pendingEtag: cursor.pendingEtag }),
        ...(cursor.pendingLastModified === undefined
          ? {}
          : { pendingLastModified: cursor.pendingLastModified }),
        ...(hasSearchEtags ? { searchEtags: cursor.searchEtags } : {})
      })
}

const APP_SEARCH_QUERIES = [
  {
    key: "review",
    qualifier: "is:pull-request review-requested:@me",
    reason: "review_requested"
  },
  {
    key: "pr",
    qualifier: "is:pull-request involves:@me",
    reason: "pull_request"
  },
  {
    key: "issue",
    qualifier: "is:issue involves:@me",
    reason: "issue"
  }
] as const

const usesActivitySearch = (tokenSource: "token" | "oauth" | "app", token: string): boolean =>
  tokenSource === "app" || token.startsWith("github_pat_")

const formatSearchSince = (iso: string, fallbackMs: number): string => {
  const ms = Date.parse(iso)
  const date = new Date(Number.isFinite(ms) ? ms : fallbackMs)
  return date.toISOString().replace(/\.\d{3}Z$/, "Z")
}

const repositoryNameOf = (repositoryUrl: string): string | undefined =>
  REPOSITORY_URL.exec(repositoryUrl)?.[1]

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

const classifyGitHubSearchError = (response: Response, nowMs: number): SignalFetchError => {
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
      publicMessage: "GitHub connection doesn’t include Issues and Pull requests read permission."
    })
  }
  if (response.status === 422) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.unavailable,
      publicMessage: "GitHub could not query issues or pull requests for this connection."
    })
  }
  const retryAfterMs =
    response.status >= 500 ? rateLimitRetryAfterMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.github,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `GitHub answered ${response.status} for activity search`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
}

const fetchGitHubActivitySearch = Effect.fn("Signals.fetchGitHubActivitySearch")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)
  const nowIso = DateTime.formatIso(now)
  const parsedCursor = parseGitHubCursor(input.cursor)
  const oldest = DateTime.formatIso(DateTime.subtract(now, { days: CONNECTION_ITEM_KEEP_DAYS }))
  const asked = input.since ?? DateTime.formatIso(DateTime.subtract(now, { days: 3 }))
  const since = later(asked, oldest) ? asked : oldest
  const pollAfter = DateTime.formatIso(DateTime.add(now, { seconds: APP_SEARCH_POLL_SECONDS }))

  const requestSearch = (query: string, perPage: number, etag: string | undefined) => {
    const params = new URLSearchParams({
      q: query,
      sort: "updated",
      order: "desc",
      per_page: String(perPage)
    })
    return Effect.tryPromise({
      try: (signal) =>
        fetcher(`https://api.github.com/search/issues?${params}`, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(etag === undefined ? {} : { "If-None-Match": etag })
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
  }

  if (input.baseline === true) {
    let probe = yield* requestSearch("is:pull-request involves:@me", 1, undefined)
    if (probe.status === 403 && probe.headers.get("x-ratelimit-remaining") !== "0") {
      probe = yield* requestSearch("is:issue involves:@me", 1, undefined)
    }
    if (!probe.ok && probe.status !== 304) {
      return yield* classifyGitHubSearchError(probe, nowMs)
    }
    return {
      cursor: serializeGitHubCursor({
        etag: undefined,
        lastModified: undefined,
        nextUrl: undefined,
        pendingSince: undefined,
        pendingEtag: undefined,
        pendingLastModified: undefined,
        searchEtags: {}
      }),
      since: nowIso,
      pollAfter,
      items: []
    }
  }

  const searchSince = formatSearchSince(since, nowMs)
  const previousEtags = parsedCursor.searchEtags ?? {}
  const nextEtags: Record<string, string> = {}
  const seenById = new Map<
    number,
    {
      readonly item: typeof SearchIssueItemSchema.Type
      readonly reason: (typeof APP_SEARCH_QUERIES)[number]["reason"]
    }
  >()
  let succeededQueries = 0
  let softFailure: SignalFetchError | undefined

  for (const spec of APP_SEARCH_QUERIES) {
    const query = `${spec.qualifier} updated:>=${searchSince}`
    const response = yield* requestSearch(query, APP_SEARCH_PER_PAGE, previousEtags[spec.key])
    const responseEtag = response.headers.get("etag") ?? previousEtags[spec.key]
    if (response.status === 304) {
      succeededQueries += 1
      if (responseEtag !== undefined) nextEtags[spec.key] = responseEtag
      continue
    }
    if (!response.ok) {
      const error = classifyGitHubSearchError(response, nowMs)
      if (
        error.kind === SIGNAL_ERROR_KIND.permission ||
        error.kind === SIGNAL_ERROR_KIND.unavailable
      ) {
        softFailure ??= error
        continue
      }
      return yield* error
    }
    succeededQueries += 1
    if (responseEtag !== undefined) nextEtags[spec.key] = responseEtag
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
    const decoded = yield* Schema.decodeUnknownEffect(SearchIssuesResponseSchema)(body).pipe(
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
    for (const item of decoded.items) {
      if (!seenById.has(item.id)) {
        seenById.set(item.id, { item, reason: spec.reason })
      }
    }
  }

  if (succeededQueries === 0 && softFailure !== undefined) {
    return yield* softFailure
  }

  const fresh = [...seenById.values()].filter(({ item }) => !later(since, item.updated_at))
  const batchNewest = fresh.reduce(
    (newest, { item }) => (later(item.updated_at, newest) ? item.updated_at : newest),
    since
  )
  const items = fresh.map(({ item, reason }): FetchedConnectionItem => {
    const isPr = item.pull_request !== undefined
    const subjectType = isPr ? "PullRequest" : "Issue"
    const repo = repositoryNameOf(item.repository_url) ?? "GitHub"
    const reasonPhrase = reason === "review_requested" ? "review requested" : `${words(item.state)}`
    return {
      source: "github",
      account: GITHUB_ACCOUNT,
      externalId: `activity:${item.id}@${item.updated_at}`,
      threadKey: `${repo}#${item.number}`,
      title: clipLine(`${repo}: ${redactText(item.title, 300)}`, 300),
      sender: clipLine(repo, 200),
      receivedAt: item.updated_at,
      snippet: clipLine(`${words(subjectType)}, ${reasonPhrase}.`, 280),
      detail: {
        url: item.html_url,
        reason,
        subject_type: subjectType
      }
    }
  })

  const sinceAdvanced = later(batchNewest, since)
  return {
    cursor: serializeGitHubCursor({
      etag: undefined,
      lastModified: undefined,
      nextUrl: undefined,
      pendingSince: undefined,
      pendingEtag: undefined,
      pendingLastModified: undefined,
      searchEtags: sinceAdvanced ? {} : nextEtags
    }),
    since: batchNewest,
    pollAfter,
    items,
    hasMore: false
  }
})

export const fetchGitHubNotifications = Effect.fn("Signals.fetchGitHub")(function* (input: {
  readonly token: string
  readonly tokenSource: "token" | "oauth" | "app"
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly maxPages?: number
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  if (usesActivitySearch(input.tokenSource, input.token)) {
    return yield* fetchGitHubActivitySearch({
      token: input.token,
      cursor: input.cursor,
      since: input.since,
      ...(input.baseline === undefined ? {} : { baseline: input.baseline }),
      ...(input.fetch === undefined ? {} : { fetch: input.fetch })
    })
  }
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
        pendingLastModified: undefined,
        searchEtags: undefined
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
        pendingLastModified: undefined,
        searchEtags: undefined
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
        pendingLastModified: responseLastModified,
        searchEtags: undefined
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
      pendingLastModified: undefined,
      searchEtags: undefined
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
