import { DateTime, Effect } from "effect"
import { ERRNO, isErrnoCode } from "@arden-hq/std/errors"
import { backoffDelayMs } from "@arden-hq/std/retry"
import { randomUUID } from "node:crypto"

import type { PersistenceDeps, Writer } from "./deps.js"
import { CHAT_UPLOAD_MESSAGES_BACKFILL, listUploadRefsChunk } from "./chat-transcript.js"
import { ManagedOutputLifecycleStore, UPLOAD_DECISION } from "../managed-output/lifecycle-store.js"
import {
  type DriveUploadKey,
  DriveUploadStore,
  DriveUploadStoreError
} from "../drive-uploads/store.js"

interface Row {
  readonly session_id: string
  readonly account_ref: string
  readonly operation_key: string
  readonly remote_file_id: string
  readonly request_hash: string
  readonly intent_hash: string
  readonly snapshot_json: string
  readonly status: "reserved" | "confirmed"
}

const reservation = (row: Row) => ({
  sessionId: row.session_id,
  account: row.account_ref,
  operationKey: row.operation_key,
  remoteFileId: row.remote_file_id,
  requestHash: row.request_hash,
  intentHash: row.intent_hash,
  snapshotJson: row.snapshot_json,
  status: row.status
})

export const makeDriveUploadStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): DriveUploadStore["Service"] => {
  const failure = (cause: unknown) =>
    new DriveUploadStoreError({
      message: "The Drive upload record could not be read or saved.",
      cause
    })
  const get: DriveUploadStore["Service"]["get"] = (key) =>
    writer.reader<Row>`
    SELECT * FROM drive_uploads WHERE session_id=${key.sessionId} AND account_ref=${key.account} AND operation_key=${key.operationKey}
  `.pipe(
      Effect.map((rows) => (rows[0] === undefined ? undefined : reservation(rows[0]))),
      Effect.mapError(failure)
    )
  const reserve: DriveUploadStore["Service"]["reserve"] = (input) =>
    writer
      .transact(
        Effect.gen(function* () {
          yield* writer.sql`INSERT INTO drive_uploads
        (session_id,account_ref,operation_key,remote_file_id,request_hash,intent_hash,snapshot_json,status)
        VALUES (${input.sessionId},${input.account},${input.operationKey},${input.remoteFileId},${input.requestHash},${input.intentHash},${input.snapshotJson},'reserved')
        ON CONFLICT(session_id,account_ref,operation_key) DO NOTHING`
          const rows =
            yield* writer.sql<Row>`SELECT * FROM drive_uploads WHERE session_id=${input.sessionId} AND account_ref=${input.account} AND operation_key=${input.operationKey}`
          const row = rows[0]
          if (row === undefined)
            return yield* new DriveUploadStoreError({
              message: "The Drive upload could not be reserved."
            })
          return reservation(row)
        })
      )
      .pipe(Effect.mapError(failure))
  const confirm = (key: DriveUploadKey) =>
    writer
      .run(writer.sql`
    UPDATE drive_uploads SET status='confirmed' WHERE session_id=${key.sessionId} AND account_ref=${key.account} AND operation_key=${key.operationKey}
  `)
      .pipe(Effect.asVoid, Effect.mapError(failure))
  return DriveUploadStore.of({ get, reserve, confirm })
}

const active = new Set<string>()

const ownerAlive = (pid: number): boolean => {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return !isErrnoCode(cause, ERRNO.ESRCH)
  }
}

interface ManagedOutputFence {
  readonly run: <A>(action: () => Promise<A>) => Promise<A>
  readonly drain: () => Promise<void>
}

const makeManagedOutputFence = (writer: Writer) => {
  const sql = writer.sql
  const operations = new Set<Promise<unknown>>()
  let closing = false
  const claim = Effect.fn("ManagedOutputFence.claim")(function* (token: string) {
    return yield* writer.transact(
      Effect.gen(function* () {
        yield* sql`INSERT INTO managed_output_lifecycle_lock (singleton_id, generation)
          VALUES (1, 0) ON CONFLICT(singleton_id) DO NOTHING`
        const rows = yield* sql<{
          readonly holder_pid: number | null
          readonly holder_token: string | null
        }>`SELECT holder_pid, holder_token FROM managed_output_lifecycle_lock WHERE singleton_id = 1`
        const row = rows[0]
        if (row === undefined) throw new Error("Managed-output fence is missing")
        if (row.holder_pid !== null && row.holder_token !== null) {
          const ours = row.holder_pid === process.pid
          const held = ours ? active.has(row.holder_token) : ownerAlive(row.holder_pid)
          if (held) return false
        }
        yield* sql`UPDATE managed_output_lifecycle_lock
          SET generation = generation + 1, holder_pid = ${process.pid}, holder_token = ${token}
          WHERE singleton_id = 1`
        return true
      })
    )
  })
  const acquire = Effect.fn("ManagedOutputFence.acquire")(function* (token: string) {
    while (!(yield* claim(token))) yield* Effect.sleep("10 millis")
  })
  const release = Effect.fn("ManagedOutputFence.release")(function* (token: string) {
    yield* writer.transact(sql`UPDATE managed_output_lifecycle_lock
      SET holder_pid = NULL, holder_token = NULL
      WHERE singleton_id = 1 AND holder_pid = ${process.pid} AND holder_token = ${token}`)
  })
  const run: ManagedOutputFence["run"] = (action) => {
    if (closing) return Promise.reject(new Error("Managed-output lifecycle is closing"))
    const token = randomUUID()
    active.add(token)
    const operation = (async () => {
      try {
        await Effect.runPromise(acquire(token))
        try {
          return await action()
        } finally {
          await Effect.runPromise(release(token))
        }
      } finally {
        active.delete(token)
      }
    })()
    operations.add(operation)
    void operation.finally(() => operations.delete(operation)).catch(() => undefined)
    return operation
  }
  return {
    run,
    drain: async () => {
      closing = true
      while (operations.size > 0) await Promise.allSettled([...operations])
    }
  }
}

