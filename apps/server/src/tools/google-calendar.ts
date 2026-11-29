import { sha256Hex } from "@arden-hq/std/hash"
import { canonicalJson } from "@arden-hq/std/json"
import { isoDateTimeWords } from "@arden-hq/std/time"
import { Effect, Option, Schema } from "effect"
import { randomUUID } from "node:crypto"

import type { CallEffects } from "../execution/tool-effect.js"
import {
  CalendarAttachmentSchema,
  PRIMARY_CALENDAR,
  calendarEventTarget,
  calendarEventUrl,
  calendarEventsUrl
} from "../google/calendar-client.js"
import type { JsonObject } from "../persistence/json.js"
import type { ServerTool } from "./define.js"
import {
  accountEmail,
  connectedAccountEmails,
  optBool,
  optStr,
  requiredAccountRefSchema,
  strField,
  strList,
  type GoogleToolConnections
} from "./google-accounts.js"
import {
  allDayText,
  currentEvent,
  event,
  eventData,
  makeCalendarReadTools,
  meetLink,
  namedEvent,
  type EventData
} from "./google-calendar-events.js"
import {
  RESPONSE_WORDS,
  calendarAttachmentRef,
  calendarIdSchema,
  calendarIdentityFields,
  calendarWriteGrant,
  checkRecurrence,
  eventTimes,
  isSeriesScope,
  meetRequest,
  notifiedGuests,
  notifyPhrase,
  parseEventRef,
  reminderBody,
  reminderText,
  rsvpFor,
  scopeText,
  sendUpdatesFor,
  timeFields,
  validEmail
} from "./google-calendar-rules.js"
import { GOOGLE_MIME, readDriveFileMetadata } from "./google-drive-support.js"
import { googleWriteMeta, jsonInit, makeGoogleClient, urlWith } from "./google-request.js"
import { defineGoogleTool } from "./google-tool-grant.js"
import { toolRefusal } from "./tool-failure.js"
import {
  approvalCard,
  intField,
  opt,
  optDesc,
  params,
  type ApprovalFieldEntry
} from "./tool-kit.js"

type CalendarAttachment = typeof CalendarAttachmentSchema.Type

const ATTACHMENT_ACCESS_NOTE =
  "These are links to Drive files. Guests keep their existing file access; use drive_share_file to grant access separately."

const ApprovedAttachmentsSchema = Schema.Struct({
  request_hash: Schema.String,
  attachments: Schema.Array(CalendarAttachmentSchema),
  target_id: opt(Schema.String),
  etag: opt(Schema.String)
})

const driveRefList = (desc: string) => opt(strList(desc, 1, 2_048, 25))
const AllDaySchema = optBool(
  "true for an all-day event: start and end are then dates, YYYY-MM-DD, both inclusive (a Monday-to-Wednesday event is start 2026-10-12, end 2026-10-14; end defaults to start)."
)
const AddMeetSchema = optBool("true to add a Google Meet link to the event.")
const RemindersSchema = optDesc(
  Schema.Array(intField("Minutes before start.", 0, 40_320)).check(Schema.isMaxLength(5)),
  "Popup reminders as minutes before the start, up to 5. Replaces the calendar defaults; an empty list means no reminders. Omit it to keep the calendar defaults."
)
const ScopeSchema = optDesc(
  Schema.Literals(["this", "series"]),
  'For a recurring event: "this" (default) changes only the instance event_ref names; "series" changes every occurrence. Ignored for a single event.'
)
const EventRefSchema = strField(
  "Exact account-qualified event_ref returned by calendar_search.",
  3,
  1_024
)

