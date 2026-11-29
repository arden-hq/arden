import { countOf } from "@arden-hq/std/count"
import { isoDateTimeWords, parseCalendarDay, utcDay } from "@arden-hq/std/time"
import { Predicate, Schema } from "effect"
import { randomUUID } from "node:crypto"

import {
  CalendarAttachmentSchema,
  CalendarListEntrySchema,
  PRIMARY_CALENDAR,
  calendarListEntryUrl,
  canWriteCalendar
} from "../google/calendar-client.js"
import { optStr, type GoogleToolConnections } from "./google-accounts.js"
import { decodeGoogle, googleCall } from "./google-request.js"
import type { GoogleGrantDescription, GoogleToolGrant } from "./google-tool-grant.js"
import { toolRefusal } from "./tool-failure.js"

interface CalendarGuest {
  readonly email?: string | undefined
  readonly self?: boolean | undefined
}

export const CalendarDateTimeSchema = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
  )
)

export const calendarIdSchema = (
  verb: string,
  fromEventRef = false
): Schema.optionalKey<Schema.String> =>
  optStr(
    `Calendar to ${verb}: an id from calendar_list_calendars. ${fromEventRef ? 'Defaults to the calendar in event_ref, otherwise "primary".' : 'Defaults to "primary".'}`,
    1,
    320
  )

export const calendarAttachmentRef = (attachment: typeof CalendarAttachmentSchema.Type): string =>
  attachment.fileId ?? attachment.fileUrl

export const notifiedGuests = ({
  account,
  current,
  replacement
}: {
  readonly account: string
  readonly current: ReadonlyArray<CalendarGuest>
  readonly replacement?: ReadonlyArray<string> | undefined
}): ReadonlyArray<string> => {
  const own = account.toLowerCase()
  const seen = new Set<string>()
  const others: string[] = []
  const guests: ReadonlyArray<CalendarGuest> = [
    ...current,
    ...(replacement ?? []).map((email) => ({ email }))
  ]
  for (const guest of guests) {
    const email = guest.email?.trim()
    if (!email || guest.self === true) continue
    const key = email.toLowerCase()
    if (key === own || seen.has(key)) continue
    seen.add(key)
    others.push(email)
  }
  return others
}

export const sendUpdatesFor = (notified: ReadonlyArray<string>): "all" | "none" =>
  notified.length > 0 ? "all" : "none"

export const notifyPhrase = (notified: ReadonlyArray<string>): string =>
  notified.length === 0 ? "" : `notify ${countOf(notified.length, "guest")}`

export const calendarEventRef = (account: string, calendarId: string, eventId: string): string =>
  calendarId === PRIMARY_CALENDAR
    ? `${account}:${eventId}`
    : `${account}:${encodeURIComponent(calendarId)}:${eventId}`

export const parseCalendarEventRef = (
  value: string,
  calendarId?: string
): { readonly account: string; readonly calendarId: string; readonly id: string } | undefined => {
  const parts = value.split(":")
  const check = (account: string | undefined, id: string | undefined) =>
    account?.includes("@") && id && !/\s/u.test(id) ? { account, id } : undefined
  if (parts.length === 2) {
    const found = check(parts[0], parts[1])
    return found === undefined
      ? undefined
      : { ...found, calendarId: calendarId ?? PRIMARY_CALENDAR }
  }
  if (parts.length === 3) {
    const [account, calendar, id] = parts
    const found = check(account, id)
    if (!found || !calendar) return undefined
    try {
      const decoded = decodeURIComponent(calendar)
      return calendarId !== undefined && calendarId !== decoded
        ? undefined
        : { ...found, calendarId: decoded }
    } catch {
      return undefined
    }
  }
  return undefined
}

export const parseEventRef = (
  value: string,
  calendarId?: string
): { readonly account: string; readonly calendarId: string; readonly id: string } => {
  const ref = parseCalendarEventRef(value, calendarId)
  if (ref === undefined) {
    throw toolRefusal(
      "Use the exact account-qualified event_ref returned by calendar_search.",
      "Invalid event reference"
    )
  }
  return ref
}

const EVENT_SCOPE = { this: "this", series: "series" } as const
export type EventScope = (typeof EVENT_SCOPE)[keyof typeof EVENT_SCOPE]

export const scopeTargetId = (
  scope: EventScope,
  event: { readonly id: string; readonly recurringEventId?: string | undefined }
): string => (scope === EVENT_SCOPE.series ? (event.recurringEventId ?? event.id) : event.id)

const dayOf = (value: string): Date | undefined =>
  parseCalendarDay(value) === undefined ? undefined : new Date(`${value}T00:00:00Z`)

const addDays = (day: Date, days: number): string => utcDay(day.getTime() + days * 86_400_000)

const requireDay = (value: string, field: string): Date => {
  const day = dayOf(value)
  if (day === undefined) {
    throw toolRefusal(`${field} must be a calendar date, YYYY-MM-DD.`, "Invalid event date")
  }
  return day
}

