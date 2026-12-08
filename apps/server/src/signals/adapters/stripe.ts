import { parseJsonBody } from "@arden-hq/protocol/common"
import { MCP_CONNECTION_STATUS, MCP_PRESET_ID } from "@arden-hq/protocol/mcp"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { parseRetryAfter, retryAfterHints } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Option, Predicate, Schema } from "effect"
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

const STRIPE_ACCOUNT = "stripe"
const DEFAULT_STRIPE_BASE_URL = "https://api.stripe.com"
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_MAX_PAGES = 10
const MAX_SEEN_IDS = 200
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF"
])

export const STRIPE_ACTIONABLE_EVENT_TYPES = [
  "payment_intent.payment_failed",
  "charge.dispute.created",
  "invoice.payment_failed",
  "customer.subscription.created",
  "customer.subscription.deleted",
  "checkout.session.completed"
] as const

const ACTIONABLE_SET: ReadonlySet<string> = new Set(STRIPE_ACTIONABLE_EVENT_TYPES)

const EVENT_LABELS: Readonly<Record<string, string>> = {
  "payment_intent.payment_failed": "Payment failed",
  "charge.dispute.created": "Dispute opened",
  "invoice.payment_failed": "Invoice payment failed",
  "customer.subscription.created": "Subscription created",
  "customer.subscription.deleted": "Subscription cancelled",
  "checkout.session.completed": "Checkout completed"
}

const opt = Schema.optionalKey

const StripeEventSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  created: Schema.Number,
  livemode: opt(Schema.Boolean),
  data: opt(
    Schema.NullOr(
      Schema.Struct({
        object: opt(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)))
      })
    )
  )
})

const StripeEventsResponseSchema = Schema.Struct({
  data: Schema.Array(StripeEventSchema),
  has_more: opt(Schema.Boolean)
})

const StripeCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    created: Schema.Number,
    seenIds: opt(Schema.Array(Schema.String)),
    startingAfter: opt(Schema.String),
    pendingCreated: opt(Schema.Number),
    pendingSeenIds: opt(Schema.Array(Schema.String))
  })
)

interface StripeCursor {
  readonly created: number
  readonly seenIds: ReadonlyArray<string>
  readonly startingAfter: string | undefined
  readonly pendingCreated: number | undefined
  readonly pendingSeenIds: ReadonlyArray<string> | undefined
}

const stripTrailingSlash = (value: string): string => value.replace(/\/+$/u, "")

const parseStripeCursor = (
  raw: string | undefined,
  since: string | undefined,
  fallbackUnix: number
): StripeCursor => {
  if (raw !== undefined && raw.trim() !== "") {
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(StripeCursorSchema)(raw))
    if (decoded !== undefined) {
      return {
        created: Math.floor(decoded.created),
        seenIds: decoded.seenIds ?? [],
        startingAfter: decoded.startingAfter,
        pendingCreated: decoded.pendingCreated,
        pendingSeenIds: decoded.pendingSeenIds
      }
    }
    const numeric = Number(raw)
    if (Number.isFinite(numeric) && numeric > 0) {
      return {
        created: Math.floor(numeric),
        seenIds: [],
        startingAfter: undefined,
        pendingCreated: undefined,
        pendingSeenIds: undefined
      }
    }
  }
  if (since !== undefined) {
    const parsed = Date.parse(since)
    if (Number.isFinite(parsed)) {
      return {
        created: Math.floor(parsed / 1_000),
        seenIds: [],
        startingAfter: undefined,
        pendingCreated: undefined,
        pendingSeenIds: undefined
      }
    }
  }
  return {
    created: fallbackUnix,
    seenIds: [],
    startingAfter: undefined,
    pendingCreated: undefined,
    pendingSeenIds: undefined
  }
}

const serializeStripeCursor = (cursor: StripeCursor): string =>
  JSON.stringify({
    created: cursor.created,
    ...(cursor.seenIds.length === 0 ? {} : { seenIds: cursor.seenIds.slice(-MAX_SEEN_IDS) }),
    ...(cursor.startingAfter === undefined ? {} : { startingAfter: cursor.startingAfter }),
    ...(cursor.pendingCreated === undefined ? {} : { pendingCreated: cursor.pendingCreated }),
    ...(cursor.pendingSeenIds === undefined || cursor.pendingSeenIds.length === 0
      ? {}
      : { pendingSeenIds: cursor.pendingSeenIds.slice(-MAX_SEEN_IDS) })
  })

