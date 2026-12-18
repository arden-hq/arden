import {
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_EVENTS,
  EVENT_TRIGGER_FIELDS
} from "@arden-hq/protocol/automations"
import {
  AutomationDescriptionTextSchema,
  AutomationHistorySchema,
  AutomationTextSchema,
  EventLeadMinutesSchema,
  SystemAutomationSettingSchema,
  TriggerIdSchema
} from "@arden-hq/protocol/effect/automations"
import { NonNegativeIntSchema, PositiveIntSchema } from "@arden-hq/protocol/effect/common"
import { APPROVAL_MODES } from "@arden-hq/protocol/permissions"
import { Schema } from "effect"
import { ApprovalModeSchema } from "../persistence/permissions/approval-policy.js"
import { defaultInt, enc, opt, optDesc, optStr, strField } from "./tool-kit.js"

const TrimmedTextSchema = Schema.Trim.check(Schema.isMinLength(1))
const OptionalTextSchema = opt(TrimmedTextSchema)
const triggerId = opt(TriggerIdSchema)

export const ToolTimeTriggerSchema = Schema.Struct({
  id: triggerId,
  type: Schema.Literal("time"),
  at: OptionalTextSchema,
  on: OptionalTextSchema,
  days: OptionalTextSchema,
  every: OptionalTextSchema,
  start: OptionalTextSchema,
  end: OptionalTextSchema
}).check(
  Schema.makeFilter((trigger) => {
    if ((trigger.at === undefined) === (trigger.every === undefined))
      return { path: [], issue: "requires exactly one of at or every" }
    if (trigger.on !== undefined && trigger.at === undefined)
      return { path: ["on"], issue: "requires at" }
    if (trigger.on !== undefined && trigger.days !== undefined)
      return { path: ["on"], issue: "cannot be combined with days" }
    if ((trigger.start !== undefined || trigger.end !== undefined) && trigger.every === undefined)
      return { path: [], issue: "start and end require an interval trigger" }
    return undefined
  })
)

const McpEventSelectorSchema = Schema.Struct({
  server: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  event: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  arguments: opt(Schema.Record(Schema.String, Schema.Json))
})

export const ToolEventTriggerSchema = Schema.Struct({
  id: triggerId,
  type: Schema.Literal("event"),
  event_type: Schema.Literals(Object.values(AUTOMATION_EVENT_TYPE)),
  lead_minutes: opt(Schema.NullOr(EventLeadMinutesSchema)),
  mcp_event: opt(Schema.NullOr(McpEventSelectorSchema)),
  condition: opt(Schema.Null),
  run_only_if: opt(Schema.NullOr(TrimmedTextSchema.check(Schema.isMaxLength(300))))
})

const ToolIdleTriggerSchema = Schema.Struct({
  id: triggerId,
  type: Schema.Literal("idle"),
  idle_minutes: PositiveIntSchema
})

const ToolCountTriggerSchema = Schema.Struct({
  id: triggerId,
  type: Schema.Literal("count"),
  every_n: PositiveIntSchema
})

export type ToolTrigger =
  | (typeof ToolTimeTriggerSchema)["Type"]
  | (typeof ToolEventTriggerSchema)["Type"]
  | (typeof ToolIdleTriggerSchema)["Type"]
  | (typeof ToolCountTriggerSchema)["Type"]

const AutomationRefSchema = strField("Exact automation_ref returned by automation_list.", 1, 200)
const SessionRefSchema = strField("Exact session_ref returned by session_list.", 1, 200)
export const CREATE_CHAT = { current: "current", own: "own" } as const
export type CreateChat = (typeof CREATE_CHAT)[keyof typeof CREATE_CHAT]

const ChatSchema = Schema.Literals(Object.values(CREATE_CHAT)).annotate({
  description:
    "Where it lives and reports. current: this chat, for follow-ups and checking back here, including in a Space room. own: a new chat of its own, for independent recurring work."
})
const TRIGGER_ID = {
  description:
    "A stored trigger's id (t1, t2, ...) from the Automation's text. Send it on update to keep that trigger: each field you leave out keeps its stored value, and null clears it. Leave it out for a new trigger and on create."
}

