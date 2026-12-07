import {
  gmailThreadUrl,
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_SERVICE_ID,
  type GoogleAccount
} from "@arden-hq/protocol/google"
import { SIGNAL_ERROR_KIND, SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { clipLine } from "@arden-hq/std/text"
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import type { EffectTarget } from "../../execution/tool-effect.js"
import { GOOGLE_DIAGNOSTIC, GoogleConnectionError } from "../../google/errors.js"
import type { GoogleConnections } from "../../google/service.js"
import type {
  ConnectionItemStore,
  FetchedConnectionItem
} from "../../persistence/connections/store.js"
import { iso } from "../../runtime/clock.js"
import {
  mapGoogleSignalError,
  redactText,
  SignalFetchError,
  standardItemTriggerEvent,
  type SignalSourceAdapter
} from "../adapter.js"

const API = "https://gmail.googleapis.com/gmail/v1/users/me"
const MAX_MESSAGES = 200
const RESET_COOLDOWN_MS = 60 * 60_000

const ProfileSchema = Schema.Struct({ historyId: Schema.String })
const MessageListSchema = Schema.Struct({
  messages: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String })))
})
const HistorySchema = Schema.Struct({
  historyId: Schema.String,
  nextPageToken: Schema.optionalKey(Schema.String),
  history: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        messagesAdded: Schema.optionalKey(
          Schema.Array(Schema.Struct({ message: Schema.Struct({ id: Schema.String }) }))
        )
      })
    )
  )
})
const MessageSchema = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  snippet: Schema.optionalKey(Schema.String),
  internalDate: Schema.optionalKey(Schema.String),
  payload: Schema.optionalKey(
    Schema.Struct({
      headers: Schema.optionalKey(
        Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String }))
      )
    })
  )
})

const GmailCursorSchema = Schema.fromJsonString(
  Schema.Struct({
    history_id: Schema.NonEmptyString,
    last_reset_at: Schema.optionalKey(Schema.String)
  })
)

interface ParsedGmailCursor {
  readonly historyId: string
  readonly lastResetAt: string | undefined
}

const parseGmailCursor = (raw: string | undefined): ParsedGmailCursor | undefined => {
  if (raw === undefined || raw.trim() === "") return undefined
  const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(GmailCursorSchema)(raw))
  if (decoded !== undefined) {
    return { historyId: decoded.history_id, lastResetAt: decoded.last_reset_at }
  }
  return { historyId: raw, lastResetAt: undefined }
}

const formatGmailCursor = (historyId: string, lastResetAt?: string): string =>
  lastResetAt === undefined
    ? historyId
    : JSON.stringify({ history_id: historyId, last_reset_at: lastResetAt })

export const SENT_BY_OWNER = "sent_by_owner"

export const gmailThreadTarget = (threadId: string): EffectTarget => ({
  source: "gmail",
  objectId: threadId
})

export const hasReadyGmail = (account: GoogleAccount): boolean =>
  account.authorizations.some(
    (auth) =>
      auth.service === GOOGLE_SERVICE_ID.gmail && auth.status === GOOGLE_AUTHORIZATION_STATUS.ready
  )

const httpStatus = (error: unknown, statuses: ReadonlyArray<number>): boolean =>
  error instanceof GoogleConnectionError &&
  error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http &&
  statuses.includes(error.diagnostic.status)

const toItem = Effect.fn("Signals.gmailItem")(function* (
  input: {
    readonly store: Pick<ConnectionItemStore["Service"], "threadOwned">
    readonly account: GoogleAccount
  },
  message: typeof MessageSchema.Type
): Effect.fn.Return<FetchedConnectionItem | undefined, SignalFetchError> {
  const headers = new Map(
    (message.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value])
  )
  const from = headers.get("from") ?? ""
  const sent = (message.labelIds ?? []).includes("SENT")
  if (sent) {
    const owned = yield* input.store
      .threadOwned({ source: "gmail", account: input.account.id, threadKey: message.threadId })
      .pipe(
        Effect.mapError(
          (cause) =>
            new SignalFetchError({
              source: SIGNAL_SOURCE.gmail,
              kind: SIGNAL_ERROR_KIND.unavailable,
              publicMessage: "Could not read Gmail thread ownership",
              cause
            })
        )
      )
    if (!owned) return undefined
  }
  const received = Number(message.internalDate)
  return {
    source: "gmail",
    account: input.account.id,
    externalId: message.id,
    threadKey: message.threadId,
    title: redactText(headers.get("subject") ?? "", 300) || "(no subject)",
    sender: from.length === 0 ? undefined : clipLine(from, 200),
    receivedAt: Number.isFinite(received)
      ? DateTime.formatIso(DateTime.makeUnsafe(received))
      : DateTime.formatIso(yield* DateTime.now),
    snippet: redactText(message.snippet ?? "", 280),
    detail: sent ? { [SENT_BY_OWNER]: true } : undefined
  }
})

