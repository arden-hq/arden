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
const APP_SEARCH_PER_PAGE = 50
const APP_SEARCH_POLL_SECONDS = 60
const SEARCH_OVERLAP_MS = 5 * 60_000
const DEFAULT_RATE_LIMIT_RETRY_MS = 60_000
const ERROR_BODY_READ_LIMIT = 4_096
const SECONDARY_RATE_LIMIT_RE = /secondary rate limit|abuse detection|rate limit exceeded/i
const SUBJECT_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)$/
const REPOSITORY_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)$/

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
  pull_request: Schema.optionalKey(Schema.Unknown)
})

const SearchIssuesEnvelopeSchema = Schema.Struct({
  incomplete_results: Schema.optionalKey(Schema.Boolean),
  items: Schema.Array(Schema.Unknown)
})

const SearchQueryStateSchema = Schema.Struct({
  since: Schema.optionalKey(Schema.String),
  etag: Schema.optionalKey(Schema.String),
  etagUrl: Schema.optionalKey(Schema.String),
  nextUrl: Schema.optionalKey(Schema.String),
  pendingSince: Schema.optionalKey(Schema.String)
})

type SearchQueryState = typeof SearchQueryStateSchema.Type

const GitHubCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    etag: Schema.optionalKey(Schema.String),
    lastModified: Schema.optionalKey(Schema.String),
    nextUrl: Schema.optionalKey(Schema.String),
    pendingSince: Schema.optionalKey(Schema.String),
    pendingEtag: Schema.optionalKey(Schema.String),
    pendingLastModified: Schema.optionalKey(Schema.String),
    search: Schema.optionalKey(Schema.Record(Schema.String, SearchQueryStateSchema))
  })
)

interface GitHubCursor {
  readonly etag: string | undefined
  readonly lastModified: string | undefined
  readonly nextUrl: string | undefined
  readonly pendingSince: string | undefined
  readonly pendingEtag: string | undefined
  readonly pendingLastModified: string | undefined
  readonly search: Readonly<Record<string, SearchQueryState>> | undefined
}

const EMPTY_CURSOR: GitHubCursor = {
  etag: undefined,
  lastModified: undefined,
  nextUrl: undefined,
  pendingSince: undefined,
  pendingEtag: undefined,
  pendingLastModified: undefined,
  search: undefined
}

const parseGitHubCursor = (raw: string | undefined): GitHubCursor => {
  if (raw === undefined || raw.trim() === "") return EMPTY_CURSOR
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(GitHubCursorSchema)(raw))
  if (decoded !== undefined) {
    return {
      etag: decoded.etag,
      lastModified: decoded.lastModified,
      nextUrl: decoded.nextUrl,
      pendingSince: decoded.pendingSince,
      pendingEtag: decoded.pendingEtag,
      pendingLastModified: decoded.pendingLastModified,
      search: decoded.search
    }
  }
  return { ...EMPTY_CURSOR, lastModified: raw }
}

const compactSearchState = (state: SearchQueryState): SearchQueryState | undefined => {
  const out: {
    since?: string
    etag?: string
    etagUrl?: string
    nextUrl?: string
    pendingSince?: string
  } = {}
  if (state.since !== undefined) out.since = state.since
  if (state.etag !== undefined && state.etagUrl !== undefined) {
    out.etag = state.etag
    out.etagUrl = state.etagUrl
  }
  if (state.nextUrl !== undefined) out.nextUrl = state.nextUrl
  if (state.pendingSince !== undefined) out.pendingSince = state.pendingSince
  return Object.keys(out).length === 0 ? undefined : out
}

