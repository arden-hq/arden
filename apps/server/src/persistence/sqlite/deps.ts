import { randomUUID } from "node:crypto"
import { Context, Effect, Option, Semaphore } from "effect"
import type { SqlClient, SqlError } from "effect/unstable/sql"
import type { ChatEventStore } from "../events/store.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { PersistenceWriteQueue } from "../write-queue.js"
import type { DiagnosticsService } from "../../runtime/diagnostics.js"
import { DeliveryScheduler, isDefaultDeliveryScheduler } from "../../runtime/delivery-scheduler.js"
import { makeUnitOfWork, UnitOfWork } from "../unit-of-work.js"
import { ArtifactNameIndex, type ArtifactNames } from "../artifact-names.js"
import {
  ToolResultObjects,
  type ToolResultObjectStore
} from "../managed-output/tool-result-objects.js"

export const SQLITE_MEMORY_FILENAME = ":memory:"
export const SQLITE_SEARCH_FILENAME = "search.sqlite"

export const IdGenerator = Context.Reference<{ readonly next: () => string }>(
  "@arden-hq/server/persistence/IdGenerator",
  { defaultValue: () => ({ next: randomUUID }) }
)

export const nextId: Effect.Effect<string> = Effect.service(IdGenerator).pipe(
  Effect.map((ids) => ids.next())
)

type Transact = <A, E>(
  effect: Effect.Effect<A, E, UnitOfWork>,
  options?: { readonly skipTells?: boolean }
) => Effect.Effect<A, E | SqlError.SqlError>

export const READER_CONNECTIONS = 4

const SNAPSHOT_CONCURRENCY = READER_CONNECTIONS / 2

export interface Writer {
  readonly sql: SqlClient.SqlClient
  readonly reader: SqlClient.SqlClient
  readonly transact: Transact
  readonly transactInteractive: Transact
  readonly run: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly runInteractive: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly waiting: Effect.Effect<number>
  readonly snapshot: <A, E>(read: Effect.Effect<A, E>) => Effect.Effect<A, E | SqlError.SqlError>
  readonly withToolResults: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  readonly withArtifactNames: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export interface PersistenceDeps {
  readonly writer: Writer
  readonly reader: SqlClient.SqlClient
  readonly chatEvents: ChatEventStore["Service"]
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly diagnostics: DiagnosticsService
}

export type WriterDeps = Pick<PersistenceDeps, "writer">

export const makeWriter = (options: {
  readonly sql: SqlClient.SqlClient
  readonly reader: SqlClient.SqlClient
  readonly queue: PersistenceWriteQueue["Service"]
  readonly beforeCommit?: () => Effect.Effect<void, never, UnitOfWork> | undefined
  readonly toolResults?: () => ToolResultObjectStore | undefined
  readonly artifactNames?: ArtifactNames | undefined
}): Writer => {
  const { sql, reader, queue } = options
  const snapshots = Semaphore.makeUnsafe(SNAPSHOT_CONCURRENCY)
  const withToolResults: Writer["withToolResults"] = (effect) =>
    Effect.suspend(() => Effect.provideService(effect, ToolResultObjects, options.toolResults?.()))
  const withArtifactNames: Writer["withArtifactNames"] = (effect) =>
    Effect.provideService(effect, ArtifactNameIndex, options.artifactNames)
  const unitOfWork: Transact = (effect, transactOptions) =>
    Effect.suspend(() => {
      const committed: Array<Effect.Effect<void>> = []
      const unit = makeUnitOfWork((notify) =>
        Effect.sync(() => {
          committed.push(notify)
        })
      )
      const beforeCommit =
        transactOptions?.skipTells === true ? undefined : options.beforeCommit?.()
      const changes = sql<{ readonly n: number }>`SELECT total_changes() AS n`.pipe(
        Effect.map((rows) => rows[0]?.n ?? 0)
      )
      const write =
        beforeCommit === undefined
          ? effect
          : Effect.gen(function* () {
              const before = yield* changes
              const result = yield* effect
              if ((yield* changes) !== before) yield* beforeCommit
              return result
            })
      return sql
        .withTransaction(withToolResults(Effect.provideService(write, UnitOfWork, unit)))
        .pipe(Effect.tap(() => Effect.forEach(committed, (notify) => notify, { discard: true })))
    })
  const withDeliveryScheduler = Effect.fn("SqliteWriter.withDeliveryScheduler")(function* <A, E>(
    run: <B, F>(operation: Effect.Effect<B, F>) => Effect.Effect<B, F>,
    operation: Effect.Effect<A, E>
  ) {
    const scheduler = yield* DeliveryScheduler
    return yield* run(
      isDefaultDeliveryScheduler(scheduler)
        ? operation
        : Effect.provideService(operation, DeliveryScheduler, scheduler)
    )
  })
  return {
    sql,
    reader,
    transact: (effect, transactOptions) =>
      withDeliveryScheduler(queue.run, unitOfWork(effect, transactOptions)),
    transactInteractive: (effect, transactOptions) =>
      withDeliveryScheduler(queue.runInteractive, unitOfWork(effect, transactOptions)),
    run: queue.run,
    runInteractive: queue.runInteractive,
    waiting: queue.waiting,
    snapshot: (read) =>
      Effect.serviceOption(reader.transactionService).pipe(
        Effect.flatMap((open) =>
          Option.isSome(open)
            ? reader.withTransaction(withToolResults(read))
            : snapshots.withPermit(reader.withTransaction(withToolResults(read)))
        )
      ),
    withToolResults,
    withArtifactNames
  }
}
