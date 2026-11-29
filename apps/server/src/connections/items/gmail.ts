import {
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_SERVICE_ID,
  type GoogleAccount
} from "@arden-hq/protocol/google"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Option, Schema } from "effect"
import type { EffectTarget } from "../../execution/tool-effect.js"
import { GOOGLE_DIAGNOSTIC, GoogleConnectionError } from "../../google/errors.js"
import type { GoogleConnections } from "../../google/service.js"
import type {
  ConnectionItemStore,
  FetchedConnectionItem
} from "../../persistence/connections/store.js"

export class FetchError extends Schema.TaggedError<FetchError>()("ConnectionFetchError", {
  source: Schema.String,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " "
}

const CODE_WORDS =
  /\b(codes?|passcode|pin|otp|one-time|verification|verify|2fa|two-factor|2-step|log ?in|sign-?in)\b/i

export const redactText = (text: string, max: number): string => {
  const plain = text
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, "$1")
    .replace(/(?<![\w/:.+=-])(?=[\w/+=-]*\d)(?=[\w/+=-]*[A-Za-z])[\w/+=-]{20,}/g, "[redacted]")
    .replace(/\b\d{3}[- ]\d{3}\b|\b\d{5,}\b/g, "[number]")
  const coded = CODE_WORDS.test(plain)
    ? plain
        .replace(/\b\d{4}\b/g, "[number]")
        .replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{6,8}\b/g, "[redacted]")
    : plain
  return clipLine(coded, max)
}

const API = "https://gmail.googleapis.com/gmail/v1/users/me"
const MAX_MESSAGES = 200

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

const fetchFailed = (cause: unknown): FetchError =>
  new FetchError({ source: "gmail", message: "Gmail fetch failed", cause })

export const fetchGmail = Effect.fn("ConnectionItems.fetchGmail")(function* (input: {
  readonly google: Pick<GoogleConnections["Service"], "request">
  readonly store: Pick<ConnectionItemStore["Service"], "threadOwned">
  readonly account: GoogleAccount
  readonly cursor: string | undefined
}): Effect.fn.Return<
  { readonly cursor: string; readonly items: ReadonlyArray<FetchedConnectionItem> },
  FetchError
> {
  const get = <S extends Schema.Top>(schema: S, url: string) =>
    input.google
      .request({ service: "gmail", url, accountRef: input.account.id })
      .pipe(Effect.flatMap(({ value }) => Schema.decodeUnknownEffect(schema)(value)))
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
  const found = yield* (
    input.cursor === undefined
      ? fresh
      : since(input.cursor).pipe(
          Effect.catchIf(
            (e) => httpStatus(e, [404]),
            () => fresh
          )
        )
  ).pipe(Effect.mapError(fetchFailed))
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
        Effect.mapError(fetchFailed),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(undefined),
            onSome: (message) => toItem(input, message)
          })
        )
      ),
    { concurrency: 5 }
  )
  return { cursor: found.cursor, items: read.filter((item) => item !== undefined) }
})

const toItem = Effect.fn("ConnectionItems.gmailItem")(function* (
  input: {
    readonly store: Pick<ConnectionItemStore["Service"], "threadOwned">
    readonly account: GoogleAccount
  },
  message: typeof MessageSchema.Type
): Effect.fn.Return<FetchedConnectionItem | undefined, FetchError> {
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
            new FetchError({ source: "gmail", message: "Could not read the thread", cause })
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