const classifyStripeResponseError = (response: Response, nowMs: number): SignalFetchError => {
  if (response.status === 401) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.stripe,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Stripe authorization expired. Reconnect Stripe in Settings."
    })
  }
  if (response.status === 403) {
    return new SignalFetchError({
      source: SIGNAL_SOURCE.stripe,
      kind: SIGNAL_ERROR_KIND.permission,
      publicMessage: "Stripe authorization does not allow reading events."
    })
  }
  if (response.status === 429) {
    const retryAfterMs = parseRetryAfter(retryAfterHints(response.headers), nowMs)
    return new SignalFetchError({
      source: SIGNAL_SOURCE.stripe,
      kind: SIGNAL_ERROR_KIND.rateLimit,
      publicMessage: "Stripe rate limit reached (HTTP 429).",
      ...(retryAfterMs === undefined ? {} : { retryAfterMs })
    })
  }
  const retryAfterMs =
    response.status >= 500 ? parseRetryAfter(retryAfterHints(response.headers), nowMs) : undefined
  return new SignalFetchError({
    source: SIGNAL_SOURCE.stripe,
    kind: SIGNAL_ERROR_KIND.network,
    publicMessage: `Stripe answered ${response.status} for events`,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs })
  })
}

const readStringField = (
  obj: Readonly<Record<string, unknown>> | undefined,
  keys: ReadonlyArray<string>
): string | undefined => {
  if (obj === undefined) return undefined
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === "string" && value.trim() !== "") return value.trim()
  }
  return undefined
}

const readNumberField = (
  obj: Readonly<Record<string, unknown>> | undefined,
  keys: ReadonlyArray<string>
): number | undefined => {
  if (obj === undefined) return undefined
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return undefined
}

const formatAmount = (
  amount: number | undefined,
  currency: string | undefined
): string | undefined => {
  if (amount === undefined) return undefined
  const upper = currency?.toUpperCase()
  const code = upper === undefined ? "" : `${upper} `
  if (upper !== undefined && ZERO_DECIMAL_CURRENCIES.has(upper)) {
    return `${code}${Math.round(amount)}`
  }
  return `${code}${(amount / 100).toFixed(2)}`
}

const readFailureReason = (
  obj: Readonly<Record<string, unknown>> | undefined
): string | undefined => {
  if (obj === undefined) return undefined
  const lastError = obj["last_payment_error"]
  if (Predicate.isObject(lastError) && !Array.isArray(lastError)) {
    const message = lastError["message"]
    if (typeof message === "string" && message.trim() !== "") return message.trim()
  }
  return readStringField(obj, ["reason", "cancellation_reason"])
}

const stripeEventUrl = (eventId: string): string =>
  `https://dashboard.stripe.com/events/${encodeURIComponent(eventId)}`

