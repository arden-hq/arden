import { join } from "node:path"

import { sha256Hex } from "@arden-hq/std/hash"
import { compareCodePoints } from "@arden-hq/std/json"
import { Clock, Context, Effect, Layer, Result, Semaphore, type Scope } from "effect"

import type { AdoptWorkingChangeOptions, CommitInput, CommitResult } from "./change-set.js"
import {
  dbTry,
  executeAdopt,
  executeCommit,
  recoverPendingWrites,
  type CommitContext
} from "./commit.js"
import {
  diffResourcePage,
  diffSnapshots,
  diffVersionsPage as queryDiffVersionsPage,
  type ResourceDiff,
  type ResourceDiffPage
} from "./diff.js"
import {
  CorruptRepositoryError,
  IdempotencyConflictError,
  InvalidRevisionInputError,
  RepositoryClosedError,
  RevisionConflictError,
  type RevisionError
} from "./errors.js"
import {
  encodeUtf8,
  isActive,
  normalizeRelativePath,
  validHash,
  type Commit,
  type ResourceVersion
} from "./model.js"
import { importLegacyFilesystemHistory } from "./legacy-import.js"
import { SqliteRevisionStore, type CollectionReport, type IdempotencyReceipt } from "./store.js"
import {
  newWorkingScan,
  resolveRoots,
  scanWorkingTree,
  type AdoptableWorkingChange,
  type WorkingTreeStatus,
  type WorkingTreeStatusOptions
} from "./working.js"

export type RepositoryError = RevisionError

export type RepositoryOpenPhase =
  | "revision_storage_ready"
  | "revision_lock_acquired"
  | "revision_initialized"
  | "revision_recovered"
  | "revision_ref_checked"

export interface ManagedFileRepositoryOptions {
  readonly workingRoot: string
  readonly historyRoot?: string
  readonly gcGracePeriodMs?: number
  readonly checkpoint?: (stage: string) => Effect.Effect<void, RepositoryError>
  readonly onOpenPhase?: (phase: RepositoryOpenPhase) => void
}

export interface ManagedFileRepositoryShape {
  readonly head: Effect.Effect<string | null, RepositoryError>
  readonly currentRevision: Effect.Effect<string | null, RepositoryError>
  readonly get: (
    resourceId: string,
    options?: { readonly at?: string | null }
  ) => Effect.Effect<ResourceVersion | null, RepositoryError>
  readonly findByPath: (
    path: string,
    options?: { readonly at?: string | null; readonly includeArchived?: boolean }
  ) => Effect.Effect<ResourceVersion | null, RepositoryError>
  readonly listResources: (options?: {
    readonly at?: string | null
    readonly includeArchived?: boolean
  }) => Effect.Effect<readonly ResourceVersion[], RepositoryError>
  readonly read: (
    resourceId: string,
    options?: { readonly at?: string | null }
  ) => Effect.Effect<Uint8Array, RepositoryError>
  readonly readVersion: (version: ResourceVersion) => Effect.Effect<Uint8Array, RepositoryError>
  readonly contentSize: (
    resource: ResourceVersion | string,
    options?: { readonly at?: string | null }
  ) => Effect.Effect<number, RepositoryError>
  readonly inspectCommit: (commitId: string) => Effect.Effect<Commit, RepositoryError>
  readonly commit: (request: CommitInput) => Effect.Effect<CommitResult, RepositoryError>
  readonly idempotencyReceipt: (
    idempotencyKey: string
  ) => Effect.Effect<IdempotencyReceipt | null, RepositoryError>
  readonly finalizeIdempotencyReceipt: (
    idempotencyKey: string,
    requestIdentity: string
  ) => Effect.Effect<IdempotencyReceipt, RepositoryError>
  readonly workingTreeStatus: (
    options?: WorkingTreeStatusOptions
  ) => Effect.Effect<WorkingTreeStatus, RepositoryError>
  readonly adoptWorkingChange: (
    change: AdoptableWorkingChange,
    options: AdoptWorkingChangeOptions
  ) => Effect.Effect<CommitResult, RepositoryError>
  readonly history: (options?: {
    readonly resourceId?: string | null
    readonly start?: string | null
    readonly stopBefore?: string | null
    readonly limit?: number | null
  }) => Effect.Effect<readonly Commit[], RepositoryError>
  readonly prepareHistory: () => Effect.Effect<void, RepositoryError>
  readonly diff: (
    base: string | null,
    target: string | null,
    options?: { readonly resourceIds?: Iterable<string> | null }
  ) => Effect.Effect<readonly ResourceDiff[], RepositoryError>
  readonly diffPage: (
    base: string | null,
    target: string | null,
    resourceId: string,
    options?: { readonly offset?: number; readonly limit?: number; readonly tail?: boolean }
  ) => Effect.Effect<ResourceDiffPage, RepositoryError>
  readonly diffVersionsPage: (
    before: ResourceVersion | null,
    after: ResourceVersion | null,
    options?: {
      readonly offset?: number
      readonly limit?: number
      readonly tail?: boolean
      readonly sourceByteLimit?: number | null
    }
  ) => Effect.Effect<ResourceDiffPage, RepositoryError>
  readonly collect: (options?: {
    readonly nowMillis?: number
    readonly gracePeriodMs?: number
  }) => Effect.Effect<CollectionReport, RepositoryError>
}

