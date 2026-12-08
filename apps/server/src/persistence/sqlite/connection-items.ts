import { SignalErrorKindSchema } from "@arden-hq/protocol/effect/signals"
import { isSignalSource, SIGNAL_SOURCE_IDS } from "@arden-hq/protocol/signals"
import { DateTime, Effect, Option, Schema } from "effect"
import { iso } from "../../runtime/clock.js"
import { connectionItemRefToken, connectionItemToken } from "../connections/item-ref.js"
import {
  CONNECTION_ITEM_AVAILABILITY,
  ConnectionItemStore,
  ConnectionItemStoreError,
  type ConnectionCursorRecord,
  type ConnectionItem,
  type ConnectionItemsReport
} from "../connections/store.js"
import { JsonObjectSchema } from "../json.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { eventThreadLiveSql } from "./events.js"

interface ItemRow {
  readonly item_id: string
  readonly source: string
  readonly account: string
  readonly external_id: string
  readonly thread_key: string
  readonly title: string
  readonly sender: string | null
  readonly received_at: string
  readonly snippet: string
  readonly fetched_at: string
  readonly detail: string | null
}

interface CursorRow {
  readonly source: string
  readonly account: string
  readonly cursor: string | null
  readonly poll_after: string | null
  readonly polled_at: string
  readonly since: string | null
  readonly watched_from: string | null
  readonly last_fetched_at: string | null
  readonly last_error: string | null
  readonly last_error_kind: string | null
  readonly consecutive_failures: number
  readonly next_poll_at: string | null
  readonly needs_baseline: number
}

const decodeDetail = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))
const decodeErrorKind = Schema.decodeUnknownOption(SignalErrorKindSchema)

export const itemDetailOf = (detail: string | null): ConnectionItem["detail"] =>
  detail === null ? undefined : Option.getOrUndefined(decodeDetail(detail))

export const strictlyLaterIso = (existing: string | null, nowMs: number): string => {
  if (existing === null) return iso(nowMs)
  const existingMs = Date.parse(existing)
  if (!Number.isFinite(existingMs)) return iso(nowMs)
  return iso(Math.max(nowMs, existingMs + 1))
}

const connFailure =
  (operation: ConnectionItemStoreError["operation"], message: string) =>
  (cause: unknown): ConnectionItemStoreError =>
    cause instanceof ConnectionItemStoreError
      ? cause
      : new ConnectionItemStoreError({ operation, reason: "storage", message, cause })

const projectItem = (row: ItemRow): ConnectionItem => ({
  itemId: row.item_id,
  source: row.source,
  account: row.account,
  externalId: row.external_id,
  threadKey: row.thread_key,
  title: row.title,
  sender: row.sender ?? undefined,
  receivedAt: row.received_at,
  snippet: row.snippet,
  detail: itemDetailOf(row.detail),
  fetchedAt: row.fetched_at
})

const projectCursor = (row: CursorRow): ConnectionCursorRecord | undefined => {
  if (!isSignalSource(row.source)) return undefined
  const errorKind =
    row.last_error_kind === null
      ? undefined
      : Option.getOrUndefined(decodeErrorKind(row.last_error_kind))
  return {
    source: row.source,
    account: row.account,
    cursor: row.cursor ?? undefined,
    pollAfter: row.poll_after ?? undefined,
    polledAt: row.polled_at,
    since: row.since ?? undefined,
    watchedFrom: row.watched_from ?? undefined,
    lastFetchedAt: row.last_fetched_at ?? undefined,
    lastError: row.last_error ?? undefined,
    lastErrorKind: errorKind,
    consecutiveFailures: row.consecutive_failures,
    nextPollAt: row.next_poll_at ?? undefined,
    needsBaseline: row.needs_baseline === 1
  }
}

const CURSOR_COLUMNS = `source, account, cursor, poll_after, polled_at, since, watched_from,
  last_fetched_at, last_error, last_error_kind, consecutive_failures, next_poll_at, needs_baseline`

