import type { JsonValue } from "@arden-hq/protocol"
import {
  AUTOMATION_CONDITION,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_EVENTS,
  CONDITION_OPERATOR,
  TRIGGER_STATE,
  TRIGGER_TYPE,
  type AutomationComparisonCondition,
  type AutomationCondition,
  type AutomationConditionOperator,
  type AutomationEventLink,
  type AutomationEventType,
  type AutomationOldCondition,
  type AutomationSkippedEvent,
  type AutomationTrigger,
  type EventAutomationTrigger
} from "@arden-hq/protocol/automations"
import { readField } from "./event-context.js"

const E = AUTOMATION_EVENT_TYPE
const NO_LINK: AutomationEventLink = { kind: "none" }

export const runOnlyIfSentences = (
  matched: ReadonlyArray<EventAutomationTrigger>
): readonly [string, ...Array<string>] | undefined => {
  const out: Array<string> = []
  for (const t of matched) {
    if (t.run_only_if.kind !== TRIGGER_STATE.sentence) return undefined
    if (!out.includes(t.run_only_if.sentence)) out.push(t.run_only_if.sentence)
  }
  const [first, ...rest] = out
  return first === undefined ? undefined : [first, ...rest]
}

export const skippedEventOf = (
  eventType: AutomationEventType,
  context: Readonly<Record<string, JsonValue>>
): AutomationSkippedEvent => {
  const text = (p: string): string | undefined => {
    const v = readField(context, p)
    return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined
  }
  const chatLink = (pre: string): AutomationEventLink => {
    const [session_id, session_ref] = [text(`${pre}.session_id`), text(`${pre}.session_ref`)]
    return session_id && session_ref ? { kind: "chat", session_id, session_ref } : NO_LINK
  }
  const fb = AUTOMATION_EVENTS[eventType].name
  const res = (
    title: string | undefined,
    link: AutomationEventLink = NO_LINK
  ): AutomationSkippedEvent => ({
    event_type: eventType,
    title: title ?? fb,
    link
  })
  switch (eventType) {
    case E.event_approaching:
    case E.event_ended:
    case E.calendar_changed:
      return res(text("event.summary"))
    case E.wiki_changed: {
      const val = readField(context, "change.paths")
      const paths = Array.isArray(val)
        ? val.filter((p): p is string => typeof p === "string" && p !== "")
        : []
      const first = paths[0]
      return first === undefined
        ? res(fb)
        : res(paths.length === 1 ? first : `${first} and ${paths.length - 1} more`, {
            kind: "memory_page",
            path: first
          })
    }
    case E.chat_quiet:
      return res(text("chat.name") ?? "Untitled chat", chatLink("chat"))
    case E.email_received:
    case E.github_received:
    case E.gitlab_received:
    case E.linear_received:
    case E.sentry_received:
    case E.vercel_received:
    case E.stripe_received:
    case E.imessage_received: {
      const [item_id, url] = [text("item.item_id"), text("item.url")]
      let link: AutomationEventLink = NO_LINK
      if (item_id !== undefined)
        link =
          url === undefined
            ? { kind: "connection_item", item_id }
            : { kind: "connection_item_with_page", item_id, url }
      return res(text("item.title"), link)
    }
    case E.task_changed: {
      const [item_id, task_ref] = [text("task.item_id"), text("task.task_ref")]
      let link: AutomationEventLink = NO_LINK
      if (item_id !== undefined)
        link =
          task_ref === undefined
            ? { kind: "task", item_id }
            : { kind: "task_with_ref", item_id, task_ref }
      return res(text("task.text"), link)
    }
    case E.mcp_event: {
      const [server, ev] = [text("app.server"), text("app.event")]
      return res(server && ev ? `${server}: ${ev}` : fb)
    }
    case E.ask_waiting:
    case E.capture_arrived: {
      const ask = eventType === E.ask_waiting
      return res(text(ask ? "ask.text" : "capture.note"), chatLink(ask ? "ask" : "capture"))
    }
    case E.automation_run_ended:
    case E.automation_system_run_ended:
      return res(text("run.automation"), chatLink("run"))
  }
}

type FieldWords = {
  readonly subject: string
  readonly value?: (v: string) => string
  readonly flag?: readonly [string, string]
}
type Words = { readonly text: string; readonly readable: boolean }

