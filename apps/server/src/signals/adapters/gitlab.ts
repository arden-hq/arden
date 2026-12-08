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

const GITLAB_ACCOUNT = "gitlab"
const DEFAULT_GITLAB_BASE_URL = "https://gitlab.com"
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 10

const opt = Schema.optionalKey
const nullStr = Schema.NullOr(Schema.String)

const GitLabTodoSchema = Schema.Struct({
  id: Schema.Number,
  action_name: Schema.String,
  target_type: Schema.String,
  target_url: opt(nullStr),
  body: opt(nullStr),
  state: Schema.String,
  created_at: Schema.String,
  project: opt(
    Schema.NullOr(
      Schema.Struct({
        path_with_namespace: opt(nullStr),
        name_with_namespace: opt(nullStr),
        name: opt(nullStr)
      })
    )
  ),
  author: opt(
    Schema.NullOr(
      Schema.Struct({
        name: opt(nullStr),
        username: opt(nullStr)
      })
    )
  ),
  target: opt(
    Schema.NullOr(
      Schema.Struct({
        iid: opt(Schema.NullOr(Schema.Number)),
        title: opt(nullStr),
        web_url: opt(nullStr)
      })
    )
  )
})

const GitLabCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    createdAt: Schema.String,
    lastId: opt(Schema.Number),
    nextPage: opt(Schema.Number),
    pendingCreatedAt: opt(Schema.String),
    pendingLastId: opt(Schema.Number)
  })
)

interface GitLabCursor {
  readonly createdAt: string | undefined
  readonly lastId: number | undefined
  readonly nextPage: number | undefined
  readonly pendingCreatedAt: string | undefined
  readonly pendingLastId: number | undefined
}

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/u, "")

const parseGitLabCursor = (raw: string | undefined, since: string | undefined): GitLabCursor => {
  if (raw !== undefined && raw.trim() !== "") {
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(GitLabCursorSchema)(raw))
    if (decoded !== undefined) {
      return {
        createdAt: decoded.createdAt,
        lastId: decoded.lastId,
        nextPage: decoded.nextPage,
        pendingCreatedAt: decoded.pendingCreatedAt,
        pendingLastId: decoded.pendingLastId
      }
    }
    return {
      createdAt: raw,
      lastId: undefined,
      nextPage: undefined,
      pendingCreatedAt: undefined,
      pendingLastId: undefined
    }
  }
  return {
    createdAt: since,
    lastId: undefined,
    nextPage: undefined,
    pendingCreatedAt: undefined,
    pendingLastId: undefined
  }
}

const serializeGitLabCursor = (cursor: {
  readonly createdAt: string
  readonly lastId: number | undefined
  readonly nextPage?: number | undefined
  readonly pendingCreatedAt?: string | undefined
  readonly pendingLastId?: number | undefined
}): string =>
  JSON.stringify({
    createdAt: cursor.createdAt,
    ...(cursor.lastId === undefined ? {} : { lastId: cursor.lastId }),
    ...(cursor.nextPage === undefined ? {} : { nextPage: cursor.nextPage }),
    ...(cursor.pendingCreatedAt === undefined ? {} : { pendingCreatedAt: cursor.pendingCreatedAt }),
    ...(cursor.pendingLastId === undefined ? {} : { pendingLastId: cursor.pendingLastId })
  })

const words = (value: string): string =>
  value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ")

const isNewerThan = (
  todo: { readonly created_at: string; readonly id: number },
  cursor: GitLabCursor
): boolean => {
  if (cursor.createdAt === undefined) return true
  const todoMs = Date.parse(todo.created_at)
  const cursorMs = Date.parse(cursor.createdAt)
  if (!Number.isFinite(todoMs) || !Number.isFinite(cursorMs)) return true
  if (todoMs > cursorMs) return true
  if (todoMs < cursorMs) return false
  return cursor.lastId !== undefined && todo.id > cursor.lastId
}

