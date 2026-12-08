import { APPLE_APP_MODE } from "@arden-hq/protocol/apple-apps"
import { AUTOMATION_EVENTS } from "@arden-hq/protocol/automations"
import { GITHUB_CONNECTION } from "@arden-hq/protocol/mcp"
import {
  CONNECTION_EVENTS,
  CONNECTION_EVENT_TYPES,
  GLOBAL_EVENT_ACCOUNT,
  SIGNAL_ERROR_KIND,
  SIGNAL_HEALTH_STATUS,
  SIGNAL_LAST_ERROR,
  SIGNAL_SOURCE,
  SIGNAL_SOURCES,
  SIGNAL_SOURCE_IDS,
  SIGNAL_TIMESTAMP,
  type ConnectionEventType,
  type SignalEventAccountOverrideWire,
  type SignalEventStatusWire,
  type SignalEventToggleResponseWire,
  type SignalHealthStatus,
  type SignalLastErrorWire,
  type SignalPollTriggerResponseWire,
  type SignalSource,
  type SignalSourceStatusWire,
  type SignalsOverviewWire,
  type SignalTargetHealthWire,
  type SignalTimestampWire
} from "@arden-hq/protocol/signals"
import { Context, Deferred, Duration, Effect, Layer, PubSub, Schema, Scope, Stream } from "effect"
import { GoogleConnections } from "../google/service.js"
import { McpConnections } from "../mcp/service.js"
import { AppleAppsStore } from "../persistence/apple-apps/store.js"
import {
  ConnectionItemStore,
  type ConnectionCursorRecord
} from "../persistence/connections/store.js"
import {
  effectiveSwitchEnabled,
  SignalSwitchStore,
  type SignalEventSwitchRecord
} from "../persistence/connections/switches.js"
import type { AppleMessagesReader, SignalAvailabilityContext } from "./adapter.js"
import { makeArdenAppleMessagesReader } from "./adapters/imessage.js"
import { SIGNAL_ADAPTERS } from "./registry.js"

const DEFAULT_MANUAL_POLL_TIMEOUT_MS = 10_000

export type SignalWakeEvent =
  | {
      readonly kind: "manual_poll"
      readonly source: SignalSource
      readonly done?: Deferred.Deferred<void>
    }
  | { readonly kind: "switch_changed"; readonly source: SignalSource }
  | { readonly kind: "connection_changed"; readonly source: SignalSource }
  | { readonly kind: "power_resume" }

export class SignalServiceError extends Schema.TaggedError<SignalServiceError>()(
  "SignalServiceError",
  {
    reason: Schema.Literals(["storage", "unavailable"] as const),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export class SignalWakeBus extends Context.Service<
  SignalWakeBus,
  {
    readonly publish: (event: SignalWakeEvent) => Effect.Effect<void>
    readonly stream: Stream.Stream<SignalWakeEvent>
    readonly attachRuntime: () => Effect.Effect<void, never, Scope.Scope>
    readonly hasRuntime: () => boolean
  }
>()("@arden-hq/server/signals/SignalWakeBus") {}

export class SignalsService extends Context.Service<
  SignalsService,
  {
    readonly overview: () => Effect.Effect<SignalsOverviewWire, SignalServiceError>
    readonly setEventEnabled: (input: {
      readonly eventType: ConnectionEventType
      readonly account?: string | undefined
      readonly enabled: boolean
    }) => Effect.Effect<SignalEventToggleResponseWire, SignalServiceError>
    readonly triggerPoll: (
      source: SignalSource
    ) => Effect.Effect<SignalPollTriggerResponseWire, SignalServiceError>
    readonly availability: () => Effect.Effect<SignalAvailabilityContext, never>
  }
>()("@arden-hq/server/signals/SignalsService") {}

const storageError =
  (message: string) =>
  (cause: unknown): SignalServiceError =>
    cause instanceof SignalServiceError
      ? cause
      : new SignalServiceError({ reason: "storage", message, cause })

const deriveTargetStatus = (
  cursor: ConnectionCursorRecord,
  connected: boolean,
  active: boolean
): SignalHealthStatus => {
  if (!connected) return SIGNAL_HEALTH_STATUS.disconnected
  if (!active) return SIGNAL_HEALTH_STATUS.paused
  if (cursor.lastErrorKind === SIGNAL_ERROR_KIND.auth) return SIGNAL_HEALTH_STATUS.authRequired
  if (cursor.lastErrorKind === SIGNAL_ERROR_KIND.permission)
    return SIGNAL_HEALTH_STATUS.permissionRequired
  if (cursor.consecutiveFailures > 0) return SIGNAL_HEALTH_STATUS.degraded
  if (cursor.lastFetchedAt !== undefined) return SIGNAL_HEALTH_STATUS.healthy
  return SIGNAL_HEALTH_STATUS.idle
}

const STATUS_SEVERITY: Record<SignalHealthStatus, number> = {
  disconnected: 0,
  paused: 1,
  idle: 2,
  healthy: 3,
  degraded: 4,
  permission_required: 5,
  auth_required: 6
}

const toTimestampWire = (value: string | undefined): SignalTimestampWire =>
  value === undefined ? { kind: SIGNAL_TIMESTAMP.none } : { kind: SIGNAL_TIMESTAMP.at, at: value }

const toLastErrorWire = (cursor: ConnectionCursorRecord): SignalLastErrorWire =>
  cursor.lastError === undefined || cursor.lastErrorKind === undefined
    ? { kind: SIGNAL_LAST_ERROR.none }
    : {
        kind: SIGNAL_LAST_ERROR.error,
        error_kind: cursor.lastErrorKind,
        message: cursor.lastError
      }

const pickLaterIso = (left: string | undefined, right: string | undefined): string | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  return Date.parse(right) > Date.parse(left) ? right : left
}

const pickEarlierIso = (
  left: string | undefined,
  right: string | undefined
): string | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  return Date.parse(right) < Date.parse(left) ? right : left
}

