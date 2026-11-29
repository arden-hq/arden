import { errorMessage } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { Clock, Effect, Exit } from "effect"

import {
  applyChangeSet,
  computeRequestHash,
  decodeChangeSet,
  type AdoptWorkingChangeOptions,
  type CommitInput,
  type CommitResult,
  type MaterializationRow
} from "./change-set.js"
import {
  CorruptRepositoryError,
  IdempotencyConflictError,
  RevisionConflictError,
  RevisionStorageError,
  UnsafePathError,
  WorkingFileChangedError,
  type RevisionError
} from "./errors.js"
import { Commit, canonicalBytes, formatTimestamp, isActive } from "./model.js"
import type { SqliteRevisionStore } from "./store.js"
import {
  WORKING_FILE_CHANGE_KIND,
  removeWorkingFile,
  workingHash,
  writeWorkingFile,
  type AdoptableWorkingChange
} from "./working.js"

export const dbTry = <A>(operation: string, fn: () => A): Effect.Effect<A, RevisionError> =>
  Effect.try({
    try: fn,
    catch: (cause) =>
      cause instanceof CorruptRepositoryError || cause instanceof RevisionStorageError
        ? cause
        : new RevisionStorageError({ message: `${operation}: ${errorMessage(cause)}`, cause })
  })

export interface CommitContext {
  readonly store: SqliteRevisionStore
  readonly workingRoot: string
  readonly historyRoot: string
  readonly checkpoint?: (stage: string) => Effect.Effect<void, RevisionError>
}

const readStoredBlob = Effect.fn("RevisionCommit.readStoredBlob")(function* (
  store: SqliteRevisionStore,
  blobId: string
) {
  const bytes = yield* dbTry("read blob", () => store.readBlob(blobId))
  if (bytes === null)
    return yield* new CorruptRepositoryError({ message: `blob is missing: ${blobId}` })
  return bytes
})

const rollbackDisk = Effect.fn("RevisionCommit.rollbackDisk")(function* (
  workingRoot: string,
  historyRoot: string,
  written: ReadonlyArray<{ readonly path: string; readonly oldBytes: Uint8Array | null }>
) {
  for (const entry of [...written].reverse()) {
    yield* Effect.ignore(
      entry.oldBytes === null
        ? removeWorkingFile(workingRoot, historyRoot, entry.path)
        : writeWorkingFile(workingRoot, historyRoot, entry.path, entry.oldBytes)
    )
  }
})