const compareNewest = (
  current: { readonly createdAt: string; readonly lastId: number | undefined },
  candidate: { readonly created_at: string; readonly id: number }
): { readonly createdAt: string; readonly lastId: number | undefined } => {
  const candidateMs = Date.parse(candidate.created_at)
  const currentMs = Date.parse(current.createdAt)
  if (Number.isFinite(candidateMs) && (!Number.isFinite(currentMs) || candidateMs > currentMs)) {
    return { createdAt: candidate.created_at, lastId: candidate.id }
  }
  if (
    Number.isFinite(candidateMs) &&
    Number.isFinite(currentMs) &&
    candidateMs === currentMs &&
    (current.lastId === undefined || candidate.id > current.lastId)
  ) {
    return { createdAt: candidate.created_at, lastId: candidate.id }
  }
  return current
}

const parseResetMs = (headers: Headers, nowMs: number): number | undefined => {
  const retryAfter = parseRetryAfter(retryAfterHints(headers), nowMs)
  if (retryAfter !== undefined) return retryAfter
  const raw = headers.get("ratelimit-reset") ?? headers.get("x-ratelimit-reset")
  if (raw === null) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const resetAtMs = value > 1e12 ? value : value * 1_000
  return Math.max(0, resetAtMs - nowMs)
}

const pollAfterFromHeaders = (headers: Headers, nowMs: number): string | undefined => {
  const remaining = headers.get("ratelimit-remaining") ?? headers.get("x-ratelimit-remaining")
  if (remaining !== "0") return undefined
  const resetMs = parseResetMs(headers, nowMs)
  return resetMs === undefined ? undefined : iso(nowMs + resetMs)
}

const isScopeIncompatibility = (headers: Headers, bodyText: string): boolean => {
  const wwwAuth = (headers.get("www-authenticate") ?? "").toLowerCase()
  const lowerBody = bodyText.toLowerCase()
  return (
    wwwAuth.includes("insufficient_scope") ||
    lowerBody.includes("insufficient_scope") ||
    lowerBody.includes("required scope") ||
    lowerBody.includes("read_api") ||
    lowerBody.includes("mcp")
  )
}

const classifyGitLabResponseError = Effect.fnUntraced(function* (
  response: Response,
  nowMs: number
) {
  if (response.status === 429) {
    const retryAfterMs = parseResetMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.gitlab,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: "GitLab rate limit reached (HTTP 429).",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  if (response.status === 401 || response.status === 403) {
    const bodyText = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => ""
    }).pipe(Effect.catch(() => Effect.succeed("")))
    if (response.status === 403 || isScopeIncompatibility(response.headers, bodyText)) {
      return new SignalFetchError({
        source: SIGNAL_SOURCE.gitlab,
        kind: SIGNAL_ERROR_KIND.unavailable,
        publicMessage:
          "GitLab MCP sign-in does not grant API scope to read to-dos. GitLab events are unavailable with an MCP-only token."
      })
    }
    return new SignalFetchError({
      source: SIGNAL_SOURCE.gitlab,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "GitLab authorization expired. Reconnect GitLab in Settings."
    })
  }
  const retryAfterMs = response.status >= 500 ? parseResetMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.gitlab,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `GitLab answered ${response.status} for to-dos`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
})