const isActiveCursorForSource = (
  source: SignalSource,
  cursor: ConnectionCursorRecord,
  avail: SignalAvailabilityContext
): boolean => {
  if (source === SIGNAL_SOURCE.gmail) {
    return avail.googleAccounts.some(
      (account) =>
        account.id === cursor.account &&
        account.authorizations.some((auth) => auth.service === "gmail")
    )
  }
  if (source === SIGNAL_SOURCE.calendar) {
    const accountId = cursor.account.split(":", 1)[0]
    return avail.googleAccounts.some(
      (account) =>
        account.id === accountId &&
        account.authorizations.some((auth) => auth.service === "calendar")
    )
  }
  return true
}

const buildSourceStatus = (
  source: SignalSource,
  avail: SignalAvailabilityContext,
  cursors: ReadonlyArray<ConnectionCursorRecord>,
  switchMap: ReadonlyMap<string, boolean>,
  overrides: ReadonlyArray<SignalEventAccountOverrideWire>
): SignalSourceStatusWire => {
  const spec = SIGNAL_SOURCES[source]
  const adapter = SIGNAL_ADAPTERS[source]
  const connected = adapter.available(avail)
  const active =
    effectiveSwitchEnabled(switchMap, spec.eventType) || overrides.some((entry) => entry.enabled)
  const sourceCursors = cursors.filter(
    (cursor) => cursor.source === source && isActiveCursorForSource(source, cursor, avail)
  )
  const targets: ReadonlyArray<SignalTargetHealthWire> = sourceCursors.map((cursor) => ({
    account: cursor.account,
    status: deriveTargetStatus(cursor, connected, active),
    last_fetched: toTimestampWire(cursor.lastFetchedAt),
    polled: toTimestampWire(cursor.polledAt),
    next_poll: toTimestampWire(cursor.nextPollAt),
    consecutive_failures: cursor.consecutiveFailures,
    last_error: toLastErrorWire(cursor)
  }))

  let status: SignalHealthStatus = SIGNAL_HEALTH_STATUS.idle
  if (!connected) status = SIGNAL_HEALTH_STATUS.disconnected
  else if (!active) status = SIGNAL_HEALTH_STATUS.paused
  else if (targets.length > 0) {
    status = targets.reduce<SignalHealthStatus>(
      (worst, target) =>
        STATUS_SEVERITY[target.status] > STATUS_SEVERITY[worst] ? target.status : worst,
      SIGNAL_HEALTH_STATUS.idle
    )
  }

  let lastFetchedAt: string | undefined
  let nextPollAt: string | undefined
  let consecutiveFailures = 0
  let lastError: SignalLastErrorWire = { kind: SIGNAL_LAST_ERROR.none }
  let worstErrorSeverity = -1

  for (const target of targets) {
    if (target.last_fetched.kind === SIGNAL_TIMESTAMP.at) {
      lastFetchedAt = pickLaterIso(lastFetchedAt, target.last_fetched.at)
    }
    if (target.next_poll.kind === SIGNAL_TIMESTAMP.at) {
      nextPollAt = pickEarlierIso(nextPollAt, target.next_poll.at)
    }
    consecutiveFailures = Math.max(consecutiveFailures, target.consecutive_failures)
    if (target.last_error.kind === SIGNAL_LAST_ERROR.error) {
      const severity = STATUS_SEVERITY[target.status]
      if (severity >= worstErrorSeverity) {
        worstErrorSeverity = severity
        lastError = target.last_error
      }
    }
  }

  return {
    source,
    connection_id: spec.connectionId,
    label: spec.label,
    brand: spec.brand,
    connected,
    active,
    status,
    last_fetched: toTimestampWire(lastFetchedAt),
    next_poll: toTimestampWire(nextPollAt),
    consecutive_failures: consecutiveFailures,
    last_error: lastError,
    targets
  }
}