const resolveAttachments = async ({
  enabled,
  google,
  request,
  refs = [],
  signal,
  current,
  remove = [],
  approval
}: {
  readonly enabled: boolean
  readonly google: GoogleToolConnections
  readonly request: unknown
  readonly refs?: ReadonlyArray<string> | undefined
  readonly signal: AbortSignal
  readonly current?: {
    readonly id: string
    readonly etag?: string
    readonly attachments?: ReadonlyArray<CalendarAttachment>
  }
  readonly remove?: ReadonlyArray<string> | undefined
  readonly approval?: { readonly data?: JsonObject } | undefined
}): Promise<typeof ApprovedAttachmentsSchema.Type | undefined> => {
  if (!enabled) return undefined
  const requestHash = sha256Hex(canonicalJson(request, { lenient: true }))
  if (approval !== undefined) {
    const saved = Option.getOrUndefined(
      Schema.decodeUnknownOption(ApprovedAttachmentsSchema)(approval.data?.["calendar_attachments"])
    )
    if (
      saved === undefined ||
      saved.request_hash !== requestHash ||
      saved.target_id !== current?.id ||
      saved.etag !== current?.etag
    )
      throw toolRefusal(
        "The event or attachment request changed after approval. Read the event and request approval again; no attachment changes were sent.",
        "Attachment approval changed"
      )
    return saved
  }
  const add: CalendarAttachment[] = []
  for (const ref of refs) {
    const file = await readDriveFileMetadata({ google, fileRef: ref, signal })
    if (file.mimeType === GOOGLE_MIME.folder)
      throw toolRefusal(
        `${file.name} is a folder. Choose a file to attach.`,
        "Cannot attach a folder"
      )
    add.push({ fileId: file.id, fileUrl: file.url, title: file.name, mimeType: file.mimeType })
  }
  if (current !== undefined && current.etag === undefined)
    throw toolRefusal(
      "Google Calendar did not return this event's version. Read the event again before changing attachments.",
      "Event version unavailable"
    )
  const existing = current?.attachments ?? []
  const removed = new Set(remove)
  for (const ref of removed) {
    if (!existing.some((item) => calendarAttachmentRef(item) === ref))
      throw toolRefusal(
        `This event has no attachment ${ref}. Read the event again before removing it.`,
        "Attachment changed"
      )
  }
  const merged = new Map(
    existing
      .filter((item) => !removed.has(calendarAttachmentRef(item)))
      .map((item) => [calendarAttachmentRef(item), item])
  )
  for (const item of add) merged.set(calendarAttachmentRef(item), item)
  if (merged.size > 25)
    throw toolRefusal(
      "A Calendar event can have at most 25 attachments. Remove one before adding more.",
      "Too many attachments"
    )
  return {
    request_hash: requestHash,
    attachments: [...merged.values()],
    ...(current === undefined ? {} : { target_id: current.id, etag: current.etag })
  }
}

const nonEmpty = (label: string, value: string | null | undefined): ApprovalFieldEntry =>
  value ? [label, value] : false

const descriptionBody = (before: string, replacement: string | undefined) => {
  const text = replacement === "" ? "Remove description" : (replacement ?? before)
  return text === ""
    ? undefined
    : { label: "Description", text, ...(replacement === undefined ? {} : { before }) }
}

const eventContext = (
  data: EventData,
  timezone: string | undefined
): ReadonlyArray<ApprovalFieldEntry> => [
  ...timeFields({ ...data, timezone }, allDayText),
  nonEmpty("Where", data.location),
  nonEmpty("Repeats", data.recurrence.join("; ")),
  nonEmpty("Meet", data.meet_link),
  nonEmpty("Guests", data.attendees.map((guest) => guest.email).join(", ")),
  nonEmpty("Organizer", data.organizer)
]

const calendarWriteMeta = (
  display_name: string,
  approval_preview: string,
  destructive: boolean,
  idempotent: boolean
) =>
  googleWriteMeta("calendar", display_name, approval_preview, {
    display: [{ fact: "card", value: "calendar" }],
    concurrency_group: "calendar_write",
    destructive,
    idempotent
  })

const meetLines = (addMeet: boolean, link: string | null): ReadonlyArray<string> =>
  addMeet
    ? [
        link === null
          ? "Google is still creating the Meet link; read the event again shortly."
          : `Meet: ${link}`
      ]
    : []

const requireValidAttendees = (attendees: ReadonlyArray<string> | undefined): void => {
  if (attendees?.some((email) => !validEmail(email))) {
    throw toolRefusal("Every attendee must be a valid email address.", "Invalid attendee")
  }
}

