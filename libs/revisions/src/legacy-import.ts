import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

import { errorMessage } from "@arden-hq/std/errors"
import { Schema } from "effect"

import { CorruptRepositoryError, RevisionStorageError } from "./errors.js"
import {
  ChangeAction,
  Commit,
  ResourceChange,
  ResourceState,
  ResourceVersion,
  validHash
} from "./model.js"
import {
  applyLegacyFileActions,
  recoverLegacyTransactions,
  type LegacyReceipt
} from "./legacy-transactions.js"
import type { SqliteRevisionStore } from "./store.js"

const LegacyVersion = Schema.Struct({
  resource_id: Schema.String,
  path: Schema.String,
  blob_id: Schema.String,
  state: ResourceState,
  version_id: Schema.String
})

const LegacyCommit = Schema.Struct({
  kind: Schema.Literal("commit"),
  parent_id: Schema.NullOr(Schema.String),
  tree_id: Schema.String,
  actor: Schema.String,
  origin: Schema.String,
  reason: Schema.String,
  timestamp: Schema.String,
  changes: Schema.Array(
    Schema.Struct({
      action: ChangeAction,
      before: Schema.NullOr(LegacyVersion),
      after: Schema.NullOr(LegacyVersion)
    })
  )
})

const LegacyRef = Schema.Struct({ commit_id: Schema.String })

const LegacyReceiptRecord = Schema.Struct({
  key_hash: Schema.String,
  request_hash: Schema.String,
  commit_id: Schema.String
})

const decodeLegacyCommit = Schema.decodeUnknownSync(Schema.fromJsonString(LegacyCommit))
const decodeLegacyRef = Schema.decodeUnknownSync(Schema.fromJsonString(LegacyRef))
const decodeLegacyReceipt = Schema.decodeUnknownOption(Schema.fromJsonString(LegacyReceiptRecord))

const toResourceVersion = (record: typeof LegacyVersion.Type | null): ResourceVersion | null =>
  record === null
    ? null
    : new ResourceVersion({
        resourceId: record.resource_id,
        path: record.path,
        blobId: record.blob_id,
        state: record.state,
        versionId: record.version_id
      })

const readLegacyHead = (historyRoot: string): string | null => {
  const refPath = join(historyRoot, "refs", "current.jsonl")
  if (!existsSync(refPath)) return null
  const commitId = decodeLegacyRef(readFileSync(refPath, "utf8")).commit_id
  if (!validHash(commitId)) {
    throw new CorruptRepositoryError({ message: "legacy current ref has invalid commit_id" })
  }
  return commitId
}

const readLegacyCommit = (historyRoot: string, commitId: string): Commit => {
  const commitPath = join(historyRoot, "commits", `${commitId}.jsonl`)
  if (!existsSync(commitPath)) {
    throw new CorruptRepositoryError({ message: `legacy commit is missing: ${commitId}` })
  }
  const raw = decodeLegacyCommit(readFileSync(commitPath, "utf8"))
  if (raw.parent_id !== null && !validHash(raw.parent_id)) {
    throw new CorruptRepositoryError({
      message: `legacy commit ${commitId} has invalid parent_id`
    })
  }
  if (!validHash(raw.tree_id)) {
    throw new CorruptRepositoryError({
      message: `legacy commit ${commitId} has invalid tree_id`
    })
  }
  for (const change of raw.changes) {
    for (const version of [change.before, change.after]) {
      if (version !== null && !validHash(version.blob_id)) {
        throw new CorruptRepositoryError({
          message: `legacy commit ${commitId} has invalid blob_id`
        })
      }
    }
  }
  return new Commit({
    commitId,
    parentId: raw.parent_id,
    treeId: raw.tree_id,
    actor: raw.actor,
    origin: raw.origin,
    reason: raw.reason,
    timestamp: raw.timestamp,
    changes: raw.changes.map(
      (change) =>
        new ResourceChange({
          action: change.action,
          before: toResourceVersion(change.before),
          after: toResourceVersion(change.after)
        })
    )
  })
}

