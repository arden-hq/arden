import {
  isSignalSource,
  SIGNAL_SOURCES,
  SIGNAL_SOURCE_IDS,
  type SignalItemEventType
} from "@arden-hq/protocol/signals"
import type {
  AutomationTriggerEvent,
  ConnectionItemFeedRow
} from "../../persistence/automations/model.js"
import { SIGNAL_ADAPTERS } from "../../signals/registry.js"
import type { AutomationEventProducer } from "../event-producers.js"

export const connectionItemEvent = (
  row: ConnectionItemFeedRow
): AutomationTriggerEvent | undefined =>
  isSignalSource(row.source)
    ? SIGNAL_ADAPTERS[row.source].toTriggerEvent(row, {
        item_id: row.itemId,
        title: row.title,
        sender: row.sender ?? "",
        received_at: row.receivedAt,
        snippet: row.snippet
      })
    : undefined

export const signalItemEventProducers = (): {
  readonly [T in SignalItemEventType]: AutomationEventProducer<T>
} => {
  const entries = SIGNAL_SOURCE_IDS.map((source) => {
    const spec = SIGNAL_SOURCES[source]
    const adapter = SIGNAL_ADAPTERS[source]
    const producer: AutomationEventProducer<typeof spec.eventType> = {
      eventType: spec.eventType,
      available: (context) => adapter.available(context),
      source: { kind: "feed" },
      failureMessage: `${spec.label} item trigger failed`
    }
    return [spec.eventType, producer] as const
  })
  return Object.fromEntries(entries) as {
    readonly [T in SignalItemEventType]: AutomationEventProducer<T>
  }
}
