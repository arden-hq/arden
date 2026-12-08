import {
  CONNECTION_EVENTS,
  GLOBAL_EVENT_ACCOUNT,
  ITEM_EVENT_TYPE,
  isConnectionEventType,
  SIGNAL_SOURCES
} from "@arden-hq/protocol/signals"
import { DateTime, Effect, PubSub, Stream } from "effect"
import {
  effectiveSwitchEnabled,
  SignalSwitchStore,
  SignalSwitchStoreError,
  type SignalEventSwitchRecord,
  type SignalSwitchChange
} from "../connections/switches.js"
import { UnitOfWork } from "../unit-of-work.js"
import { strictlyLaterIso } from "./connection-items.js"
import type { PersistenceDeps } from "./deps.js"

const ITEM_EVENT_TYPES: ReadonlySet<string> = new Set(Object.values(ITEM_EVENT_TYPE))

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, "\\$&")

const matchesAccountScope = (cursorAccount: string, account: string): boolean =>
  cursorAccount === account || cursorAccount.startsWith(`${account}:`)

interface SwitchRow {
  readonly event_type: string
  readonly account: string
  readonly enabled: number
  readonly updated_at: string
}

const switchFailure =
  (operation: SignalSwitchStoreError["operation"], message: string) =>
  (cause: unknown): SignalSwitchStoreError =>
    cause instanceof SignalSwitchStoreError
      ? cause
      : new SignalSwitchStoreError({ operation, reason: "storage", message, cause })

const projectSwitch = (row: SwitchRow): SignalEventSwitchRecord | undefined =>
  isConnectionEventType(row.event_type)
    ? {
        eventType: row.event_type,
        account: row.account,
        enabled: row.enabled === 1,
        updatedAt: row.updated_at
      }
    : undefined

const toSwitchMap = (rows: ReadonlyArray<SwitchRow>): ReadonlyMap<string, boolean> =>
  new Map(rows.map((row) => [`${row.event_type}:${row.account}`, row.enabled === 1]))

export const makeSignalSwitchStore = Effect.fn("SqliteSignalSwitchStore.make")(function* ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">) {
  const sql = writer.sql
  const changed = yield* PubSub.unbounded<SignalSwitchChange>()

  const readAllRows = () =>
    reader<SwitchRow>`SELECT event_type, account, enabled, updated_at
      FROM signal_event_switches ORDER BY event_type, account`

  return SignalSwitchStore.of({
    list: () =>
      readAllRows().pipe(
        Effect.map((rows) =>
          rows.flatMap((row) => {
            const projected = projectSwitch(row)
            return projected === undefined ? [] : [projected]
          })
        ),
        Effect.mapError(switchFailure("list", "Could not read signal switches"))
      ),
    isEventEnabled: (eventType, account) =>
      reader<SwitchRow>`SELECT event_type, account, enabled, updated_at
        FROM signal_event_switches WHERE event_type = ${eventType}`.pipe(
        Effect.map((rows) => effectiveSwitchEnabled(toSwitchMap(rows), eventType, account)),
        Effect.mapError(switchFailure("read", "Could not read signal switch"))
      ),
    isSourceActive: (source) => {
      const eventType = SIGNAL_SOURCES[source].eventType
      return reader<SwitchRow>`SELECT event_type, account, enabled, updated_at
        FROM signal_event_switches WHERE event_type = ${eventType}`.pipe(
        Effect.map((rows) => {
          const map = toSwitchMap(rows)
          if (effectiveSwitchEnabled(map, eventType)) return true
          return rows.some((row) => row.account !== GLOBAL_EVENT_ACCOUNT && row.enabled === 1)
        }),
        Effect.mapError(switchFailure("read", "Could not read signal source state"))
      )
    },
    setEventEnabled: Effect.fn("SqliteSignalSwitchStore.setEventEnabled")(
      function* (input) {
        const account = input.account ?? GLOBAL_EVENT_ACCOUNT
        const spec = CONNECTION_EVENTS[input.eventType]
        const enabledFlag = input.enabled ? 1 : 0
        return yield* writer.transact(
          Effect.gen(function* () {
            const unit = yield* UnitOfWork
            const nowDate = yield* DateTime.now
            const nowMs = DateTime.toEpochMillis(nowDate)
            const now = DateTime.formatIso(nowDate)
            const existing = yield* sql<SwitchRow>`SELECT event_type, account, enabled, updated_at
              FROM signal_event_switches WHERE event_type = ${input.eventType}`
            const beforeMap = toSwitchMap(existing)
            const wasEnabled = effectiveSwitchEnabled(
              beforeMap,
              input.eventType,
              account === GLOBAL_EVENT_ACCOUNT ? undefined : account
            )
            yield* sql`INSERT INTO signal_event_switches (event_type, account, enabled, updated_at)
              VALUES (${input.eventType}, ${account}, ${enabledFlag}, ${now})
              ON CONFLICT(event_type, account) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at`
            if (
              input.enabled &&
              !wasEnabled &&
              ITEM_EVENT_TYPES.has(input.eventType) &&
              spec.signalSource !== undefined
            ) {
              if (account === GLOBAL_EVENT_ACCOUNT) {
                const explicitAccounts = existing
                  .filter((row) => row.account !== GLOBAL_EVENT_ACCOUNT)
                  .map((row) => row.account)
                const cursors = yield* sql<{
                  readonly account: string
                  readonly watched_from: string | null
                }>`SELECT account, watched_from FROM connection_cursors
                  WHERE source = ${spec.signalSource}`
                for (const cursor of cursors) {
                  if (
                    explicitAccounts.some((explicit) =>
                      matchesAccountScope(cursor.account, explicit)
                    )
                  ) {
                    continue
                  }
                  const watchedFrom = strictlyLaterIso(cursor.watched_from, nowMs)
                  yield* sql`UPDATE connection_cursors
                    SET needs_baseline = 1,
                        watched_from = ${watchedFrom},
                        next_poll_at = NULL,
                        consecutive_failures = 0,
                        last_error = NULL,
                        last_error_kind = NULL
                    WHERE source = ${spec.signalSource} AND account = ${cursor.account}`
                }
              } else {
                const pattern = `${escapeLike(account)}:%`
                const cursors = yield* sql<{
                  readonly account: string
                  readonly watched_from: string | null
                }>`SELECT account, watched_from FROM connection_cursors
                  WHERE source = ${spec.signalSource}
                    AND (account = ${account} OR account LIKE ${pattern} ESCAPE '\\')`
                for (const cursor of cursors) {
                  const watchedFrom = strictlyLaterIso(cursor.watched_from, nowMs)
                  yield* sql`UPDATE connection_cursors
                    SET needs_baseline = 1,
                        watched_from = ${watchedFrom},
                        next_poll_at = NULL,
                        consecutive_failures = 0,
                        last_error = NULL,
                        last_error_kind = NULL
                    WHERE source = ${spec.signalSource} AND account = ${cursor.account}`
                }
              }
            }
            yield* unit.afterCommit(
              PubSub.publish(changed, {
                eventType: input.eventType,
                account,
                enabled: input.enabled,
                signalSource: spec.signalSource
              }).pipe(Effect.asVoid)
            )
            return {
              eventType: input.eventType,
              account,
              enabled: input.enabled,
              updatedAt: now
            } satisfies SignalEventSwitchRecord
          })
        )
      },
      Effect.mapError(switchFailure("write", "Could not update signal switch"))
    ),
    changes: Stream.fromPubSub(changed)
  })
})
