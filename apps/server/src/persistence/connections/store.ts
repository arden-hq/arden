import type { JsonValue } from "@arden-hq/protocol"
import type { SignalErrorKind, SignalSource } from "@arden-hq/protocol/signals"
import { Context, Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

export type ConnectionSource = SignalSource

export interface FetchedConnectionItem {
  readonly source: ConnectionSource
  readonly account: string
  readonly externalId: string
  readonly threadKey: string
  readonly title: string
  readonly sender: string | undefined
  readonly receivedAt: string
  readonly snippet: string
  readonly detail: ConnectionItemDetail | undefined
}

export type ConnectionItemDetail = Readonly<Record<string, JsonValue>>

export interface ConnectionItem extends Omit<FetchedConnectionItem, "source"> {
  readonly source: string
  readonly itemId: string
  readonly fetchedAt: string
}

export const CONNECTION_ITEM_AVAILABILITY = {
  available: "available",
  expired: "expired",
  unknown: "unknown",
  ambiguous: "ambiguous"
} as const

export type ConnectionItemAvailability =
  | { readonly kind: typeof CONNECTION_ITEM_AVAILABILITY.available; readonly item: ConnectionItem }
  | { readonly kind: typeof CONNECTION_ITEM_AVAILABILITY.expired; readonly itemId: string }
  | { readonly kind: typeof CONNECTION_ITEM_AVAILABILITY.unknown }
  | { readonly kind: typeof CONNECTION_ITEM_AVAILABILITY.ambiguous }

export const CONNECTION_ITEM_KEEP_DAYS = 30

export interface ConnectionCursorRecord {
  readonly source: ConnectionSource
  readonly account: string
  readonly cursor: string | undefined
  readonly pollAfter: string | undefined
  readonly polledAt: string
  readonly since: string | undefined
  readonly watchedFrom: string | undefined
  readonly lastFetchedAt: string | undefined
  readonly lastError: string | undefined
  readonly lastErrorKind: SignalErrorKind | undefined
  readonly consecutiveFailures: number
  readonly nextPollAt: string | undefined
  readonly needsBaseline: boolean
}

export interface ConnectionItemsReport {
  readonly since: string
  readonly sources: ReadonlyArray<{
    readonly source: string
    readonly fetched: number
  }>
}

export class ConnectionItemStoreError extends Schema.TaggedError<ConnectionItemStoreError>()(
  "ConnectionItemStoreError",
  {
    ...storeErrorFields({
      operations: ["cursor", "fetch", "failure", "read", "report", "prune"],
      reasons: ["invalid", "not_found", "conflict", "storage"]
    })
  }
) {}

type Result<A> = Effect.Effect<A, ConnectionItemStoreError>

export class ConnectionItemStore extends Context.Service<
  ConnectionItemStore,
  {
    readonly cursor: (
      source: ConnectionSource,
      account: string
    ) => Result<ConnectionCursorRecord | undefined>
    readonly listCursors: (
      source?: ConnectionSource
    ) => Result<ReadonlyArray<ConnectionCursorRecord>>
    readonly threadOwned: (input: {
      readonly source: ConnectionSource
      readonly account: string
      readonly threadKey: string
    }) => Result<boolean>
    readonly saveFetch: (input: {
      readonly source: ConnectionSource
      readonly account: string
      readonly cursor: string | undefined
      readonly pollAfter: string | undefined
      readonly since: string | undefined
      readonly nextPollAt?: string | undefined
      readonly advanceWatchedFrom?: boolean
      readonly expectedNeedsBaseline?: boolean
      readonly expectedWatchedFrom?: string | undefined
      readonly items: ReadonlyArray<FetchedConnectionItem>
    }) => Result<{ readonly inserted: number }>
    readonly recordFailure: (input: {
      readonly source: ConnectionSource
      readonly account: string
      readonly error: string
      readonly errorKind: SignalErrorKind
      readonly consecutiveFailures: number
      readonly nextPollAt: string | undefined
      readonly pollAfter?: string | undefined
    }) => Result<void>
    readonly clearNextPoll: (source: ConnectionSource) => Result<void>
    readonly requestBaseline: (source: ConnectionSource) => Result<void>
    readonly get: (itemId: string) => Result<ConnectionItem | undefined>
    readonly availability: (given: string) => Result<ConnectionItemAvailability>
    readonly recent: (since: string, limit: number) => Result<ReadonlyArray<ConnectionItem>>
    readonly report: (since: string) => Result<ConnectionItemsReport>
    readonly prune: (before: string) => Result<number>
  }
>()("@arden-hq/server/persistence/connections/ConnectionItemStore") {}