export class ManagedFileRepository extends Context.Service<
  ManagedFileRepository,
  ManagedFileRepositoryShape
>()("@arden-hq/revisions/ManagedFileRepository") {}

const DEFAULT_GC_GRACE_MS = 30 * 24 * 60 * 60 * 1_000

const makeRepository = Effect.fn("makeManagedFileRepository")(function* (
  options: ManagedFileRepositoryOptions
): Effect.fn.Return<ManagedFileRepositoryShape, RepositoryError, Scope.Scope> {
  const reportOpen = (phase: RepositoryOpenPhase): void => {
    try {
      options.onOpenPhase?.(phase)
    } catch {}
  }

  const gcGracePeriodMs = options.gcGracePeriodMs ?? DEFAULT_GC_GRACE_MS
  if (!Number.isSafeInteger(gcGracePeriodMs) || gcGracePeriodMs < 0) {
    return yield* new InvalidRevisionInputError({
      message: "gcGracePeriodMs must be a non-negative safe integer"
    })
  }

  const { workingRoot, historyRoot } = yield* resolveRoots(options.workingRoot, options.historyRoot)
  reportOpen("revision_storage_ready")

  const store = yield* dbTry(
    "open revision store",
    () => new SqliteRevisionStore(join(historyRoot, "revisions.db"))
  )
  reportOpen("revision_lock_acquired")
  reportOpen("revision_initialized")
  yield* dbTry("import legacy revision history", () =>
    importLegacyFilesystemHistory(store, { historyRoot, workingRoot })
  )
  yield* recoverPendingWrites({ store, workingRoot, historyRoot })
  reportOpen("revision_recovered")
  yield* dbTry("read initial head", () => store.head())
  reportOpen("revision_ref_checked")

  let closed = false
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true
      try {
        store.close()
      } catch {}
    })
  )

  const withQueue = (yield* Semaphore.make(1)).withPermit
  const scan = newWorkingScan()
  const commitCtx: CommitContext = {
    store,
    workingRoot,
    historyRoot,
    ...(options.checkpoint === undefined ? {} : { checkpoint: options.checkpoint })
  }

  const guard = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E | RepositoryClosedError> =>
    Effect.suspend((): Effect.Effect<A, E | RepositoryClosedError> =>
      closed ? Effect.fail(new RepositoryClosedError({ message: "repository is closed" })) : effect
    )

  const readBlob = Effect.fn("RevisionRepository.readBlob")(function* (blobId: string) {
    const bytes = yield* dbTry("read blob", () => store.readBlob(blobId))
    if (bytes === null)
      return yield* new CorruptRepositoryError({ message: `blob is missing: ${blobId}` })
    return bytes
  })

  const blobSize = Effect.fn("RevisionRepository.blobSize")(function* (blobId: string) {
    const size = yield* dbTry("read blob size", () => store.blobSize(blobId))
    if (size === null)
      return yield* new CorruptRepositoryError({ message: `blob is missing: ${blobId}` })
    return size
  })

  const requireCommitSeq = Effect.fn("RevisionRepository.requireCommitSeq")(function* (
    commitId: string
  ) {
    const seq = validHash(commitId)
      ? yield* dbTry("lookup commit", () => store.commitSeq(commitId))
      : null
    if (seq === null) {
      return yield* new RevisionConflictError({ message: `commit is not reachable: ${commitId}` })
    }
    return seq
  })

  const loadSnapshot = Effect.fn("RevisionRepository.loadSnapshot")(function* (
    at: string | null | undefined
  ) {
    if (at === undefined) return yield* dbTry("read current state", () => store.currentMap())
    if (at === null) return new Map<string, ResourceVersion>()
    const seq = yield* requireCommitSeq(at)
    return yield* dbTry("materialize snapshot", () => store.snapshotAt(seq))
  })

  const readHead = dbTry("read head", () => store.head()?.commitId ?? null)

  const inWriteTx = Effect.fn("RevisionRepository.inWriteTx")(function* <A>(
    body: () => Effect.Effect<A, RepositoryError>
  ): Effect.fn.Return<A, RepositoryError> {
    yield* dbTry("begin transaction", () => store.beginImmediate())
    const outcome = yield* Effect.result(body())
    if (Result.isFailure(outcome)) {
      yield* Effect.sync(() => store.rollbackTx())
      return yield* outcome.failure
    }
    yield* dbTry("commit transaction", () => store.commitTx())
    return outcome.success
  })

  const getResource = Effect.fn("RevisionRepository.get")(function* (
    resourceId: string,
    opts: { readonly at?: string | null } = {}
  ) {
    if (opts.at === undefined || opts.at === null) {
      return yield* dbTry("get resource", () => store.resourceAt(resourceId, null))
    }
    yield* requireCommitSeq(opts.at)
    return yield* dbTry("get resource at commit", () =>
      store.resourceAt(resourceId, opts.at ?? null)
    )
  })

  return {
    head: guard(readHead),
    currentRevision: guard(readHead),
    get: (resourceId, opts) => guard(getResource(resourceId, opts)),
    findByPath: (path, opts = {}) =>
      guard(
        Effect.gen(function* () {
          const normalized = yield* normalizeRelativePath(path)
          const resources = yield* loadSnapshot(opts.at === null ? undefined : opts.at)
          return (
            [...resources.values()].find(
              (resource) =>
                resource.path === normalized &&
                (opts.includeArchived === true || isActive(resource))
            ) ?? null
          )
        })
      ),
    listResources: (opts = {}) =>
      guard(
        Effect.gen(function* () {
          const resources = yield* loadSnapshot(opts.at === null ? undefined : opts.at)
          return [...resources.values()]
            .filter((resource) => opts.includeArchived === true || isActive(resource))
            .sort((left, right) => compareCodePoints(left.resourceId, right.resourceId))
        })
      ),
    read: (resourceId, opts = {}) =>
      guard(
        Effect.gen(function* () {
          const version = yield* getResource(resourceId, opts)
          if (version === null) {
            return yield* new RevisionConflictError({
              message: `resource is not found: ${resourceId}`
            })
          }
          return yield* readBlob(version.blobId)
        })
      ),
    readVersion: (version) => guard(readBlob(version.blobId)),
    contentSize: (resource, opts = {}) =>
      guard(
        Effect.gen(function* () {
          if (typeof resource !== "string" && opts.at !== undefined && opts.at !== null) {
            return yield* new RevisionConflictError({
              message: "at is only supported when contentSize receives a resource ID"
            })
          }
          const version =
            typeof resource !== "string" ? resource : yield* getResource(resource, opts)
          if (version === null || version === undefined) {
            return yield* new RevisionConflictError({
              message: `resource is not found: ${String(resource)}`
            })
          }
          return yield* blobSize(version.blobId)
        })
      ),
    inspectCommit: (commitId) =>
      guard(
        Effect.gen(function* () {
          yield* requireCommitSeq(commitId)
          const commit = yield* dbTry("inspect commit", () => store.loadCommit(commitId))
          if (commit === null) {
            return yield* new RevisionConflictError({
              message: `commit is not reachable: ${commitId}`
            })
          }
          return commit
        })
      ),
    commit: (request) => guard(withQueue(executeCommit(commitCtx, request, null))),
    idempotencyReceipt: (key) =>
      guard(
        key.length === 0
          ? Effect.fail(
              new InvalidRevisionInputError({ message: "idempotency key must be non-empty" })
            )
          : dbTry("read idempotency receipt", () => store.findReceipt(key))
      ),
    finalizeIdempotencyReceipt: (idempotencyKey, requestIdentity) =>
      guard(
        idempotencyKey.length === 0 || requestIdentity.length === 0
          ? Effect.fail(
              new InvalidRevisionInputError({ message: "receipt identity must be non-empty" })
            )
          : withQueue(
              inWriteTx(
                Effect.fn("RevisionRepository.finalizeReceiptTx")(function* () {
                  const requestHash = sha256Hex(encodeUtf8(requestIdentity))
                  const existing = yield* dbTry("lookup receipt", () =>
                    store.findReceipt(idempotencyKey)
                  )
                  if (existing !== null) {
                    if (existing.requestHash !== requestHash) {
                      return yield* new IdempotencyConflictError({
                        message: `idempotency key was reused for a different receipt: ${idempotencyKey}`
                      })
                    }
                    return existing
                  }
                  const currentHead = yield* dbTry(
                    "read head",
                    () => store.head()?.commitId ?? null
                  )
                  if (currentHead === null) {
                    return yield* new InvalidRevisionInputError({
                      message: "cannot finalize a receipt in an empty repository"
                    })
                  }
                  yield* dbTry("save receipt", () =>
                    store.saveReceipt(idempotencyKey, requestHash, currentHead)
                  )
                  return { requestHash, commitId: currentHead } satisfies IdempotencyReceipt
                })
              )
            )
      ),
    workingTreeStatus: (statusOptions = {}) =>
      guard(
        withQueue(
          Effect.gen(function* () {
            const revision = yield* readHead
            const resources = yield* dbTry("read current resources", () => store.currentMap())
            return yield* scanWorkingTree(
              workingRoot,
              historyRoot,
              scan,
              revision,
              resources,
              statusOptions
            )
          })
        )
      ),
    adoptWorkingChange: (change, input) => guard(withQueue(executeAdopt(commitCtx, change, input))),
    history: (input = {}) =>
      guard(
        Effect.gen(function* () {
          const limit = input.limit ?? null
          const stopBefore = input.stopBefore ?? null
          const resourceId = input.resourceId ?? null
          if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
            return yield* new InvalidRevisionInputError({
              message: "history limit must be positive"
            })
          }
          if (stopBefore !== null && !validHash(stopBefore)) {
            return yield* new InvalidRevisionInputError({
              message: `unknown history stop boundary: ${stopBefore}`
            })
          }
          const start = input.start ?? (yield* readHead)
          if (input.start !== undefined && input.start !== null)
            yield* requireCommitSeq(input.start)
          if (start === stopBefore) return []
          if (start === null) {
            if (stopBefore !== null) {
              return yield* new InvalidRevisionInputError({
                message: `history stop boundary is not reachable from the selected start: ${stopBefore}`
              })
            }
            return []
          }
          const startSeq = yield* requireCommitSeq(start)
          let stopSeq: number | null = null
          if (stopBefore !== null) {
            stopSeq = yield* dbTry("lookup stop commit", () => store.commitSeq(stopBefore))
            if (stopSeq === null || stopSeq > startSeq) {
              return yield* new InvalidRevisionInputError({
                message: `history stop boundary is not reachable from the selected start: ${stopBefore}`
              })
            }
          }
          return yield* dbTry("query history", () =>
            store.queryHistory({
              resourceId,
              startSeq,
              stopSeq,
              limit: stopBefore === null ? limit : null
            })
          )
        })
      ),
    prepareHistory: () => guard(Effect.void),
    diff: (base, target, opts = {}) =>
      guard(
        Effect.gen(function* () {
          const before = yield* loadSnapshot(base)
          const after = yield* loadSnapshot(target)
          return yield* diffSnapshots(before, after, opts.resourceIds, readBlob)
        })
      ),
    diffPage: (base, target, resourceId, opts = {}) =>
      guard(
        Effect.gen(function* () {
          if (base !== null) yield* requireCommitSeq(base)
          if (target !== null) yield* requireCommitSeq(target)
          const before =
            base === null
              ? null
              : yield* dbTry("read base resource", () => store.resourceAt(resourceId, base))
          const after =
            target === null
              ? null
              : yield* dbTry("read target resource", () => store.resourceAt(resourceId, target))
          return yield* diffResourcePage(
            before,
            after,
            resourceId,
            opts.offset ?? 0,
            opts.limit ?? 16_384,
            opts.tail ?? false,
            readBlob
          )
        })
      ),
    diffVersionsPage: (before, after, opts = {}) =>
      guard(
        queryDiffVersionsPage(
          before,
          after,
          opts.offset ?? 0,
          opts.limit ?? 16_384,
          opts.tail ?? false,
          opts.sourceByteLimit,
          blobSize,
          readBlob
        )
      ),
    collect: (input = {}) =>
      guard(
        withQueue(
          Effect.gen(function* () {
            const gracePeriodMs = input.gracePeriodMs ?? gcGracePeriodMs
            const nowMillis = input.nowMillis ?? (yield* Clock.currentTimeMillis)
            if (!Number.isFinite(nowMillis)) {
              return yield* new InvalidRevisionInputError({
                message: "collection clock values must be finite"
              })
            }
            if (!Number.isFinite(gracePeriodMs) || gracePeriodMs < 0) {
              return yield* new InvalidRevisionInputError({
                message: "gracePeriodMs must not be negative"
              })
            }
            return yield* inWriteTx(() =>
              dbTry("collect unreferenced blobs", () =>
                store.collectBlobs(nowMillis - gracePeriodMs)
              )
            )
          })
        )
      )
  }
})

export const managedFileRepositoryNodeLayer = (
  options: ManagedFileRepositoryOptions
): Layer.Layer<ManagedFileRepository, RepositoryError> =>
  Layer.effect(ManagedFileRepository, makeRepository(options))