const TimeTriggerSchema = ToolTimeTriggerSchema.mapFields(
  (t) => ({
    id: t.id.annotate(TRIGGER_ID),
    type: t.type.annotate({ description: "Use time for a clock or interval schedule." }),
    at: enc(
      t.at,
      "24-hour machine-local time (H:mm or HH:mm). Use alone for the next occurrence, with on for one date, or with days to recur."
    ),
    on: enc(t.on, "One machine-local date (YYYY-MM-DD); valid only with at and without days."),
    days: enc(
      t.days,
      "Recurring day set: daily, weekdays, weekends, or comma-separated mon..sun. Valid with at or every."
    ),
    every: enc(
      t.every,
      "Interval of at least one minute, such as 30m, 2h, or 1d2h30m; use instead of at."
    ),
    start: enc(
      t.start,
      "Optional machine-local interval-window start (H:mm or HH:mm); valid only with every."
    ),
    end: enc(
      t.end,
      "Optional machine-local interval-window end (H:mm or HH:mm); valid only with every and after start when both are set."
    )
  }),
  { unsafePreserveChecks: true }
)

const EventTriggerSchema = ToolEventTriggerSchema.mapFields((t) => ({
  id: t.id.annotate(TRIGGER_ID),
  type: t.type.annotate({ description: "Use event to run when an application event happens." }),
  event_type: enc(
    t.event_type,
    Object.values(AUTOMATION_EVENT_TYPE)
      .map((type) => `${type}: ${AUTOMATION_EVENTS[type].sentence}`)
      .join(" ")
  ),
  lead_minutes: t.lead_minutes.annotate({ description: EVENT_TRIGGER_FIELDS.lead_minutes }),
  mcp_event: t.mcp_event.annotate({ description: EVENT_TRIGGER_FIELDS.mcp_event }),
  condition: optDesc(
    Schema.Null,
    "Only null: removes this trigger's old field condition (shown as old condition). Leave it out to keep it; an old condition cannot be written."
  ),
  run_only_if: t.run_only_if.annotate({ description: EVENT_TRIGGER_FIELDS.run_only_if })
}))

const IdleTriggerSchema = ToolIdleTriggerSchema.mapFields((t) => ({
  id: t.id.annotate(TRIGGER_ID),
  type: t.type.annotate({ description: AUTOMATION_ACTIVITY_TRIGGERS.idle.sentence }),
  idle_minutes: t.idle_minutes.annotate({
    description: "Whole positive minutes without a new message from the user."
  })
}))

const CountTriggerSchema = ToolCountTriggerSchema.mapFields((t) => ({
  id: t.id.annotate(TRIGGER_ID),
  type: t.type.annotate({ description: AUTOMATION_ACTIVITY_TRIGGERS.count.sentence }),
  every_n: t.every_n.annotate({ description: "Whole positive number of chat turns in one chat." })
}))

const AutomationTriggersSchema = enc(
  Schema.NonEmptyArray(
    Schema.Union([
      TimeTriggerSchema,
      EventTriggerSchema,
      IdleTriggerSchema,
      CountTriggerSchema
    ]).pipe(Schema.toTaggedUnion("type"))
  ),
  "One or more triggers, with at most one idle and one count trigger; any number of time or event triggers. Any trigger may start the Automation. Add several event triggers when one job answers more than one kind of event."
)

const f = {
  name: AutomationTextSchema,
  prompt: AutomationTextSchema,
  description: opt(AutomationDescriptionTextSchema),
  model: opt(Schema.NullOr(AutomationTextSchema)),
  history: AutomationHistorySchema,
  enabled: opt(Schema.Boolean),
  approval_mode: opt(Schema.Literals(APPROVAL_MODES)),
  cooldown_minutes: opt(Schema.NullOr(NonNegativeIntSchema))
} as const

