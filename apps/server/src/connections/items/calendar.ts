import type { GoogleAccount } from "@arden-hq/protocol/google"
import { clipLine } from "@arden-hq/std/text"
import { Clock, Effect, Option, Schema } from "effect"
import {
  CalendarSyncPageSchema,
  PRIMARY_CALENDAR,
  calendarAttachmentSummaries,
  calendarMeetingLink,
  calendarSyncUrl,
  isCancelledStatus,
  type CalendarSyncEvent
} from "../../google/calendar-client.js"
import { GOOGLE_DIAGNOSTIC, type GoogleConnectionError } from "../../google/errors.js"
import type { GoogleConnections } from "../../google/service.js"
import type { FetchedConnectionItem } from "../../persistence/connections/store.js"
import { iso } from "../../runtime/clock.js"
import { redactText } from "./gmail.js"

export const calendarItemAccount = (accountId: string, calendarId: string): string =>
  calendarId === PRIMARY_CALENDAR ? accountId : `${accountId}:${calendarId}`

class CalendarSyncError extends Schema.TaggedError<CalendarSyncError>()("CalendarSyncError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

const KnownAttachmentSchema = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
  mime_type: Schema.optionalKey(Schema.String)
})

const KnownEventSchema = Schema.Struct({
  summary: Schema.String,
  start: Schema.optionalKey(Schema.String),
  end: Schema.optionalKey(Schema.String),
  location: Schema.String,
  description: Schema.optionalKey(Schema.String),
  meeting_link: Schema.optionalKey(Schema.String),
  html_link: Schema.optionalKey(Schema.String),
  attachments: Schema.optionalKey(Schema.Array(KnownAttachmentSchema)),
  attendees: Schema.Array(Schema.String),
  recurring: Schema.Boolean,
  organizer: Schema.optionalKey(Schema.String),
  my_response: Schema.optionalKey(Schema.String)
})
type KnownEvent = (typeof KnownEventSchema)["Type"]

const decodeCursor = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      sync_token: Schema.NonEmptyString,
      events: Schema.optionalKey(Schema.Record(Schema.String, KnownEventSchema))
    })
  )
)

type CalendarChange = "created" | "changed" | "cancelled"

const CHANGE_WORDS: Record<CalendarChange, string> = {
  created: "New event",
  changed: "Event changed",
  cancelled: "Event cancelled"
}

const timeOf = (value: string | undefined): number | undefined => {
  const ms = Date.parse(value ?? "")
  return Number.isFinite(ms) ? ms : undefined
}

const endedBefore = (event: Pick<KnownEvent, "start" | "end" | "recurring">, nowMs: number) => {
  const end = timeOf(event.end) ?? timeOf(event.start)
  return !event.recurring && end !== undefined && end < nowMs
}

const knownEvent = (event: CalendarSyncEvent): KnownEvent => {
  const start = event.start?.dateTime ?? event.start?.date
  const end = event.end?.dateTime ?? event.end?.date
  const organizer = event.organizer?.email?.trim()
  const response = event.attendees?.find((a) => a.self === true)?.responseStatus
  const description = event.description?.trim()
  const redactedDescription =
    description === undefined || description === "" ? undefined : redactText(description, 2_000)
  const meetingLink = calendarMeetingLink(event)
  const htmlLink = event.htmlLink?.trim()
  const attachments = calendarAttachmentSummaries(event.attachments)
  return {
    summary: event.summary?.trim().slice(0, 200) ?? "",
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
    location: event.location?.trim() ?? "",
    ...(redactedDescription === undefined ? {} : { description: redactedDescription }),
    ...(meetingLink === undefined ? {} : { meeting_link: meetingLink }),
    ...(htmlLink === undefined || htmlLink === "" ? {} : { html_link: htmlLink }),
    ...(attachments.length === 0 ? {} : { attachments }),
    attendees: (event.attendees ?? [])
      .flatMap((a) => {
        const email = a.email?.trim()
        return email === undefined || email === "" ? [] : [email]
      })
      .slice(0, 20),
    recurring: event.recurrence !== undefined,
    ...(organizer === undefined || organizer === "" ? {} : { organizer }),
    ...(response === undefined ? {} : { my_response: response })
  }
}

