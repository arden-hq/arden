import { randomUUID } from "node:crypto"

import { sha256Hex } from "@arden-hq/std/hash"
import { compareCodePoints } from "@arden-hq/std/json"
import { Effect, Schema } from "effect"

import {
  CorruptRepositoryError,
  InvalidRevisionInputError,
  NoChangesError,
  RevisionConflictError,
  UnsafePathError
} from "./errors.js"
import {
  CHANGE_ACTION_OF,
  ChangeSet,
  OPERATION_TAG,
  RESOURCE_STATE,
  ResourceChange,
  ResourceVersion,
  canonicalBytes,
  isActive,
  makeVersion,
  normalizeRelativePath,
  type ChangeAction,
  type Commit,
  type Operation
} from "./model.js"

export type ResourceSnapshot = ReadonlyMap<string, ResourceVersion>

export interface MaterializationRow {
  readonly path: string
  readonly oldBlob: string | null
  readonly newBlob: string | null
}

export interface AppliedChangeSet {
  readonly resulting: ResourceSnapshot
  readonly changes: readonly ResourceChange[]
  readonly payloads: ReadonlyMap<string, Uint8Array>
  readonly rows: readonly MaterializationRow[]
}

export type CommitInput = Omit<typeof ChangeSet.Encoded, "idempotencyKey"> & {
  readonly idempotencyKey?: string
}

export interface CommitResult {
  readonly commit: Commit
  readonly replayed: boolean
}

export interface AdoptWorkingChangeOptions {
  readonly actor: string
  readonly origin: string
  readonly reason: string
  readonly expectedHead: string | null
}

type ChangeSetError =
  | CorruptRepositoryError
  | InvalidRevisionInputError
  | NoChangesError
  | RevisionConflictError
  | UnsafePathError

const failInput = (message: string): Effect.Effect<never, InvalidRevisionInputError> =>
  Effect.fail(new InvalidRevisionInputError({ message }))

const failConflict = (message: string): Effect.Effect<never, RevisionConflictError> =>
  Effect.fail(new RevisionConflictError({ message }))

const bytesEqual = (left: Uint8Array, right: Uint8Array): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index])

const rejectAncestorCollisions = (
  paths: Iterable<string>
): Effect.Effect<void, RevisionConflictError> => {
  const sorted = [...paths].sort(compareCodePoints)
  for (const [index, path] of sorted.entries()) {
    const candidate = sorted[index + 1]
    if (candidate?.startsWith(`${path}/`) === true) {
      return failConflict(`managed file paths overlap: ${path} and ${candidate}`)
    }
  }
  return Effect.succeed(undefined)
}

const activePathBlobs = Effect.fn("activePathBlobs")(function* (
  resources: ResourceSnapshot
): Effect.fn.Return<ReadonlyMap<string, string>, RevisionConflictError> {
  const paths = new Map<string, string>()
  for (const version of resources.values()) {
    if (!isActive(version)) continue
    if (paths.has(version.path))
      return yield* failConflict("two active resources cannot share one path")
    paths.set(version.path, version.blobId)
  }
  yield* rejectAncestorCollisions(paths.keys())
  return paths
})

export const decodeChangeSet = Effect.fn("decodeChangeSet")(function* (
  request: CommitInput
): Effect.fn.Return<ChangeSet, InvalidRevisionInputError> {
  const changeSet = yield* Schema.decodeUnknownEffect(ChangeSet)({
    ...request,
    idempotencyKey: request.idempotencyKey ?? randomUUID()
  }).pipe(Effect.mapError((cause) => new InvalidRevisionInputError({ message: cause.message })))
  if (
    changeSet.expectedHead !== null &&
    changeSet.expectedHead !== undefined &&
    changeSet.enforceExpectedHead === true
  ) {
    return yield* failInput("enforceExpectedHead is only valid when expectedHead is empty")
  }
  return changeSet
})

const requireActive = (
  version: ResourceVersion,
  operation: ChangeAction
): Effect.Effect<void, RevisionConflictError> =>
  isActive(version)
    ? Effect.succeed(undefined)
    : failConflict(`cannot ${operation} archived resource ${version.resourceId}`)

const recordPayload = (
  payloads: Map<string, Uint8Array>,
  content: Uint8Array
): Effect.Effect<string, CorruptRepositoryError> => {
  const copy = new Uint8Array(content)
  const blobId = sha256Hex(copy)
  const existing = payloads.get(blobId)
  if (existing !== undefined && !bytesEqual(existing, copy)) {
    return Effect.fail(
      new CorruptRepositoryError({ message: `SHA-256 collision for blob ${blobId}` })
    )
  }
  payloads.set(blobId, copy)
  return Effect.succeed(blobId)
}

const isSameSubstance = (before: ResourceVersion, after: ResourceVersion): boolean =>
  before.path === after.path && before.blobId === after.blobId && before.state === after.state

