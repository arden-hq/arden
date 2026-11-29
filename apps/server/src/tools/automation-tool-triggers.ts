import {
  APP_EVENT,
  LEAD_EVENT,
  TRIGGER_TYPE,
  type AutomationTriggerInput,
  type AutomationTriggerSpec,
  type EventLead,
  type EventTriggerEdit,
  type EventTriggerSpec,
  type IntervalWindow,
  type KeptField,
  type McpEventSelector,
  type RunOnlyIf,
  type TimeTriggerSpec
} from "@arden-hq/protocol/automations"
import { EVENT_TRIGGER_REFUSAL } from "../persistence/automations/model.js"
import type {
  ToolEventTriggerSchema,
  ToolTimeTriggerSchema,
  ToolTrigger
} from "./automation-tool-schema.js"

type ToolTime = (typeof ToolTimeTriggerSchema)["Type"]
type ToolEvent = (typeof ToolEventTriggerSchema)["Type"]

export const CONVERSION = { converted: "converted", refused: "refused" } as const
export type ToolTriggers<Trigger> =
  | { readonly kind: typeof CONVERSION.converted; readonly triggers: ReadonlyArray<Trigger> }
  | { readonly kind: typeof CONVERSION.refused; readonly message: string }
export type Converted<Trigger> =
  | { readonly kind: typeof CONVERSION.converted; readonly trigger: Trigger }
  | { readonly kind: typeof CONVERSION.refused; readonly message: string }
export type CardTrigger = { readonly input: AutomationTriggerInput; readonly appless: boolean }

const KEPT: KeptField = { kind: "kept" }
const refused = (message: string) => ({ kind: CONVERSION.refused, message }) as const
const converted = <Trigger>(trigger: Trigger) => ({ kind: CONVERSION.converted, trigger }) as const
const sentenceOf = (sentence: string | null): RunOnlyIf =>
  sentence === null ? { kind: "any_event" } : { kind: "sentence", sentence }
const leadOf = (minutes: number | null): EventLead =>
  minutes === null ? { kind: "default" } : { kind: "minutes", minutes }

const windowOf = (start: string | undefined, end: string | undefined): IntervalWindow => {
  if (start === undefined) return end === undefined ? { kind: "all_day" } : { kind: "until", end }
  return end === undefined ? { kind: "from", start } : { kind: "between", start, end }
}

const timeOf = (trigger: ToolTime): Converted<TimeTriggerSpec> => {
  if (trigger.at !== undefined) {
    if (trigger.on !== undefined)
      return converted({
        type: TRIGGER_TYPE.time,
        schedule: { kind: "once", at: trigger.at, on: trigger.on }
      })
    return converted({
      type: TRIGGER_TYPE.time,
      schedule:
        trigger.days === undefined
          ? { kind: "next", at: trigger.at }
          : { kind: "daily", at: trigger.at, days: trigger.days }
    })
  }
  if (trigger.every === undefined) return refused("requires exactly one of at or every")
  return converted({
    type: TRIGGER_TYPE.time,
    schedule: {
      kind: "interval",
      every: trigger.every,
      days:
        trigger.days === undefined ? { kind: "every_day" } : { kind: "days", days: trigger.days },
      window: windowOf(trigger.start, trigger.end)
    }
  })
}

const newEvent = (trigger: ToolEvent): Converted<EventTriggerSpec> => {
  const filters = {
    run_only_if: sentenceOf(trigger.run_only_if ?? null),
    condition: { kind: "none" } as const
  }
  if (trigger.event_type === LEAD_EVENT)
    return converted({
      type: "event",
      event_type: trigger.event_type,
      lead: leadOf(trigger.lead_minutes ?? null),
      ...filters
    })
  const app = trigger.mcp_event ?? null
  if (trigger.event_type === APP_EVENT)
    return app === null
      ? refused(EVENT_TRIGGER_REFUSAL.missingAppEvent)
      : converted({
          type: "event",
          event_type: trigger.event_type,
          mcp_event: { server: app.server, event: app.event, arguments: app.arguments ?? {} },
          ...filters
        })
  return app === null
    ? converted({ type: "event", event_type: trigger.event_type, ...filters })
    : refused(EVENT_TRIGGER_REFUSAL.misplacedAppEvent(trigger.event_type))
}