const allDayTimes = (
  start: string,
  end: string | undefined
): { readonly start: { readonly date: string }; readonly end: { readonly date: string } } => {
  const first = requireDay(start, "start")
  const last = end === undefined ? first : requireDay(end, "end")
  if (last < first) {
    throw toolRefusal("An all-day end date cannot be before start.", "Invalid event date")
  }
  return { start: { date: utcDay(first.getTime()) }, end: { date: addDays(last, 1) } }
}

export const allDayDays = (
  start: string,
  endExclusive: string | undefined
): { readonly start: string; readonly end: string } => {
  const first = dayOf(start)
  const exclusive = endExclusive === undefined ? undefined : dayOf(endExclusive)
  return first === undefined || exclusive === undefined || exclusive <= first
    ? { start, end: start }
    : { start, end: addDays(exclusive, -1) }
}

export const parseDateTime = (value: string, field: string): string => {
  const date = new Date(value)
  if (
    !Schema.is(CalendarDateTimeSchema)(value) ||
    !Number.isFinite(date.getTime()) ||
    parseCalendarDay(value.slice(0, 10)) === undefined
  ) {
    throw toolRefusal(
      `${field} must be a valid ISO date and time with an explicit offset or Z.`,
      `Invalid ${field.toLowerCase()}`
    )
  }
  return date.toISOString()
}

export const validEmail = (value: string): boolean =>
  value === value.trim() && /^[^@\s]+@[^@\s]+$/u.test(value)

export const eventTimes = (
  input: {
    readonly allDay: boolean
    readonly start: string
    readonly end: string | undefined
    readonly timezone: string | undefined
  },
  patch: boolean
): {
  readonly start: Readonly<Record<string, string | null>>
  readonly end: Readonly<Record<string, string | null>>
} => {
  if (input.allDay) {
    const days = allDayTimes(input.start, input.end)
    const clear = patch ? { dateTime: null, timeZone: null } : {}
    return { start: { ...days.start, ...clear }, end: { ...days.end, ...clear } }
  }
  if (input.end === undefined) {
    throw toolRefusal("A timed event needs an end.", "Incomplete event time")
  }
  const start = parseDateTime(input.start, "start")
  const end = parseDateTime(input.end, "end")
  if (end <= start) throw toolRefusal("Event end must be after start.", "Invalid event time")
  const extra = {
    ...(input.timezone === undefined ? {} : { timeZone: input.timezone }),
    ...(patch ? { date: null } : {})
  }
  return { start: { dateTime: start, ...extra }, end: { dateTime: end, ...extra } }
}

export const checkRecurrence = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const trimmed = lines.map((line) => line.trim())
  const bad = trimmed.find((line) => !/^(?:RRULE:|(?:EXDATE|RDATE)[:;])\S/u.test(line))
  if (bad !== undefined) {
    throw toolRefusal(
      `Recurrence lines must start with RRULE:, EXDATE: or RDATE:, such as RRULE:FREQ=WEEKLY;BYDAY=MO. Got ${JSON.stringify(bad)}.`,
      "Invalid recurrence"
    )
  }
  return trimmed
}

export const reminderBody = (
  minutes: ReadonlyArray<number>
): {
  readonly useDefault: false
  readonly overrides: ReadonlyArray<{ readonly method: "popup"; readonly minutes: number }>
} => ({
  useDefault: false,
  overrides: [...new Set(minutes)].map((value) => ({ method: "popup" as const, minutes: value }))
})

export const meetRequest = (): {
  readonly createRequest: {
    readonly requestId: string
    readonly conferenceSolutionKey: { readonly type: string }
  }
} => ({
  createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } }
})

export const reminderText = (minutes: ReadonlyArray<number>): string =>
  minutes.length === 0
    ? "None"
    : minutes.map((value) => (value === 0 ? "at start" : `${value} min before`)).join(", ")

const SCOPE_TEXT = { series: "Every event in the series", single: "This event only" } as const
type ScopeText = (typeof SCOPE_TEXT)[keyof typeof SCOPE_TEXT]

export const scopeText = (
  item: {
    readonly id: string
    readonly recurringEventId?: string | undefined
    readonly recurrence?: ReadonlyArray<string> | undefined
  },
  targetId: string
): ScopeText | undefined => {
  if (item.recurringEventId === undefined && (item.recurrence?.length ?? 0) === 0) return undefined
  return targetId !== item.id || item.recurringEventId === undefined
    ? SCOPE_TEXT.series
    : SCOPE_TEXT.single
}

export const isSeriesScope = (
  item: {
    readonly id: string
    readonly recurringEventId?: string | undefined
    readonly recurrence?: ReadonlyArray<string> | undefined
  },
  targetId: string
): boolean => scopeText(item, targetId) === SCOPE_TEXT.series

