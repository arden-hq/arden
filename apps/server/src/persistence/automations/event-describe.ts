import { Predicate } from "effect"
import { AUTOMATION_EVENT_TYPE, isAutomationEventType } from "@arden-hq/protocol/automations"
import {
  SIGNAL_PAYLOAD_SHAPE,
  SIGNAL_SOURCES,
  signalSourceByEventType,
  signalSourceSpecByEventType
} from "@arden-hq/protocol/signals"
import { readChangeArgs } from "../../lib/memory-link.js"
import { iso } from "../../runtime/clock.js"
import { type BatchedEvent } from "./event-batch.js"
import { readField, readFlag, readNumber, readText, readTexts } from "./event-context.js"
import { connectionItemRef } from "../connections/item-ref.js"
import {
  CHANGE_AUTHORS,
  LISTED_VALUES,
  call,
  jsonText,
  listed,
  payloadLines,
  type EventLines,
  type ToolCall
} from "./event-text-basics.js"

const E = AUTOMATION_EVENT_TYPE
const dateOr = (raw: string | undefined, fb: number): number => {
  const t = Date.parse(raw ?? "")
  return Number.isFinite(t) ? t : fb
}
const join = (...parts: ReadonlyArray<string | false | undefined>): string =>
  parts.filter(Boolean).join("")
const calArg = (id?: string): string => (id === undefined ? "" : `, calendar_id=${jsonText(id)}`)
const sessionCall = (ref?: string): ReadonlyArray<ToolCall> =>
  ref === undefined ? [] : [call("session_read", `session_ref=${jsonText(ref)}`)]
const calEventCall = (id?: string, acct?: string, cal?: string): ToolCall | undefined =>
  id !== undefined && acct !== undefined
    ? call(
        "calendar_read_event",
        `event_id=${jsonText(id)}, account=${jsonText(acct)}${calArg(cal)}`
      )
    : undefined

const calSlotCall = (
  acct?: string,
  cal?: string,
  start?: string,
  end?: string
): ReadonlyArray<ToolCall> => {
  const startAt = Date.parse(start ?? "")
  if (!Number.isFinite(startAt)) return []
  const endAt = Date.parse(end ?? "")
  const b = (ms: number) => jsonText(iso(ms))
  const args = join(
    acct !== undefined && `account_ref=${jsonText(acct)}, `,
    cal !== undefined && `calendar_id=${jsonText(cal)}, `,
    `time_min=${b(startAt)}, time_max=${b(endAt > startAt ? endAt : startAt + 3_600_000)}`
  )
  return [call("calendar_search", args)]
}

const calAttachments = (e: BatchedEvent): ReadonlyArray<string> => {
  const raw = readField(e.context, "event.attachments")
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!Predicate.isObject(entry) || Array.isArray(entry)) return []
    const url = typeof entry["url"] === "string" ? entry["url"].trim() : ""
    const title = typeof entry["title"] === "string" ? entry["title"].trim() : ""
    if (url === "" && title === "") return []
    return [title !== "" && url !== "" && title !== url ? `${title} (${url})` : url || title]
  })
}

const calExcerpt = (
  e: BatchedEvent,
  title: string,
  extra: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const t = (p: string) => readText(e.context, p)
  const atts = readTexts(e.context, "event.attendees")
  const changed = readTexts(e.context, "event.changed_fields")
  const attachments = calAttachments(e)
  return [
    `Title: ${title}`,
    ...extra,
    ...(changed.length === 0 ? [] : [`Changed: ${changed.join(", ")}`]),
    ...(t("event.location") === undefined ? [] : [`Location: ${t("event.location")}`]),
    ...(t("event.meeting_link") === undefined ? [] : [`Meeting link: ${t("event.meeting_link")}`]),
    ...(t("event.html_link") === undefined ? [] : [`Calendar link: ${t("event.html_link")}`]),
    ...(atts.length === 0 ? [] : [`Attendees: ${atts.slice(0, LISTED_VALUES).join(", ")}`]),
    ...(t("event.organizer") === undefined ? [] : [`Organizer: ${t("event.organizer")}`]),
    ...(t("event.my_response") === undefined ? [] : [`Your answer: ${t("event.my_response")}`]),
    ...(t("event.description") === undefined ? [] : [`Description: ${t("event.description")}`]),
    ...(attachments.length === 0
      ? []
      : [`Attachments: ${attachments.slice(0, LISTED_VALUES).join(", ")}`])
  ]
}