export const fetchGitLabTodos = Effect.fn("Signals.fetchGitLab")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly maxPages?: number
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const baseUrl = stripTrailingSlash(input.baseUrl ?? DEFAULT_GITLAB_BASE_URL)
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)
  const nowIso = DateTime.formatIso(now)

  const fetchPage = Effect.fnUntraced(function* (perPage: number, page: number) {
    const query = new URLSearchParams({
      state: "pending",
      per_page: String(perPage),
      ...(page > 1 ? { page: String(page) } : {})
    })
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetcher(`${baseUrl}/api/v4/todos?${query}`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden"
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        }),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.gitlab,
          kind:
            cause instanceof Error && cause.name === "TimeoutError"
              ? SIGNAL_ERROR_KIND.timeout
              : SIGNAL_ERROR_KIND.network,
          publicMessage: "GitLab could not be reached",
          cause
        })
    })
    if (!response.ok) return yield* yield* classifyGitLabResponseError(response, nowMs)
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.gitlab,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "GitLab sent invalid JSON",
          cause
        })
    })
    const todos = yield* Schema.decodeUnknownEffect(Schema.Array(GitLabTodoSchema))(body).pipe(
      Effect.mapError(
        (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.gitlab,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "GitLab sent unexpected to-do data",
            cause
          })
      )
    )
    return { todos, headers: response.headers }
  })

  if (input.baseline === true) {
    const { todos, headers } = yield* fetchPage(1, 1)
    const head = todos[0]
    const headCursor =
      head === undefined
        ? { createdAt: nowIso, lastId: undefined }
        : { createdAt: head.created_at, lastId: head.id }
    return {
      cursor: serializeGitLabCursor(headCursor),
      since: headCursor.createdAt,
      pollAfter: pollAfterFromHeaders(headers, nowMs),
      items: []
    }
  }

  const parsedCursor = parseGitLabCursor(input.cursor, input.since)
  const cutoff: GitLabCursor =
    parsedCursor.createdAt === undefined
      ? {
          createdAt: nowIso,
          lastId: undefined,
          nextPage: undefined,
          pendingCreatedAt: undefined,
          pendingLastId: undefined
        }
      : parsedCursor

  const collected: Array<typeof GitLabTodoSchema.Type> = []
  let pollAfter: string | undefined
  let reachedCutoff = false
  let currentPage = cutoff.nextPage ?? 1
  let nextPageNum: number | undefined

  for (let fetched = 0; fetched < maxPages && !reachedCutoff; fetched += 1) {
    const { todos, headers } = yield* fetchPage(50, currentPage)
    const headerPollAfter = pollAfterFromHeaders(headers, nowMs)
    if (headerPollAfter !== undefined) pollAfter = headerPollAfter
    for (const todo of todos) {
      if (!isNewerThan(todo, cutoff)) {
        reachedCutoff = true
        break
      }
      collected.push(todo)
    }
    const nextPageHeader = headers.get("x-next-page")?.trim() ?? ""
    const parsedNext = Number(nextPageHeader)
    if (
      reachedCutoff ||
      nextPageHeader === "" ||
      todos.length === 0 ||
      !Number.isInteger(parsedNext) ||
      parsedNext <= currentPage
    ) {
      nextPageNum = undefined
      break
    }
    currentPage = parsedNext
    nextPageNum = parsedNext
  }

  const pendingHead = collected.reduce((newest, todo) => compareNewest(newest, todo), {
    createdAt: cutoff.pendingCreatedAt ?? cutoff.createdAt ?? nowIso,
    lastId: cutoff.pendingCreatedAt !== undefined ? cutoff.pendingLastId : cutoff.lastId
  })

  const items: ReadonlyArray<FetchedConnectionItem> = collected.map((todo) => {
    const project =
      todo.project?.path_with_namespace ??
      todo.project?.name_with_namespace ??
      todo.project?.name ??
      undefined
    const author = todo.author?.name ?? todo.author?.username ?? undefined
    const targetTitle = todo.target?.title ?? undefined
    const rawBody = todo.body?.trim() ?? ""
    const url = todo.target_url ?? todo.target?.web_url ?? undefined
    const heading = targetTitle ?? (rawBody !== "" ? rawBody : words(todo.action_name))
    const title = project === undefined ? heading : `${project}: ${heading}`
    const actionLabel = `${words(todo.action_name)} on ${words(todo.target_type)}`
    const snippetSource =
      rawBody !== "" && rawBody !== targetTitle
        ? `${author === undefined ? "" : `${author}: `}${rawBody}`
        : `${author === undefined ? "" : `${author}: `}${actionLabel}.`
    const threadKey =
      project !== undefined && todo.target?.iid != null
        ? `${project}#${todo.target.iid}`
        : `todo:${todo.id}`
    return {
      source: "gitlab",
      account: GITLAB_ACCOUNT,
      externalId: `${todo.id}@${todo.created_at}`,
      threadKey,
      title: clipLine(redactText(title, 300), 300),
      sender: clipLine(project ?? author ?? "GitLab", 200),
      receivedAt: todo.created_at,
      snippet: clipLine(redactText(snippetSource, 280), 280),
      detail: {
        action: todo.action_name,
        target_type: todo.target_type,
        ...(url === undefined || url === "" ? {} : { url }),
        ...(project === undefined ? {} : { project }),
        ...(author === undefined ? {} : { author })
      }
    }
  })

  if (nextPageNum !== undefined) {
    return {
      cursor: serializeGitLabCursor({
        createdAt: cutoff.createdAt ?? nowIso,
        lastId: cutoff.lastId,
        nextPage: nextPageNum,
        pendingCreatedAt: pendingHead.createdAt,
        pendingLastId: pendingHead.lastId
      }),
      since: cutoff.createdAt ?? nowIso,
      pollAfter,
      items,
      hasMore: true
    }
  }

  return {
    cursor: serializeGitLabCursor(pendingHead),
    since: pendingHead.createdAt,
    pollAfter,
    items,
    hasMore: false
  }
})