const UPLOAD_REMOVAL_TRIES = 5

const UPLOAD_NAMED_SQL = `SELECT 1 AS named FROM chat_upload_refs WHERE upload_id = ?
  UNION ALL
  SELECT 1 AS named FROM session_queued_messages WHERE instr(message, ?) > 0
  LIMIT 1`

export const makeManagedOutputLifecycleStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): ManagedOutputLifecycleStore["Service"] => {
  const sql = writer.sql
  const fence = makeManagedOutputFence(writer)
  const liveSession = (sessionId: string) =>
    writer.snapshot(reader`SELECT session_id FROM sessions WHERE session_id = ${sessionId}`)
  const withLiveSession: ManagedOutputLifecycleStore["Service"]["withLiveSession"] = (
    sessionId,
    action
  ) =>
    fence.run(async () => {
      if ((await Effect.runPromise(liveSession(sessionId))).length !== 1)
        throw new Error("Managed-output Session no longer exists")
      const result = await action()
      if ((await Effect.runPromise(liveSession(sessionId))).length !== 1)
        throw new Error("Managed-output Session no longer exists")
      return result
    })

  const pendingCleanup: ManagedOutputLifecycleStore["Service"]["pendingCleanup"] = () =>
    Effect.runPromise(
      writer.snapshot(reader<{ readonly session_id: string }>`
        SELECT cleanup.session_id FROM session_file_cleanup AS cleanup
        WHERE NOT EXISTS (SELECT 1 FROM session_fork_requests AS fork
          WHERE fork.source_session_id = cleanup.session_id AND fork.state = 'preparing')
        ORDER BY cleanup.queued_at, cleanup.session_id LIMIT 64`)
    ).then((rows) => rows.map((row) => row.session_id))

  const cleanupSession: ManagedOutputLifecycleStore["Service"]["cleanupSession"] = (input) =>
    fence.run(async () => {
      const pending = await Effect.runPromise(
        writer.snapshot(reader`SELECT session_id FROM session_file_cleanup
          WHERE session_id = ${input.sessionId}
            AND NOT EXISTS (SELECT 1 FROM session_fork_requests AS fork
              WHERE fork.source_session_id = ${input.sessionId} AND fork.state = 'preparing')`)
      )
      if (pending.length === 0) return false
      if ((await Effect.runPromise(liveSession(input.sessionId))).length !== 0)
        throw new Error("File cleanup cannot remove a live Session")
      const digests = await input.ownerDigests()
      for (let offset = 0; offset < digests.length; offset += 64) {
        await Effect.runPromise(
          writer.transact(
            Effect.gen(function* () {
              for (const digest of digests.slice(offset, offset + 64)) {
                yield* sql`INSERT INTO managed_output_gc_candidates (session_id, sha256)
                VALUES (${input.sessionId}, ${digest}) ON CONFLICT(session_id, sha256) DO NOTHING`
              }
            })
          )
        )
      }
      await input.remove()
      await Effect.runPromise(
        writer.transact(sql`DELETE FROM session_file_cleanup
        WHERE session_id = ${input.sessionId}`)
      )
      return true
    })

  const forgetOutput: ManagedOutputLifecycleStore["Service"]["forgetOutput"] = (input) =>
    fence.run(async () => {
      if ((await Effect.runPromise(liveSession(input.sessionId))).length !== 1)
        throw new Error("Managed-output Session no longer exists")
      await Effect.runPromise(
        writer.transact(sql`INSERT INTO managed_output_gc_candidates (session_id, sha256)
          VALUES (${input.sessionId}, ${input.digest}) ON CONFLICT(session_id, sha256) DO NOTHING`)
      )
      return input.remove()
    })

  const pendingGc: ManagedOutputLifecycleStore["Service"]["pendingGc"] = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const rows = yield* reader<{ readonly session_id: string; readonly sha256: string }>`
        SELECT candidate.session_id, candidate.sha256
        FROM managed_output_gc_candidates AS candidate
        WHERE NOT EXISTS (SELECT 1 FROM session_file_cleanup AS cleanup
          WHERE cleanup.session_id = candidate.session_id)
        ORDER BY candidate.session_id, candidate.sha256 LIMIT 64`
        return rows.map((row) => ({ sessionId: row.session_id, digest: row.sha256 }))
      })
    )

  const completeGc: ManagedOutputLifecycleStore["Service"]["completeGc"] = (
    sessionId,
    digest,
    action
  ) =>
    fence.run(async () => {
      const rows = await Effect.runPromise(
        writer.snapshot(reader`
      SELECT candidate.sha256 FROM managed_output_gc_candidates AS candidate
      WHERE candidate.session_id = ${sessionId} AND candidate.sha256 = ${digest}
        AND NOT EXISTS (SELECT 1 FROM session_file_cleanup AS cleanup
          WHERE cleanup.session_id = candidate.session_id)`)
      )
      if (rows.length === 0) return false
      await action()
      await Effect.runPromise(
        writer.transact(sql`DELETE FROM managed_output_gc_candidates
      WHERE session_id = ${sessionId} AND sha256 = ${digest}`)
      )
      return true
    })

  const pendingUploads: ManagedOutputLifecycleStore["Service"]["pendingUploads"] = () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now)
        const rows = yield* reader<{ readonly upload_id: string }>`
        SELECT upload_id FROM chat_upload_cleanup
        WHERE retry_after IS NULL OR retry_after <= ${now}
        ORDER BY queued_at, upload_id LIMIT 64`
        return rows.map((row) => row.upload_id)
      })
    )

  const queueUploads: ManagedOutputLifecycleStore["Service"]["queueUploads"] = (uploadIds) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now)
        for (let offset = 0; offset < uploadIds.length; offset += 64) {
          yield* writer.transact(
            Effect.gen(function* () {
              for (const uploadId of uploadIds.slice(offset, offset + 64)) {
                yield* sql`INSERT INTO chat_upload_cleanup (upload_id, queued_at)
              VALUES (${uploadId}, ${now}) ON CONFLICT(upload_id) DO NOTHING`
              }
            })
          )
        }
      })
    )

  const decideUpload: ManagedOutputLifecycleStore["Service"]["decideUpload"] = (uploadId) =>
    Effect.runPromise(
      Effect.gen(function* () {
        while (yield* writer.transact(listUploadRefsChunk(sql))) yield* Effect.yieldNow
        return yield* writer.transact(decideUploadInTransaction(uploadId))
      })
    )
  const decideUploadInTransaction = Effect.fn("ManagedOutputLifecycle.decideUpload")(function* (
    uploadId: string
  ) {
    const queued = yield* sql<{ readonly upload_id: string }>`
        SELECT upload_id FROM chat_upload_cleanup WHERE upload_id = ${uploadId}`
    if (queued.length === 0) return UPLOAD_DECISION.gone
    const listed = yield* sql<{ readonly done: number }>`
        SELECT 1 AS done FROM data_backfills
        WHERE name = ${CHAT_UPLOAD_MESSAGES_BACKFILL} AND finished_at IS NOT NULL`
    if (listed.length === 0) return UPLOAD_DECISION.wait
    while (yield* listUploadRefsChunk(sql)) yield* Effect.yieldNow
    const named = yield* sql.unsafe<{ readonly named: number }>(UPLOAD_NAMED_SQL, [
      uploadId,
      `/uploads/${uploadId}/`
    ])
    if (named.length === 0) return UPLOAD_DECISION.remove
    yield* sql`DELETE FROM chat_upload_cleanup WHERE upload_id = ${uploadId}`
    return UPLOAD_DECISION.kept
  })

  const finishUpload: ManagedOutputLifecycleStore["Service"]["finishUpload"] = (uploadId) =>
    Effect.runPromise(
      writer.transact(sql`DELETE FROM chat_upload_cleanup WHERE upload_id = ${uploadId}`)
    ).then(() => undefined)

  const deferUpload: ManagedOutputLifecycleStore["Service"]["deferUpload"] = (uploadId) =>
    Effect.runPromise(
      writer.transact(
        Effect.gen(function* () {
          const rows = yield* sql<{ readonly failures: number }>`
        SELECT failures FROM chat_upload_cleanup WHERE upload_id = ${uploadId}`
          const failures = (rows[0]?.failures ?? 0) + 1
          if (rows.length === 0 || failures >= UPLOAD_REMOVAL_TRIES) {
            yield* sql`DELETE FROM chat_upload_cleanup WHERE upload_id = ${uploadId}`
            return false
          }
          const retryAfter = DateTime.formatIso(
            DateTime.add(yield* DateTime.now, {
              milliseconds: backoffDelayMs({ initialMs: 3_600_000, maxMs: Infinity }, failures)
            })
          )
          yield* sql`UPDATE chat_upload_cleanup
        SET failures = ${failures}, retry_after = ${retryAfter}
        WHERE upload_id = ${uploadId}`
          return true
        })
      )
    )

  return ManagedOutputLifecycleStore.of({
    withLiveSession,
    pendingCleanup,
    cleanupSession,
    drain: fence.drain,
    forgetOutput,
    pendingGc,
    completeGc,
    pendingUploads,
    queueUploads,
    decideUpload,
    finishUpload,
    deferUpload
  })
}
