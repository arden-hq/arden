import { compareCodePoints } from "@arden-hq/std/json"
import { structuredPatch } from "diff"
import { Effect } from "effect"

import type { ResourceSnapshot } from "./change-set.js"
import {
  CorruptRepositoryError,
  InvalidRevisionInputError,
  RevisionContentLimitError,
  type RevisionError
} from "./errors.js"
import { ResourceVersion } from "./model.js"

export interface ResourceDiff {
  readonly resourceId: string
  readonly before: ResourceVersion | null
  readonly after: ResourceVersion | null
  readonly unifiedDiff: string
}

export interface ResourceDiffPage {
  readonly resourceId: string
  readonly before: ResourceVersion | null
  readonly after: ResourceVersion | null
  readonly offset: number
  readonly endOffset: number
  readonly hasMore: boolean
  readonly unifiedDiff: string
}

type BlobReader = (blobId: string) => Effect.Effect<Uint8Array, RevisionError>
type BlobSizer = (blobId: string) => Effect.Effect<number, RevisionError>

const failInput = (message: string): Effect.Effect<never, InvalidRevisionInputError> =>
  Effect.fail(new InvalidRevisionInputError({ message }))

const versionsEqual = (left: ResourceVersion | null, right: ResourceVersion | null): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.resourceId === right.resourceId &&
    left.path === right.path &&
    left.blobId === right.blobId &&
    left.state === right.state &&
    left.versionId === right.versionId)

const diffDecoder = new TextDecoder("utf-8")

const unifiedRange = (start: number, count: number): string => {
  if (count === 0) return `${start - 1},0`
  if (count === 1) return `${start}`
  return `${start},${count}`
}

const unifiedDiffText = (
  before: Uint8Array,
  after: Uint8Array,
  oldLabel: string,
  newLabel: string
): string => {
  const patch = structuredPatch(
    oldLabel,
    newLabel,
    diffDecoder.decode(before),
    diffDecoder.decode(after),
    undefined,
    undefined,
    { context: 3 }
  )
  if (patch.hunks.length === 0) return ""
  const chunks: string[] = [`--- ${oldLabel}\n`, `+++ ${newLabel}\n`]
  for (const hunk of patch.hunks) {
    chunks.push(
      `@@ -${unifiedRange(hunk.oldStart, hunk.oldLines)} +${unifiedRange(hunk.newStart, hunk.newLines)} @@\n`
    )
    for (const line of hunk.lines) chunks.push(`${line}\n`)
  }
  return chunks.join("")
}

const validatePageArgs = Effect.fn("validatePageArgs")(function* (
  resourceId: string,
  offset: number,
  limit: number,
  tail: boolean
): Effect.fn.Return<void, InvalidRevisionInputError> {
  if (typeof resourceId !== "string" || resourceId.length === 0)
    return yield* failInput("resource_id must be a nonempty string")
  if (!Number.isInteger(offset) || offset < 0)
    return yield* failInput("offset must be a nonnegative integer")
  if (!Number.isInteger(limit) || limit <= 0)
    return yield* failInput("limit must be a positive integer")
  if (typeof tail !== "boolean") return yield* failInput("tail must be a bool")
  if (tail && offset !== 0) return yield* failInput("offset must be zero when tail is requested")
})

const sliceDiffPage = Effect.fn("sliceDiffPage")(function* (
  text: string,
  offset: number,
  limit: number,
  tail: boolean
): Effect.fn.Return<
  {
    readonly offset: number
    readonly endOffset: number
    readonly hasMore: boolean
    readonly text: string
  },
  InvalidRevisionInputError
> {
  const points = Array.from(text)
  if (tail) {
    const pageOffset = points.length === 0 ? 0 : Math.floor((points.length - 1) / limit) * limit
    return {
      offset: pageOffset,
      endOffset: points.length,
      hasMore: false,
      text: points.slice(pageOffset).join("")
    }
  }
  if (offset > points.length || (offset === points.length && offset > 0)) {
    return yield* failInput("offset is outside the resource diff")
  }
  const endOffset = Math.min(points.length, offset + limit)
  return {
    offset,
    endOffset,
    hasMore: endOffset < points.length,
    text: points.slice(offset, endOffset).join("")
  }
})