export const executeCommit = Effect.fn("RevisionCommit.execute")(function* (
  ctx: CommitContext,
  request: CommitInput,
  adoptedPath: string | null
): Effect.fn.Return<CommitResult, RevisionError> {
  const { store, workingRoot, historyRoot, checkpoint } = ctx
  const changeSet = yield* decodeChangeSet(request)
  const requestHash = yield* computeRequestHash(changeSet)

  yield* dbTry("begin transaction", () => store.beginImmediate())
  const writtenDisk: Array<{ readonly path: string; readonly oldBytes: Uint8Array | null }> = []
  let committed = false
  let pendingCommitId: string | null = null

  const body = Effect.gen(function* () {
    const existing = yield* dbTry("check idempotency", () =>
      store.findReceipt(changeSet.idempotencyKey)
    )
    if (existing !== null) {
      if (existing.requestHash !== requestHash) {
        return yield* new IdempotencyConflictError({
          message: `idempotency key was reused for a different request: ${changeSet.idempotencyKey}`
        })
      }
      const replayed = yield* dbTry("load replayed commit", () =>
        store.loadCommit(existing.commitId)
      )
      if (replayed === null) {
        return yield* new CorruptRepositoryError({
          message: `idempotency commit is missing: ${existing.commitId}`
        })
      }
      yield* dbTry("end replay tx", () => store.rollbackTx())
      committed = true
      return { commit: replayed, replayed: true } satisfies CommitResult
    }

    const oldHead = yield* dbTry("read head", () => store.head()?.commitId ?? null)
    if (
      (changeSet.expectedHead !== null &&
        changeSet.expectedHead !== undefined &&
        changeSet.expectedHead !== oldHead) ||
      (changeSet.enforceExpectedHead === true && (changeSet.expectedHead ?? null) !== oldHead)
    ) {
      return yield* new RevisionConflictError({
        message: `expected head changed: expected ${changeSet.expectedHead ?? "null"}, found ${oldHead ?? "null"}`
      })
    }

    const before = yield* dbTry("read current resources", () => store.currentMap())
    const applied = yield* applyChangeSet(changeSet, before)

    const removedLower = new Set(
      applied.rows.filter((row) => row.newBlob === null).map((row) => row.path.toLowerCase())
    )
    const rowsToMaterialize: MaterializationRow[] = []
    for (const row of applied.rows) {
      const current = yield* workingHash(workingRoot, historyRoot, row.path)
      if (adoptedPath !== null && row.path === adoptedPath) {
        if (current !== row.newBlob) {
          return yield* new RevisionConflictError({
            message: `working file changed after the scan: ${row.path}`
          })
        }
      } else if (current !== row.oldBlob && current !== row.newBlob) {
        return yield* new WorkingFileChangedError({
          path: row.path,
          message: `${row.path} differs from its history: it was changed outside the repository`
        })
      }
      if (current !== row.newBlob || removedLower.has(row.path.toLowerCase())) {
        rowsToMaterialize.push(row)
      }
    }

    const ts = formatTimestamp(yield* Clock.currentTimeMillis)
    const commitId = sha256Hex(
      canonicalBytes({
        parent_id: oldHead,
        actor: changeSet.actor,
        origin: changeSet.origin,
        reason: changeSet.reason,
        timestamp: ts,
        changes: applied.changes
      })
    )
    const commit = new Commit({
      commitId,
      parentId: oldHead,
      treeId: commitId,
      actor: changeSet.actor,
      origin: changeSet.origin,
      reason: changeSet.reason,
      timestamp: ts,
      changes: applied.changes
    })

    if (adoptedPath === null && rowsToMaterialize.length > 0) {
      yield* dbTry("record pending writes", () => {
        store.recordPendingWrites(
          commitId,
          rowsToMaterialize.map((row) => ({
            path: row.path,
            oldBlob: row.oldBlob,
            newBlob: row.newBlob
          }))
        )
        store.commitTx()
        pendingCommitId = commitId
        store.beginImmediate()
      })
      if ((yield* dbTry("reread head", () => store.head()?.commitId ?? null)) !== oldHead) {
        return yield* new RevisionConflictError({
          message: "the head moved while the commit was being prepared"
        })
      }
    }
    yield* dbTry("stage commit in sqlite", () => {
      store.insertCommitData({
        commit,
        idempotencyKey: changeSet.idempotencyKey,
        requestHash,
        payloads: applied.payloads
      })
      if (pendingCommitId !== null) store.clearPendingWrites(commitId)
    })
    if (checkpoint !== undefined) yield* checkpoint("after_prepared")

    if (adoptedPath === null) {
      const orderedRows: readonly MaterializationRow[] = [
        ...rowsToMaterialize.filter((row) => row.newBlob === null),
        ...rowsToMaterialize.filter((row) => row.newBlob !== null)
      ]
      for (const row of orderedRows) {
        const oldBytes =
          row.oldBlob === null
            ? null
            : (applied.payloads.get(row.oldBlob) ?? (yield* readStoredBlob(store, row.oldBlob)))
        if (row.newBlob === null) {
          yield* removeWorkingFile(workingRoot, historyRoot, row.path)
        } else {
          const newBytes =
            applied.payloads.get(row.newBlob) ?? (yield* readStoredBlob(store, row.newBlob))
          yield* writeWorkingFile(workingRoot, historyRoot, row.path, newBytes)
        }
        writtenDisk.push({ path: row.path, oldBytes })
      }
    } else {
      const adoptedRow = applied.rows.find((row) => row.path === adoptedPath)
      if (adoptedRow !== undefined) {
        if ((yield* workingHash(workingRoot, historyRoot, adoptedPath)) !== adoptedRow.newBlob) {
          return yield* new RevisionConflictError({
            message: `working file changed after the scan: ${adoptedPath}`
          })
        }
      }
    }

    if (checkpoint !== undefined) yield* checkpoint("before_ref")
    yield* dbTry("commit sqlite transaction", () => store.commitTx())
    committed = true
    if (checkpoint !== undefined) yield* checkpoint("after_ref")
    return { commit, replayed: false } satisfies CommitResult
  })

  const abandon = Effect.gen(function* () {
    yield* rollbackDisk(workingRoot, historyRoot, writtenDisk)
    yield* Effect.sync(() => store.rollbackTx())
    const pending = pendingCommitId
    if (pending !== null)
      yield* Effect.ignore(dbTry("clear pending writes", () => store.clearPendingWrites(pending)))
  })
  return yield* body.pipe(
    Effect.onExit((exit) => (Exit.isFailure(exit) && !committed ? abandon : Effect.void))
  )
})