const RUN_OUTCOMES: Readonly<Record<string, string>> = {
  finished: "finished",
  failed: "failed",
  needs_you: "stopped to ask the user"
}
const CAL_CHANGES: Readonly<Record<string, string>> = {
  created: "created",
  changed: "changed",
  cancelled: "cancelled"
}
const TASK_CHANGES: Readonly<Record<string, string>> = {
  created: "created",
  changed: "changed",
  blocked: "blocked"
}
const ASK_KINDS: Readonly<Record<string, string>> = {
  question: "Arden asked the user a question",
  approval: "Arden asked the user to approve a step",
  connection: "Arden asked the user to connect an account"
}
const CAPTURE_WAYS: Readonly<Record<string, string>> = {
  screenshot: "The user handed Arden a screenshot",
  quick: "The user sent a quick capture",
  phone: "The user sent a capture from iPhone"
}

export const batchedEventItemRef = (event: BatchedEvent): string | undefined => {
  const spec = signalSourceSpecByEventType(event.event_type)
  if (spec === undefined) return undefined
  if (spec.payloadShape === SIGNAL_PAYLOAD_SHAPE.item) {
    const item = readText(event.context, "item.item_id")
    return item === undefined
      ? undefined
      : connectionItemRef(readText(event.context, "item.title") ?? "", item)
  }
  return event.event_key === ""
    ? undefined
    : connectionItemRef(readText(event.context, "event.summary") ?? "", event.event_key)
}