export const diffSnapshots = Effect.fn("diffSnapshots")(function* (
  before: ResourceSnapshot,
  after: ResourceSnapshot,
  resourceIds: Iterable<string> | null | undefined,
  readBlob: BlobReader
): Effect.fn.Return<readonly ResourceDiff[], RevisionError> {
  let selected: ReadonlySet<string> | null = null
  if (resourceIds !== null && resourceIds !== undefined) {
    if (typeof resourceIds === "string" || resourceIds instanceof Uint8Array) {
      return yield* failInput("resource_ids must be an iterable of resource IDs")
    }
    const values = [...resourceIds]
    if (!values.every((id) => typeof id === "string" && id.length > 0)) {
      return yield* failInput("resource_ids must contain only nonempty strings")
    }
    selected = new Set(values)
  }

  const changedIds = new Set<string>([...before.keys(), ...after.keys()])
  const result: ResourceDiff[] = []
  for (const resourceId of [...changedIds].sort(compareCodePoints)) {
    if (selected !== null && !selected.has(resourceId)) continue
    const old = before.get(resourceId) ?? null
    const next = after.get(resourceId) ?? null
    if (versionsEqual(old, next)) continue
    const oldBytes = old === null ? new Uint8Array() : yield* readBlob(old.blobId)
    const newBytes = next === null ? new Uint8Array() : yield* readBlob(next.blobId)
    result.push({
      resourceId,
      before: old,
      after: next,
      unifiedDiff: unifiedDiffText(
        oldBytes,
        newBytes,
        old?.path ?? "/dev/null",
        next?.path ?? "/dev/null"
      )
    })
  }
  return result
})

export const diffResourcePage = Effect.fn("diffResourcePage")(function* (
  before: ResourceVersion | null,
  after: ResourceVersion | null,
  resourceId: string,
  offset: number,
  limit: number,
  tail: boolean,
  readBlob: BlobReader
): Effect.fn.Return<ResourceDiffPage, RevisionError> {
  yield* validatePageArgs(resourceId, offset, limit, tail)
  if (versionsEqual(before, after)) {
    return yield* failInput(`resource did not change between revisions: ${resourceId}`)
  }
  const oldBytes = before === null ? new Uint8Array() : yield* readBlob(before.blobId)
  const newBytes = after === null ? new Uint8Array() : yield* readBlob(after.blobId)
  const text = unifiedDiffText(
    oldBytes,
    newBytes,
    before?.path ?? "/dev/null",
    after?.path ?? "/dev/null"
  )
  const page = yield* sliceDiffPage(text, offset, limit, tail)
  return {
    resourceId,
    before,
    after,
    offset: page.offset,
    endOffset: page.endOffset,
    hasMore: page.hasMore,
    unifiedDiff: page.text
  }
})

export const diffVersionsPage = Effect.fn("diffVersionsPage")(function* (
  before: ResourceVersion | null,
  after: ResourceVersion | null,
  offset: number,
  limit: number,
  tail: boolean,
  sourceByteLimit: number | null | undefined,
  blobSize: BlobSizer,
  readBlob: BlobReader
): Effect.fn.Return<ResourceDiffPage, RevisionError> {
  if (before !== null && !(before instanceof ResourceVersion))
    return yield* failInput("before must be a ResourceVersion or None")
  if (after !== null && !(after instanceof ResourceVersion))
    return yield* failInput("after must be a ResourceVersion or None")
  if (before !== null && after !== null && before.resourceId !== after.resourceId) {
    return yield* failInput("resource versions must have the same resource ID")
  }
  const resource = after ?? before
  if (resource === null) return yield* failInput("a resource diff requires before or after")
  if (versionsEqual(before, after)) {
    return yield* failInput(`resource did not change between versions: ${resource.resourceId}`)
  }
  yield* validatePageArgs(resource.resourceId, offset, limit, tail)
  if (
    sourceByteLimit !== null &&
    sourceByteLimit !== undefined &&
    (!Number.isInteger(sourceByteLimit) || sourceByteLimit <= 0)
  ) {
    return yield* failInput("source_byte_limit must be a positive integer or None")
  }

  const uniqueIds = new Set<string>()
  if (before !== null) uniqueIds.add(before.blobId)
  if (after !== null) uniqueIds.add(after.blobId)

  let actualBytes = 0
  for (const blobId of uniqueIds) actualBytes += yield* blobSize(blobId)
  if (sourceByteLimit !== null && sourceByteLimit !== undefined && actualBytes > sourceByteLimit) {
    return yield* new RevisionContentLimitError({
      actualBytes,
      limitBytes: sourceByteLimit,
      message: `resource diff source content exceeds ${sourceByteLimit} bytes`
    })
  }

  const contents = new Map<string, Uint8Array>()
  for (const blobId of uniqueIds) contents.set(blobId, yield* readBlob(blobId))
  return yield* diffResourcePage(before, after, resource.resourceId, offset, limit, tail, (id) => {
    const found = contents.get(id)
    return found === undefined
      ? Effect.fail(new CorruptRepositoryError({ message: `source blob is missing: ${id}` }))
      : Effect.succeed(found)
  })
})