const eventUrlWith = (
  baseUrl: string | URL,
  sendUpdates: "all" | "none",
  hasAttachments: boolean,
  addMeet: boolean
) =>
  urlWith(baseUrl.toString(), {
    sendUpdates,
    supportsAttachments: hasAttachments ? "true" : undefined,
    conferenceDataVersion: addMeet ? "1" : undefined
  })

const eventFieldsBody = (fields: {
  readonly id?: string | undefined
  readonly summary?: string | undefined
  readonly description?: string | undefined
  readonly location?: string | undefined
  readonly times: Readonly<Record<string, unknown>>
  readonly attendees?: ReadonlyArray<string> | undefined
  readonly recurrence?: ReadonlyArray<string> | undefined
  readonly addMeet: boolean
  readonly reminders?: ReadonlyArray<number> | undefined
  readonly attachments?: ReadonlyArray<CalendarAttachment> | undefined
}) => ({
  ...(fields.id === undefined ? {} : { id: fields.id }),
  ...(fields.attachments === undefined
    ? {}
    : { attachments: fields.attachments.map(({ fileId: _fileId, ...writable }) => writable) }),
  ...(fields.summary === undefined ? {} : { summary: fields.summary }),
  ...(fields.description === undefined ? {} : { description: fields.description }),
  ...(fields.location === undefined ? {} : { location: fields.location }),
  ...fields.times,
  ...(fields.attendees === undefined
    ? {}
    : { attendees: fields.attendees.map((email) => ({ email })) }),
  ...(fields.recurrence === undefined || fields.recurrence.length === 0
    ? {}
    : { recurrence: fields.recurrence }),
  ...(fields.addMeet ? { conferenceData: meetRequest() } : {}),
  ...(fields.reminders === undefined ? {} : { reminders: reminderBody(fields.reminders) })
})

const calendarPromptCard = (opts: {
  readonly preview: string
  readonly title: string
  readonly approve_label: string
  readonly fields: ReadonlyArray<ApprovalFieldEntry>
  readonly body:
    | { readonly label: string; readonly text: string; readonly before?: string }
    | undefined
  readonly attachments?: typeof ApprovedAttachmentsSchema.Type | undefined
  readonly currentAttachments?: ReadonlyArray<CalendarAttachment> | undefined
}) =>
  approvalCard({
    preview: opts.preview,
    title: opts.title,
    approve_label: opts.approve_label,
    fields: opts.fields,
    body: opts.body,
    attachments: (opts.attachments?.attachments ?? opts.currentAttachments ?? []).map((item) => ({
      kind: "link" as const,
      name: item.title ?? calendarAttachmentRef(item),
      media_type: item.mimeType ?? "application/octet-stream",
      url: item.fileUrl
    })),
    ...(opts.attachments === undefined
      ? {}
      : { data: { calendar_attachments: opts.attachments }, note: ATTACHMENT_ACCESS_NOTE })
  })

const calendarEventResult = (
  verb: "Created" | "Updated",
  data: EventData,
  extra: ReadonlyArray<string>
) => ({
  result: [`${verb} Calendar event: ${data.title}`, ...extra].join("\n"),
  preview: `${verb} ${data.title}`,
  data
})