const indexSwitches = (records: ReadonlyArray<SignalEventSwitchRecord>) => {
  const switchMap = new Map<string, boolean>()
  const globalUpdatedAt = new Map<ConnectionEventType, string>()
  const overrides = new Map<ConnectionEventType, Array<SignalEventAccountOverrideWire>>()

  for (const record of records) {
    switchMap.set(`${record.eventType}:${record.account}`, record.enabled)
    if (record.account === GLOBAL_EVENT_ACCOUNT) {
      globalUpdatedAt.set(record.eventType, record.updatedAt)
    } else {
      const list = overrides.get(record.eventType) ?? []
      list.push({
        account: record.account,
        enabled: record.enabled,
        updated_at: record.updatedAt
      })
      overrides.set(record.eventType, list)
    }
  }
  return { switchMap, globalUpdatedAt, overrides }
}

export const signalsControlLayer = (options?: {
  readonly appleMessages?: AppleMessagesReader
  readonly manualPollTimeoutMs?: number
}): Layer.Layer<
  SignalsService | SignalWakeBus,
  never,
  ConnectionItemStore | SignalSwitchStore | AppleAppsStore | GoogleConnections | McpConnections
> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const store = yield* ConnectionItemStore
      const switches = yield* SignalSwitchStore
      const appleApps = yield* AppleAppsStore
      const google = yield* GoogleConnections
      const mcp = yield* McpConnections
      const manualPollTimeoutMs = options?.manualPollTimeoutMs ?? DEFAULT_MANUAL_POLL_TIMEOUT_MS
      const appleMessages =
        options?.appleMessages ??
        makeArdenAppleMessagesReader({
          readModes: () => appleApps.modes().pipe(Effect.orElseSucceed(() => undefined)),
          isAllowed: () =>
            appleApps.modes().pipe(
              Effect.map((modes) => modes.messages !== APPLE_APP_MODE.off),
              Effect.orElseSucceed(() => false)
            )
        })
      const bus = yield* PubSub.unbounded<SignalWakeEvent>()
      let activeRuntimes = 0

      const wakeBus = SignalWakeBus.of({
        publish: (event) => PubSub.publish(bus, event).pipe(Effect.asVoid),
        stream: Stream.fromPubSub(bus),
        attachRuntime: () =>
          Effect.acquireRelease(
            Effect.sync(() => {
              activeRuntimes += 1
            }),
            () =>
              Effect.sync(() => {
                activeRuntimes = Math.max(0, activeRuntimes - 1)
              })
          ),
        hasRuntime: () => activeRuntimes > 0
      })

      const availability = Effect.fn("SignalsService.availability")(function* () {
        const [googleAccounts, mcpServers, githubState, appleMessagesReady] = yield* Effect.all([
          google.list().pipe(
            Effect.map((response) => response.accounts),
            Effect.orElseSucceed(() => [])
          ),
          mcp.snapshot(),
          mcp.github.state().pipe(
            Effect.map((state) => state.connection.kind === GITHUB_CONNECTION.connected),
            Effect.orElseSucceed(() => false)
          ),
          appleMessages.isEnabled().pipe(Effect.orElseSucceed(() => false))
        ])
        return {
          googleAccounts,
          mcpServers,
          githubConnected: githubState,
          appleMessagesReady
        } satisfies SignalAvailabilityContext
      })

      const overview = Effect.fn("SignalsService.overview")(function* () {
        const [avail, cursors, records] = yield* Effect.all([
          availability(),
          store.listCursors().pipe(Effect.mapError(storageError("Could not read signal cursors"))),
          switches.list().pipe(Effect.mapError(storageError("Could not read signal switches")))
        ])
        const { switchMap, globalUpdatedAt, overrides } = indexSwitches(records)
        const sources: ReadonlyArray<SignalSourceStatusWire> = SIGNAL_SOURCE_IDS.map((source) =>
          buildSourceStatus(
            source,
            avail,
            cursors,
            switchMap,
            overrides.get(SIGNAL_SOURCES[source].eventType) ?? []
          )
        )
        const events: ReadonlyArray<SignalEventStatusWire> = CONNECTION_EVENT_TYPES.map(
          (eventType) => {
            const spec = CONNECTION_EVENTS[eventType]
            const definition = AUTOMATION_EVENTS[eventType]
            const available = SIGNAL_ADAPTERS[spec.signalSource].available(avail)
            return {
              event_type: eventType,
              connection_id: spec.connectionId,
              signal_source: spec.signalSource,
              kind: spec.kind,
              label: definition.label,
              enabled: effectiveSwitchEnabled(switchMap, eventType),
              default_enabled: spec.defaultEnabled,
              available,
              updated: toTimestampWire(globalUpdatedAt.get(eventType)),
              account_overrides: overrides.get(eventType) ?? []
            }
          }
        )
        return { sources, events } satisfies SignalsOverviewWire
      })

      const setEventEnabled = Effect.fn("SignalsService.setEventEnabled")(function* (input: {
        readonly eventType: ConnectionEventType
        readonly account?: string | undefined
        readonly enabled: boolean
      }) {
        yield* switches
          .setEventEnabled(input)
          .pipe(Effect.mapError(storageError("Could not update signal switch")))
        const next = yield* overview()
        const event = next.events.find((entry) => entry.event_type === input.eventType)
        if (event === undefined) {
          return yield* new SignalServiceError({
            reason: "storage",
            message: `Signal event ${input.eventType} was not found`
          })
        }
        const sourceId = CONNECTION_EVENTS[input.eventType].signalSource
        const source = next.sources.find((entry) => entry.source === sourceId)
        if (source === undefined) {
          return yield* new SignalServiceError({
            reason: "storage",
            message: `Signal source ${sourceId} was not found`
          })
        }
        return { event, source } satisfies SignalEventToggleResponseWire
      })

      const triggerPoll = Effect.fn("SignalsService.triggerPoll")(function* (source: SignalSource) {
        const [avail, active] = yield* Effect.all([
          availability(),
          switches
            .isSourceActive(source)
            .pipe(Effect.mapError(storageError("Could not read signal source state")))
        ])
        const connected = SIGNAL_ADAPTERS[source].available(avail)
        if (!connected || !active) {
          return { source, scheduled: false } satisfies SignalPollTriggerResponseWire
        }
        yield* store
          .clearNextPoll(source)
          .pipe(Effect.mapError(storageError("Could not clear next poll schedule")))
        if (wakeBus.hasRuntime()) {
          const done = yield* Deferred.make<void>()
          yield* wakeBus.publish({ kind: "manual_poll", source, done })
          yield* Deferred.await(done).pipe(
            Effect.timeoutOption(Duration.millis(manualPollTimeoutMs))
          )
        } else {
          yield* wakeBus.publish({ kind: "manual_poll", source })
        }
        return { source, scheduled: true } satisfies SignalPollTriggerResponseWire
      })

      return Context.make(
        SignalsService,
        SignalsService.of({
          overview,
          setEventEnabled,
          triggerPoll,
          availability
        })
      ).pipe(Context.add(SignalWakeBus, wakeBus))
    })
  )