export const fetchStripeEvents = Effect.fn("Signals.fetchStripe")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
  readonly baseline?: boolean
  readonly maxPages?: number
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): Effect.fn.Return<SignalFetchOutcome, SignalFetchError> {
  const fetcher = input.fetch ?? globalThis.fetch
  const baseUrl = stripTrailingSlash(input.baseUrl ?? DEFAULT_STRIPE_BASE_URL)
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES
  const now = yield* DateTime.now
  const nowMs = DateTime.toEpochMillis(now)
  const nowUnix = Math.floor(nowMs / 1_000)

  const fetchPage = Effect.fnUntraced(function* (params: {
    readonly limit: number
    readonly createdGte?: number
    readonly startingAfter?: string
  }) {
    const query = new URLSearchParams({ limit: String(params.limit) })
    if (params.createdGte !== undefined) query.set("created[gte]", String(params.createdGte))
    if (params.startingAfter !== undefined) query.set("starting_after", params.startingAfter)
    for (const type of STRIPE_ACTIONABLE_EVENT_TYPES) {
      query.append("types[]", type)
    }
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetcher(`${baseUrl}/v1/events?${query}`, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden"
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
        }),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.stripe,
          kind:
            cause instanceof Error && cause.name === "TimeoutError"
              ? SIGNAL_ERROR_KIND.timeout
              : SIGNAL_ERROR_KIND.network,
          publicMessage: "Stripe could not be reached",
          cause
        })
    })
    if (!response.ok) return yield* classifyStripeResponseError(response, nowMs)
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.stripe,
          kind: SIGNAL_ERROR_KIND.parse,
          publicMessage: "Stripe sent invalid JSON",
          cause
        })
    })
    return yield* Schema.decodeUnknownEffect(StripeEventsResponseSchema)(body).pipe(
      Effect.mapError(
        (cause) =>
          new SignalFetchError({
            source: SIGNAL_SOURCE.stripe,
            kind: SIGNAL_ERROR_KIND.parse,
            publicMessage: "Stripe sent unexpected event data",
            cause
          })
      )
    )
  })

  if (input.baseline === true) {
    const decoded = yield* fetchPage({ limit: 25 })
    const headUnix = decoded.data[0]?.created ?? nowUnix
    const seenAtHead = decoded.data
      .filter((event) => event.created === headUnix)
      .map((event) => event.id)
    return {
      cursor: serializeStripeCursor({
        created: headUnix,
        seenIds: seenAtHead,
        startingAfter: undefined,
        pendingCreated: undefined,
        pendingSeenIds: undefined
      }),
      since: iso(headUnix * 1_000),
      pollAfter: undefined,
      items: []
    }
  }

  const parsedCursor = parseStripeCursor(input.cursor, input.since, nowUnix)
  const seenAtCutoff = new Set(parsedCursor.seenIds)
  const collected: Array<typeof StripeEventSchema.Type> = []
  let startingAfter: string | undefined = parsedCursor.startingAfter
  let hasMorePages = false

  for (let page = 0; page < maxPages; page += 1) {
    const decoded = yield* fetchPage({
      limit: 25,
      createdGte: parsedCursor.created,
      ...(startingAfter === undefined ? {} : { startingAfter })
    })
    collected.push(...decoded.data)
    const lastId = decoded.data.at(-1)?.id
    if (decoded.has_more !== true || lastId === undefined) {
      hasMorePages = false
      startingAfter = undefined
      break
    }
    startingAfter = lastId
    hasMorePages = true
  }

  const actionable = collected.filter(
    (event) =>
      ACTIONABLE_SET.has(event.type) &&
      (event.created > parsedCursor.created ||
        (event.created === parsedCursor.created && !seenAtCutoff.has(event.id)))
  )

  let pendingCreated = parsedCursor.pendingCreated ?? parsedCursor.created
  const pendingSeenSet = new Set<string>(
    parsedCursor.pendingSeenIds ??
      (pendingCreated === parsedCursor.created ? parsedCursor.seenIds : [])
  )
  for (const event of actionable) {
    if (event.created > pendingCreated) {
      pendingCreated = event.created
      pendingSeenSet.clear()
      pendingSeenSet.add(event.id)
    } else if (event.created === pendingCreated) {
      pendingSeenSet.add(event.id)
    }
  }

  const items: ReadonlyArray<FetchedConnectionItem> = actionable.map((event) => {
    const obj = event.data?.object ?? undefined
    const objectId = readStringField(obj, ["id"])
    const amount = formatAmount(
      readNumberField(obj, ["amount", "amount_due", "amount_total"]),
      readStringField(obj, ["currency"])
    )
    const customerEmail = readStringField(obj, ["customer_email", "receipt_email"])
    const reason = readFailureReason(obj)
    const label = EVENT_LABELS[event.type] ?? event.type
    const title = [
      label,
      ...(amount === undefined ? [] : [`(${amount})`]),
      ...(customerEmail === undefined ? [] : [`for ${customerEmail}`])
    ].join(" ")
    const livemode = event.livemode ?? true
    const snippetParts = [
      event.type,
      ...(objectId === undefined ? [] : [`(${objectId})`]),
      ...(reason === undefined ? [] : [`— ${reason}`]),
      ...(livemode ? [] : ["[test mode]"])
    ]
    const url = stripeEventUrl(event.id)
    return {
      source: "stripe",
      account: STRIPE_ACCOUNT,
      externalId: event.id,
      threadKey: objectId ?? event.id,
      title: clipLine(redactText(title, 300), 300),
      sender: clipLine(event.type, 200),
      receivedAt: iso(event.created * 1_000),
      snippet: clipLine(redactText(snippetParts.join(" "), 280), 280),
      detail: {
        url,
        type: event.type,
        livemode,
        ...(objectId === undefined ? {} : { object_id: objectId }),
        ...(amount === undefined ? {} : { amount })
      }
    }
  })

  if (hasMorePages && startingAfter !== undefined) {
    return {
      cursor: serializeStripeCursor({
        created: parsedCursor.created,
        seenIds: parsedCursor.seenIds,
        startingAfter,
        pendingCreated,
        pendingSeenIds: [...pendingSeenSet]
      }),
      since: iso(parsedCursor.created * 1_000),
      pollAfter: undefined,
      items,
      hasMore: true
    }
  }

  return {
    cursor: serializeStripeCursor({
      created: pendingCreated,
      seenIds: [...pendingSeenSet],
      startingAfter: undefined,
      pendingCreated: undefined,
      pendingSeenIds: undefined
    }),
    since: iso(pendingCreated * 1_000),
    pollAfter: undefined,
    items,
    hasMore: false
  }
})

