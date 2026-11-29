import { Effect, Layer, ManagedRuntime } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { relayLoopback } from "../src/relay/service.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { sqlitePersistenceLayer } from "./fixtures/temp-database.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const modelHost = {
  models: [
    {
      id: "fixture-model",
      name: "Fixture model",
      provider: { id: "fixture", name: "Fixture" },
      reasoningEfforts: [],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: "fixture-model",
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
} as const

it("the phone opens an archived chat and gets 404 for a chat that does not exist", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-phone-archived-"))
  const databasePath = join(directory, "arden.db")
  try {
    const store = ManagedRuntime.make(
      sqlitePersistenceLayer({ dataDir: null, filename: databasePath }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
    )
    const sessionId = await store.runPromise(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* sessions.create({ name: "Old chat" })
        yield* sessions.archive(chat.sessionId)
        return chat.sessionId
      })
    )
    await store.dispose()
    const server = await startServerWithLocalAccess({
      port: 0,
      databasePath,
      modelHost,
      localAccess: access
    })
    try {
      const phone = relayLoopback(
        { _tag: "TcpAddress", hostname: "127.0.0.1", port: server.port },
        access
      )
      const archived = await phone.request({
        method: "GET",
        path: `/mobile/sessions/${sessionId}/conversation`
      })
      expect(archived.status).toBe(200)
      const missing = await phone.request({
        method: "GET",
        path: "/mobile/sessions/no-such-chat/conversation"
      })
      expect(missing.status).toBe(404)
    } finally {
      await server.stop()
    }
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 })
  }
})
