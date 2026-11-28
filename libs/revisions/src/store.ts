import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite"

import { errorMessage } from "@arden-hq/std/errors"
import { sha256Hex } from "@arden-hq/std/hash"
import { compareCodePoints } from "@arden-hq/std/json"

import { CorruptRepositoryError, RevisionStorageError } from "./errors.js"
import {
  Commit,
  ResourceChange,
  ResourceVersion,
  encodeUtf8,
  type ChangeAction,
  type ResourceState
} from "./model.js"

export interface CollectionReport {
  readonly scanned: number
  readonly removed: number
  readonly retained: number
  readonly bytesRemoved: number
}

export interface PendingWrite {
  readonly commitId: string
  readonly path: string
  readonly oldBlob: string | null
  readonly newBlob: string | null
}

export interface IdempotencyReceipt {
  readonly requestHash: string
  readonly commitId: string
}

type SqlRow = Record<string, SQLOutputValue>

const LEGACY_RECEIPTS_META = "legacy_receipts_imported"

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rev_blobs (
  hash TEXT PRIMARY KEY,
  bytes BLOB NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rev_commits (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  commit_id TEXT UNIQUE NOT NULL,
  parent_id TEXT,
  actor TEXT,
  origin TEXT,
  reason TEXT,
  timestamp TEXT NOT NULL,
  idempotency_key TEXT UNIQUE,
  request_hash TEXT
);
CREATE TABLE IF NOT EXISTS rev_changes (
  commit_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  action TEXT NOT NULL,
  before_path TEXT,
  before_blob TEXT,
  before_state TEXT,
  before_version TEXT,
  after_path TEXT,
  after_blob TEXT,
  after_state TEXT,
  after_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_rev_changes_resource_commit ON rev_changes(resource_id, commit_id);
CREATE INDEX IF NOT EXISTS idx_rev_changes_commit ON rev_changes(commit_id);
CREATE TABLE IF NOT EXISTS rev_current (
  resource_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  blob_hash TEXT NOT NULL,
  state TEXT NOT NULL,
  version_id TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rev_current_active_path
  ON rev_current(path) WHERE state = 'active';
CREATE TABLE IF NOT EXISTS rev_receipts (
  idempotency_key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  commit_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rev_legacy_receipts (
  key_hash TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  commit_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rev_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rev_pending_writes (
  commit_id TEXT NOT NULL,
  path TEXT NOT NULL,
  old_blob TEXT,
  new_blob TEXT,
  PRIMARY KEY (commit_id, path)
);`

const str = (value: SQLOutputValue | undefined): string => String(value ?? "")
const optStr = (value: SQLOutputValue | undefined): string | null =>
  value === null || value === undefined ? null : String(value)

const isBusy = (cause: unknown): boolean => {
  const errcode = (cause as { readonly errcode?: unknown } | null)?.errcode
  return typeof errcode === "number" && ((errcode & 0xff) === 5 || (errcode & 0xff) === 6)
}

const WAL_MODE = "wal"

const enableWal = (db: DatabaseSync): void => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      if (db.prepare("PRAGMA journal_mode").get()?.journal_mode === WAL_MODE) return
      db.exec("PRAGMA journal_mode = WAL")
      return
    } catch (cause) {
      if (!isBusy(cause) || attempt === 199) throw cause
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}

const toVersion = (
  resourceId: string,
  path: SQLOutputValue | undefined,
  blob: SQLOutputValue | undefined,
  state: SQLOutputValue | undefined,
  version: SQLOutputValue | undefined
): ResourceVersion | null => {
  const versionId = optStr(version)
  if (versionId === null) return null
  return new ResourceVersion({
    resourceId,
    path: str(path),
    blobId: str(blob),
    state: str(state) as ResourceState,
    versionId
  })
}

const rowToVersion = (row: SqlRow): ResourceVersion =>
  new ResourceVersion({
    resourceId: str(row.resource_id),
    path: str(row.path),
    blobId: str(row.blob_hash),
    state: str(row.state) as ResourceState,
    versionId: str(row.version_id)
  })

const rowToChange = (row: SqlRow): ResourceChange => {
  const id = str(row.resource_id)
  return new ResourceChange({
    action: str(row.action) as ChangeAction,
    before: toVersion(id, row.before_path, row.before_blob, row.before_state, row.before_version),
    after: toVersion(id, row.after_path, row.after_blob, row.after_state, row.after_version)
  })
}

export class SqliteRevisionStore {
  private readonly db: DatabaseSync
  private inTransaction = false

  constructor(dbPath: string) {
    try {
      this.db = new DatabaseSync(dbPath, { allowExtension: false })
      this.db.exec("PRAGMA busy_timeout = 5000")
      enableWal(this.db)
      this.db.exec("PRAGMA synchronous = NORMAL")
      this.db.exec(SCHEMA_SQL)
      const columns = this.db.prepare("PRAGMA table_info(rev_pending_writes)").all()
      if (!columns.some((column) => column.name === "new_blob"))
        this.db.exec("ALTER TABLE rev_pending_writes ADD COLUMN new_blob TEXT")
    } catch (cause) {
      throw new RevisionStorageError({
        message: `open revision database: ${errorMessage(cause)}`,
        cause
      })
    }
  }

  close(): void {
    this.rollbackTx()
    this.db.close()
  }

  beginImmediate(): void {
    this.db.exec("BEGIN IMMEDIATE")
    this.inTransaction = true
  }

  commitTx(): void {
    this.db.exec("COMMIT")
    this.inTransaction = false
  }

  rollbackTx(): void {
    if (!this.inTransaction) return
    try {
      this.db.exec("ROLLBACK")
    } catch {
    } finally {
      this.inTransaction = false
    }
  }

  head(): { readonly seq: number; readonly commitId: string } | null {
    const row = this.db
      .prepare("SELECT seq, commit_id FROM rev_commits ORDER BY seq DESC LIMIT 1")
      .get()
    return row === undefined ? null : { seq: Number(row.seq), commitId: str(row.commit_id) }
  }

  commitSeq(commitId: string): number | null {
    const row = this.db.prepare("SELECT seq FROM rev_commits WHERE commit_id = ?").get(commitId)
    return row === undefined ? null : Number(row.seq)
  }

  currentMap(): Map<string, ResourceVersion> {
    const rows = this.db
      .prepare("SELECT resource_id, path, blob_hash, state, version_id FROM rev_current")
      .all()
    return new Map(rows.map((row) => [str(row.resource_id), rowToVersion(row)] as const))
  }

  resourceAt(resourceId: string, commitId: string | null): ResourceVersion | null {
    if (commitId === null) {
      const row = this.db
        .prepare(
          "SELECT resource_id, path, blob_hash, state, version_id FROM rev_current WHERE resource_id = ?"
        )
        .get(resourceId)
      return row === undefined ? null : rowToVersion(row)
    }
    const seq = this.commitSeq(commitId)
    if (seq === null) return null
    const row = this.db
      .prepare(
        `SELECT ch.resource_id, ch.after_path AS path, ch.after_blob AS blob_hash,
                ch.after_state AS state, ch.after_version AS version_id
         FROM rev_changes ch JOIN rev_commits c ON c.commit_id = ch.commit_id
         WHERE ch.resource_id = ? AND c.seq <= ? ORDER BY c.seq DESC LIMIT 1`
      )
      .get(resourceId, seq)
    return row === undefined ? null : rowToVersion(row)
  }

  snapshotAt(targetSeq: number): Map<string, ResourceVersion> {
    const currentHead = this.head()
    if (currentHead === null) return new Map()
    if (targetSeq === currentHead.seq) return this.currentMap()
    if (currentHead.seq - targetSeq <= targetSeq) {
      const map = this.currentMap()
      const rows = this.db
        .prepare(
          `SELECT ch.resource_id, ch.before_path, ch.before_blob, ch.before_state, ch.before_version
           FROM rev_changes ch JOIN rev_commits c ON c.commit_id = ch.commit_id
           WHERE c.seq > ? ORDER BY c.seq DESC`
        )
        .all(targetSeq)
      for (const row of rows) {
        const id = str(row.resource_id)
        const before = toVersion(
          id,
          row.before_path,
          row.before_blob,
          row.before_state,
          row.before_version
        )
        if (before === null) map.delete(id)
        else map.set(id, before)
      }
      return map
    }
    const map = new Map<string, ResourceVersion>()
    const rows = this.db
      .prepare(
        `SELECT ch.resource_id, ch.after_path, ch.after_blob, ch.after_state, ch.after_version
         FROM rev_changes ch JOIN rev_commits c ON c.commit_id = ch.commit_id
         WHERE c.seq <= ? ORDER BY c.seq ASC`
      )
      .all(targetSeq)
    for (const row of rows) {
      const id = str(row.resource_id)
      const after = toVersion(
        id,
        row.after_path,
        row.after_blob,
        row.after_state,
        row.after_version
      )
      if (after !== null) map.set(id, after)
    }
    return map
  }

  readBlob(hash: string): Uint8Array | null {
    const row = this.db.prepare("SELECT bytes FROM rev_blobs WHERE hash = ?").get(hash)
    if (row === undefined) return null
    if (!(row.bytes instanceof Uint8Array)) {
      throw new CorruptRepositoryError({ message: `blob payload is not binary: ${hash}` })
    }
    return new Uint8Array(row.bytes)
  }

  blobSize(hash: string): number | null {
    const row = this.db.prepare("SELECT size FROM rev_blobs WHERE hash = ?").get(hash)
    return row === undefined ? null : Number(row.size)
  }

  loadCommit(commitId: string): Commit | null {
    const row = this.db
      .prepare(
        "SELECT commit_id, parent_id, actor, origin, reason, timestamp FROM rev_commits WHERE commit_id = ?"
      )
      .get(commitId)
    return row === undefined ? null : this.buildCommit(row)
  }

  private buildCommit(row: SqlRow): Commit {
    const commitId = str(row.commit_id)
    const changeRows = this.db
      .prepare(
        `SELECT resource_id, action, before_path, before_blob, before_state, before_version,
                after_path, after_blob, after_state, after_version
         FROM rev_changes WHERE commit_id = ?`
      )
      .all(commitId)
    const changes = changeRows
      .map(rowToChange)
      .sort((a, b) =>
        compareCodePoints(
          (a.after ?? a.before)?.resourceId ?? "",
          (b.after ?? b.before)?.resourceId ?? ""
        )
      )
    return new Commit({
      commitId,
      parentId: optStr(row.parent_id),
      treeId: commitId,
      actor: str(row.actor),
      origin: str(row.origin),
      reason: str(row.reason),
      timestamp: str(row.timestamp),
      changes
    })
  }

  queryHistory(options: {
    readonly resourceId: string | null
    readonly startSeq: number
    readonly stopSeq: number | null
    readonly limit: number | null
  }): Commit[] {
    const params: SQLInputValue[] =
      options.resourceId === null ? [options.startSeq] : [options.resourceId, options.startSeq]
    let sql =
      options.resourceId === null
        ? "SELECT commit_id, parent_id, actor, origin, reason, timestamp FROM rev_commits WHERE seq <= ?"
        : `SELECT c.commit_id, c.parent_id, c.actor, c.origin, c.reason, c.timestamp
           FROM rev_changes ch JOIN rev_commits c ON c.commit_id = ch.commit_id
           WHERE ch.resource_id = ? AND c.seq <= ?`
    if (options.stopSeq !== null) {
      sql += options.resourceId === null ? " AND seq > ?" : " AND c.seq > ?"
      params.push(options.stopSeq)
    }
    sql += options.resourceId === null ? " ORDER BY seq DESC" : " ORDER BY c.seq DESC"
    if (options.limit !== null) {
      sql += " LIMIT ?"
      params.push(options.limit)
    }
    return this.db
      .prepare(sql)
      .all(...params)
      .map((row) => this.buildCommit(row))
  }

  findReceipt(key: string): IdempotencyReceipt | null {
    const row =
      this.db
        .prepare("SELECT commit_id, request_hash FROM rev_commits WHERE idempotency_key = ?")
        .get(key) ??
      this.db
        .prepare("SELECT commit_id, request_hash FROM rev_receipts WHERE idempotency_key = ?")
        .get(key) ??
      this.db
        .prepare("SELECT commit_id, request_hash FROM rev_legacy_receipts WHERE key_hash = ?")
        .get(sha256Hex(encodeUtf8(key)))
    return row === undefined
      ? null
      : { requestHash: str(row.request_hash), commitId: str(row.commit_id) }
  }

  recordPendingWrites(commitId: string, rows: ReadonlyArray<Omit<PendingWrite, "commitId">>): void {
    const insert = this.db.prepare(
      "INSERT INTO rev_pending_writes(commit_id, path, old_blob, new_blob) VALUES (?, ?, ?, ?)"
    )
    for (const row of rows) insert.run(commitId, row.path, row.oldBlob, row.newBlob)
  }

  clearPendingWrites(commitId: string): void {
    this.db.prepare("DELETE FROM rev_pending_writes WHERE commit_id = ?").run(commitId)
  }

  pendingWrites(): PendingWrite[] {
    return this.db
      .prepare(
        "SELECT commit_id, path, old_blob, new_blob FROM rev_pending_writes ORDER BY commit_id, path"
      )
      .all()
      .map((row) => ({
        commitId: str(row.commit_id),
        path: str(row.path),
        oldBlob: optStr(row.old_blob),
        newBlob: optStr(row.new_blob)
      }))
  }

  legacyReceiptsImported(): boolean {
    return (
      this.db.prepare("SELECT 1 FROM rev_meta WHERE key = ?").get(LEGACY_RECEIPTS_META) !==
      undefined
    )
  }

  importLegacyReceipts(
    receipts: ReadonlyArray<{
      readonly keyHash: string
      readonly requestHash: string
      readonly commitId: string
    }>
  ): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO rev_legacy_receipts(key_hash, request_hash, commit_id)
       SELECT ?, ?, commit_id FROM rev_commits WHERE commit_id = ?`
    )
    for (const receipt of receipts)
      insert.run(receipt.keyHash, receipt.requestHash, receipt.commitId)
    this.db
      .prepare("INSERT OR IGNORE INTO rev_meta(key, value) VALUES (?, ?)")
      .run(LEGACY_RECEIPTS_META, String(receipts.length))
  }

  saveReceipt(key: string, requestHash: string, commitId: string): void {
    this.db
      .prepare(
        "INSERT INTO rev_receipts(idempotency_key, request_hash, commit_id) VALUES (?, ?, ?)"
      )
      .run(key, requestHash, commitId)
  }

  insertCommitData(input: {
    readonly commit: Commit
    readonly idempotencyKey: string | null
    readonly requestHash: string | null
    readonly payloads: ReadonlyMap<string, Uint8Array>
  }): void {
    const insertBlob = this.db.prepare(
      "INSERT OR IGNORE INTO rev_blobs(hash, bytes, size, created_at) VALUES (?, ?, ?, ?)"
    )
    for (const [hash, bytes] of input.payloads) {
      insertBlob.run(hash, bytes, bytes.byteLength, input.commit.timestamp)
    }
    this.db
      .prepare(
        `INSERT INTO rev_commits(commit_id, parent_id, actor, origin, reason, timestamp, idempotency_key, request_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.commit.commitId,
        input.commit.parentId,
        input.commit.actor,
        input.commit.origin,
        input.commit.reason,
        input.commit.timestamp,
        input.idempotencyKey,
        input.requestHash
      )
    const insertChange = this.db.prepare(
      `INSERT INTO rev_changes(commit_id, resource_id, action,
         before_path, before_blob, before_state, before_version,
         after_path, after_blob, after_state, after_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const deleteCurrent = this.db.prepare("DELETE FROM rev_current WHERE resource_id = ?")
    const insertCurrent = this.db.prepare(
      "INSERT INTO rev_current(resource_id, path, blob_hash, state, version_id) VALUES (?, ?, ?, ?, ?)"
    )
    for (const change of input.commit.changes) {
      const id = (change.after ?? change.before)?.resourceId ?? ""
      insertChange.run(
        input.commit.commitId,
        id,
        change.action,
        change.before?.path ?? null,
        change.before?.blobId ?? null,
        change.before?.state ?? null,
        change.before?.versionId ?? null,
        change.after?.path ?? null,
        change.after?.blobId ?? null,
        change.after?.state ?? null,
        change.after?.versionId ?? null
      )
      deleteCurrent.run(id)
    }
    for (const change of input.commit.changes) {
      if (change.after !== null) {
        insertCurrent.run(
          change.after.resourceId,
          change.after.path,
          change.after.blobId,
          change.after.state,
          change.after.versionId
        )
      }
    }
  }

  collectBlobs(cutoffMillis: number): CollectionReport {
    const reachable = new Set(
      this.db
        .prepare(
          `SELECT blob_hash AS hash FROM rev_current
           UNION SELECT before_blob FROM rev_changes WHERE before_blob IS NOT NULL
           UNION SELECT after_blob FROM rev_changes WHERE after_blob IS NOT NULL`
        )
        .all()
        .map((row) => str(row.hash))
    )
    const deleteBlob = this.db.prepare("DELETE FROM rev_blobs WHERE hash = ?")
    let scanned = 0
    let removed = 0
    let retained = 0
    let bytesRemoved = 0
    for (const blob of this.db.prepare("SELECT hash, size, created_at FROM rev_blobs").all()) {
      scanned += 1
      const hash = str(blob.hash)
      const created = Date.parse(str(blob.created_at))
      if (reachable.has(hash) || (Number.isFinite(created) && created > cutoffMillis)) {
        retained += 1
        continue
      }
      deleteBlob.run(hash)
      removed += 1
      bytesRemoved += Number(blob.size)
    }
    return { scanned, removed, retained, bytesRemoved }
  }
}