const CHANGE_AUTHORS: Readonly<Record<string, string>> = {
  user: "you",
  agent: "an agent",
  automation: "an Automation",
  system: "Arden"
}
const FIELD_WORDS: Readonly<Record<string, FieldWords>> = {
  "event.minutes_until": { subject: "the minutes until it starts" },
  "change.paths": { subject: "the changed pages" },
  "change.page_count": { subject: "the number of changed pages" },
  "change.source": { subject: "the change author", value: (v) => CHANGE_AUTHORS[v] ?? `"${v}"` },
  "change.has_space_page": {
    subject: "it touches a Space page",
    flag: ["it touches a Space page", "it does not touch a Space page"]
  },
  "item.title": { subject: "the title" },
  "item.sender": { subject: "the sender" },
  "github.received:item.sender": { subject: "the repository" },
  "gitlab.received:item.sender": { subject: "the project" },
  "gitlab.received:item.action": { subject: "the to-do action" },
  "gitlab.received:item.target_type": { subject: "the target type" },
  "linear.received:item.sender": { subject: "the actor" },
  "linear.received:item.team": { subject: "the team" },
  "linear.received:item.type": { subject: "the notification type" },
  "sentry.received:item.title": { subject: "the issue" },
  "sentry.received:item.sender": { subject: "the project" },
  "sentry.received:item.level": { subject: "the issue level" },
  "sentry.received:item.organization": { subject: "the organization" },
  "vercel.received:item.title": { subject: "the deployment" },
  "vercel.received:item.sender": { subject: "the project" },
  "vercel.received:item.state": { subject: "the deployment state" },
  "vercel.received:item.target": { subject: "the deployment target" },
  "stripe.received:item.title": { subject: "the Stripe event" },
  "stripe.received:item.sender": { subject: "the event type" },
  "stripe.received:item.type": { subject: "the Stripe event type" },
  "stripe.received:item.livemode": {
    subject: "it is in live mode",
    flag: ["it is in live mode", "it is in test mode"]
  },
  "imessage.received:item.title": { subject: "the chat" },
  "imessage.received:item.snippet": { subject: "the message text" },
  "task.change": { subject: "what happened to the Task" },
  "event.change": { subject: "what happened to the event" },
  "capture.via": { subject: "where the capture came from" },
  "ask.kind": { subject: "the kind of ask" },
  "ask.automation": { subject: "the Automation that asks" }
}
const OP_WORDS: Record<Exclude<AutomationConditionOperator, "exists" | "in">, string> = {
  eq: "is",
  ne: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with"
}

const valueWords = (v: JsonValue | undefined, f: FieldWords): Words => {
  if (typeof v === "string") return { text: f.value?.(v) ?? `"${v}"`, readable: true }
  if (typeof v === "number" || typeof v === "boolean") return { text: String(v), readable: true }
  if (Array.isArray(v)) {
    const parts = v.map((e) => valueWords(e, f))
    return { text: parts.map((p) => p.text).join(", "), readable: parts.every((p) => p.readable) }
  }
  if (v == null) return { text: "nothing", readable: false }
  return {
    text: Object.entries(v)
      .map(([k, val]) => `${k} ${valueWords(val, f).text}`)
      .join(", "),
    readable: false
  }
}

const compareWords = (eventType: AutomationEventType, c: AutomationComparisonCondition): Words => {
  const entry = AUTOMATION_EVENTS[eventType].fields.find((x) => x.field === c.field)
  const known =
    entry === undefined
      ? undefined
      : (FIELD_WORDS[`${eventType}:${c.field}`] ??
        FIELD_WORDS[c.field] ?? { subject: `the ${entry.label.toLowerCase()}` })
  const field = known ?? { subject: `"${c.field}"` }
  if (c.op === CONDITION_OPERATOR.exists)
    return { text: `${field.subject} is set`, readable: known !== undefined }
  if (
    field.flag !== undefined &&
    typeof c.value === "boolean" &&
    (c.op === CONDITION_OPERATOR.eq || c.op === CONDITION_OPERATOR.ne)
  )
    return {
      text: (c.op === CONDITION_OPERATOR.eq) === c.value ? field.flag[0] : field.flag[1],
      readable: known !== undefined
    }
  const value = valueWords(c.value, field)
  const verb = c.op === CONDITION_OPERATOR.in ? "is one of" : OP_WORDS[c.op]
  return {
    text: `${field.subject} ${verb} ${value.text}`,
    readable: known !== undefined && value.readable
  }
}

const clauseWords = (
  eventType: AutomationEventType,
  c: AutomationCondition,
  nested: boolean
): Words => {
  switch (c.kind) {
    case AUTOMATION_CONDITION.compare:
      return compareWords(eventType, c)
    case AUTOMATION_CONDITION.not: {
      const inner = clauseWords(eventType, c.condition, false)
      return { text: `not (${inner.text})`, readable: inner.readable }
    }
    case AUTOMATION_CONDITION.and:
    case AUTOMATION_CONDITION.or: {
      const parts = c.conditions.map((child) => clauseWords(eventType, child, true))
      const joined = parts
        .map((p) => p.text)
        .join(c.kind === AUTOMATION_CONDITION.and ? " and " : " or ")
      return {
        text: nested && c.conditions.length > 1 ? `(${joined})` : joined,
        readable: parts.every((p) => p.readable)
      }
    }
  }
}

export const oldConditions = (
  triggers: ReadonlyArray<AutomationTrigger>
): ReadonlyArray<AutomationOldCondition> =>
  triggers.flatMap((t) => {
    if (t.type !== TRIGGER_TYPE.event || t.condition.kind !== TRIGGER_STATE.old) return []
    const w = clauseWords(t.event_type, t.condition.condition, false)
    return [
      {
        trigger_id: t.id,
        words: `${w.text.charAt(0).toUpperCase()}${w.text.slice(1)}`,
        readable: w.readable
      }
    ]
  })