export const describe = (event: BatchedEvent): EventLines => {
  const queuedAt = Date.parse(event.queued_at)
  const ctx = event.context
  const text = (p: string) => readText(ctx, p)
  const f = (p: string, fmt: (v: string) => string): string => {
    const v = text(p)
    return v === undefined ? "" : fmt(v)
  }
  const list = (v: string | undefined): ReadonlyArray<string> => (v === undefined ? [] : [v])
  const make = (what: string, source: string, extra?: Partial<EventLines>): EventLines => ({
    what,
    at: queuedAt,
    source,
    excerpt: [],
    followUps: [],
    note: undefined,
    ...extra
  })
  if (!isAutomationEventType(event.event_type))
    return make(
      `An event of type ${jsonText(event.event_type)} arrived`,
      "an event source this version of Arden does not know",
      {
        note: "No tool reads this event."
      }
    )
  switch (event.event_type) {
    case E.chat_quiet: {
      const ref = text("chat.session_ref")
      const [from, through, yours] = [
        readNumber(ctx, "chat.from_sequence"),
        readNumber(ctx, "chat.through_sequence"),
        readNumber(ctx, "chat.your_messages")
      ]
      return make(
        "A chat went quiet; its last message was",
        join(
          `the chat ${jsonText(text("chat.name") ?? "Untitled chat")}`,
          f("chat.space", (s) => ` in Space ${jsonText(s)}`),
          from !== undefined && through !== undefined && `, messages ${from} to ${through}`,
          yours !== undefined && `, ${yours} of them from the user`,
          "."
        ),
        {
          at: dateOr(text("chat.last_message_at"), queuedAt),
          excerpt: readTexts(ctx, "chat.excerpts"),
          followUps:
            ref === undefined
              ? []
              : [
                  call(
                    "session_read",
                    `session_ref=${jsonText(ref)}${through === undefined ? "" : `, around_seq=${through}`}`
                  )
                ],
          note: ref === undefined ? "The chat's session_ref was not recorded." : undefined
        }
      )
    }
    case E.wiki_changed: {
      const paths = readTexts(ctx, "change.paths")
      const [first] = paths
      return make(
        "Memory changed",
        join(
          `${paths.length === 1 ? "the Memory page" : `${paths.length} Memory pages:`} ${listed(paths)}`,
          f("change.source", (a) => `, changed by ${CHANGE_AUTHORS[a] ?? a}`),
          readFlag(ctx, "change.has_space_page") && ", including a Space page",
          "."
        ),
        {
          followUps:
            first === undefined
              ? []
              : [
                  call("wiki_read_change", readChangeArgs(first, text("change.saved_at"))),
                  call("wiki_read_page", `path=${jsonText(first)}`)
                ],
          note:
            first === undefined
              ? undefined
              : "The first call shows what this change did; the second shows the page as it is now."
        }
      )
    }
    case E.event_approaching:
    case E.event_ended:
    case E.calendar_changed: {
      const changed = event.event_type === E.calendar_changed
      const ended = event.event_type === E.event_ended
      const title = text("event.summary") ?? (changed ? "an event" : "Busy")
      const [start, acct, calId] = [
        text("event.start"),
        text("event.account"),
        text("event.calendar_id")
      ]
      const direct = calEventCall(text("event.event_id"), acct, calId)
      const change = text("event.change")
      const cancelled = changed && change === CAL_CHANGES.cancelled
      let followUps: ReadonlyArray<ToolCall> = direct === undefined ? [] : [direct]
      if (cancelled) followUps = calSlotCall(acct, calId, start, text("event.end"))
      else if (!changed && direct === undefined && start !== undefined) {
        const startAt = Date.parse(start)
        if (Number.isFinite(startAt))
          followUps = [
            call(
              "calendar_search",
              `query=${jsonText(title)}${acct === undefined ? "" : `, account_ref=${jsonText(acct)}`}${calArg(calId)}, time_min=${jsonText(start)}, time_max=${jsonText(iso(startAt + 60_000))}`
            )
          ]
      }
      const itemRef = changed ? batchedEventItemRef(event) : undefined
      const itemFollowUps =
        itemRef === undefined ? [] : [call("connection_item_read", `item=${jsonText(itemRef)}`)]
      const end = text("event.end")
      let extra: ReadonlyArray<string> = [
        ...(readFlag(ctx, "event.all_day") ? ["An all-day event"] : []),
        ...(!changed && !ended && end !== undefined ? [`Ends: ${end}`] : [])
      ]
      if (changed)
        extra = [
          ...(start === undefined ? [] : [`Starts: ${start}`]),
          ...(end === undefined ? [] : [`Ends: ${end}`]),
          ...(readFlag(ctx, "event.recurring") ? ["A recurring series"] : [])
        ]
      let atRaw = ended ? text("event.end") : start
      if (changed) atRaw = text("event.updated")
      return make(
        changed
          ? `The calendar event ${jsonText(title)} was ${CAL_CHANGES[change ?? ""] ?? "changed"}`
          : `The calendar event ${jsonText(title)} ${ended ? "ended" : "starts"}`,
        `Google Calendar${acct === undefined ? "" : ` of ${acct}`}.`,
        {
          at: dateOr(atRaw, queuedAt),
          excerpt: calExcerpt(event, title, extra),
          followUps: [...followUps, ...itemFollowUps],
          note: cancelled
            ? "It was cancelled, so no tool opens it now; its time slot shows what is there instead."
            : undefined
        }
      )
    }
    case E.automation_run_ended:
    case E.automation_system_run_ended:
      return make(
        `The Automation ${jsonText(text("run.automation") ?? "Untitled")} ${RUN_OUTCOMES[text("run.outcome") ?? ""] ?? "ended"}`,
        `the Automation with automation_ref ${jsonText(text("run.automation_ref") ?? "unknown")}.`,
        {
          excerpt: list(text("run.report")),
          followUps: sessionCall(text("run.session_ref")),
          note: "A run this event started never wakes another Automation when it ends."
        }
      )
    case E.email_received:
    case E.github_received:
    case E.gitlab_received:
    case E.linear_received:
    case E.sentry_received:
    case E.vercel_received:
    case E.stripe_received:
    case E.imessage_received: {
      const source = signalSourceByEventType(event.event_type)
      const spec = source === undefined ? undefined : SIGNAL_SOURCES[source]
      const itemRef = batchedEventItemRef(event)
      return make(
        spec?.arrivedSentence ?? "An item arrived",
        join(
          spec?.label ?? event.event_type,
          f("item.sender", (s) => `, from ${jsonText(s)}`),
          f("item.url", (u) => `, at ${u}`),
          "."
        ),
        {
          at: dateOr(text("item.received_at"), queuedAt),
          excerpt: [
            `${spec?.titleFieldLabel ?? "Title"}: ${text("item.title") ?? ""}`,
            ...list(text("item.snippet"))
          ],
          followUps:
            itemRef === undefined ? [] : [call("connection_item_read", `item=${jsonText(itemRef)}`)]
        }
      )
    }
    case E.ask_waiting: {
      const chat = text("ask.chat")
      return make(
        `${ASK_KINDS[text("ask.kind") ?? ""] ?? "Arden asked the user something"}${f("ask.tool", (t) => ` (${t})`)} and still waits; it asked`,
        join(
          chat === undefined ? "a chat" : `the chat ${jsonText(chat)}`,
          f("ask.space", (s) => ` in Space ${jsonText(s)}`),
          f("ask.automation", (a) => `, asked by the Automation ${jsonText(a)}`),
          "."
        ),
        {
          at: dateOr(text("ask.asked_at"), queuedAt),
          excerpt: [text("ask.text") ?? "", ...list(text("ask.detail"))],
          followUps: sessionCall(text("ask.session_ref")),
          note: "Only the user can answer it; an Automation cannot answer or approve it."
        }
      )
    }
    case E.mcp_event: {
      const server = text("app.server") ?? "an app"
      const omitted = readNumber(ctx, "app.data_omitted_bytes")
      return make(
        `The app ${jsonText(server)} sent the event ${jsonText(text("app.event") ?? "")}; it happened`,
        `the MCP server ${jsonText(server)}, event id ${jsonText(text("app.event_id") ?? "")}.`,
        {
          at: dateOr(text("app.at"), queuedAt),
          excerpt: payloadLines(readField(ctx, "app.data")),
          note:
            omitted === undefined
              ? `Act on it with ${jsonText(server)}'s own tools.`
              : `Its payload (${omitted} bytes) was too large to keep; read it with ${jsonText(server)}'s own tools.`
        }
      )
    }
    case E.capture_arrived: {
      const chat = text("capture.chat")
      return make(
        CAPTURE_WAYS[text("capture.via") ?? ""] ?? "The user captured something",
        join(
          chat === undefined ? "a new chat" : `the chat ${jsonText(chat)}`,
          f("capture.space", (s) => ` in Space ${jsonText(s)}`),
          "."
        ),
        {
          excerpt: list(text("capture.note")),
          followUps: sessionCall(text("capture.session_ref")),
          note: readFlag(ctx, "capture.screenshot")
            ? "The screenshot is in that chat's message."
            : undefined
        }
      )
    }
    case E.task_changed: {
      const [spaceRef, key, space, taskRef] = [
        text("task.space_ref"),
        text("task.key"),
        text("task.space"),
        text("task.task_ref")
      ]
      let followUps: ReadonlyArray<ToolCall> = []
      if (spaceRef !== undefined && key !== undefined)
        followUps = [call("task_get", `space_ref=${jsonText(spaceRef)}, key=${jsonText(key)}`)]
      else if (taskRef !== undefined)
        followUps = [call("task_get", `task_ref=${jsonText(taskRef)}`)]
      return make(
        `A Task was ${TASK_CHANGES[text("task.change") ?? ""] ?? "changed"}`,
        join(
          `the Task ${jsonText(text("task.text") ?? "")}`,
          key !== undefined &&
            ` (key ${key}, ${readFlag(ctx, "task.blocked") ? "blocked" : (text("task.status") ?? "open")})`,
          space === undefined ? ", not on a Space" : ` in Space ${jsonText(space)}`,
          "."
        ),
        { excerpt: list(text("task.summary")), followUps }
      )
    }
  }
}

export const sourceListing = (eventType: string): ReadonlyArray<string> => {
  switch (eventType) {
    case E.chat_quiet:
    case E.capture_arrived:
      return ["recent chats with session_list()"]
    case E.wiki_changed:
      return ["Memory changes with wiki_list_changes(since=...), since set before that time"]
    case E.event_approaching:
    case E.event_ended:
    case E.calendar_changed:
      return ["calendar events with calendar_search(time_min=..., time_max=...)"]
    case E.email_received:
    case E.github_received:
    case E.gitlab_received:
    case E.linear_received:
    case E.sentry_received:
    case E.vercel_received:
    case E.stripe_received:
    case E.imessage_received:
      return ["recent connection items with connection_items_state()"]
    default:
      return []
  }
}