const serializeGitHubCursor = (cursor: GitHubCursor): string | undefined => {
  const searchEntries: Record<string, SearchQueryState> = {}
  if (cursor.search !== undefined) {
    for (const [key, state] of Object.entries(cursor.search)) {
      const compacted = compactSearchState(state)
      if (compacted !== undefined) searchEntries[key] = compacted
    }
  }
  const hasSearch = Object.keys(searchEntries).length > 0
  return cursor.etag === undefined &&
    cursor.lastModified === undefined &&
    cursor.nextUrl === undefined &&
    cursor.pendingSince === undefined &&
    cursor.pendingEtag === undefined &&
    cursor.pendingLastModified === undefined &&
    !hasSearch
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
        ...(hasSearch ? { search: searchEntries } : {})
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

type AppSearchReason = (typeof APP_SEARCH_QUERIES)[number]["reason"]

const usesActivitySearch = (tokenSource: "token" | "oauth" | "app", token: string): boolean =>
  tokenSource === "app" || token.startsWith("github_pat_")

const formatSearchTimestamp = (ms: number): string =>
  new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z")

const toWholeSecondIso = (iso: string, fallbackMs: number): string => {
  const ms = Date.parse(iso)
  return formatSearchTimestamp(Number.isFinite(ms) ? ms : fallbackMs)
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

const readErrorBodySnippet = (response: Response): Effect.Effect<string> =>
  Effect.tryPromise({
    try: () => response.text(),
    catch: () => ""
  }).pipe(
    Effect.map((text) => text.slice(0, ERROR_BODY_READ_LIMIT)),
    Effect.orElseSucceed(() => "")
  )

const isRateLimitedResponse = (response: Response, bodyText: string): boolean =>
  response.status === 429 ||
  ((response.status === 403 || response.status === 422) &&
    (response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.get("retry-after") !== null ||
      SECONDARY_RATE_LIMIT_RE.test(bodyText)))

const classifyGitHubResponseError = Effect.fn("Signals.classifyGitHubResponseError")(function* (
  response: Response,
  tokenSource: "token" | "oauth" | "app",
  nowMs: number
): Effect.fn.Return<SignalFetchError> {
  const bodyText =
    response.status === 403 || response.status === 429 ? yield* readErrorBodySnippet(response) : ""
  if (isRateLimitedResponse(response, bodyText)) {
    const retryAfterMs = rateLimitRetryAfterMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: `GitHub rate limit reached (HTTP ${response.status}).`,
      retryAfterMs: retryAfterMs ?? DEFAULT_RATE_LIMIT_RETRY_MS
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
})

const classifyGitHubSearchError = Effect.fn("Signals.classifyGitHubSearchError")(function* (
  response: Response,
  nowMs: number
): Effect.fn.Return<SignalFetchError> {
  const bodyText =
    response.status === 403 || response.status === 422 || response.status === 429
      ? yield* readErrorBodySnippet(response)
      : ""
  if (isRateLimitedResponse(response, bodyText)) {
    const retryAfterMs = rateLimitRetryAfterMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.github,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: `GitHub rate limit reached (HTTP ${response.status}).`,
      retryAfterMs: retryAfterMs ?? DEFAULT_RATE_LIMIT_RETRY_MS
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
  const retryAfterMs =
    response.status >= 500 ? rateLimitRetryAfterMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.github,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `GitHub answered ${response.status} for activity search`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
})

const buildSearchUrl = (query: string, perPage: number): string => {
  const params = new URLSearchParams({
    q: query,
    sort: "updated",
    order: "desc",
    per_page: String(perPage)
  })
  return `https://api.github.com/search/issues?${params}`
}

const fetchGitHubActivitySearch = Effect.fn("Signals.fetchGitHubActivitySearch")(function* (input: {
  readonly token: string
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
  const nowWholeIso = formatSearchTimestamp(nowMs)
  const parsedCursor = parseGitHubCursor(input.cursor)
  const oldestMs = DateTime.toEpochMillis(
    DateTime.subtract(now, { days: CONNECTION_ITEM_KEEP_DAYS })
  )
  const oldestIso = formatSearchTimestamp(oldestMs)
  const defaultSinceIso = formatSearchTimestamp(
    DateTime.toEpochMillis(DateTime.subtract(now, { days: 3 }))
  )
  const clampSince = (raw: string | undefined): string => {
    const candidate = raw === undefined ? defaultSinceIso : toWholeSecondIso(raw, nowMs)
    return later(candidate, oldestIso) ? candidate : oldestIso
  }
  const pollAfter = DateTime.formatIso(DateTime.add(now, { seconds: APP_SEARCH_POLL_SECONDS }))

  const requestUrl = (url: string, etag: string | undefined) =>
    Effect.tryPromise({
      try: (signal) =>
        fetcher(url, {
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

  if (input.baseline === true) {
    let probe = yield* requestUrl(buildSearchUrl("is:pull-request involves:@me", 1), undefined)
    if (!probe.ok && probe.status !== 304) {
      const firstError = yield* classifyGitHubSearchError(probe, nowMs)
      if (firstError.kind !== SIGNAL_ERROR_KIND.permission) {
        return yield* firstError
      }
      probe = yield* requestUrl(buildSearchUrl("is:issue involves:@me", 1), undefined)
      if (!probe.ok && probe.status !== 304) {
        return yield* yield* classifyGitHubSearchError(probe, nowMs)
      }
    }
    const initialSearch: Record<string, SearchQueryState> = {}
    for (const spec of APP_SEARCH_QUERIES) {
      initialSearch[spec.key] = { since: nowWholeIso }
    }
    return {
      cursor: serializeGitHubCursor({ ...EMPTY_CURSOR, search: initialSearch }),
      since: nowWholeIso,
      pollAfter,
      items: []
    }
  }

  const fallbackSince = clampSince(input.since)
  const previousSearch = parsedCursor.search ?? {}
  const nextSearch: Record<string, SearchQueryState> = {}
  const mergedById = new Map<
    number,
    {
      readonly item: typeof SearchIssueItemSchema.Type
      readonly reason: AppSearchReason
    }
  >()
  let succeededQueries = 0
  let anyHasMore = false
  let softFailure: SignalFetchError | undefined

  const mergeItem = (item: typeof SearchIssueItemSchema.Type, reason: AppSearchReason): void => {
    const existing = mergedById.get(item.id)
    if (existing === undefined) {
      mergedById.set(item.id, { item, reason })
      return
    }
    const nextReason: AppSearchReason =
      existing.reason === "review_requested" || reason === "review_requested"
        ? "review_requested"
        : existing.reason
    if (later(item.updated_at, existing.item.updated_at)) {
      mergedById.set(item.id, { item, reason: nextReason })
    } else if (nextReason !== existing.reason) {
      mergedById.set(item.id, { item: existing.item, reason: nextReason })
    }
  }

  for (const spec of APP_SEARCH_QUERIES) {
    const prev = previousSearch[spec.key]
    const queryWatermark = clampSince(prev?.since ?? fallbackSince)
    const watermarkMs = Date.parse(queryWatermark)
    const overlapSince = formatSearchTimestamp(
      Math.max(
        oldestMs,
        (Number.isFinite(watermarkMs) ? watermarkMs : oldestMs) - SEARCH_OVERLAP_MS
      )
    )
    const resuming = prev?.nextUrl !== undefined
    const firstUrl =
      resuming && prev.nextUrl !== undefined
        ? prev.nextUrl
        : buildSearchUrl(`${spec.qualifier} updated:>=${overlapSince}`, APP_SEARCH_PER_PAGE)
    const conditionalEtag =
      !resuming && prev?.etag !== undefined && prev.etagUrl === firstUrl ? prev.etag : undefined

    const firstResponse = yield* requestUrl(firstUrl, conditionalEtag)
    if (!resuming && firstResponse.status === 304) {
      succeededQueries += 1
      const keptEtag = firstResponse.headers.get("etag") ?? prev?.etag
      nextSearch[spec.key] = {
        since: queryWatermark,
        ...(keptEtag === undefined ? {} : { etag: keptEtag, etagUrl: firstUrl })
      }
      continue
    }
    if (!firstResponse.ok) {
      const error = yield* classifyGitHubSearchError(firstResponse, nowMs)
      if (error.kind === SIGNAL_ERROR_KIND.permission) {
        softFailure ??= error
        nextSearch[spec.key] = prev ?? { since: queryWatermark }
        continue
      }
      return yield* error
    }

    succeededQueries += 1
    const firstEtag = firstResponse.headers.get("etag") ?? undefined
    let incomplete = false
    let queryNewest = prev?.pendingSince ?? queryWatermark
    let pagesRead = 0
    let currentResponse: Response | undefined = firstResponse
    let nextUrl: string | undefined

    while (currentResponse !== undefined) {
      const pageResponse = currentResponse
      pagesRead += 1
      const body = yield* Effect.tryPromise({
        try: () => parseJsonBody(pageResponse),
        catch: (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.github,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "GitHub sent invalid data",
            cause
          })
      })
      const envelope = yield* Schema.decodeUnknownEffect(SearchIssuesEnvelopeSchema)(body).pipe(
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
      if (envelope.incomplete_results === true) incomplete = true

      let malformedCount = 0
      for (const rawItem of envelope.items) {
        const decoded = Option.getOrUndefined(
          Schema.decodeUnknownOption(SearchIssueItemSchema)(rawItem)
        )
        if (decoded === undefined || !Number.isFinite(Date.parse(decoded.updated_at))) {
          malformedCount += 1
          continue
        }
        const normalizedUpdatedAt = toWholeSecondIso(decoded.updated_at, nowMs)
        const normalizedItem = { ...decoded, updated_at: normalizedUpdatedAt }
        if (!later(overlapSince, normalizedUpdatedAt)) {
          mergeItem(normalizedItem, spec.reason)
        }
        if (later(normalizedUpdatedAt, queryNewest)) {
          queryNewest = normalizedUpdatedAt
        }
      }
      if (malformedCount > 0) {
        incomplete = true
        yield* Effect.logWarning("Skipped malformed GitHub search item", {
          query: spec.key,
          malformedCount
        })
      }

      nextUrl = nextPage(currentResponse.headers.get("link"))
      if (nextUrl === undefined || pagesRead >= maxPages) {
        currentResponse = undefined
        break
      }
      const nextResponse = yield* requestUrl(nextUrl, undefined)
      if (!nextResponse.ok) {
        const error = yield* classifyGitHubSearchError(nextResponse, nowMs)
        if (error.kind === SIGNAL_ERROR_KIND.permission) {
          softFailure ??= error
          incomplete = true
          nextUrl = undefined
          currentResponse = undefined
          break
        }
        return yield* error
      }
      currentResponse = nextResponse
    }

    if (nextUrl !== undefined) {
      anyHasMore = true
      nextSearch[spec.key] = {
        since: queryWatermark,
        nextUrl,
        ...(incomplete ? {} : { pendingSince: queryNewest })
      }
    } else if (incomplete) {
      nextSearch[spec.key] = { since: queryWatermark }
    } else {
      const advanced = later(queryNewest, queryWatermark)
      nextSearch[spec.key] = {
        since: queryNewest,
        ...(!advanced && !resuming && firstEtag !== undefined
          ? { etag: firstEtag, etagUrl: firstUrl }
          : {})
      }
    }
  }

  if (succeededQueries === 0 && softFailure !== undefined) {
    return yield* softFailure
  }

  const items = [...mergedById.values()].map(({ item, reason }): FetchedConnectionItem => {
    const isPr = item.pull_request !== undefined
    const subjectType = isPr ? "PullRequest" : "Issue"
    const repo = repositoryNameOf(item.repository_url)
    const repoLabel = repo ?? "GitHub"
    const threadKey = repo === undefined ? item.html_url : `${repo}#${item.number}`
    const reasonPhrase = reason === "review_requested" ? "review requested" : words(item.state)
    return {
      source: "github",
      account: GITHUB_ACCOUNT,
      externalId: `activity:${item.id}@${item.updated_at}`,
      threadKey,
      title: clipLine(`${repoLabel}: ${redactText(item.title, 300)}`, 300),
      sender: clipLine(repoLabel, 200),
      receivedAt: item.updated_at,
      snippet: clipLine(`${words(subjectType)}, ${reasonPhrase}.`, 280),
      detail: {
        url: item.html_url,
        reason,
        subject_type: subjectType
      }
    }
  })

  const queryWatermarks = APP_SEARCH_QUERIES.map(
    (spec) => nextSearch[spec.key]?.since ?? fallbackSince
  )
  const oldestWatermark = queryWatermarks.reduce((min, candidate) =>
    later(min, candidate) ? candidate : min
  )

  return {
    cursor: serializeGitHubCursor({ ...EMPTY_CURSOR, search: nextSearch }),
    since: oldestWatermark,
    pollAfter,
    items,
    hasMore: anyHasMore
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
      ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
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
    if (!response.ok) {
      return yield* yield* classifyGitHubResponseError(response, input.tokenSource, nowMs)
    }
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
      return yield* yield* classifyGitHubResponseError(response, input.tokenSource, nowMs)
    }
    return {
      cursor: serializeGitHubCursor({
        ...EMPTY_CURSOR,
        etag: responseEtag,
        lastModified: responseLastModified
      }),
      since: nowIso,
      pollAfter,
      items: []
    }
  }

  if (!resuming && response.status === 304) {
    return {
      cursor: serializeGitHubCursor({
        ...EMPTY_CURSOR,
        etag: responseEtag,
        lastModified: responseLastModified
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
        ...EMPTY_CURSOR,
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
      ...EMPTY_CURSOR,
      etag: responseEtag,
      lastModified: responseLastModified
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