export interface LegacyRoots {
  readonly historyRoot: string
  readonly workingRoot: string
}

export const importLegacyFilesystemHistory = (
  store: SqliteRevisionStore,
  roots: LegacyRoots
): number => {
  try {
    const imported = store.head() === null ? importLegacyChain(store, roots) : 0
    if (!store.legacyReceiptsImported()) {
      store.beginImmediate()
      store.importLegacyReceipts(readLegacyReceipts(roots.historyRoot))
      store.commitTx()
    }
    return imported
  } catch (cause) {
    store.rollbackTx()
    if (cause instanceof CorruptRepositoryError || cause instanceof RevisionStorageError) {
      throw cause
    }
    throw new RevisionStorageError({
      message: `import legacy revision history: ${errorMessage(cause)}`,
      cause
    })
  }
}

const importLegacyChain = (store: SqliteRevisionStore, roots: LegacyRoots): number => {
  const { historyRoot } = roots
  let legacyHead: string | null
  try {
    legacyHead = readLegacyHead(historyRoot)
  } catch (cause) {
    if (cause instanceof CorruptRepositoryError) throw cause
    throw new RevisionStorageError({
      message: `read legacy revision ref: ${errorMessage(cause)}`,
      cause
    })
  }
  const recovered = recoverLegacyTransactions({ ...roots, head: legacyHead })
  let cursor = recovered.head
  if (cursor === null) {
    applyLegacyFileActions(recovered.actions)
    return 0
  }

  const chain: Commit[] = []
  const seen = new Set<string>()
  while (cursor !== null) {
    if (seen.has(cursor)) {
      throw new CorruptRepositoryError({
        message: `legacy commit cycle detected: ${cursor}`
      })
    }
    seen.add(cursor)
    const commit = readLegacyCommit(historyRoot, cursor)
    chain.push(commit)
    cursor = commit.parentId
  }
  chain.reverse()

  const blobsDir = join(historyRoot, "objects", "blobs")
  const loadedBlobs = new Set<string>()
  store.beginImmediate()
  if (store.head() !== null) {
    store.rollbackTx()
    return 0
  }
  for (const commit of chain) {
    const payloads = new Map<string, Uint8Array>()
    for (const change of commit.changes) {
      for (const version of [change.before, change.after]) {
        if (version === null || loadedBlobs.has(version.blobId) || payloads.has(version.blobId)) {
          continue
        }
        const blobPath = join(blobsDir, version.blobId)
        if (!existsSync(blobPath)) {
          throw new CorruptRepositoryError({
            message: `legacy blob is missing: ${version.blobId}`
          })
        }
        payloads.set(version.blobId, new Uint8Array(readFileSync(blobPath)))
        loadedBlobs.add(version.blobId)
      }
    }
    store.insertCommitData({
      commit,
      idempotencyKey: null,
      requestHash: null,
      payloads
    })
  }
  store.importLegacyReceipts([...readLegacyReceipts(historyRoot), ...recovered.receipts])
  applyLegacyFileActions(recovered.actions)
  store.commitTx()
  return chain.length
}

const readLegacyReceipts = (historyRoot: string): ReadonlyArray<LegacyReceipt> => {
  const directory = join(historyRoot, "idempotency")
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((name) => name.endsWith(".jsonl"))
    .flatMap((name) => {
      const decoded = decodeLegacyReceipt(readFileSync(join(directory, name), "utf8"))
      if (decoded._tag === "None") return []
      const record = decoded.value
      return record.key_hash === name.slice(0, -".jsonl".length) &&
        validHash(record.key_hash) &&
        validHash(record.request_hash) &&
        validHash(record.commit_id)
        ? [
            {
              keyHash: record.key_hash,
              requestHash: record.request_hash,
              commitId: record.commit_id
            }
          ]
        : []
    })
}
