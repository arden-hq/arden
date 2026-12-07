import {
  CONNECTION_EVENTS,
  GLOBAL_EVENT_ACCOUNT,
  type ConnectionEventType,
  type SignalSource
} from "@arden-hq/protocol/signals"
import { Context, Effect, Schema, type Stream } from "effect"
import { storeErrorFields } from "../errors.js"

export interface SignalEventSwitchRecord {
  readonly eventType: ConnectionEventType
  readonly account: string
  readonly enabled: boolean
  readonly updatedAt: string
}

export interface SignalSwitchChange {
  readonly eventType: ConnectionEventType
  readonly account: string
  readonly enabled: boolean
  readonly signalSource: SignalSource | undefined
}

export const effectiveSwitchEnabled = (
  switches: ReadonlyMap<string, boolean>,
  eventType: ConnectionEventType,
  account?: string
): boolean => {
  if (account !== undefined && account !== GLOBAL_EVENT_ACCOUNT) {
    const specific = switches.get(`${eventType}:${account}`)
    if (specific !== undefined) return specific
  }
  const global = switches.get(`${eventType}:${GLOBAL_EVENT_ACCOUNT}`)
  if (global !== undefined) return global
  return CONNECTION_EVENTS[eventType].defaultEnabled
}

export class SignalSwitchStoreError extends Schema.TaggedError<SignalSwitchStoreError>()(
  "SignalSwitchStoreError",
  {
    ...storeErrorFields({
      operations: ["list", "read", "write"],
      reasons: ["invalid", "storage"]
    })
  }
) {}

export class SignalSwitchStore extends Context.Service<
  SignalSwitchStore,
  {
    readonly list: () => Effect.Effect<
      ReadonlyArray<SignalEventSwitchRecord>,
      SignalSwitchStoreError
    >
    readonly isEventEnabled: (
      eventType: ConnectionEventType,
      account?: string
    ) => Effect.Effect<boolean, SignalSwitchStoreError>
    readonly isSourceActive: (
      source: SignalSource
    ) => Effect.Effect<boolean, SignalSwitchStoreError>
    readonly setEventEnabled: (input: {
      readonly eventType: ConnectionEventType
      readonly account?: string | undefined
      readonly enabled: boolean
    }) => Effect.Effect<SignalEventSwitchRecord, SignalSwitchStoreError>
    readonly changes: Stream.Stream<SignalSwitchChange>
  }
>()("@arden-hq/server/persistence/connections/SignalSwitchStore") {}