const editedEvent = (trigger: ToolEvent): Converted<EventTriggerEdit> => {
  const filters = {
    run_only_if: trigger.run_only_if === undefined ? KEPT : sentenceOf(trigger.run_only_if),
    condition: trigger.condition === undefined ? KEPT : ({ kind: "none" } as const)
  }
  if (trigger.event_type === LEAD_EVENT)
    return converted({
      type: "event",
      event_type: trigger.event_type,
      lead: trigger.lead_minutes === undefined ? KEPT : leadOf(trigger.lead_minutes),
      ...filters
    })
  if (trigger.event_type === APP_EVENT) {
    if (trigger.mcp_event === null) return refused(EVENT_TRIGGER_REFUSAL.missingAppEvent)
    return converted({
      type: "event",
      event_type: trigger.event_type,
      mcp_event:
        trigger.mcp_event === undefined
          ? KEPT
          : {
              kind: "chosen",
              server: trigger.mcp_event.server,
              event: trigger.mcp_event.event,
              arguments: trigger.mcp_event.arguments ?? {}
            },
      ...filters
    })
  }
  return trigger.mcp_event == null
    ? converted({ type: "event", event_type: trigger.event_type, ...filters })
    : refused(EVENT_TRIGGER_REFUSAL.misplacedAppEvent(trigger.event_type))
}

const convertTrigger = <Event>(
  trigger: ToolTrigger,
  onEvent: (event: ToolEvent) => Converted<Event>
): Converted<
  | TimeTriggerSpec
  | Event
  | { readonly type: "idle"; readonly idle_minutes: number }
  | { readonly type: "count"; readonly every_n: number }
> => {
  switch (trigger.type) {
    case TRIGGER_TYPE.time:
      return timeOf(trigger)
    case TRIGGER_TYPE.event:
      return onEvent(trigger)
    case TRIGGER_TYPE.idle:
      return converted({ type: trigger.type, idle_minutes: trigger.idle_minutes })
    case TRIGGER_TYPE.count:
      return converted({ type: trigger.type, every_n: trigger.every_n })
  }
}

export const newTriggerInput = (trigger: ToolTrigger): Converted<AutomationTriggerInput> => {
  const spec = convertTrigger(trigger, newEvent)
  return spec.kind === CONVERSION.refused ? spec : converted({ kind: "new", trigger: spec.trigger })
}

export const toolTriggerInput = (trigger: ToolTrigger): Converted<AutomationTriggerInput> => {
  if (trigger.id === undefined) return newTriggerInput(trigger)
  const edit = convertTrigger(trigger, editedEvent)
  return edit.kind === CONVERSION.refused
    ? edit
    : converted({ kind: "edit", id: trigger.id, trigger: edit.trigger })
}

const all = <Trigger>(
  triggers: ReadonlyArray<ToolTrigger>,
  convert: (trigger: ToolTrigger) => Converted<Trigger>
): ToolTriggers<Trigger> => {
  const out: Array<Trigger> = []
  for (const trigger of triggers) {
    const result = convert(trigger)
    if (result.kind === CONVERSION.refused) return result
    out.push(result.trigger)
  }
  return { kind: CONVERSION.converted, triggers: out }
}

export const toolTriggerSpecs = (
  triggers: ReadonlyArray<ToolTrigger>
): ToolTriggers<AutomationTriggerSpec> => all(triggers, (t) => convertTrigger(t, newEvent))

export const toolTriggerInputs = (
  triggers: ReadonlyArray<ToolTrigger>
): ToolTriggers<AutomationTriggerInput> => all(triggers, toolTriggerInput)

const UNNAMED_APP: NonNullable<ToolEvent["mcp_event"]> = { server: "", event: "" }

const cardEvent = (
  trigger: ToolEvent,
  storedApp: (id: string) => McpEventSelector | undefined
): { readonly trigger: ToolEvent; readonly appless: boolean } => {
  if (trigger.event_type !== APP_EVENT) {
    const { mcp_event: _app, ...rest } = trigger
    return { trigger: rest, appless: false }
  }
  const stored = trigger.id === undefined ? undefined : storedApp(trigger.id)
  if (trigger.mcp_event === null || (trigger.mcp_event === undefined && stored === undefined))
    return { trigger: { ...trigger, mcp_event: stored ?? UNNAMED_APP }, appless: true }
  return { trigger, appless: false }
}

export const cardTriggers = (
  triggers: ReadonlyArray<ToolTrigger>,
  convert: (trigger: ToolTrigger) => Converted<AutomationTriggerInput>,
  storedApp: (id: string) => McpEventSelector | undefined
): ReadonlyArray<CardTrigger> =>
  triggers.flatMap((trigger) => {
    const shown =
      trigger.type === TRIGGER_TYPE.event
        ? cardEvent(trigger, storedApp)
        : { trigger, appless: false }
    const input = convert(shown.trigger)
    return input.kind === CONVERSION.converted
      ? [{ input: input.trigger, appless: shown.appless }]
      : []
  })
