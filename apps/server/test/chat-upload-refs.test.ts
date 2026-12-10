import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ManagedOutputLifecycleStore } from "../src/persistence/managed-output/lifecycle-store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"

const NAMED = "11111111-1111-4111-8111-111111111111"
const UNNAMED = "22222222-2222-4222-8222-222222222222"

const persistence = (filename: string) =>
  recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
    Layer.provide(PersistenceWriteQueue.layer)
  )

const withDatabase = <A>(filename: string, use: (database: DatabaseSync) => A): A => {
  const database = new DatabaseSync(filename)
  try {
    return use(database)
  } finally {
    database.close()
  }
}

it("keeps an upload a stored message names and frees it when the message goes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-upload-refs-"))
  const filename = join(directory, "arden.db")
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const lifecycle = yield* ManagedOutputLifecycleStore
        const session = yield* sessions.create({ name: "Uploads" })
        yield* chat.start({
          sessionId: session.sessionId,
          clientId: "upload-user",
          requestHash: "upload-user-hash",
          assistantMessageId: "upload-user-assistant",
          message: {
            message_id: "upload-user",
            client_id: "upload-user",
            role: ROLE.user,
            content: `Look at /tmp/arden/uploads/${NAMED}/photo.png`,
            created_at: "2026-09-01T00:00:00.000Z"
          }
        })
        yield* Effect.promise(() => lifecycle.queueUploads([NAMED, UNNAMED]))
      }).pipe(Effect.provide(persistence(filename)))
    )

    const decided = await Effect.runPromise(
      Effect.gen(function* () {
        const lifecycle = yield* ManagedOutputLifecycleStore
        return {
          named: yield* Effect.promise(() => lifecycle.decideUpload(NAMED)),
          unnamed: yield* Effect.promise(() => lifecycle.decideUpload(UNNAMED))
        }
      }).pipe(Effect.provide(persistence(filename)))
    )
    expect(decided).toEqual({ named: "kept", unnamed: "remove" })

    withDatabase(filename, (database) => {
      database.prepare("DELETE FROM session_messages WHERE role = 'user'").run()
    })

    const afterDelete = await Effect.runPromise(
      Effect.gen(function* () {
        const lifecycle = yield* ManagedOutputLifecycleStore
        yield* Effect.promise(() => lifecycle.queueUploads([NAMED]))
        return yield* Effect.promise(() => lifecycle.decideUpload(NAMED))
      }).pipe(Effect.provide(persistence(filename)))
    )
    expect(afterDelete).toBe("remove")
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it("decides uploads immediately after chat_upload_messages retirement without a data_backfills row", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-upload-refs-retired-"))
  const filename = join(directory, "arden.db")
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const lifecycle = yield* ManagedOutputLifecycleStore
        const session = yield* sessions.create({ name: "Retired uploads" })
        yield* chat.start({
          sessionId: session.sessionId,
          clientId: "retired-upload-user",
          requestHash: "retired-upload-user-hash",
          assistantMessageId: "retired-upload-assistant",
          message: {
            message_id: "retired-upload-user",
            client_id: "retired-upload-user",
            role: ROLE.user,
            content: `Compare /uploads/example/a.png with /uploads/${NAMED}/b.png`,
            created_at: "2026-12-10T00:00:00.000Z"
          }
        })
        yield* Effect.promise(() => lifecycle.queueUploads([NAMED, UNNAMED]))
      }).pipe(Effect.provide(persistence(filename)))
    )

    // Ensure no data_backfills row exists (post-retirement state).
    withDatabase(filename, (database) => {
      database.exec("DELETE FROM data_backfills")
    })

    const decided = await Effect.runPromise(
      Effect.gen(function* () {
        const lifecycle = yield* ManagedOutputLifecycleStore
        return {
          named: yield* Effect.promise(() => lifecycle.decideUpload(NAMED)),
          unnamed: yield* Effect.promise(() => lifecycle.decideUpload(UNNAMED))
        }
      }).pipe(Effect.provide(persistence(filename)))
    )
    expect(decided).toEqual({ named: "kept", unnamed: "remove" })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
