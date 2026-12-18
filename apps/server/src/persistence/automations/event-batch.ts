import type { JsonValue } from "@arden-hq/protocol"
import { AUTOMATION_EVENT_TYPE } from "@arden-hq/protocol/automations"
import { Predicate } from "effect"
import { isItemEventType } from "./model.js"

export const KEPT_EVENTS = 50
export const EVENTS_PER_SOURCE = 128
export const RUN_EVENTS_SOURCE = { thisRun: "this_run", latestInChat: "latest_in_chat" } as const
export const EVENT_OVERFLOW = { screened: "screened", unchecked: "unchecked" } as const
export type EventOverflow = (typeof EVENT_OVERFLOW)[keyof typeof EVENT_OVERFLOW]

export interface BatchedEvent {
  readonly event_type: string
  readonly event_key: string
  readonly queued_at: string
  readonly produced_by: string | null
  readonly chain_depth?: number
  readonly context: { readonly [field: string]: JsonValue }
  readonly run_only_if?: readonly [string, ...Array<string>]
}

export interface EventBatch {
  readonly events: readonly [BatchedEvent, ...Array<BatchedEvent>]
  readonly overflow: ReadonlyArray<BatchedEvent>
  readonly omitted: number
  readonly unchecked?: number
  readonly paused_since?: string
}

export interface RunEvents {
  readonly run: (typeof RUN_EVENTS_SOURCE)[keyof typeof RUN_EVENTS_SOURCE]
  readonly startedAt: string
  readonly events: ReadonlyArray<BatchedEvent>
}

export interface RunEventsPage {
  readonly events: ReadonlyArray<BatchedEvent>
  readonly total: number
  readonly offset: number
  readonly nextOffset: number | undefined
  readonly types: ReadonlyArray<{ readonly eventType: string; readonly count: number }>
}

export const eventItemIds = (batch: EventBatch | undefined): ReadonlyArray<string> =>
  batch === undefined
    ? []
    : [...batch.events, ...batch.overflow]
        .filter((e) => isItemEventType(e.event_type))
        .map((e) => e.event_key)

export const eventBatchCount = (batch: EventBatch | undefined): number =>
  batch === undefined ? 0 : batch.events.length + batch.overflow.length

const identityOf = (e: BatchedEvent): string => {
  const chat = e.context["chat"]
  return e.event_type === AUTOMATION_EVENT_TYPE.chat_quiet &&
    Predicate.isObject(chat) &&
    !Array.isArray(chat) &&
    typeof chat["session_id"] === "string"
    ? `chat.quiet:${chat["session_id"]}`
    : `${e.event_type}:${e.event_key}`
}

export const mergeEventBatches = (batches: ReadonlyArray<EventBatch>): EventBatch | undefined => {
  const seen = new Set<string>()
  const perType = new Map<string, number>()
  let dropped = 0
  const kept = batches
    .flatMap((b) => [...b.events, ...b.overflow])
    .toSorted((a, b) => Date.parse(b.queued_at) - Date.parse(a.queued_at))
    .filter((e) => {
      const id = identityOf(e)
      if (seen.has(id)) return false
      seen.add(id)
      const count = perType.get(e.event_type) ?? 0
      if (count >= EVENTS_PER_SOURCE) {
        dropped += 1
        return false
      }
      perType.set(e.event_type, count + 1)
      return true
    })
  const [first, ...rest] = kept.slice(0, KEPT_EVENTS)
  if (first === undefined) return undefined
  const pausedSince = batches
    .flatMap((b) => (b.paused_since === undefined ? [] : [b.paused_since]))
    .toSorted((a, b) => Date.parse(a) - Date.parse(b))[0]
  return {
    events: [first, ...rest],
    overflow: kept.slice(KEPT_EVENTS),
    omitted: batches.reduce((sum, b) => sum + b.omitted, 0) + dropped,
    ...(pausedSince === undefined ? {} : { paused_since: pausedSince })
  }
}

export interface ScreenedEventBatch {
  readonly batch: EventBatch
  readonly rules: ReadonlyArray<string>
}

export const screenedBatch = (
  batch: EventBatch,
  passed: ReadonlySet<string>,
  keyOf: (event: BatchedEvent) => string,
  overflow: EventOverflow
): ScreenedEventBatch | undefined => {
  const overflowIsScreened = overflow === EVENT_OVERFLOW.screened
  const strip = ({ run_only_if: _asked, ...e }: BatchedEvent): BatchedEvent => e
  const candidates = overflowIsScreened ? [...batch.events, ...batch.overflow] : batch.events
  const kept = candidates.filter((e) => passed.has(keyOf(e)))
  const [head, ...tail] = (overflowIsScreened ? kept.slice(0, KEPT_EVENTS) : kept).map(strip)
  const { events: _judged, overflow: _stored, unchecked: _count, ...reason } = batch
  if (head !== undefined)
    return {
      batch: {
        ...reason,
        events: [head, ...tail],
        overflow: overflowIsScreened ? kept.slice(KEPT_EVENTS).map(strip) : batch.overflow,
        omitted: batch.omitted
      },
      rules: [...new Set(kept.flatMap((e) => e.run_only_if ?? []))]
    }
  if (overflowIsScreened) return undefined
  const [oldest, ...older] = batch.overflow.map(strip)
  return oldest === undefined
    ? undefined
    : {
        batch: {
          ...reason,
          events: [oldest, ...older],
          overflow: [],
          omitted: batch.omitted,
          unchecked: batch.overflow.length
        },
        rules: [...new Set(batch.overflow.flatMap((e) => e.run_only_if ?? []))]
      }
}

export const pageRunEvents = (
  events: ReadonlyArray<BatchedEvent>,
  o: { readonly offset: number; readonly limit: number; readonly eventType: string | undefined }
): RunEventsPage => {
  const matching = events
    .filter((e) => o.eventType === undefined || e.event_type === o.eventType)
    .toSorted((a, b) => Date.parse(b.queued_at) - Date.parse(a.queued_at))
  const page = matching.slice(o.offset, o.offset + o.limit)
  const end = o.offset + page.length
  const counts = new Map<string, number>()
  for (const e of events) counts.set(e.event_type, (counts.get(e.event_type) ?? 0) + 1)
  return {
    events: page,
    total: matching.length,
    offset: o.offset,
    nextOffset: end < matching.length ? end : undefined,
    types: [...counts]
      .map(([eventType, count]) => ({ eventType, count }))
      .toSorted((a, b) => b.count - a.count)
  }
}
