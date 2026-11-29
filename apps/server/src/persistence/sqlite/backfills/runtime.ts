import { Cause, DateTime, Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"

import type { AnyBackfill } from "./backfill.js"
import type { PersistenceDeps } from "../deps.js"
import { BackfillStore, BackfillStoreError } from "../../backfills/store.js"
import { SessionLifecycleEvents } from "../../sessions/events.js"
import { backfills } from "./index.js"
import { pauseBetweenBatches, runIsActive } from "../run-cause.js"

type ChunkAttempt<A> = { readonly kind: "done"; readonly value: A } | { readonly kind: "stale" }

export interface BackfillState {
  readonly name: string
  readonly converted: number
  readonly finished: boolean
}

interface BackfillRow {
  readonly name: string
  readonly cursor: string | null
  readonly converted: number
  readonly finished_at: string | null
}

const stateOf = (row: BackfillRow): BackfillState => ({
  name: row.name,
  converted: row.converted,
  finished: row.finished_at !== null
})

const failed = (message: string) => (cause: unknown) => new BackfillStoreError({ message, cause })

interface BackfillChunks {
  readonly states: () => Effect.Effect<BackfillState[], BackfillStoreError>
  readonly runChunk: (
    backfill: AnyBackfill,
    limit: number
  ) => Effect.Effect<
    { state: BackfillState; previousCursor: string | undefined; cursor: string | undefined },
    BackfillStoreError
  >
  readonly remaining: (backfill: AnyBackfill) => Effect.Effect<number, BackfillStoreError>
  readonly runActive: () => Effect.Effect<boolean, BackfillStoreError>
}

export const makeBackfillChunks = ({
  writer,
  reader,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "reader" | "sessionEvents">): BackfillChunks => {
  const sql = writer.sql
  const runChunk = Effect.fn("BackfillStore.runChunk")(function* (
    backfill: AnyBackfill,
    limit: number
  ) {
    for (;;) {
      const before = (yield* reader<BackfillRow>`
        SELECT name, cursor, converted, finished_at FROM data_backfills
        WHERE name = ${backfill.name}
      `.pipe(Effect.mapError(failed(`Could not read backfill ${backfill.name}`))))[0]
      const prepared =
        backfill.prepare === undefined || before?.finished_at != null
          ? undefined
          : yield* writer
              .withToolResults(
                writer.withArtifactNames(
                  backfill.prepare({
                    cursor: before?.cursor ?? undefined,
                    limit,
                    reader
                  })
                )
              )
              .pipe(Effect.mapError(failed(`Could not prepare backfill ${backfill.name}`)))
      const attempted: ChunkAttempt<{
        state: BackfillState
        previousCursor: string | undefined
        cursor: string | undefined
      }> = yield* writer
        .transact(
          Effect.gen(function* () {
            const rows = yield* sql<BackfillRow>`
          SELECT name, cursor, converted, finished_at FROM data_backfills
          WHERE name = ${backfill.name}`
            const row = rows[0]
            const previousCursor = row?.cursor ?? undefined
            if (previousCursor !== (before?.cursor ?? undefined)) return { kind: "stale" as const }
            if (row?.finished_at != null)
              return {
                kind: "done" as const,
                value: { state: stateOf(row), previousCursor, cursor: previousCursor }
              }
            const chunkEffect =
              backfill.prepare === undefined
                ? backfill.chunk({ cursor: previousCursor, limit })
                : prepared
            if (chunkEffect === undefined) return { kind: "stale" as const }
            const chunk = yield* chunkEffect.pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.provideService(SessionLifecycleEvents, sessionEvents)
            )
            const now = DateTime.formatIso(yield* DateTime.now)
            const converted = (row?.converted ?? 0) + chunk.converted
            const finishedAt = chunk.next === undefined ? now : null
            yield* sql`
          INSERT INTO data_backfills (name, cursor, converted, started_at, updated_at, finished_at)
          VALUES (${backfill.name}, ${chunk.next ?? null}, ${converted}, ${now}, ${now}, ${finishedAt})
          ON CONFLICT(name) DO UPDATE SET
            cursor = excluded.cursor,
            converted = excluded.converted,
            updated_at = excluded.updated_at,
            finished_at = excluded.finished_at`
            return {
              kind: "done" as const,
              value: {
                state: { name: backfill.name, converted, finished: finishedAt !== null },
                previousCursor,
                cursor: chunk.next
              }
            }
          })
        )
        .pipe(Effect.mapError(failed(`Could not run a chunk of backfill ${backfill.name}`)))
      if (attempted.kind === "done") return attempted.value
    }
  })
  return {
    states: () =>
      reader<BackfillRow>`
        SELECT name, cursor, converted, finished_at FROM data_backfills ORDER BY name`.pipe(
        Effect.map((rows) => rows.map(stateOf)),
        Effect.mapError(failed("Could not read the backfills"))
      ),
    runChunk,
    remaining: (backfill: AnyBackfill) =>
      backfill.remaining.pipe(
        Effect.provideService(SqlClient.SqlClient, reader),
        Effect.mapError(failed(`Could not count what backfill ${backfill.name} has left`))
      ),
    runActive: () =>
      runIsActive(reader).pipe(Effect.mapError(failed("Could not check for active runs")))
  }
}

const BACKFILL_CHUNK_ROWS = 200

const drainBackfill = Effect.fn("Backfills.drain")(function* (
  backfill: AnyBackfill,
  {
    store,
    pause
  }: {
    readonly store: ReturnType<typeof makeBackfillChunks>
    readonly pause: Effect.Effect<void, BackfillStoreError>
  }
) {
  for (;;) {
    yield* pause
    const step = yield* store.runChunk(backfill, BACKFILL_CHUNK_ROWS)
    if (step.state.finished) return step.state
    if (step.cursor === step.previousCursor)
      return yield* new BackfillStoreError({
        message: `Backfill ${backfill.name} made no progress after cursor ${String(step.cursor)}`
      })
  }
})

export const makeBackfillRuntime = (
  deps: Pick<PersistenceDeps, "writer" | "reader" | "sessionEvents">
): BackfillStore["Service"] => {
  const store = makeBackfillChunks(deps)
  const pause = store.runActive().pipe(Effect.flatMap(pauseBetweenBatches))
  const runAll = Effect.gen(function* () {
    const finished = new Set(
      (yield* store.states()).flatMap((state) => (state.finished ? [state.name] : []))
    )
    const pending = backfills.filter((backfill) => !finished.has(backfill.name))
    if (pending.length === 0) return
    for (const backfill of pending) {
      yield* Effect.logInfo("Backfill started", { backfill: backfill.name })
      yield* drainBackfill(backfill, { store, pause }).pipe(
        Effect.tap((state) =>
          Effect.logInfo("Backfill finished", {
            backfill: backfill.name,
            converted: state.converted
          })
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Backfill stopped; it resumes on the next start", {
            backfill: backfill.name,
            error: Cause.squash(cause)
          })
        )
      )
    }
  })
  const progress = Effect.fn("BackfillRuntime.progress")(function* () {
    const states = new Map<string, BackfillState>(
      (yield* store.states()).map((state) => [state.name, state])
    )
    return yield* Effect.forEach(backfills, (backfill) => {
      const state = states.get(backfill.name)
      if (state?.finished === true)
        return Effect.succeed({
          name: backfill.name,
          converted: state.converted,
          remaining: 0,
          finished: true
        })
      return store.remaining(backfill).pipe(
        Effect.map((remaining) => ({
          name: backfill.name,
          converted: state?.converted ?? 0,
          remaining,
          finished: false
        }))
      )
    })
  })
  return BackfillStore.of({
    run: runAll.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not run the data backfills", { error: Cause.squash(cause) })
      )
    ),
    progress
  })
}