const readStripeToken = (mcp: {
  readonly presetAccessToken: (presetId: "stripe") => Effect.Effect<
    | {
        readonly token: string
        readonly source: "token" | "oauth" | "app"
        readonly account: string | undefined
      }
    | undefined,
    unknown
  >
}) =>
  mcp.presetAccessToken("stripe").pipe(
    Effect.mapError(
      (cause) =>
        new SignalFetchError({
          source: SIGNAL_SOURCE.stripe,
          kind: SIGNAL_ERROR_KIND.auth,
          publicMessage: "Stripe token could not be read",
          cause
        })
    )
  )

export const makeStripeSignalAdapter = (options?: {
  readonly baseUrl?: string
  readonly fetch?: typeof globalThis.fetch
}): SignalSourceAdapter<"stripe"> => ({
  source: "stripe",
  eventType: "stripe.received",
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
        server.preset.id === MCP_PRESET_ID.stripe &&
        server.enabled &&
        server.status === MCP_CONNECTION_STATUS.connected
    ),
  listTargets: Effect.fn("Signals.stripe.listTargets")(function* (deps) {
    const access = yield* readStripeToken(deps.mcp)
    return access === undefined
      ? []
      : [
          {
            accountKey: STRIPE_ACCOUNT,
            cursorAccount: STRIPE_ACCOUNT,
            label: access.account ?? "Stripe"
          }
        ]
  }),
  baseline: Effect.fn("Signals.stripe.baseline")(function* (deps) {
    const access = yield* readStripeToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.stripe,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Stripe is not connected"
      })
    }
    return yield* fetchStripeEvents({
      token: access.token,
      cursor: undefined,
      since: undefined,
      baseline: true,
      ...(options?.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      fetch: options?.fetch ?? deps.fetch
    })
  }),
  poll: Effect.fn("Signals.stripe.poll")(function* (deps, _target, cursor) {
    const access = yield* readStripeToken(deps.mcp)
    if (access === undefined) {
      return yield* new SignalFetchError({
        source: SIGNAL_SOURCE.stripe,
        kind: SIGNAL_ERROR_KIND.auth,
        publicMessage: "Stripe is not connected"
      })
    }
    return yield* fetchStripeEvents({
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
    const type = typeof row.detail?.["type"] === "string" ? row.detail["type"] : undefined
    const livemode =
      typeof row.detail?.["livemode"] === "boolean" ? row.detail["livemode"] : undefined
    const itemFields = {
      ...(url === undefined ? {} : { url }),
      ...(type === undefined ? {} : { type }),
      ...(livemode === undefined ? {} : { livemode })
    }
    return standardItemTriggerEvent(
      "stripe.received",
      row,
      item,
      Object.keys(itemFields).length === 0 ? undefined : { itemFields }
    )
  },
  resolveUrl: (item) =>
    connectionItemUrl({
      source: SIGNAL_SOURCE.stripe,
      threadKey: item.threadKey,
      detail: item.detail
    }),
  openHint: (item) => {
    const url = connectionItemUrl({
      source: SIGNAL_SOURCE.stripe,
      threadKey: item.threadKey,
      detail: item.detail
    })
    return url === undefined
      ? "Read the stored preview with connection_item_read, or inspect it with Stripe's MCP tools."
      : `Open the event in Stripe at ${url}, read the stored preview with connection_item_read, or inspect it with Stripe's MCP tools.`
  },
  sourceListingHint: "recent Stripe events with connection_items_state()"
})

export const stripeSignalAdapter: SignalSourceAdapter<"stripe"> = makeStripeSignalAdapter()
