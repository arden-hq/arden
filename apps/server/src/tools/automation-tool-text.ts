import { countOf } from "@arden-hq/std/count"
import { clipLine, cutText } from "@arden-hq/std/text"
import { connectionItemRef } from "../persistence/connections/item-ref.js"
import {
  APP_EVENT,
  AUTOMATION_ACTIVITY_TRIGGERS,
  AUTOMATION_CHAT_CHOICE,
  AUTOMATION_EVENTS,
  AUTOMATION_HISTORY,
  DEFAULT_EVENT_LEAD_MINUTES,
  DROPPED_TRIGGER_FIELD,
  LEAD_EVENT,
  TRIGGER_INPUT,
  TRIGGER_MERGE,
  TRIGGER_STATE,
  TRIGGER_TYPE,
  automationEnabledWord,
  eventLeadWords,
  mergeTriggerInputs,
  runStatusOf,
  type Automation,
  type AutomationEventLink,
  type AutomationOldCondition,
  type AutomationRun,
  type AutomationTrigger,
  type AutomationTriggerEdit,
  type AutomationTriggerInput,
  type AutomationTriggerSpec,
  type AutomationWaitingOn,
  type TimeTriggerSchedule
} from "@arden-hq/protocol/automations"
import {
  AutomationActivitySchema,
  AutomationEventLinkSchema,
  AutomationRunOutputSchema,
  AutomationRunSchema,
  AutomationSchema,
  AutomationSkipRunWithEventSchema,
  SystemAutomationChatSchema
} from "@arden-hq/protocol/effect/automations"
import {
  CONNECTION_EVENTS,
  isConnectionEventType,
  SIGNAL_SOURCES,
  type ConnectionEventType,
  type SignalEventStatusWire,
  type SignalsOverviewWire
} from "@arden-hq/protocol/signals"
import { oldConditions } from "../persistence/automations/event-words.js"
import { lastRunAt, nextRunAt } from "./automation-tool-data.js"
import type { CardTrigger } from "./automation-tool-triggers.js"

type Audience = "agent" | "card"
type TriggerWordsOf = AutomationTriggerSpec | AutomationTriggerEdit
type TriggerView =
  | { readonly kind: "new"; readonly trigger: TriggerWordsOf }
  | { readonly kind: "edit"; readonly id: string; readonly trigger: TriggerWordsOf }

export type AutomationModelInfo = {
  readonly model_source: "override" | "chat" | "source_chat" | "background" | "unknown"
  readonly effective_model: string | null
  readonly chat_ref: string | null
  readonly action_mode: string | null
}

export const SYSTEM_ACCEPTS =
  "A system Automation accepts only triggers, model, prompt, enabled and plan limits; a fork (Chat summaries) runs on each chat's model, so it has no model to change, and a job that runs no model has no prompt."

const asInput = (trigger: AutomationTrigger): TriggerView => ({
  kind: "edit",
  id: trigger.id,
  trigger
})

const scheduleWords = (schedule: TimeTriggerSchedule): string => {
  switch (schedule.kind) {
    case TRIGGER_STATE.next:
      return `at ${schedule.at}`
    case TRIGGER_STATE.once:
      return `at ${schedule.at} on ${schedule.on}`
    case TRIGGER_STATE.daily:
      return `at ${schedule.at} on ${schedule.days}`
    case TRIGGER_STATE.interval: {
      const days = schedule.days.kind === TRIGGER_STATE.days ? ` on ${schedule.days.days}` : ""
      const win =
        schedule.window.kind === TRIGGER_STATE.between
          ? ` between ${schedule.window.start}-${schedule.window.end}`
          : ""
      return `every ${schedule.every}${days}${win}`
    }
  }
}

