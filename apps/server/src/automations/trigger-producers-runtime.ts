import { timerSleep } from "../lib/timer-sleep.js"
import { Effect, Layer, Option } from "effect"

import type { AutomationEventType } from "@arden-hq/protocol/automations"
import { GLOBAL_EVENT_ACCOUNT, isConnectionEventType } from "@arden-hq/protocol/signals"
import { ScriptDurability } from "../persistence/scripts/durable.js"
import { AutomationTriggers } from "../persistence/automations/triggers.js"
import { effectiveSwitchEnabled, SignalSwitchStore } from "../persistence/connections/switches.js"
import {
  automationEventProducers,
  type AutomationEventProducer,
  type AutomationEventProducerServices
} from "./event-producers.js"

const pollAutomationEventProducer = Effect.fn("AutomationEventProducers.poll")(function* <
  R extends AutomationEventProducerServices
>(producer: AutomationEventProducer<AutomationEventType, R>) {
  const source = producer.source
  switch (source.kind) {
    case "always":
      return yield* source.poll
    case "on_demand": {
      if (isConnectionEventType(producer.eventType)) {
        const switches = yield* SignalSwitchStore
        const rows = yield* switches.list().pipe(Effect.orElseSucceed(() => []))
        const map = new Map(rows.map((row) => [`${row.eventType}:${row.account}`, row.enabled]))
        const anyEnabled =
          effectiveSwitchEnabled(map, producer.eventType) ||
          rows.some(
            (row) =>
              row.eventType === producer.eventType &&
              row.account !== GLOBAL_EVENT_ACCOUNT &&
              row.enabled
          )
        if (!anyEnabled) return
      }
      const triggers = yield* AutomationTriggers
      const listening = (yield* triggers.listeningEventTriggers()).filter(
        (trigger) => trigger.event_type === producer.eventType
      )
      if (listening.length === 0) {
        const durability = yield* Effect.serviceOption(ScriptDurability)
        const waiting =
          Option.isSome(durability) && (yield* durability.value.waitingOn(producer.eventType))
        if (!waiting) return yield* triggers.releaseSourceCursors(producer.eventType)
      }
      return yield* source.poll(listening)
    }
    case "live": {
      const triggers = yield* AutomationTriggers
      const listening = (yield* triggers.listeningEventTriggers()).filter(
        (trigger) => trigger.event_type === producer.eventType
      )
      const keep = yield* source.follow(listening)
      return yield* triggers.releaseSourceCursors(producer.eventType, { keep })
    }
    case "feed":
      return
  }
})

const pollInterval = (producer: AutomationEventProducer) =>
  producer.source.kind === "live" ? "10 seconds" : "1 minute"

export const AutomationTriggerProducersRuntime: Layer.Layer<
  never,
  never,
  AutomationEventProducerServices
> = Layer.effectDiscard(
  Effect.gen(function* () {
    for (const producer of automationEventProducers) {
      if (producer.source.kind === "feed") continue
      yield* Effect.forkScoped(
        pollAutomationEventProducer(producer).pipe(
          Effect.catchCause((cause) => Effect.logWarning(producer.failureMessage, cause)),
          Effect.andThen(timerSleep(pollInterval(producer))),
          Effect.forever
        )
      )
    }
  })
)