export const executeAdopt = (
  ctx: CommitContext,
  change: AdoptableWorkingChange,
  input: AdoptWorkingChangeOptions
): Effect.Effect<CommitResult, RevisionError> =>
  executeCommit(
    ctx,
    {
      operations: [
        change.kind === WORKING_FILE_CHANGE_KIND.changed
          ? {
              _tag: "Update",
              resourceId: change.resource.resourceId,
              expectedVersion: change.resource.versionId,
              content: change.content
            }
          : {
              _tag: "Archive",
              resourceId: change.resource.resourceId,
              expectedVersion: change.resource.versionId
            }
      ],
      actor: input.actor,
      origin: input.origin,
      reason: input.reason,
      ...(input.expectedHead === null
        ? { expectedHead: null, enforceExpectedHead: true }
        : { expectedHead: input.expectedHead })
    },
    change.resource.path
  )

export const recoverPendingWrites = Effect.fn("RevisionCommit.recoverPendingWrites")(function* (
  ctx: Pick<CommitContext, "store" | "workingRoot" | "historyRoot">
): Effect.fn.Return<number, RevisionError> {
  const { store, workingRoot, historyRoot } = ctx
  yield* dbTry("begin recovery", () => store.beginImmediate())
  const recovery = Effect.gen(function* () {
    const pending = yield* dbTry("read pending writes", () => store.pendingWrites())
    const committed = yield* dbTry("read current resources", () => {
      const blobs = new Map<string, string>()
      for (const version of store.currentMap().values())
        if (isActive(version)) blobs.set(version.path, version.blobId)
      return blobs
    })
    const stale = (row: (typeof pending)[number]) =>
      (committed.get(row.path) ?? null) !== row.oldBlob
    const open = pending.filter((row) => !stale(row))
    const repair = Effect.fn("RevisionCommit.repairPending")(function* (
      row: (typeof open)[number]
    ): Effect.fn.Return<void, RevisionError> {
      const current = yield* workingHash(workingRoot, historyRoot, row.path)
      if (current !== row.newBlob || current === row.oldBlob) return
      if (row.oldBlob === null) yield* removeWorkingFile(workingRoot, historyRoot, row.path)
      else
        yield* writeWorkingFile(
          workingRoot,
          historyRoot,
          row.path,
          yield* readStoredBlob(store, row.oldBlob)
        )
    })
    const leaveUnsafe = (row: (typeof open)[number]) =>
      repair(row).pipe(
        Effect.catchIf(
          (error): error is UnsafePathError => error instanceof UnsafePathError,
          () => Effect.void
        )
      )
    for (const row of open.filter((entry) => entry.oldBlob === null)) yield* leaveUnsafe(row)
    for (const row of open.filter((entry) => entry.oldBlob !== null)) yield* leaveUnsafe(row)
    yield* dbTry("clear recovered writes", () => {
      for (const commitId of new Set(pending.map((row) => row.commitId)))
        store.clearPendingWrites(commitId)
      store.commitTx()
    })
    return open.length
  })
  return yield* recovery.pipe(Effect.onError(() => Effect.sync(() => store.rollbackTx())))
})
