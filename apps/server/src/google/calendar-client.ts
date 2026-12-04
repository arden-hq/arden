import { Schema } from "effect"
import type { EffectTarget } from "../execution/tool-effect.js"

const CALENDAR_API = "https://www.googleapis.com/calendar/v3"
export const PRIMARY_CALENDAR = "primary"

const eventsEndpoint = (calendarId: string): string =>
  `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`

const withParams = (base: string, params: Record<string, string | undefined>): URL => {
  const url = new URL(base)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  return url
}

export const calendarListUrl = (pageToken?: string): URL =>
  withParams(`${CALENDAR_API}/users/me/calendarList`, { maxResults: "250", pageToken })

export const calendarListEntryUrl = (calendarId: string): URL =>
  new URL(`${CALENDAR_API}/users/me/calendarList/${encodeURIComponent(calendarId)}`)

export const calendarFreeBusyUrl = (): URL => new URL(`${CALENDAR_API}/freeBusy`)

const opt = Schema.optionalKey
const optS = opt(Schema.String)
const optB = opt(Schema.Boolean)

export const CalendarListEntrySchema = Schema.Struct({
  id: Schema.NonEmptyString,
  summary: optS,
  summaryOverride: optS,
  accessRole: optS,
  primary: optB,
  timeZone: optS,
  selected: optB,
  deleted: optB
})
export type CalendarListEntry = (typeof CalendarListEntrySchema)["Type"]

export const CalendarListSchema = Schema.Struct({
  items: opt(Schema.Array(CalendarListEntrySchema)),
  nextPageToken: optS
})

const WRITE_ROLES: ReadonlySet<string | undefined> = new Set(["owner", "writer"])
export const canWriteCalendar = (accessRole: string | undefined): boolean =>
  WRITE_ROLES.has(accessRole)

export const isWatchedCalendar = (entry: CalendarListEntry): boolean =>
  entry.primary !== true &&
  entry.deleted !== true &&
  entry.selected === true &&
  (canWriteCalendar(entry.accessRole) || entry.accessRole === "reader")

export interface CalendarEventListQuery {
  readonly timeMin: string
  readonly timeMax?: string
  readonly maxResults: number
  readonly calendarId?: string
  readonly query?: string
  readonly pageToken?: string
}

export const calendarEventListUrl = (query: CalendarEventListQuery): URL =>
  withParams(eventsEndpoint(query.calendarId ?? PRIMARY_CALENDAR), {
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: query.timeMin,
    timeMax: query.timeMax,
    maxResults: String(query.maxResults),
    q: query.query === "" ? undefined : query.query,
    pageToken: query.pageToken
  })

export const calendarEventsUrl = (calendarId: string = PRIMARY_CALENDAR): URL =>
  new URL(eventsEndpoint(calendarId))

export const calendarEventUrl = (eventId: string, calendarId: string = PRIMARY_CALENDAR): URL =>
  new URL(`${eventsEndpoint(calendarId)}/${encodeURIComponent(eventId)}`)

export const calendarEventTarget = (eventId: string): EffectTarget => ({
  source: "calendar",
  objectId: eventId
})

const CalendarEventStartSchema = Schema.Struct({ date: optS, dateTime: optS, timeZone: optS })
export const CalendarAttachmentSchema = Schema.Struct({
  fileId: optS,
  fileUrl: Schema.NonEmptyString,
  title: optS,
  mimeType: optS,
  iconLink: optS
})
const CalendarConferenceEntryPointSchema = Schema.Struct({
  entryPointType: optS,
  uri: optS,
  label: optS
})
const CalendarConferenceDataSchema = Schema.Struct({
  entryPoints: opt(Schema.Array(CalendarConferenceEntryPointSchema))
})
const CalendarEventCommonFields = {
  id: Schema.NonEmptyString,
  attachments: opt(Schema.Array(CalendarAttachmentSchema)),
  summary: optS,
  description: optS,
  location: optS,
  htmlLink: optS,
  hangoutLink: optS,
  conferenceData: opt(CalendarConferenceDataSchema),
  end: opt(CalendarEventStartSchema),
  organizer: opt(Schema.Struct({ email: optS, self: optB })),
  attendees: opt(Schema.Array(Schema.Struct({ email: optS, responseStatus: optS, self: optB }))),
  status: optS
}
const CalendarEventSchema = Schema.Struct({
  ...CalendarEventCommonFields,
  start: CalendarEventStartSchema
})
export type CalendarListedEvent = (typeof CalendarEventSchema)["Type"]

export const calendarMeetingLink = (
  event: Pick<CalendarListedEvent, "hangoutLink" | "conferenceData">
): string | undefined => {
  const direct = event.hangoutLink?.trim()
  if (direct !== undefined && direct !== "") return direct
  const video = event.conferenceData?.entryPoints?.find(
    (entry) => entry.entryPointType === "video" && (entry.uri?.trim() ?? "") !== ""
  )
  return video?.uri?.trim() || undefined
}

export interface CalendarAttachmentSummary {
  readonly title: string
  readonly url: string
  readonly mime_type?: string
}

export const calendarAttachmentSummaries = (
  attachments: CalendarListedEvent["attachments"]
): ReadonlyArray<CalendarAttachmentSummary> =>
  (attachments ?? []).slice(0, 10).map((attachment) => ({
    title: attachment.title?.trim() || attachment.fileUrl,
    url: attachment.fileUrl,
    ...(attachment.mimeType === undefined || attachment.mimeType.trim() === ""
      ? {}
      : { mime_type: attachment.mimeType.trim() })
  }))

export const CALENDAR_EVENT_STATUS = {
  confirmed: "confirmed",
  tentative: "tentative",
  cancelled: "cancelled"
} as const
export const isCancelledStatus = (
  status: string | undefined
): status is typeof CALENDAR_EVENT_STATUS.cancelled => status === CALENDAR_EVENT_STATUS.cancelled

export const CalendarEventListSchema = Schema.Struct({
  items: opt(Schema.Array(CalendarEventSchema)),
  nextPageToken: optS
})

export const calendarSyncUrl = (
  query: ({ readonly syncToken: string } | { readonly timeMin: string }) & {
    readonly pageToken: string | undefined
    readonly calendarId?: string
  }
): URL =>
  withParams(eventsEndpoint(query.calendarId ?? PRIMARY_CALENDAR), {
    ...("syncToken" in query ? { syncToken: query.syncToken } : { timeMin: query.timeMin }),
    maxResults: "250",
    pageToken: query.pageToken
  })

const CalendarSyncEventSchema = Schema.Struct({
  ...CalendarEventCommonFields,
  start: opt(CalendarEventStartSchema),
  recurrence: opt(Schema.Array(Schema.String)),
  created: optS,
  updated: optS
})
export type CalendarSyncEvent = (typeof CalendarSyncEventSchema)["Type"]

export const CalendarSyncPageSchema = Schema.Struct({
  items: opt(Schema.Array(CalendarSyncEventSchema)),
  nextPageToken: optS,
  nextSyncToken: optS
})