const readGitLabToken = (mcp: {
  readonly presetAccessToken: (presetId: "gitlab") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth" | "app"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("gitlab").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.gitlab,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "GitLab token could not be read",
          cause
        })
    )
  )

export const makeGitLabSignalAdapter = (options?: {
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): SignalSourceAdapter<"gitlab"> => ({
  source: "gitlab",
  eventType: "gitlab.received",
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
        server.preset.id === MCP_PRESET_ID.gitlab &&
        server.enabled &&
        server.status === MCP_CONNECTION_STATUS.connected
    ),
  listTargets: Effect.fn("Signals.gitlab.listTargets")(function* (deps) {
    const access = yield* readGitLabToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: GITLAB_ACCOUNT,
            cursorAccount: GITLAB_ACCOUNT,
            label: access.account ?? "GitLab"
          }
        ]
  }),
  baseline: Effect.fn("Signals.gitlab.baseline")(function* (deps) {
    const access = yield* readGitLabToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.gitlab,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "GitLab is not connected"
      })
    }
    return yield* fetchGitLabTodos({
      token: access.token,
      cursor: undefined,
      since: undefined,
      baseline: true,
      ...(options?.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      fetch: options?.fetch ?? deps.fetch
    })
  }),
  poll: Effect.fn("Signals.gitlab.poll")(function* (deps, _target, cursor) {
    const access = yield* readGitLabToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.gitlab,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "GitLab is not connected"
      })
    }
    return yield* fetchGitLabTodos({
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
    const action = typeof row.detail?.["action"] === "string" ? row.detail["action"] : undefined
    const targetType =
      typeof row.detail?.["target_type"] === "string" ? row.detail["target_type"] : undefined
    const itemFields = {
      ...(url === undefined ? {} : { url }),
      ...(action === undefined ? {} : { action }),
      ...(targetType === undefined ? {} : { target_type: targetType })
    }
    return standardItemTriggerEvent(
      "gitlab.received",
      row,
      item,
      Object.keys(itemFields).length === 0 ? undefined : { itemFields }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.gitlab,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.gitlab,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined
      ? "Read the stored preview with connection_item_read, or inspect it with GitLab's MCP tools."
      : `Open the item in GitLab at ${url}, read the stored preview with connection_item_read, or inspect it with GitLab's MCP tools.`
  },
  sourceListingHint: "recent GitLab to-dos with connection_items_state()"
})

export const gitlabSignalAdapter: SignalSourceAdapter<"gitlab"> = makeGitLabSignalAdapter()
