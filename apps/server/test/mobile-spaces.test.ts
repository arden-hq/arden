import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { MobileSpacesSchema } from "@arden-hq/protocol/effect/mobile"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { sqlitePersistenceLayer } from "./fixtures/temp-database.js"
import { setup } from "./post-delivery-kit.js"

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

it("mobile spaces surfaces unread state, timestamp, and preview line for Events posts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-mobile-spaces-"))
  const databasePath = join(directory, "arden.db")
  try {
    const persistence = Layer.merge(
      sqlitePersistenceLayer({ dataDir: null, filename: databasePath }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      ),
      SqliteClient.layer({ filename: databasePath })
    )
    const store = ManagedRuntime.make(persistence)
    const ids = await store.runPromise(
      Effect.gen(function* () {
        const { spaces, post, drain } = yield* setup
        const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
        const quiet = yield* spaces.create({ name: "Quiet", instructions: { kind: "unwritten" } })
        yield* post(1, {
          spaceId: taxes.space_id,
          text: "**The bank wrote back** about your quarterly filing."
        })
        expect(yield* drain).toBe(1)
        return { taxesId: taxes.space_id, quietId: quiet.space_id }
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
      const response = await server.fetch("/mobile/spaces", {
        headers: { [LOCAL_CAPABILITY_HEADER]: access.phoneCapability }
      })
      expect(response.status).toBe(200)
      const decoded = Schema.decodeUnknownSync(MobileSpacesSchema)(await response.json())
      const taxes = decoded.spaces.find((space) => space.id === ids.taxesId)
      const quiet = decoded.spaces.find((space) => space.id === ids.quietId)
      expect(taxes).toMatchObject({
        id: ids.taxesId,
        name: "Taxes",
        has_unread: true,
        preview: { kind: "line", text: "The bank wrote back about your quarterly filing." }
      })
      expect(taxes?.updated_at.kind).toBe("at")
      expect(quiet).toEqual({
        id: ids.quietId,
        name: "Quiet",
        conversation: { kind: "unopened" },
        state_line: { tone: "quiet", text: "", more: 0 },
        has_unread: false,
        updated_at: { kind: "none" },
        preview: { kind: "none" }
      })
    } finally {
      await server.stop()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