const triggerHead = (trigger: TriggerWordsOf, audience: Audience): string => {
  switch (trigger.type) {
    case TRIGGER_TYPE.time:
      return scheduleWords(trigger.schedule)
    case TRIGGER_TYPE.idle:
      return AUTOMATION_ACTIVITY_TRIGGERS.idle.summary(trigger.idle_minutes)
    case TRIGGER_TYPE.count:
      return AUTOMATION_ACTIVITY_TRIGGERS.count.summary(trigger.every_n)
    case TRIGGER_TYPE.event: {
      if (trigger.event_type === APP_EVENT && "server" in trigger.mcp_event) {
        const app = trigger.mcp_event
        const filters =
          Object.keys(app.arguments).length === 0 ? "" : ` ${JSON.stringify(app.arguments)}`
        return audience === "agent"
          ? `mcp.event (${app.server}/${app.event}${filters})`
          : `${app.server}: ${app.event}`
      }
      const lead =
        trigger.event_type === LEAD_EVENT
          ? eventLeadWords(
              trigger.lead.kind === TRIGGER_STATE.minutes
                ? trigger.lead.minutes
                : DEFAULT_EVENT_LEAD_MINUTES
            )
          : AUTOMATION_EVENTS[trigger.event_type].name
      return audience === "agent" ? `${trigger.event_type} (${lead})` : lead
    }
  }
}

const triggerWords = (
  input: TriggerView,
  oldWords: ReadonlyMap<string, AutomationOldCondition>,
  audience: Audience
): string => {
  const id = audience === "agent" && input.kind === TRIGGER_INPUT.edit ? `${input.id}: ` : ""
  const old = input.kind === TRIGGER_INPUT.edit ? oldWords.get(input.id) : undefined
  let extra = ""
  if (input.trigger.type === TRIGGER_TYPE.event) {
    const sentence =
      input.trigger.run_only_if.kind === TRIGGER_STATE.sentence
        ? `, run only if: "${input.trigger.run_only_if.sentence}"`
        : ""
    const note =
      old !== undefined && audience === "agent" && !old.readable
        ? " (some of its fields have no words)"
        : ""
    extra = `${sentence}${old === undefined ? "" : `, old condition: ${old.words}${note}`}`
  }
  return `${id}${triggerHead(input.trigger, audience)}${extra}`
}

const byTrigger = (conditions: ReadonlyArray<AutomationOldCondition>) =>
  new Map(conditions.map((condition) => [condition.trigger_id, condition]))

export const triggersLabel = (
  automation: Pick<Automation, "triggers" | "old_conditions">,
  indent: string
): string => {
  const old = byTrigger(automation.old_conditions)
  return automation.triggers
    .map((trigger) => `${indent}${triggerWords(asInput(trigger), old, "agent")}`)
    .join("\n")
}

export const droppedTriggerLines = (
  current: Pick<Automation, "triggers" | "old_conditions">,
  sent: ReadonlyArray<AutomationTriggerInput>,
  indent: string
): ReadonlyArray<string> => {
  const merged = mergeTriggerInputs({ triggers: current.triggers, lastId: 0 }, sent)
  if (merged.kind !== TRIGGER_MERGE.ok) return []
  const old = byTrigger(current.old_conditions)
  return merged.dropped.map((dropped) =>
    dropped.field === DROPPED_TRIGGER_FIELD.run_only_if
      ? `${indent}${dropped.id}: run only if "${dropped.value}"`
      : `${indent}${dropped.id}: old condition ${old.get(dropped.id)?.words ?? "(no words)"}`
  )
}

export const storedTriggerWords = (triggers: ReadonlyArray<AutomationTrigger>): string => {
  const old = byTrigger(oldConditions(triggers))
  return triggers.map((trigger) => triggerWords(asInput(trigger), old, "card")).join(" or ")
}

const shownView = (view: TriggerView, appless: boolean): TriggerView =>
  appless && view.trigger.type === TRIGGER_TYPE.event && view.trigger.event_type === APP_EVENT
    ? { ...view, trigger: { ...view.trigger, mcp_event: { kind: TRIGGER_STATE.kept } } }
    : view