const changedEventFields = (before: KnownEvent, after: KnownEvent): ReadonlyArray<string> => {
  const diffs: Array<string> = []
  if (before.summary !== after.summary) diffs.push("summary")
  if (before.start !== after.start) diffs.push("start")
  if (before.end !== after.end) diffs.push("end")
  if (before.location !== after.location) diffs.push("location")
  if (before.description !== after.description) diffs.push("description")
  if (before.meeting_link !== after.meeting_link) diffs.push("meeting_link")
  if (before.html_link !== after.html_link) diffs.push("html_link")
  if (JSON.stringify(before.attendees) !== JSON.stringify(after.attendees)) diffs.push("attendees")
  if (JSON.stringify(before.attachments ?? []) !== JSON.stringify(after.attachments ?? []))
    diffs.push("attachments")
  if (before.recurring !== after.recurring) diffs.push("recurring")
  if (before.organizer !== after.organizer) diffs.push("organizer")
  if (before.my_response !== after.my_response) diffs.push("my_response")
  return diffs
}

const calendarChange = (
  event: CalendarSyncEvent,
  known: KnownEvent | undefined,
  nowMs: number
): CalendarChange | undefined => {
  if (isCancelledStatus(event.status))
    return known === undefined || endedBefore(known, nowMs) ? undefined : "cancelled"
  if (endedBefore(knownEvent(event), nowMs)) return undefined
  if (known !== undefined) return "changed"
  const created = Date.parse(event.created ?? "")
  const updated = Date.parse(event.updated ?? "")
  return Number.isFinite(created) && Number.isFinite(updated) && updated - created <= 2 * 60_000
    ? "created"
    : "changed"
}

const calendarItem = (
  account: Pick<GoogleAccount, "id" | "email">,
  calendarId: string,
  event: CalendarSyncEvent,
  known: KnownEvent | undefined,
  nowMs: number
): FetchedConnectionItem | undefined => {
  const change = calendarChange(event, known, nowMs)
  if (change === undefined) return undefined
  const fields = change === "cancelled" ? known : knownEvent(event)
  if (fields === undefined) return undefined
  const changedFields =
    change === "changed" && known !== undefined ? changedEventFields(known, fields) : []
  if (change === "changed" && known !== undefined && changedFields.length === 0) return undefined
  const revision = event.updated ?? event.status ?? change
  const whatChanged = changedFields.length === 0 ? "" : ` (${changedFields.join(", ")})`
  const when = fields.start === undefined ? "" : `, starts ${fields.start}`
  const where = fields.location === "" ? "" : `, at ${fields.location}`
  return {
    source: "calendar",
    account: calendarItemAccount(account.id, calendarId),
    externalId: `${event.id}:${revision}`,
    threadKey: event.id,
    title: clipLine(redactText(fields.summary, 300) || "Event without a title", 300),
    sender: fields.organizer === undefined ? undefined : clipLine(fields.organizer, 200),
    receivedAt: event.updated ?? iso(nowMs),
    snippet: clipLine(
      redactText(`${CHANGE_WORDS[change]}${whatChanged}${when}${where}.`, 280),
      280
    ),
    detail: {
      change,
      event_id: event.id,
      account: account.email,
      ...(calendarId === PRIMARY_CALENDAR ? {} : { calendar_id: calendarId }),
      summary: fields.summary,
      ...(fields.start === undefined ? {} : { start: fields.start }),
      ...(fields.end === undefined ? {} : { end: fields.end }),
      location: fields.location,
      ...(fields.description === undefined ? {} : { description: fields.description }),
      ...(fields.meeting_link === undefined ? {} : { meeting_link: fields.meeting_link }),
      ...(fields.html_link === undefined ? {} : { html_link: fields.html_link }),
      ...(fields.attachments === undefined || fields.attachments.length === 0
        ? {}
        : {
            attachments: fields.attachments.map((attachment) => ({
              title: attachment.title,
              url: attachment.url,
              ...(attachment.mime_type === undefined ? {} : { mime_type: attachment.mime_type })
            }))
          }),
      ...(changedFields.length === 0 ? {} : { changed_fields: [...changedFields] }),
      attendees: [...fields.attendees],
      recurring: fields.recurring,
      ...(fields.organizer === undefined ? {} : { organizer: fields.organizer }),
      ...(fields.my_response === undefined ? {} : { my_response: fields.my_response }),
      ...(event.updated === undefined ? {} : { updated: event.updated })
    }
  }
}

