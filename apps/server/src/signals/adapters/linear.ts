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

const LINEAR_ACCOUNT = "linear"
const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql"
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 10

const BASELINE_QUERY = `query ArdenLinearBaseline {
  viewer { id name }
  notifications(first: 1, includeArchived: false) {
    nodes { updatedAt }
  }
}`

const POLL_QUERY = `query ArdenLinearNotifications($after: String) {
  notifications(first: 50, after: $after, includeArchived: false) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      type
      updatedAt
      actor { name displayName }
      ... on IssueNotification {
        issue {
          identifier
          title
          url
          team { name }
          state { name }
        }
        comment { body }
      }
      ... on ProjectNotification {
        project {
          id
          name
          url
        }
      }
    }
  }
}`

const opt = Schema.optionalKey
const nullStr = Schema.NullOr(Schema.String)

const GraphQLErrorSchema = Schema.Struct({
  message: Schema.String,
  extensions: opt(
    Schema.Struct({
      code: opt(Schema.String)
    })
  )
})

const BaselineDataSchema = Schema.Struct({
  viewer: opt(Schema.NullOr(Schema.Struct({ id: Schema.String, name: opt(nullStr) }))),
  notifications: opt(
    Schema.Struct({
      nodes: Schema.Array(Schema.Struct({ updatedAt: Schema.String }))
    })
  )
})

const LinearNotificationNodeSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  updatedAt: Schema.String,
  actor: opt(Schema.NullOr(Schema.Struct({ name: opt(nullStr), displayName: opt(nullStr) }))),
  issue: opt(
    Schema.NullOr(
      Schema.Struct({
        identifier: Schema.String,
        title: Schema.String,
        url: opt(nullStr),
        team: opt(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
        state: opt(Schema.NullOr(Schema.Struct({ name: Schema.String })))
      })
    )
  ),
  comment: opt(Schema.NullOr(Schema.Struct({ body: opt(nullStr) }))),
  project: opt(
    Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        url: opt(nullStr)
      })
    )
  )
})

const PollDataSchema = Schema.Struct({
  notifications: Schema.Struct({
    pageInfo: Schema.Struct({
      hasNextPage: Schema.Boolean,
      endCursor: opt(nullStr)
    }),
    nodes: Schema.Array(LinearNotificationNodeSchema)
  })
})

const responseEnvelope = <S extends Schema.Top>(data: S) =>
  Schema.Struct({
    data: opt(Schema.NullOr(data)),
    errors: opt(Schema.Array(GraphQLErrorSchema))
  })

const BaselineResponseSchema = responseEnvelope(BaselineDataSchema)
const PollResponseSchema = responseEnvelope(PollDataSchema)
const ErrorEnvelopeSchema = Schema.Struct({
  errors: Schema.Array(GraphQLErrorSchema)
})

const LinearCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    after: Schema.String,
    headSince: Schema.String
  })
)

interface LinearContinuationCursor {
  readonly after: string
  readonly headSince: string
}

const parseLinearCursor = (raw: string | undefined): LinearContinuationCursor | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined
  return Option.getOrUndefined(Schema.decodeUnknownOption(LinearCursorSchema)(raw))
}

const words = (value: string): string =>
  value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ")

const later = (left: string, right: string): boolean => Date.parse(left) > Date.parse(right)

const parseResetHeaderValue = (raw: string | null, nowMs: number): number | undefined => {
  if (raw === null) return undefined
  const value = Number(raw.trim())
  if (!Number.isFinite(value) || value <= 0) return undefined
  const resetAtMs = value > 1e12 ? value : value * 1_000
  return Math.max(0, resetAtMs - nowMs)
}

const parseResetMs = (headers: Headers, nowMs: number): number | undefined => {
  const retryAfter = parseRetryAfter(retryAfterHints(headers), nowMs)
  if (retryAfter !== undefined) return retryAfter
  const candidates = [
    parseResetHeaderValue(headers.get("x-ratelimit-requests-reset"), nowMs),
    parseResetHeaderValue(headers.get("x-ratelimit-complexity-reset"), nowMs),
    parseResetHeaderValue(headers.get("x-ratelimit-reset"), nowMs)
  ].filter((ms): ms is number => ms !== undefined)
  if (candidates.length === 0) return undefined
  return Math.max(...candidates)
}

const isRateLimitedByHeaders = (headers: Headers): boolean =>
  headers.get("x-ratelimit-requests-remaining") === "0" ||
  headers.get("x-ratelimit-complexity-remaining") === "0"

const pollAfterFromHeaders = (headers: Headers, nowMs: number): string | undefined => {
  if (!isRateLimitedByHeaders(headers)) return undefined
  const resetMs = parseResetMs(headers, nowMs)
  return resetMs === undefined ? undefined : iso(nowMs + resetMs)
}

