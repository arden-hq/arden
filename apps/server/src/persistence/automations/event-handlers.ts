import type { JsonValue } from "@arden-hq/protocol"
import type { AutomationSkippedEvent } from "@arden-hq/protocol/automations"
import { Context, type Effect } from "effect"
import type { EventOverflow } from "./event-batch.js"
import type { AutomationId } from "./model.js"
import type { AutomationStoreError } from "./store.js"

export interface AutomationEventHandler {
  readonly code: string
  readonly revision: number
}

export interface HandlerScreenEvent {
  readonly key: string
  readonly eventType: string
  readonly payload: Readonly<Record<string, JsonValue>>
  readonly prompt: string
  readonly event: AutomationSkippedEvent
  readonly conditions: readonly [string, ...Array<string>] | undefined
}

export interface HandlerScreenInput {
  readonly handler: AutomationEventHandler | undefined
  readonly sessionId: string | null
  readonly events: ReadonlyArray<HandlerScreenEvent>
  readonly passThrough: ReadonlyArray<string>
  readonly overflow: EventOverflow
}

export class AutomationEventHandlers extends Context.Service<
  AutomationEventHandlers,
  {
    readonly get: (
      automationId: AutomationId
    ) => Effect.Effect<AutomationEventHandler | undefined, AutomationStoreError>
    readonly set: (input: {
      readonly automationId: AutomationId
      readonly code: string | null
      readonly now: number
    }) => Effect.Effect<AutomationEventHandler | undefined, AutomationStoreError>
    readonly screenInput: (lease: {
      readonly id: string
      readonly sessionId: string | null
      readonly now: number
      readonly failClosed: boolean
    }) => Effect.Effect<HandlerScreenInput | undefined, AutomationStoreError>
  }
>()("@arden-hq/server/persistence/automations/AutomationEventHandlers") {}