export const fetchCalendar = Effect.fn("ConnectionItems.fetchCalendar")(function* (input: {
  readonly google: Pick<GoogleConnections["Service"], "request">
  readonly account: GoogleAccount
  readonly calendarId: string
  readonly cursor: string | undefined
}) {
  const { google, account, calendarId } = input
  const nowMs = yield* Clock.currentTimeMillis
  const cursor =
    input.cursor === undefined ? undefined : Option.getOrUndefined(decodeCursor(input.cursor))
  const read = (from: { readonly syncToken: string } | { readonly timeMin: string }) =>
    readPages(google, account, calendarId, from)
  const fresh = { timeMin: iso(nowMs) }
  const synced =
    cursor === undefined
      ? { ...(yield* read(fresh)), baseline: true }
      : yield* read({ syncToken: cursor.sync_token }).pipe(
          Effect.map((pages) => ({ ...pages, baseline: false })),
          Effect.catchTag("GoogleConnectionError", (error) =>
            error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http && error.diagnostic.status === 410
              ? read(fresh).pipe(Effect.map((pages) => ({ ...pages, baseline: true })))
              : Effect.fail(error)
          )
        )
  const knownBefore = synced.baseline ? {} : (cursor?.events ?? {})
  const items = synced.baseline
    ? []
    : synced.items.flatMap((event) => {
        const item = calendarItem(account, calendarId, event, knownBefore[event.id], nowMs)
        return item === undefined ? [] : [item]
      })
  const kept = new Map(Object.entries(knownBefore))
  for (const event of synced.items) {
    if (isCancelledStatus(event.status)) kept.delete(event.id)
    else kept.set(event.id, knownEvent(event))
  }
  const known = Object.fromEntries([...kept].filter(([, entry]) => !endedBefore(entry, nowMs)))
  return { cursor: JSON.stringify({ sync_token: synced.syncToken, events: known }), items }
})

const readPages = Effect.fnUntraced(function* (
  google: Pick<GoogleConnections["Service"], "request">,
  account: GoogleAccount,
  calendarId: string,
  from: { readonly syncToken: string } | { readonly timeMin: string }
): Effect.fn.Return<
  { readonly items: ReadonlyArray<CalendarSyncEvent>; readonly syncToken: string },
  CalendarSyncError | GoogleConnectionError
> {
  const items: Array<CalendarSyncEvent> = []
  let pageToken: string | undefined
  for (let page = 0; page < 100; page += 1) {
    const result = yield* google.request({
      service: "calendar",
      url: calendarSyncUrl({ ...from, pageToken, calendarId }).href,
      accountRef: account.id
    })
    const output = yield* Schema.decodeUnknownEffect(CalendarSyncPageSchema)(result.value).pipe(
      Effect.mapError(
        (cause) =>
          new CalendarSyncError({ message: "Google Calendar returned invalid sync data", cause })
      )
    )
    items.push(...(output.items ?? []))
    if (output.nextSyncToken !== undefined && output.nextSyncToken !== "")
      return { items, syncToken: output.nextSyncToken }
    if (output.nextPageToken === undefined || output.nextPageToken === pageToken)
      return yield* new CalendarSyncError({
        message: "Google Calendar ended a sync without a token"
      })
    pageToken = output.nextPageToken
  }
  return yield* new CalendarSyncError({ message: "Google Calendar sync exceeded the page limit" })
})
