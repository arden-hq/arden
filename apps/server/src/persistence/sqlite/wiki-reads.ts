import { DateTime, Effect } from "effect"

import type { PersistenceDeps } from "./deps.js"
import { WikiReadStore, WikiReadStoreError, type WikiPageReadStat } from "../wiki-reads/store.js"

const WIKI_READS_SINCE_NAMESPACE = "wiki_reads_since"

interface WikiReadRow {
  readonly page_id: string
  readonly read_count: number
  readonly last_read_at: string
}

export const makeWikiReadStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): WikiReadStore["Service"] =>
  WikiReadStore.of({
    recordRead: Effect.fn("SqliteWikiReadStore.recordRead")(function* (pageId: string) {
      const now = DateTime.formatIso(yield* DateTime.now)
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* writer.sql`INSERT INTO wiki_page_reads (page_id, read_count, last_read_at)
              VALUES (${pageId}, 1, ${now})
              ON CONFLICT(page_id) DO UPDATE SET
                read_count = wiki_page_reads.read_count + 1,
                last_read_at = excluded.last_read_at`
            yield* writer.sql`INSERT INTO monitor_state (namespace, state, updated_at)
              VALUES (${WIKI_READS_SINCE_NAMESPACE}, ${JSON.stringify({ since: now })}, ${now})
              ON CONFLICT(namespace) DO NOTHING`
          })
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new WikiReadStoreError({
                operation: "record",
                message: "Could not record wiki page read",
                cause
              })
          )
        )
    }),
    listAll: Effect.fn("SqliteWikiReadStore.listAll")(function* () {
      const rows = yield* reader<WikiReadRow>`
        SELECT page_id, read_count, last_read_at FROM wiki_page_reads`.pipe(
        Effect.mapError(
          (cause) =>
            new WikiReadStoreError({
              operation: "list",
              message: "Could not list wiki page reads",
              cause
            })
        )
      )
      return new Map<string, WikiPageReadStat>(
        rows.map((row) => [
          row.page_id,
          {
            pageId: row.page_id,
            readCount: row.read_count,
            lastReadAt: row.last_read_at
          }
        ])
      )
    }),
    recordingSince: Effect.fn("SqliteWikiReadStore.recordingSince")(function* () {
      const [row] = yield* reader<{ readonly since: string | null }>`
        SELECT json_extract(state, '$.since') AS since
        FROM monitor_state
        WHERE namespace = ${WIKI_READS_SINCE_NAMESPACE}
        LIMIT 1`.pipe(
        Effect.mapError(
          (cause) =>
            new WikiReadStoreError({
              operation: "list",
              message: "Could not read wiki telemetry start timestamp",
              cause
            })
        )
      )
      if (row?.since !== undefined && row.since !== null) return row.since
      const [earliest] = yield* reader<{ readonly earliest: string | null }>`
        SELECT MIN(last_read_at) AS earliest FROM wiki_page_reads`.pipe(
        Effect.mapError(
          (cause) =>
            new WikiReadStoreError({
              operation: "list",
              message: "Could not read earliest wiki page read timestamp",
              cause
            })
        )
      )
      return earliest?.earliest ?? null
    })
  })