export const makeCalendarTools = ({
  google
}: {
  readonly google: GoogleToolConnections
}): ReadonlyArray<ServerTool> => {
  const call = makeGoogleClient(google, "calendar")
  const emails = connectedAccountEmails(google, "calendar")
  const CreateParametersSchema = Schema.Struct({
    attachments: driveRefList(
      "Account-qualified Google Drive file_refs. Upload a local file with drive_upload first. Attaching a file does not grant guests access; use drive_share_file separately."
    ),
    account_ref: requiredAccountRefSchema(
      "calendar",
      "Connected Google Calendar account id or email.",
      emails
    ),
    calendar_id: calendarIdSchema("create the event in"),
    title: strField("Event title, from 1 to 1,024 characters.", 1, 1_024),
    start: strField(
      "Event start as an ISO 8601 date-time with an explicit offset or Z; a date, YYYY-MM-DD, when all_day.",
      1,
      128
    ),
    end: optStr(
      "Event end as an ISO 8601 date-time with an explicit offset or Z. Must be after start. Required unless all_day, where it is the last day, inclusive.",
      1,
      128
    ),
    all_day: AllDaySchema,
    timezone: optStr(
      "IANA display time zone attached to both start and end, such as America/New_York; timed start and end still need explicit offsets.",
      1,
      128
    ),
    recurrence: opt(
      strList(
        'Recurrence lines that make the event repeat, each starting RRULE:, EXDATE: or RDATE:, such as ["RRULE:FREQ=WEEKLY;BYDAY=MO"]. A timed recurring event also needs timezone.',
        6,
        512,
        10
      )
    ),
    add_meet: AddMeetSchema,
    reminders: RemindersSchema,
    description: optStr("Optional event description, up to 32,768 characters.", 0, 32_768),
    location: optStr("Optional event location, up to 2,048 characters.", 0, 2_048),
    attendees: Schema.Array(Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(320)))
      .check(Schema.isMaxLength(100))
      .pipe(Schema.withDecodingDefault(Effect.succeed([])))
      .pipe(
        Schema.annotateEncoded({
          description:
            "Attendee email addresses, up to 100. Defaults to none; non-empty sends invitations."
        })
      )
  })
  const refGrant = calendarWriteGrant({
    google,
    target: (input: { readonly event_ref: string; readonly calendar_id?: string }) => {
      const ref = parseEventRef(input.event_ref, input.calendar_id)
      return { accountRef: ref.account, calendarId: ref.calendarId }
    }
  })
  const loadTarget = async (
    input: {
      readonly event_ref: string
      readonly calendar_id?: string
      readonly scope?: "this" | "series"
    },
    signal: AbortSignal
  ) => {
    const ref = parseEventRef(input.event_ref, input.calendar_id)
    return { ref, current: await currentEvent(google, ref, input.scope ?? "this", signal) }
  }
  const targetCall = async (
    current: Awaited<ReturnType<typeof loadTarget>>["current"],
    ref: Awaited<ReturnType<typeof loadTarget>>["ref"],
    url: string,
    init: RequestInit,
    signal: AbortSignal,
    effects: CallEffects
  ) => {
    await effects.target(namedEvent(current.target))
    return call(url, ref.account, signal, { init, effects })
  }
  const targetCard = async (
    input: {
      readonly event_ref: string
      readonly calendar_id?: string
      readonly scope?: "this" | "series"
    },
    signal: AbortSignal,
    build: (target: Awaited<ReturnType<typeof loadTarget>> & { readonly data: EventData }) => {
      readonly preview: string
      readonly title: string
      readonly approve_label: string
      readonly titleLabel: string
      readonly extraFields: ReadonlyArray<ApprovalFieldEntry>
    }
  ) => {
    const loaded = await loadTarget(input, signal)
    const { ref, current } = loaded
    const data = eventData(current.target, current.account, ref.calendarId)
    const card = build({ ...loaded, data })
    return calendarPromptCard({
      currentAttachments: current.target.attachments,
      preview: card.preview,
      title: card.title,
      approve_label: card.approve_label,
      fields: [
        ...calendarIdentityFields(current.account, ref.calendarId),
        [card.titleLabel, data.title],
        ...eventContext(data, current.target.start?.timeZone),
        ["Applies to", scopeText(current.item, current.targetId)],
        ...card.extraFields
      ],
      body: descriptionBody(data.description, undefined)
    })
  }
  return [
    ...makeCalendarReadTools({ google, emails }),
    defineGoogleTool({
      google,
      grant: calendarWriteGrant({
        google,
        target: (input: typeof CreateParametersSchema.Type) => ({
          accountRef: input.account_ref,
          calendarId: input.calendar_id ?? PRIMARY_CALENDAR
        })
      }),
      name: "calendar_create_event",
      summary: "Adds an event to your calendar.",
      discovery: { group: "calendar" },
      description:
        "Create an event in a connected account's Google Calendar (the primary one unless calendar_id names a calendar you may write to); attendees receive invitations. Timed by default; all_day makes it an all-day event on dates. recurrence makes it repeat, add_meet adds a Google Meet link, reminders sets popup reminders, attachments attaches Drive files. A calendar other than primary needs a one-time user grant so Arden can check your access.",
      parameters: Schema.toStandardSchemaV1(CreateParametersSchema),
      metadata: calendarWriteMeta(
        "Create Calendar Event",
        "Create this Calendar event.",
        false,
        false
      ),
      approvalPrompt: async (input, ctx) =>
        calendarPromptCard({
          attachments: await resolveAttachments({
            enabled: input.attachments !== undefined,
            google,
            request: input,
            refs: input.attachments,
            signal: ctx.signal
          }),
          preview: `Create ${input.title}`,
          title: "Create this event?",
          approve_label: input.attendees.length > 0 ? "Create and invite" : "Create event",
          fields: [
            ...calendarIdentityFields(input.account_ref, input.calendar_id ?? PRIMARY_CALENDAR),
            ["Title", input.title],
            ...timeFields(input, allDayText),
            nonEmpty("Repeats", input.recurrence?.join("; ")),
            ["Where", input.location],
            input.add_meet === true && ["Meet", "Add a Google Meet link"],
            input.reminders !== undefined && ["Reminders", reminderText(input.reminders)],
            nonEmpty("Invites", input.attendees.join(", "))
          ],
          body:
            input.description === undefined
              ? undefined
              : { label: "Description", text: input.description }
        }),
      execute: async (input, ctx, effects) => {
        const attachments = await resolveAttachments({
          enabled: input.attachments !== undefined,
          google,
          request: input,
          refs: input.attachments,
          signal: ctx.signal,
          approval: ctx.approval
        })
        const calendarId = input.calendar_id ?? PRIMARY_CALENDAR
        requireValidAttendees(input.attendees)
        const allDay = input.all_day === true
        const times = eventTimes(
          { allDay, start: input.start, end: input.end, timezone: input.timezone },
          false
        )
        const recurrence = input.recurrence === undefined ? [] : checkRecurrence(input.recurrence)
        if (recurrence.length > 0 && !allDay && input.timezone === undefined) {
          throw toolRefusal(
            "A repeating timed event needs timezone, an IANA name such as America/New_York.",
            "Recurrence needs a time zone"
          )
        }
        const guests = notifiedGuests({
          account: accountEmail(google, input.account_ref),
          current: [],
          replacement: input.attendees
        })
        const url = eventUrlWith(
          calendarEventsUrl(calendarId),
          sendUpdatesFor(guests),
          attachments !== undefined,
          input.add_meet === true
        )
        const eventId = randomUUID().replaceAll("-", "")
        await effects.target(
          { ...calendarEventTarget(eventId), title: input.title },
          { creates: true }
        )
        const response = await call(url, input.account_ref, ctx.signal, {
          init: jsonInit(
            "POST",
            eventFieldsBody({
              id: eventId,
              summary: input.title,
              description: input.description,
              location: input.location,
              times,
              attendees: input.attendees.length === 0 ? undefined : input.attendees,
              recurrence,
              addMeet: input.add_meet === true,
              reminders: input.reminders,
              attachments: attachments?.attachments
            })
          ),
          effects
        })
        const created = event(response.value)
        await effects.created(namedEvent(created))
        const data = eventData(created, response.account.email, calendarId)
        return calendarEventResult("Created", data, [
          allDayText(data) ?? `${data.start} — ${data.end}`,
          ...meetLines(input.add_meet === true, data.meet_link),
          `Reference: ${data.event_ref}`
        ])
      }
    }),
    defineGoogleTool({
      google,
      grant: refGrant,
      name: "calendar_edit_event",
      summary: "Changes a calendar event.",
      discovery: { group: "calendar" },
      description:
        'Partially edit the event identified by calendar_search (on whichever calendar its event_ref names); time changes require both start and end (all_day: dates, end optional), and providing attendees replaces the list. Guests other than the user are emailed about any edit. On a recurring event scope "this" (default) edits one occurrence and "series" all of them. add_meet adds a Google Meet link; reminders replaces the popup reminders; add_attachments and remove_attachments change attached Drive files. A calendar other than primary needs a one-time user grant so Arden can check your access.',
      parameters: params({
        add_attachments: driveRefList(
          "Account-qualified Google Drive file_refs. Upload a local file with drive_upload first. Attaching a file does not grant guests access; use drive_share_file separately."
        ),
        remove_attachments: driveRefList(
          "Exact attachment_ref values returned by calendar_read_event to remove. Other attachments are preserved."
        ),
        calendar_id: calendarIdSchema("edit", true),
        event_ref: EventRefSchema,
        title: optStr("Replacement event title, from 1 to 1,024 characters.", 1, 1_024),
        start: optStr(
          "Replacement ISO 8601 start with an explicit offset or Z; a date, YYYY-MM-DD, when all_day. Provide start and end together (all_day: end is optional).",
          1,
          128
        ),
        end: optStr(
          "Replacement ISO 8601 end with an explicit offset or Z. Provide start and end together; end must be later. With all_day it is the last day, inclusive.",
          1,
          128
        ),
        all_day: AllDaySchema,
        scope: ScopeSchema,
        add_meet: AddMeetSchema,
        reminders: RemindersSchema,
        timezone: optStr(
          "Replacement IANA display time zone. Provide it with start and end; it does not replace explicit offsets.",
          1,
          128
        ),
        description: optStr("Replacement description. Empty clears it.", 0, 32_768),
        location: optStr("Replacement location. Empty clears it.", 0, 2_048),
        attendees: opt(
          strList(
            "Complete replacement attendee email list, up to 100. Providing it emails every attendee even when the list is unchanged; empty removes all; omit it to leave attendees alone.",
            3,
            320,
            100
          )
        )
      }),
      metadata: calendarWriteMeta("Edit Calendar Event", "Edit this Calendar event.", false, true),
      approvalPrompt: async (input, ctx) => {
        const { ref, current } = await loadTarget(input, ctx.signal)
        const attachments = await resolveAttachments({
          enabled: input.add_attachments !== undefined || input.remove_attachments !== undefined,
          google,
          request: input,
          refs: input.add_attachments,
          remove: input.remove_attachments,
          current: current.target,
          signal: ctx.signal
        })
        const before = eventData(current.target, current.account, ref.calendarId)
        const previousTimes = timeFields(
          {
            ...before,
            ...(current.target.start?.timeZone === undefined
              ? {}
              : { timezone: current.target.start.timeZone })
          },
          allDayText
        )
        const notified = notifiedGuests({
          account: current.account,
          current: current.target.attendees ?? [],
          replacement: input.attendees
        })
        return calendarPromptCard({
          attachments,
          currentAttachments: current.target.attachments,
          preview: input.title === undefined ? "Edit this Calendar event" : `Edit ${input.title}`,
          title: "Change this event?",
          approve_label:
            notified.length > 0 ? `Save and ${notifyPhrase(notified)}` : "Save changes",
          fields: [
            ...calendarIdentityFields(current.account, ref.calendarId),
            input.remove_attachments !== undefined && [
              "Remove attachments",
              (current.target.attachments ?? [])
                .filter((file) => input.remove_attachments?.includes(calendarAttachmentRef(file)))
                .map((file) => file.title ?? file.fileUrl)
                .join(", ")
            ],
            ["Event", before.title],
            ["Applies to", scopeText(current.item, current.targetId)],
            input.title !== undefined && { label: "Title", value: input.title, from: before.title },
            ...(input.start === undefined
              ? previousTimes
              : timeFields(input, allDayText).map((field) => ({
                  ...field,
                  from: previousTimes.find((previous) => previous.label === field.label)?.value
                }))),
            nonEmpty("Repeats", before.recurrence.join("; ")),
            input.location === undefined
              ? nonEmpty("Where", before.location)
              : {
                  label: "Where",
                  value: input.location || "Remove location",
                  from: before.location
                },
            input.add_meet === true
              ? ["Meet", "Add a Google Meet link"]
              : nonEmpty("Meet", before.meet_link),
            input.reminders !== undefined && ["Reminders", reminderText(input.reminders)],
            input.attendees === undefined
              ? nonEmpty("Guests", before.attendees.map((guest) => guest.email).join(", "))
              : [
                  "Invites",
                  input.attendees.length === 0 ? "Remove everyone" : input.attendees.join(", ")
                ],
            nonEmpty("Notifies", notified.join(", "))
          ],
          body: descriptionBody(before.description, input.description)
        })
      },
      execute: async (input, ctx, effects) => {
        const changed = Object.entries(input).some(
          ([key, value]) =>
            !["event_ref", "scope", "calendar_id"].includes(key) && value !== undefined
        )
        if (!changed) throw toolRefusal("Provide at least one event change.", "No event changes")
        requireValidAttendees(input.attendees)
        const allDay = input.all_day === true
        if (
          (input.start === undefined && (input.end !== undefined || allDay)) ||
          (input.start !== undefined && input.end === undefined && !allDay)
        )
          throw toolRefusal("Edit start and end together.", "Incomplete event time")
        if (input.timezone !== undefined && input.start === undefined)
          throw toolRefusal("Edit timezone together with start and end.", "Incomplete event time")
        const times =
          input.start === undefined
            ? {}
            : eventTimes(
                { allDay, start: input.start, end: input.end, timezone: input.timezone },
                true
              )
        const { ref, current } = await loadTarget(input, ctx.signal)
        const { targetId } = current
        const attachments = await resolveAttachments({
          enabled: input.add_attachments !== undefined || input.remove_attachments !== undefined,
          google,
          request: input,
          refs: input.add_attachments,
          remove: input.remove_attachments,
          current: current.target,
          signal: ctx.signal,
          approval: ctx.approval
        })
        const notified = notifiedGuests({
          account: current.account,
          current: current.target.attendees ?? [],
          replacement: input.attendees
        })
        const addMeet = input.add_meet === true && meetLink(current.target) === null
        const url = eventUrlWith(
          calendarEventUrl(targetId, ref.calendarId),
          sendUpdatesFor(notified),
          attachments !== undefined,
          addMeet
        )
        const response = await targetCall(
          current,
          ref,
          url,
          jsonInit(
            "PATCH",
            eventFieldsBody({
              times,
              addMeet,
              attachments: attachments?.attachments,
              summary: input.title,
              description: input.description,
              location: input.location,
              attendees: input.attendees,
              reminders: input.reminders
            }),
            attachments?.etag === undefined ? undefined : { "if-match": attachments.etag }
          ),
          ctx.signal,
          effects
        )
        const updated = event(response.value)
        if (updated.id !== targetId)
          throw toolRefusal(
            "Google Calendar returned a different event.",
            "Invalid Calendar response"
          )
        const data = eventData(updated, response.account.email, ref.calendarId)
        return calendarEventResult("Updated", data, [
          ...(isSeriesScope(current.item, targetId)
            ? ["Applied to every event in the series."]
            : []),
          ...meetLines(addMeet, data.meet_link)
        ])
      }
    }),
    defineGoogleTool({
      google,
      grant: refGrant,
      name: "calendar_delete_event",
      summary: "Removes a calendar event.",
      discovery: { group: "calendar" },
      description:
        'Delete the event identified by calendar_search (on whichever calendar its event_ref names) and send cancellation updates to guests other than the user. On a recurring event scope "this" (default) deletes one occurrence and "series" the whole series. A calendar other than primary needs a one-time user grant so Arden can check your access.',
      parameters: params({
        calendar_id: calendarIdSchema("delete from", true),
        event_ref: EventRefSchema,
        scope: ScopeSchema
      }),
      metadata: calendarWriteMeta(
        "Delete Calendar Event",
        "Delete this Calendar event.",
        true,
        true
      ),
      approvalPrompt: (input, ctx) =>
        targetCard(input, ctx.signal, ({ current, data }) => {
          const notified = notifiedGuests({
            account: current.account,
            current: current.target.attendees ?? []
          })
          return {
            preview: `Delete ${data.title}`,
            title: "Delete this event?",
            approve_label:
              notified.length > 0 ? `Delete and ${notifyPhrase(notified)}` : "Delete event",
            titleLabel: "Title",
            extraFields: [nonEmpty("Notifies", notified.join(", "))]
          }
        }),
      execute: async (input, ctx, effects) => {
        const { ref, current } = await loadTarget(input, ctx.signal)
        const { targetId } = current
        const notified = notifiedGuests({
          account: current.account,
          current: current.target.attendees ?? []
        })
        const url = urlWith(calendarEventUrl(targetId, ref.calendarId), {
          sendUpdates: sendUpdatesFor(notified)
        })
        await targetCall(current, ref, url, { method: "DELETE" }, ctx.signal, effects)
        return {
          result: isSeriesScope(current.item, targetId)
            ? `Deleted every event in the series of ${input.event_ref}.`
            : `Deleted Calendar event ${input.event_ref}.`,
          preview: "Calendar event deleted",
          data: { event_ref: input.event_ref, account_ref: ref.account }
        }
      }
    }),
    defineGoogleTool({
      google,
      grant: refGrant,
      name: "calendar_respond",
      summary: "Answers a calendar invitation.",
      discovery: { group: "calendar" },
      description:
        'Answer an invitation: accepted, declined or tentative, with an optional note to the organizer. Changes only your own response; the organizer is told. Refused if you were not invited or you are the organizer. On a recurring event scope "this" (default) answers one occurrence and "series" all of them. A calendar other than primary needs a one-time user grant so Arden can check your access.',
      parameters: params({
        calendar_id: calendarIdSchema("answer on", true),
        event_ref: EventRefSchema,
        response: Schema.Literals(["accepted", "declined", "tentative"]).annotate({
          description: "Your answer to the invitation."
        }),
        comment: optStr("Optional note to the organizer, up to 1,024 characters.", 0, 1_024),
        scope: ScopeSchema
      }),
      metadata: calendarWriteMeta(
        "Answer Calendar Invitation",
        "Answer this Calendar invitation.",
        false,
        true
      ),
      approvalPrompt: (input, ctx) =>
        targetCard(input, ctx.signal, ({ current, data }) => {
          rsvpFor(current, input)
          const words = RESPONSE_WORDS[input.response]
          return {
            preview: `${words.verb} ${data.title}`,
            title: `${words.verb} this invitation?`,
            approve_label: words.button,
            titleLabel: "Event",
            extraFields: [
              ["Notifies", current.target.organizer?.email],
              ["Your answer", words.answer],
              nonEmpty("Note", input.comment)
            ]
          }
        }),
      execute: async (input, ctx, effects) => {
        const { ref, current } = await loadTarget(input, ctx.signal)
        const body = rsvpFor(current, input)
        const { targetId } = current
        const url = urlWith(calendarEventUrl(targetId, ref.calendarId), { sendUpdates: "all" })
        const response = await targetCall(
          current,
          ref,
          url,
          jsonInit("PATCH", body),
          ctx.signal,
          effects
        )
        const data = eventData(event(response.value), response.account.email, ref.calendarId)
        const words = RESPONSE_WORDS[input.response]
        return {
          result: [
            `${words.verb}: ${data.title}`,
            allDayText(data) ?? `${isoDateTimeWords(data.start)} to ${isoDateTimeWords(data.end)}`,
            ...(isSeriesScope(current.item, targetId)
              ? ["Applied to every event in the series."]
              : []),
            ...(data.organizer === null ? [] : [`${data.organizer} was told.`])
          ].join("\n"),
          preview: `${words.verb} ${data.title}`,
          data
        }
      }
    })
  ]
}