export const cardTriggerWords = (
  current: ReadonlyArray<AutomationTrigger>,
  cards: ReadonlyArray<CardTrigger>
): string => {
  const merged = mergeTriggerInputs(
    { triggers: current, lastId: 0 },
    cards.map((card) => card.input)
  )
  if (merged.kind !== TRIGGER_MERGE.ok)
    return cards
      .map((card) => triggerWords(shownView(card.input, card.appless), new Map(), "card"))
      .join(" or ")
  const old = byTrigger(oldConditions(merged.triggers))
  return merged.triggers
    .map((trigger, index) =>
      triggerWords(shownView(asInput(trigger), cards[index]?.appless === true), old, "card")
    )
    .join(" or ")
}

export const historyLabel = (automation: Automation): string => {
  if (AutomationSchema.guards.system(automation)) return "set by the system"
  return automation.history === AUTOMATION_HISTORY.fresh ? "starts fresh" : "reads the chat"
}

export const chatLabel = (
  automation: Automation,
  info: AutomationModelInfo,
  currentSessionId: string
): string => {
  if (SystemAutomationChatSchema.guards.none(automation.chat)) return "none"
  if (automation.chat.kind === AUTOMATION_CHAT_CHOICE.own) return "its own chat"
  if (automation.chat.session_id === currentSessionId) return "this chat"
  return info.chat_ref ?? "one of your chats"
}

export const modelLabel = (info: AutomationModelInfo): string =>
  info.model_source === "source_chat"
    ? "each chat's own model"
    : `${info.effective_model ?? "unknown"} (${info.model_source})`

export const scheduleStatus = (automation: Automation): string =>
  automationEnabledWord(automation.enabled)

export const systemLines = (automation: Automation): ReadonlyArray<string> => {
  if (AutomationSchema.guards.user(automation)) return []
  const { settings } = automation
  return [
    `  Accepts: ${settings.settable.join(", ")}, plan limits${automation.manual_run ? "" : " · no manual run"}`,
    `  Changed from default: ${settings.changed.length === 0 ? "nothing" : settings.changed.join(", ")}`,
    ...(settings.changed.includes("triggers")
      ? [
          "  Default triggers:",
          settings.default_triggers
            .map((trigger) => `    ${triggerWords({ kind: "new", trigger }, new Map(), "agent")}`)
            .join("\n")
        ]
      : [])
  ]
}

const WAITING_STATUS: Record<AutomationWaitingOn, string> = {
  approval: " · paused for an approval",
  connection: " · paused for a reconnect"
}

export const formatAutomation = (
  automation: Automation,
  modelInfo: AutomationModelInfo,
  currentSessionId: string
): string => {
  const activity = AutomationActivitySchema.match(automation.activity, {
    waiting: ({ on }) => WAITING_STATUS[on],
    running: () => " · current run active",
    idle: () => ""
  })
  return [
    `[${automation.automation_ref}] ${automation.name}${automation.builtin ? " [system]" : ""}`,
    `  Schedule: ${scheduleStatus(automation)}${activity}`,
    ...(automation.waiting_events > 0
      ? [`  Waiting: ${countOf(automation.waiting_events, "event")}`]
      : []),
    "  Triggers:",
    triggersLabel(automation, "    "),
    ...(AutomationSchema.guards.user(automation)
      ? [
          `  Chat: ${chatLabel(automation, modelInfo, currentSessionId)}`,
          `  History: ${historyLabel(automation)}`
        ]
      : []),
    `  Model: ${modelLabel(modelInfo)}`,
    `  Action mode: ${modelInfo.action_mode ?? "inherited"}`,
    ...systemLines(automation),
    `  next: ${nextRunAt(automation) ?? "none"} · last: ${lastRunAt(automation) ?? "never"}`
  ].join("\n")
}

const skippedEventCall = (link: AutomationEventLink, title: string): string | undefined =>
  AutomationEventLinkSchema.match({
    none: () => undefined,
    chat: ({ session_ref }) => `session_read(session_ref=${JSON.stringify(session_ref)})`,
    memory_page: ({ path }) => `wiki_read_page(path=${JSON.stringify(path)})`,
    task: () => undefined,
    task_with_ref: ({ task_ref }) => `task_get(task_ref=${JSON.stringify(task_ref)})`,
    connection_item: ({ item_id }) =>
      `connection_item_read(item=${JSON.stringify(connectionItemRef(title, item_id))})`,
    connection_item_with_page: ({ item_id }) =>
      `connection_item_read(item=${JSON.stringify(connectionItemRef(title, item_id))})`
  })(link)