export const timeFields = (
  input: {
    readonly start?: string | undefined
    readonly end?: string | undefined
    readonly all_day?: boolean | undefined
    readonly timezone?: string | undefined
  },
  formatAllDay: (data: { start: string; end: string; all_day: boolean }) => string | null
): ReadonlyArray<{ readonly label: string; readonly value: string }> => {
  if (input.start === undefined) return []
  if (input.all_day === true) {
    const days = { start: input.start, end: input.end ?? input.start, all_day: true }
    return [{ label: "When", value: formatAllDay(days) ?? input.start }]
  }
  return [
    { label: "Starts", value: isoDateTimeWords(input.start) },
    ...(input.end === undefined ? [] : [{ label: "Ends", value: isoDateTimeWords(input.end) }]),
    ...(input.timezone === undefined ? [] : [{ label: "Time zone", value: input.timezone }])
  ]
}

export type RsvpAnswer = "accepted" | "declined" | "tentative"

export const RESPONSE_WORDS: Readonly<
  Record<RsvpAnswer, { readonly verb: string; readonly button: string; readonly answer: string }>
> = {
  accepted: { verb: "Accepted", button: "Accept", answer: "Yes" },
  declined: { verb: "Declined", button: "Decline", answer: "No" },
  tentative: { verb: "Answered maybe to", button: "Reply maybe", answer: "Maybe" }
}

const isEntry = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const rsvpFor = (
  current: {
    readonly target: { readonly organizer?: { readonly self?: boolean } }
    readonly rawTarget: unknown
  },
  input: { readonly response: RsvpAnswer; readonly comment?: string | undefined }
): {
  readonly attendees: ReadonlyArray<Readonly<Record<string, unknown>>>
  readonly attendeesOmitted: true
} => {
  if (current.target.organizer?.self === true) {
    throw toolRefusal(
      "You organize this event, so there is no invitation to answer. Use calendar_edit_event to change it or calendar_delete_event to cancel it.",
      "You are the organizer"
    )
  }
  const rawAttendees = Predicate.hasProperty(current.rawTarget, "attendees")
    ? current.rawTarget.attendees
    : undefined
  const own = (Array.isArray(rawAttendees) ? rawAttendees.filter(isEntry) : []).find(
    (entry) => entry["self"] === true
  )
  if (own === undefined) {
    throw toolRefusal(
      "You are not a guest of this event, so there is no invitation to answer.",
      "Not invited"
    )
  }
  return {
    attendees: [
      {
        ...own,
        responseStatus: input.response,
        ...(input.comment === undefined ? {} : { comment: input.comment })
      }
    ],
    attendeesOmitted: true
  }
}

export const calendarIdentityFields = (
  account: string,
  calendarId: string
): ReadonlyArray<readonly [string, string]> => [
  ["Account", account],
  ["Calendar", calendarId === PRIMARY_CALENDAR ? "Primary calendar" : calendarId]
]

export const LIST_CALENDARS_GRANT: GoogleGrantDescription = {
  grant: "calendar_list",
  what: "see your list of calendars",
  note: "Approving asks Google to let Arden see which calendars you have and your role on each."
}

export const FREE_BUSY_GRANT: GoogleGrantDescription = {
  grant: "calendar_freebusy",
  what: "check when calendars are busy",
  note: "Approving asks Google to let Arden see when calendars are busy, not what the events are."
}

export const calendarWriteGrant = <Input>({
  google,
  target
}: {
  readonly google: GoogleToolConnections
  readonly target: (input: Input) => {
    readonly accountRef: string | undefined
    readonly calendarId: string
  }
}): GoogleToolGrant<Input> => ({
  ...LIST_CALENDARS_GRANT,
  note: "Approving asks Google to let Arden see your role on this calendar, so it can tell whether you may change it.",
  target: (input) => {
    const resolved = target(input)
    return resolved.calendarId === PRIMARY_CALENDAR
      ? undefined
      : { accountRef: resolved.accountRef }
  },
  validate: (input, ctx) => calendarWriteAccess({ google, ...target(input), signal: ctx.signal })
})

const decodeCalendarEntry = decodeGoogle(CalendarListEntrySchema, {
  service: "calendar",
  label: "calendar"
})

export const calendarWriteAccess = async (input: {
  readonly google: GoogleToolConnections
  readonly accountRef: string | undefined
  readonly calendarId: string
  readonly signal: AbortSignal
}): Promise<void> => {
  if (input.calendarId === PRIMARY_CALENDAR) return
  const response = await googleCall({
    google: input.google,
    service: "calendar",
    url: calendarListEntryUrl(input.calendarId).href,
    accountRef: input.accountRef,
    signal: input.signal
  })
  const role = decodeCalendarEntry(response.value).accessRole
  if (!canWriteCalendar(role)) {
    throw toolRefusal(
      `This calendar is read-only for ${response.account.email} (access role: ${role ?? "unknown"}). Events on it cannot be created, changed, deleted or answered.`,
      "Calendar is read-only"
    )
  }
}