const classifyGraphQLErrors = (
  errors: ReadonlyArray<typeof GraphQLErrorSchema.Type>,
  headers: Headers,
  nowMs: number
): SignalFetchError => {
  const retryAfterMs = parseResetMs(headers, nowMs)
  const codes = new Set(
    errors.map((e) => e.extensions?.code).filter((c): c is string => c !== undefined)
  )
  const firstMessage = errors[0]?.message ?? "Linear GraphQL request failed"
  const mentionsRateLimit = errors.some((e) => /rate.?limit/iu.test(e.message))
  if (codes.has("RATELIMITED") || mentionsRateLimit || isRateLimitedByHeaders(headers)) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: `Linear rate limit reached: ${firstMessage}`,
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  if (codes.has("AUTHENTICATION_ERROR")) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Linear authorization expired. Reconnect Linear in Settings."
    })
  }
  if (codes.has("FORBIDDEN")) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage: "Linear authorization does not allow reading notifications."
    })
  }
  return new SignalFetchError({
    source: SIGNAL_SOURCE.linear,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: firstMessage
  })
}

const classifyHttpError = Effect.fnUntraced(function* (response: Response, nowMs: number) {
  if (response.status === 400) {
    const raw = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: () => undefined
    }).pipe(Effect.catch(() => Effect.succeed(undefined)))
    const decoded =
      raw === undefined
        ? undefined
        : Option.getOrUndefined(Schema.decodeUnknownOption(ErrorEnvelopeSchema)(raw))
    if (decoded !== undefined && decoded.errors.length > 0) {
      return classifyGraphQLErrors(decoded.errors, response.headers, nowMs)
    }
    if (isRateLimitedByHeaders(response.headers)) {
      const retryAfterMs = parseResetMs(response.headers, nowMs)
      return new SignalFetchError({
        source: SIGNAL_SOURCE.linear,
        kind: SIGNAL_ERROR_KIND.rateLimit,
        publicMessage: "Linear rate limit reached (HTTP 400).",
        ...(retryAfterMs === undefined ? {} : { retryAfterMs })
      })
    }
  }
  if (response.status === 401) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Linear authorization expired. Reconnect Linear in Settings."
    })
  }
  if (response.status === 403) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage: "Linear authorization does not allow reading notifications."
    })
  }
  if (response.status === 429) {
    const retryAfterMs = parseResetMs(response.headers, nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.linear,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: "Linear rate limit reached (HTTP 429).",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  const retryAfterMs = response.status >= 500 ? parseResetMs(response.headers, nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.linear,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `Linear answered ${response.status} for notifications`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
})

const runGraphQL = Effect.fnUntraced(function* <S extends Schema.Top>(input: {
  readonly token: string
  readonly query: string
  readonly variables?: Readonly<Record<string, unknown>>
  readonly schema: S
  readonly fetch: typeof globalThis.fetch
  readonly nowMs: number
}) {
  const response = yield* Effect.tryPromise({
    try: (signal) =>
      input.fetch(LINEAR_GRAPHQL_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.token}`,
          "Content-Type": "application/json",
          "User-Agent": "Arden"
        },
        body: JSON.stringify({
          query: input.query,
          ...(input.variables === undefined ? {} : { variables: input.variables })
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      }),
    catch: (cause) =>
      new SignalFetchError({
        source: SIGNAL_SOURCE.linear,
        kind:
          cause instanceof Error && cause.name === "TimeoutError"
            ? SIGNAL_ERROR_KIND.timeout
            : SIGNAL_ERROR_KIND.network,
        publicMessage: "Linear could not be reached",
        cause
      })
  })
  if (!response.ok) return yield* yield* classifyHttpError(response, input.nowMs)
  const raw = yield* Effect.tryPromise({
    try: () => parseJsonBody(response),
    catch: (cause) =>
      new SignalFetchError({
        source: SIGNAL_SOURCE.linear,
        kind: SIGNAL_ERROR_KIND.parse,
        publicMessage: "Linear sent invalid JSON",
        cause
      })
  })
  const decoded = yield* Schema.decodeUnknownEffect(input.schema)(raw).pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.linear,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "Linear sent unexpected GraphQL data",
          cause
        })
    )
  )
  return { decoded, headers: response.headers }
})

export const fetchLinearNotifications = Effect.fn("Signals.fetchLinear")(function* (input: {
  readonly token: string
  readonly cursor?: string | undefined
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

  if (input.baseline === true) {
    const { decoded, headers } = yield* runGraphQL({
      token: input.token,
      query: BASELINE_QUERY,
      schema: BaselineResponseSchema,
      fetch: fetcher,
      nowMs
    })
    if (decoded.errors !== undefined && decoded.errors.length > 0) {
      return yield* classifyGraphQLErrors(decoded.errors, headers, nowMs)
    }
    const newest = decoded.data?.notifications?.nodes[0]?.updatedAt
    const since = newest !== undefined && later(newest, nowIso) ? newest : nowIso
    return {
      cursor: undefined,
      since,
      pollAfter: pollAfterFromHeaders(headers, nowMs),
      items: []
    }
  }

  const continuation = parseLinearCursor(input.cursor)
  const cutoff = input.since ?? nowIso
  const collected: Array<typeof LinearNotificationNodeSchema.Type> = []
  let after: string | undefined = continuation?.after
  let pollAfter: string | undefined
  let reachedCutoff = false
  let hasMorePages = false

  for (let page = 0; page < maxPages && !reachedCutoff; page += 1) {
    const { decoded, headers } = yield* runGraphQL({
      token: input.token,
      query: POLL_QUERY,
      variables: after === undefined ? {} : { after },
      schema: PollResponseSchema,
      fetch: fetcher,
      nowMs
    })
    if (decoded.errors !== undefined && decoded.errors.length > 0) {
      return yield* classifyGraphQLErrors(decoded.errors, headers, nowMs)
    }
    const headerPollAfter = pollAfterFromHeaders(headers, nowMs)
    if (headerPollAfter !== undefined) pollAfter = headerPollAfter
    const notifications = decoded.data?.notifications
    if (notifications === undefined) break
    for (const node of notifications.nodes) {
      if (!later(node.updatedAt, cutoff)) {
        reachedCutoff = true
        break
      }
      collected.push(node)
    }
    if (reachedCutoff || !notifications.pageInfo.hasNextPage || !notifications.pageInfo.endCursor) {
      hasMorePages = false
      break
    }
    after = notifications.pageInfo.endCursor
    hasMorePages = true
  }

  const headSince = collected.reduce(
    (newest, node) => (later(node.updatedAt, newest) ? node.updatedAt : newest),
    continuation?.headSince ?? cutoff
  )
  const items: ReadonlyArray<FetchedConnectionItem> = collected.map((node) => {
    const issue = node.issue ?? undefined
    const project = node.project ?? undefined
    const actor = node.actor ?? undefined
    const url = issue?.url ?? project?.url ?? undefined
    const team = issue?.team?.name
    const state = issue?.state?.name
    const identifier = issue?.identifier
    const commentBody = node.comment?.body?.trim()
    const summaryText =
      commentBody !== undefined && commentBody.length > 0
        ? commentBody
        : `${words(node.type)}${state === undefined ? "" : ` (${state})`}.`
    return {
      source: "linear",
      account: LINEAR_ACCOUNT,
      externalId: node.id,
      threadKey: identifier ?? project?.id ?? `notification:${node.id}`,
      title: clipLine(
        redactText(
          issue !== undefined
            ? `${issue.identifier}: ${issue.title}`
            : (project?.name ?? words(node.type)),
          300
        ),
        300
      ),
      sender: clipLine(actor?.displayName ?? actor?.name ?? team ?? "Linear", 200),
      receivedAt: node.updatedAt,
      snippet: clipLine(redactText(summaryText, 280), 280),
      detail: {
        type: node.type,
        ...(url === undefined || url === "" ? {} : { url }),
        ...(identifier === undefined ? {} : { identifier }),
        ...(team === undefined ? {} : { team }),
        ...(state === undefined ? {} : { state })
      }
    }
  })

  if (hasMorePages && after !== undefined) {
    return {
      cursor: JSON.stringify({ after, headSince }),
      since: cutoff,
      pollAfter,
      items,
      hasMore: true
    }
  }

  return {
    cursor: undefined,
    since: headSince,
    pollAfter,
    items,
    hasMore: false
  }
})

const readLinearToken = (mcp: {
  readonly presetAccessToken: (presetId: "linear") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth" | "app"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("linear").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.linear,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "Linear token could not be read",
          cause
        })
    )
  )

export const linearSignalAdapter: SignalSourceAdapter<"linear"> = {
  source: "linear",
  eventType: "linear.received",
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
        server.preset.id === MCP_PRESET_ID.linear &&
        server.enabled &&
        server.status === MCP_CONNECTION_STATUS.connected
    ),
  listTargets: Effect.fn("Signals.linear.listTargets")(function* (deps) {
    const access = yield* readLinearToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: LINEAR_ACCOUNT,
            cursorAccount: LINEAR_ACCOUNT,
            label: access.account ?? "Linear"
          }
        ]
  }),
  baseline: Effect.fn("Signals.linear.baseline")(function* (deps) {
    const access = yield* readLinearToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.linear,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Linear is not connected"
      })
    }
    return yield* fetchLinearNotifications({
      token: access.token,
      since: undefined,
      baseline: true,
      fetch: deps.fetch
    })
  }),
  poll: Effect.fn("Signals.linear.poll")(function* (deps, _target, cursor) {
    const access = yield* readLinearToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.linear,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Linear is not connected"
      })
    }
    return yield* fetchLinearNotifications({
      token: access.token,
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
    const team = typeof row.detail?.["team"] === "string" ? row.detail["team"] : undefined
    const type = typeof row.detail?.["type"] === "string" ? row.detail["type"] : undefined
    const itemFields = {
      ...(url === undefined ? {} : { url }),
      ...(team === undefined ? {} : { team }),
      ...(type === undefined ? {} : { type })
    }
    return standardItemTriggerEvent(
      "linear.received",
      row,
      item,
      Object.keys(itemFields).length === 0 ? undefined : { itemFields }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.linear,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.linear,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined
      ? "Inspect it with Linear's MCP tools."
      : `Open the item in Linear at ${url}, or inspect it with Linear's MCP tools.`
  },
  sourceListingHint: "recent Linear notifications with connection_items_state()"
}