export const fetchGmail = Effect.fn("Signals.fetchGmail")(function* (input: {
  readonly google: Pick<GoogleConnections["Service"], "request">
  readonly store: Pick<ConnectionItemStore["Service"], "threadOwned">
  readonly account: GoogleAccount
  readonly cursor: string | undefined
  readonly headOnly?: boolean
}): Effect.fn.Return<
  { readonly cursor: string; readonly items: ReadonlyArray<FetchedConnectionItem> },
  SignalFetchError
> {
  const get = <S extends Schema.Top>(schema: S, url: string) =>
    input.google.request({ service: "gmail", url, accountRef: input.account.id }).pipe(
      Effect.flatMap(({ value }) =>
        Schema.decodeUnknownEffect(schema)(value).pipe(
          Effect.mapError(
            (cause) =>
              new SignalFetchError({
                source: SIGNAL_SOURCE.gmail,
                kind: SIGNAL_ERROR_KIND.parse,
                publicMessage: "Gmail returned invalid data",
                cause
              })
          )
        )
      )
    )

  const readProfileOnly = Effect.gen(function* () {
    const profile = yield* get(ProfileSchema, `${API}/profile`)
    return { cursor: profile.historyId, items: [] as ReadonlyArray<FetchedConnectionItem> }
  }).pipe(
    Effect.mapError((cause) =>
      mapGoogleSignalError(SIGNAL_SOURCE.gmail, "Gmail fetch failed", cause)
    )
  )

  if (input.headOnly === true) return yield* readProfileOnly

  const fresh = Effect.gen(function* () {
    const profile = yield* get(ProfileSchema, `${API}/profile`)
    const query = new URLSearchParams({
      q: "in:inbox newer_than:3d -from:me",
      maxResults: String(MAX_MESSAGES)
    })
    const list = yield* get(MessageListSchema, `${API}/messages?${query}`)
    return { cursor: profile.historyId, ids: (list.messages ?? []).map((m) => m.id) }
  })

  const since = Effect.fnUntraced(function* (startHistoryId: string) {
    const records: Array<{ readonly id: string; readonly ids: ReadonlyArray<string> }> = []
    let pageToken: string | undefined
    let newest = startHistoryId
    let seen = 0
    for (let page = 0; page < 10 && seen <= MAX_MESSAGES; page += 1) {
      const query = new URLSearchParams({
        startHistoryId,
        historyTypes: "messageAdded",
        labelId: "INBOX",
        maxResults: "100",
        ...(pageToken === undefined ? {} : { pageToken })
      })
      const history = yield* get(HistorySchema, `${API}/history?${query}`)
      newest = history.historyId
      for (const entry of history.history ?? []) {
        const ids = (entry.messagesAdded ?? []).map((added) => added.message.id)
        records.push({ id: entry.id, ids })
        seen += ids.length
      }
      pageToken = history.nextPageToken
      if (pageToken === undefined) break
    }
    const ids = new Set<string>()
    let last: string | undefined
    for (const record of records) {
      const added = record.ids.filter((id) => !ids.has(id))
      if (ids.size > 0 && ids.size + added.length > MAX_MESSAGES)
        return { cursor: last ?? startHistoryId, ids: [...ids] }
      for (const id of added) ids.add(id)
      last = record.id
    }
    return { cursor: pageToken === undefined ? newest : (last ?? startHistoryId), ids: [...ids] }
  })

  const parsedCursor = parseGmailCursor(input.cursor)
  const nowMs = yield* Clock.currentTimeMillis
  const found = yield* (
    parsedCursor === undefined
      ? fresh.pipe(
          Effect.map((result) => ({ ...result, resetAt: undefined as string | undefined }))
        )
      : since(parsedCursor.historyId).pipe(
          Effect.map((result) => ({ ...result, resetAt: parsedCursor.lastResetAt })),
          Effect.catchIf(
            (e) => httpStatus(e, [404]),
            () => {
              const lastResetMs = Date.parse(parsedCursor.lastResetAt ?? "")
              if (Number.isFinite(lastResetMs) && nowMs - lastResetMs < RESET_COOLDOWN_MS) {
                return Effect.fail(
                  new SignalFetchError({
                    source: SIGNAL_SOURCE.gmail,
                    kind: SIGNAL_ERROR_KIND.network,
                    publicMessage: "Gmail history cursor expired repeatedly; waiting before resync"
                  })
                )
              }
              return fresh.pipe(Effect.map((result) => ({ ...result, resetAt: iso(nowMs) })))
            }
          )
        )
  ).pipe(
    Effect.mapError((cause) =>
      mapGoogleSignalError(SIGNAL_SOURCE.gmail, "Gmail fetch failed", cause)
    )
  )

  const query = new URLSearchParams([
    ["format", "metadata"],
    ["metadataHeaders", "From"],
    ["metadataHeaders", "Subject"]
  ])
  const read = yield* Effect.forEach(
    found.ids,
    (id) =>
      get(MessageSchema, `${API}/messages/${encodeURIComponent(id)}?${query}`).pipe(
        Effect.map(Option.some),
        Effect.catchIf(
          (error) => httpStatus(error, [404, 410]),
          () =>
            Effect.logInfo("A Gmail message is gone; skipped", {
              account: input.account.id,
              id
            }).pipe(Effect.as(Option.none<typeof MessageSchema.Type>()))
        ),
        Effect.mapError((cause) =>
          mapGoogleSignalError(SIGNAL_SOURCE.gmail, "Gmail fetch failed", cause)
        ),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(undefined),
            onSome: (message) => toItem(input, message)
          })
        )
      ),
    { concurrency: 5 }
  )
  return {
    cursor: formatGmailCursor(found.cursor, found.resetAt),
    items: read.filter((item) => item !== undefined)
  }
})