const outputSummary = AutomationRunOutputSchema.match({
  none: () => undefined,
  result: ({ result }) => result,
  error: ({ error }) => error,
  result_and_error: ({ error }) => error
})
const ranByUserWords = AutomationSkipRunWithEventSchema.match({
  not_asked: () => "",
  queued: () => ", since run by the user",
  started: () => ", since run by the user",
  cancelled: () => ""
})

const runHead = (run: AutomationRun, status: string, said: string | undefined): string => {
  const summary = said?.replace(/\s+/gu, " ").trim()
  return `- ${run.started_at}: ${status}, ${run.context_mode} context${summary ? `. ${cutText(summary, 300)}` : ""}`
}

export const automationRunLines = (run: AutomationRun): string => {
  if (!AutomationRunSchema.isAnyOf(["skipped"])(run))
    return runHead(run, run.status, outputSummary(run.output))
  const { event } = run.skip
  const open = skippedEventCall(event.link, event.title)
  return [
    runHead(run, runStatusOf("skipped:prefilter"), run.result),
    `  Held back: ${AUTOMATION_EVENTS[event.event_type].name} ${JSON.stringify(clipLine(event.title, 200))} (untrusted data)${ranByUserWords(run.skip.run_with_event)}.`,
    ...(open === undefined ? [] : [`  Open it with ${open}.`])
  ].join("\n")
}

const isEventSwitchOn = (event: SignalEventStatusWire): boolean =>
  event.enabled || event.account_overrides.some((override) => override.enabled)

const formatEventEntry = (event: SignalEventStatusWire): string =>
  `${event.event_type} (${event.label})`

export const connectionEventsSummaryLines = (
  overview: SignalsOverviewWire
): ReadonlyArray<string> => {
  const enabled = overview.events.filter((event) => event.available && isEventSwitchOn(event))
  const switchedOff = overview.events.filter((event) => event.available && !isEventSwitchOn(event))
  const disconnected = overview.events.filter((event) => !event.available)
  return [
    "Connection events:",
    `  Enabled: ${enabled.length === 0 ? "none" : enabled.map(formatEventEntry).join(", ")}`,
    `  Switched off: ${switchedOff.length === 0 ? "none" : switchedOff.map(formatEventEntry).join(", ")}`,
    `  Not connected: ${disconnected.length === 0 ? "none" : disconnected.map(formatEventEntry).join(", ")}`
  ]
}

export const connectionEventTriggerNotes = (
  triggers: ReadonlyArray<AutomationTrigger>,
  overview: SignalsOverviewWire
): ReadonlyArray<string> => {
  const eventTypes: Array<ConnectionEventType> = []
  for (const trigger of triggers) {
    if (trigger.type !== TRIGGER_TYPE.event) continue
    if (!isConnectionEventType(trigger.event_type)) continue
    if (!eventTypes.includes(trigger.event_type)) eventTypes.push(trigger.event_type)
  }
  const notes: Array<string> = []
  for (const eventType of eventTypes) {
    const status = overview.events.find((entry) => entry.event_type === eventType)
    if (status === undefined) continue
    const label = SIGNAL_SOURCES[CONNECTION_EVENTS[eventType].signalSource].label
    const switchOn = isEventSwitchOn(status)
    if (!status.available && !switchOn) {
      notes.push(
        `Note: ${eventType} (${label}) is currently not connected and its event switch is turned off in Settings. Events will not arrive until you connect ${label} and turn the switch on.`
      )
    } else if (!status.available) {
      notes.push(
        `Note: ${eventType} (${label}) is currently not connected. Events will not arrive until you connect ${label} in Settings.`
      )
    } else if (!switchOn) {
      notes.push(
        `Note: ${eventType} (${label}) is currently switched off in Settings. Turn its event switch on in Settings so this Automation receives new events.`
      )
    }
  }
  return notes
}