export const makeConnectionItemStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): ConnectionItemStore["Service"] => {
  const sql = writer.sql
  const get: ConnectionItemStore["Service"]["get"] = (itemId) =>
    reader<ItemRow>`SELECT * FROM connection_items WHERE item_id = ${itemId}`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : projectItem(rows[0]))),
      Effect.mapError(connFailure("read", "Could not read the item"))
    )

  return ConnectionItemStore.of({
    cursor: (source, account) =>
      reader<CursorRow>`SELECT ${sql.unsafe(CURSOR_COLUMNS)} FROM connection_cursors
        WHERE source = ${source} AND account = ${account}`.pipe(
        Effect.map((rows) => (rows[0] === undefined ? undefined : projectCursor(rows[0]))),
        Effect.mapError(connFailure("cursor", "Could not read the fetch cursor"))
      ),
    listCursors: (source) =>
      (source === undefined
        ? reader<CursorRow>`SELECT ${sql.unsafe(CURSOR_COLUMNS)} FROM connection_cursors
            ORDER BY source, account`
        : reader<CursorRow>`SELECT ${sql.unsafe(CURSOR_COLUMNS)} FROM connection_cursors
            WHERE source = ${source} ORDER BY account`
      ).pipe(
        Effect.map((rows) =>
          rows.flatMap((row) => {
            const projected = projectCursor(row)
            return projected === undefined ? [] : [projected]
          })
        ),
        Effect.mapError(connFailure("cursor", "Could not read fetch cursors"))
      ),
    threadOwned: (input) =>
      reader`SELECT 1 FROM event_threads AS mapped WHERE mapped.source = ${input.source}
        AND mapped.account = ${input.account} AND mapped.thread_key = ${input.threadKey}
        AND ${eventThreadLiveSql(reader, "mapped")}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(connFailure("read", "Could not read the thread"))
      ),
    saveFetch: Effect.fn("ConnectionItems.saveFetch")(
      function* (input) {
        const ids = yield* Effect.forEach(input.items, () => nextId)
        return yield* writer.transact(
          Effect.gen(function* () {
            const now = yield* DateTime.now
            const nowMs = DateTime.toEpochMillis(now)
            const at = DateTime.formatIso(now)
            const [existing] = yield* sql<{
              readonly needs_baseline: number
              readonly watched_from: string | null
            }>`SELECT needs_baseline, watched_from FROM connection_cursors
              WHERE source = ${input.source} AND account = ${input.account}`
            const hasNewerBaselineRequest =
              existing !== undefined &&
              existing.needs_baseline === 1 &&
              (input.advanceWatchedFrom !== true ||
                (input.expectedNeedsBaseline !== undefined &&
                  (!input.expectedNeedsBaseline ||
                    (existing.watched_from ?? undefined) !== input.expectedWatchedFrom)))
            if (hasNewerBaselineRequest) {
              return { inserted: 0 }
            }
            let inserted = 0
            let newestItemMs: number | undefined
            for (const [index, item] of input.items.entries()) {
              const receivedMs = Date.parse(item.receivedAt)
              if (Number.isFinite(receivedMs)) {
                newestItemMs =
                  newestItemMs === undefined ? receivedMs : Math.max(newestItemMs, receivedMs)
              }
              const rows = yield* sql<{
                readonly item_id: string
              }>`INSERT INTO connection_items (item_id, source, account,
                external_id, thread_key, title, sender, received_at, snippet, detail, fetched_at)
                VALUES (${`item_${ids[index]}`}, ${input.source}, ${input.account}, ${item.externalId},
                  ${item.threadKey}, ${item.title}, ${item.sender ?? null}, ${item.receivedAt},
                  ${item.snippet}, ${item.detail === undefined ? null : JSON.stringify(item.detail)}, ${at})
                ON CONFLICT(source, account, external_id) DO NOTHING RETURNING item_id`
              for (const row of rows)
                yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key, item_ref)
                  VALUES (${row.item_id}, ${input.source}, ${input.account}, ${item.threadKey},
                    ${connectionItemToken(row.item_id)})
                  ON CONFLICT(item_id) DO NOTHING`
              inserted += rows.length
            }
            const watchedFrom =
              input.advanceWatchedFrom === true && newestItemMs !== undefined
                ? iso(Math.max(nowMs, newestItemMs + 1))
                : at
            const advanceWatched = input.advanceWatchedFrom === true ? 1 : 0
            yield* sql`INSERT INTO connection_cursors (
                source, account, cursor, poll_after, polled_at, since, watched_from,
                last_fetched_at, last_error, last_error_kind, consecutive_failures,
                next_poll_at, needs_baseline
              )
              VALUES (
                ${input.source}, ${input.account}, ${input.cursor ?? null}, ${input.pollAfter ?? null},
                ${at}, ${input.since ?? null}, ${watchedFrom},
                ${at}, NULL, NULL, 0, ${input.nextPollAt ?? null}, 0
              )
              ON CONFLICT(source, account) DO UPDATE SET
                cursor = excluded.cursor,
                poll_after = excluded.poll_after,
                polled_at = excluded.polled_at,
                since = excluded.since,
                watched_from = CASE WHEN ${advanceWatched} = 1 THEN excluded.watched_from ELSE connection_cursors.watched_from END,
                last_fetched_at = excluded.last_fetched_at,
                last_error = NULL,
                last_error_kind = NULL,
                consecutive_failures = 0,
                next_poll_at = excluded.next_poll_at,
                needs_baseline = 0`
            return { inserted }
          })
        )
      },
      Effect.mapError(connFailure("fetch", "Could not save fetched items"))
    ),
    recordFailure: Effect.fn("ConnectionItems.recordFailure")(
      function* (input) {
        const message = input.error.slice(0, 500)
        yield* writer.transact(
          Effect.gen(function* () {
            const at = DateTime.formatIso(yield* DateTime.now)
            yield* sql`INSERT INTO connection_cursors (
                source, account, cursor, poll_after, polled_at, since, watched_from,
                last_fetched_at, last_error, last_error_kind, consecutive_failures,
                next_poll_at, needs_baseline
              )
              VALUES (
                ${input.source}, ${input.account}, NULL, ${input.pollAfter ?? null},
                ${at}, NULL, ${at},
                NULL, ${message}, ${input.errorKind}, ${input.consecutiveFailures},
                ${input.nextPollAt ?? null}, 1
              )
              ON CONFLICT(source, account) DO UPDATE SET
                polled_at = excluded.polled_at,
                poll_after = COALESCE(excluded.poll_after, connection_cursors.poll_after),
                last_error = excluded.last_error,
                last_error_kind = excluded.last_error_kind,
                consecutive_failures = excluded.consecutive_failures,
                next_poll_at = excluded.next_poll_at`
          })
        )
      },
      Effect.mapError(connFailure("failure", "Could not record fetch failure"))
    ),
    clearNextPoll: (source) =>
      writer
        .transact(sql`UPDATE connection_cursors SET next_poll_at = NULL WHERE source = ${source}`)
        .pipe(
          Effect.asVoid,
          Effect.mapError(connFailure("cursor", "Could not clear next poll time"))
        ),
    requestBaseline: Effect.fn("ConnectionItems.requestBaseline")(
      function* (source) {
        yield* writer.transact(
          Effect.gen(function* () {
            const nowMs = DateTime.toEpochMillis(yield* DateTime.now)
            const rows = yield* sql<{
              readonly account: string
              readonly watched_from: string | null
            }>`SELECT account, watched_from FROM connection_cursors WHERE source = ${source}`
            for (const row of rows) {
              const watchedFrom = strictlyLaterIso(row.watched_from, nowMs)
              yield* sql`UPDATE connection_cursors
                SET needs_baseline = 1,
                    watched_from = ${watchedFrom},
                    next_poll_at = NULL,
                    consecutive_failures = 0,
                    last_error = NULL,
                    last_error_kind = NULL
                WHERE source = ${source} AND account = ${row.account}`
            }
          })
        )
      },
      Effect.mapError(connFailure("cursor", "Could not request baseline"))
    ),
    get,
    availability: (given) => {
      const token = connectionItemRefToken(given)
      if (token === undefined) return Effect.succeed({ kind: CONNECTION_ITEM_AVAILABILITY.unknown })
      return writer
        .snapshot(
          Effect.gen(function* () {
            const known = yield* reader<{ readonly item_id: string }>`
              SELECT item_id FROM connection_item_threads WHERE item_ref = ${token} LIMIT 2`
            const [only, other] = known
            if (only === undefined) return { kind: CONNECTION_ITEM_AVAILABILITY.unknown } as const
            if (other !== undefined)
              return { kind: CONNECTION_ITEM_AVAILABILITY.ambiguous } as const
            const item = yield* get(only.item_id)
            return item === undefined
              ? ({ kind: CONNECTION_ITEM_AVAILABILITY.expired, itemId: only.item_id } as const)
              : ({ kind: CONNECTION_ITEM_AVAILABILITY.available, item } as const)
          })
        )
        .pipe(Effect.mapError(connFailure("read", "Could not resolve the item name")))
    },
    recent: (since, limit) =>
      reader<ItemRow>`SELECT * FROM connection_items WHERE fetched_at >= ${since}
        ORDER BY received_at DESC, item_id LIMIT ${limit}`.pipe(
        Effect.map((rows) => rows.map(projectItem)),
        Effect.mapError(connFailure("read", "Could not read recent items"))
      ),
    report: Effect.fn("ConnectionItems.report")(
      function* (since) {
        const counts = yield* reader<{ readonly source: string; readonly fetched: number }>`
          SELECT source, SUM(fetched_at >= ${since}) AS fetched FROM connection_items GROUP BY source`
        const fetched = new Map(counts.map((r) => [r.source, r.fetched]))
        return {
          since,
          sources: [...new Set([...SIGNAL_SOURCE_IDS, ...fetched.keys()])].map((source) => ({
            source,
            fetched: fetched.get(source) ?? 0
          }))
        } satisfies ConnectionItemsReport
      },
      Effect.mapError(connFailure("report", "Could not count items"))
    ),
    prune: (before) =>
      writer
        .transact(sql`DELETE FROM connection_items WHERE fetched_at < ${before} RETURNING item_id`)
        .pipe(
          Effect.map((rows) => rows.length),
          Effect.mapError(connFailure("prune", "Could not remove old items"))
        )
  })
}