export const CreateParametersSchema = Schema.Struct({
  name: enc(f.name, "Short human-readable Automation name."),
  prompt: enc(f.prompt, "Self-contained instructions executed on every run."),
  description: enc(f.description, "Optional user-facing summary, up to 220 characters."),
  model: enc(
    f.model,
    "Exact model id; omit for the Background model. An Automation that reads one of the user's chats runs on that chat's model and takes none."
  ),
  history: enc(
    f.history,
    "fresh: each run starts with no history. chat: each run reads its chat's history, including earlier runs there."
  ),
  chat: optDesc(
    ChatSchema,
    "Where it lives and reports. Omit for own: a new chat of its own, the default for independent recurring work. current: this chat, when the user asks for results here, or for a reminder or check back on a request made in this conversation."
  ),
  chat_ref: optDesc(
    SessionRefSchema,
    "One of the user's other chats or a Space room to live and report in instead. Omit chat."
  ),
  triggers: AutomationTriggersSchema,
  enabled: f.enabled.annotate({
    description:
      "Defaults to true. Use false to create paused while configuring a report destination; enable with automation_update after setup succeeds."
  }),
  approval_mode: f.approval_mode.annotate({
    description:
      "Action mode of its own chat: read_only, ask, safe, or allow. In one of the user's chats, that chat's mode applies."
  }),
  cooldown_minutes: f.cooldown_minutes.annotate({
    description: "Minimum whole minutes between runs; null disables the cooldown. Defaults to null."
  }),
  reads: optStr(
    "For the user's approval card only: what its runs read, in a few words (Calendar, Gmail, the web).",
    0,
    120
  ),
  will_not: optStr(
    "For the user's approval card only: what its instructions forbid, in a few words (send email, edit events).",
    0,
    120
  )
})

const UpdateChangesSchema = Schema.Struct({
  chat: opt(ChatSchema),
  chat_ref: optDesc(
    SessionRefSchema,
    "Move future runs to this exact chat or Space room from session_list. Not while a run is active."
  ),
  history: enc(
    opt(f.history),
    "fresh: each run starts with no history. chat: each run reads its chat's history. Past runs keep theirs."
  ),
  action_mode: optDesc(
    ApprovalModeSchema,
    "Set the action mode of the chat its runs are in: read_only, ask, safe, or allow. In one of the user's chats this changes that chat's mode."
  ),
  name: enc(opt(f.name), "Replacement human-readable Automation name."),
  prompt: enc(opt(f.prompt), "Replacement self-contained instructions executed on every run."),
  description: enc(f.description, "Replacement user-facing summary, up to 220 characters."),
  model: enc(
    f.model,
    "Exact model id, or null for the Background model. When it reads one of the user's chats, this changes that chat's model instead."
  ),
  triggers: opt(AutomationTriggersSchema),
  enabled: f.enabled.annotate({
    description:
      "Set false to pause for now or true to resume. A finished job is deleted, not paused."
  }),
  cooldown_minutes: f.cooldown_minutes.annotate({
    description: "Replacement minimum whole minutes between runs; null disables the cooldown."
  }),
  reset_to_default: optDesc(
    SystemAutomationSettingSchema,
    "System Automations only: put triggers, model, prompt or enabled back to its default, in a separate call."
  ),
  pause_at_percent: optDesc(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 100 }))),
    "This Automation's own plan limit: it pauses once the plan reaches this percent, and never later than the user's background limit. null removes it. Set only when the user asks."
  ),
  max_tokens_per_run: optDesc(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 10_000, maximum: 100_000_000 }))),
    "Most tokens one run of this Automation may use; a run that reaches it stops. null removes it. Set only when the user asks."
  ),
  event_handler: optDesc(
    Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000))),
    "A read-only JavaScript async function body that screens each event before the Automation wakes, without starting an Automation run when it says no. It gets `event` (its type and fields) and `{ env, now, decider }`: env is the chat's scratch, now() the time, and decider(question, text?) one cheap yes-or-no Helper question about text, or about the event when text is left out. Return { wake: false } to skip the event, or { wake: true, brief } (brief at most 500 characters) to wake. A trigger's run_only_if is checked after the handler wakes an event. It cannot call tools or change anything. null removes it. Change it alone, in its own call."
  )
}).check(
  Schema.makeFilter((request) =>
    Object.keys(request).length > 0 ? undefined : "an automation update requires at least one field"
  )
)

export const RefParametersSchema = Schema.Struct({ automation_ref: AutomationRefSchema })
export const RunsParametersSchema = Schema.Struct({
  automation_ref: AutomationRefSchema,
  limit: defaultInt("Maximum recent runs to return, from 1 to 200. Defaults to 20.", 20, {
    min: 1,
    max: 200
  })
})
export const UpdateParametersSchema = Schema.Struct({
  automation_ref: AutomationRefSchema,
  changes: enc(UpdateChangesSchema, "Only the Automation fields to change.")
})