export const applyChangeSet = Effect.fn("applyChangeSet")(function* (
  changeSet: ChangeSet,
  current: ResourceSnapshot
): Effect.fn.Return<AppliedChangeSet, ChangeSetError> {
  const oldPaths = yield* activePathBlobs(current)
  const ordered = [...changeSet.operations].sort((left, right) =>
    compareCodePoints(left.resourceId, right.resourceId)
  )
  if (new Set(ordered.map((operation) => operation.resourceId)).size !== ordered.length) {
    return yield* failInput("a change set may touch each resource only once")
  }

  const resulting = new Map(current)
  const changes: ResourceChange[] = []
  const payloads = new Map<string, Uint8Array>()

  for (const operation of ordered) {
    const before = current.get(operation.resourceId)
    const action = CHANGE_ACTION_OF[operation._tag]
    let after: ResourceVersion

    if (operation._tag === OPERATION_TAG.Create) {
      if (before !== undefined)
        return yield* failConflict(`resource already exists: ${operation.resourceId}`)
      const blobId = yield* recordPayload(payloads, operation.content)
      after = yield* makeVersion(
        operation.resourceId,
        operation.path,
        blobId,
        RESOURCE_STATE.active,
        null
      )
    } else {
      if (before === undefined)
        return yield* failConflict(`resource does not exist: ${operation.resourceId}`)
      if (before.versionId !== operation.expectedVersion) {
        return yield* failConflict(
          `resource ${operation.resourceId} changed: expected ${operation.expectedVersion}, found ${before.versionId}`
        )
      }
      if (operation._tag === OPERATION_TAG.Update) {
        yield* requireActive(before, action)
        const blobId = yield* recordPayload(payloads, operation.content)
        after = yield* makeVersion(
          operation.resourceId,
          before.path,
          blobId,
          RESOURCE_STATE.active,
          before.versionId
        )
      } else if (operation._tag === OPERATION_TAG.Move) {
        yield* requireActive(before, action)
        const blobId =
          operation.content === undefined
            ? before.blobId
            : yield* recordPayload(payloads, operation.content)
        after = yield* makeVersion(
          operation.resourceId,
          operation.path,
          blobId,
          RESOURCE_STATE.active,
          before.versionId
        )
      } else if (operation._tag === OPERATION_TAG.Archive) {
        yield* requireActive(before, action)
        after = yield* makeVersion(
          operation.resourceId,
          before.path,
          before.blobId,
          RESOURCE_STATE.archived,
          before.versionId
        )
      } else {
        const blobId =
          operation.content === undefined
            ? before.blobId
            : yield* recordPayload(payloads, operation.content)
        const path = operation.path === undefined ? before.path : operation.path
        after = yield* makeVersion(
          operation.resourceId,
          path,
          blobId,
          RESOURCE_STATE.active,
          before.versionId
        )
      }
    }

    if (before !== undefined && isSameSubstance(before, after)) {
      return yield* new NoChangesError({
        message: `${action} produces no change for ${operation.resourceId}`
      })
    }
    resulting.set(operation.resourceId, after)
    changes.push(new ResourceChange({ action, before: before ?? null, after }))
  }

  const newPaths = yield* activePathBlobs(resulting)
  const paths = [...new Set([...oldPaths.keys(), ...newPaths.keys()])].sort(compareCodePoints)
  const rows: MaterializationRow[] = paths
    .filter((path) => oldPaths.get(path) !== newPaths.get(path))
    .map((path) => ({
      path,
      oldBlob: oldPaths.get(path) ?? null,
      newBlob: newPaths.get(path) ?? null
    }))
  return { resulting, changes, payloads, rows }
})

const operationRecord = Effect.fn("operationRecord")(function* (
  operation: Operation
): Effect.fn.Return<Record<string, unknown>, UnsafePathError> {
  const base: Record<string, unknown> = {
    resource_id: operation.resourceId,
    operation: CHANGE_ACTION_OF[operation._tag]
  }
  if (operation._tag === OPERATION_TAG.Create) {
    base.path = yield* normalizeRelativePath(operation.path)
    base.content_hash = sha256Hex(operation.content)
    return base
  }
  base.expected_version = operation.expectedVersion
  if (operation._tag === OPERATION_TAG.Update) {
    base.content_hash = sha256Hex(operation.content)
  } else if (operation._tag === OPERATION_TAG.Move) {
    base.path = yield* normalizeRelativePath(operation.path)
    base.content_hash = operation.content === undefined ? null : sha256Hex(operation.content)
  } else if (operation._tag === OPERATION_TAG.Restore) {
    base.path = operation.path === undefined ? null : yield* normalizeRelativePath(operation.path)
    base.content_hash = operation.content === undefined ? null : sha256Hex(operation.content)
  }
  return base
})

export const computeRequestHash = Effect.fn("computeRequestHash")(function* (
  changeSet: ChangeSet
): Effect.fn.Return<string, UnsafePathError> {
  const ordered = [...changeSet.operations].sort((left, right) =>
    compareCodePoints(left.resourceId, right.resourceId)
  )
  const operations: Record<string, unknown>[] = []
  for (const operation of ordered) operations.push(yield* operationRecord(operation))
  const request: Record<string, unknown> = {
    version: 1,
    actor: changeSet.actor,
    origin: changeSet.origin,
    reason: changeSet.reason,
    expected_head: changeSet.expectedHead ?? null,
    operations
  }
  if (changeSet.enforceExpectedHead === true) request.enforce_expected_head = true
  return sha256Hex(canonicalBytes(request))
})