const accountForTarget = Effect.fnUntraced(function* (
  google: Pick<GoogleConnections["Service"], "list">,
  accountId: string
) {
  const listed = yield* google
    .list()
    .pipe(
      Effect.mapError((cause) =>
        mapGoogleSignalError(SIGNAL_SOURCE.gmail, "Google accounts could not be read", cause)
      )
    )
  const account = listed.accounts.find((a) => a.id === accountId && hasReadyGmail(a))
  if (account === undefined) {
    return yield* new SignalFetchError({
      source: SIGNAL_SOURCE.gmail,
      kind: SIGNAL_ERROR_KIND.auth,
      publicMessage: "Gmail account is no longer connected"
    })
  }
  return account
})

export const gmailSignalAdapter: SignalSourceAdapter<"gmail"> = {
  source: "gmail",
  eventType: "email.received",
  policy: {
    transport: "remote",
    baseIntervalMs: 60_000,
    requestTimeoutMs: 15_000,
    cycleDeadlineMs: 60_000,
    minBackoffMs: 15_000,
    maxBackoffMs: 15 * 60_000,
    jitter: 0.15,
    respectsRetryAfter: true,
    maxTargetConcurrency: 3
  },
  available: ({ googleAccounts }) => googleAccounts.some(hasReadyGmail),
  listTargets: (deps) =>
    deps.google.list().pipe(
      Effect.map((response) =>
        response.accounts.filter(hasReadyGmail).map((account) => ({
          accountKey: account.id,
          cursorAccount: account.id,
          label: account.email
        }))
      ),
      Effect.mapError((cause) =>
        mapGoogleSignalError(SIGNAL_SOURCE.gmail, "Google accounts could not be read", cause)
      )
    ),
  baseline: Effect.fn("Signals.gmail.baseline")(function* (deps, target, reason) {
    const account = yield* accountForTarget(deps.google, target.accountKey)
    const fetched = yield* fetchGmail({
      google: deps.google,
      store: deps.store,
      account,
      cursor: undefined,
      headOnly: reason === "reenable"
    })
    return {
      cursor: fetched.cursor,
      since: undefined,
      pollAfter: undefined,
      items: fetched.items
    }
  }),
  poll: Effect.fn("Signals.gmail.poll")(function* (deps, target, cursor) {
    const account = yield* accountForTarget(deps.google, target.accountKey)
    const fetched = yield* fetchGmail({
      google: deps.google,
      store: deps.store,
      account,
      cursor: cursor.cursor
    })
    return {
      cursor: fetched.cursor,
      since: undefined,
      pollAfter: undefined,
      items: fetched.items
    }
  }),
  toTriggerEvent: (row, item) =>
    row.detail?.[SENT_BY_OWNER] === true
      ? undefined
      : standardItemTriggerEvent("email.received", row, item, {
          touches: { target: gmailThreadTarget(row.threadKey), changedAt: row.receivedAt }
        }),
  resolveUrl: (item, context) => {
    const email = context.gmailAddresses.get(item.account)
    return email === undefined ? undefined : gmailThreadUrl(email, item.threadKey)
  },
  openHint: (item, context) => {
    const email = context.gmailAddresses.get(item.account)
    return email === undefined
      ? "Its Gmail account is no longer connected."
      : `Read the whole email with email_read(message_ref="${email}:${item.externalId}").`
  },
  sourceListingHint: "recent emails with connection_items_state()"
}
