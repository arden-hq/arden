import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { MobileSpacesSchema } from "@arden-hq/protocol/effect/mobile"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { listedSessionToWire } from "../src/http/wire/sessions.js"
import { mobileSpace } from "../src/mobile/spaces.js"
import { SessionReadState } from "../src/persistence/sessions/read-state.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { sqlitePersistenceLayer, withTempDatabase } from "./fixtures/temp-database.js"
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
      const homeSessionId =
        taxes?.conversation.kind === "opened" ? taxes.conversation.session_id : undefined
      expect(homeSessionId).toBeDefined()
      if (homeSessionId !== undefined) {
        const marked = await server.fetch(`/sessions/${homeSessionId}/read`, {
          method: "POST",
          headers: { [LOCAL_CAPABILITY_HEADER]: access.phoneCapability }
        })
        expect(marked.status).toBe(200)
        const afterRead = await server.fetch("/mobile/spaces", {
          headers: { [LOCAL_CAPABILITY_HEADER]: access.phoneCapability }
        })
        expect(afterRead.status).toBe(200)
        const decodedAfter = Schema.decodeUnknownSync(MobileSpacesSchema)(await afterRead.json())
        expect(decodedAfter.spaces.find((space) => space.id === ids.taxesId)?.has_unread).toBe(
          false
        )
      }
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

it("mobileSpace projects newest non-home preview, unread chats past the 50-chat cap, and read clearing", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, post, drain } = yield* setup
      const sessions = yield* SessionStore
      const readState = yield* SessionReadState
      const engineering = yield* spaces.create({
        name: "Engineering",
        instructions: { kind: "unwritten" }
      })
      const homePost = yield* post(1, {
        spaceId: engineering.space_id,
        text: "Earlier home chat post."
      })
      expect(yield* drain).toBe(1)
      yield* sql`UPDATE sessions SET last_activity = '2026-10-01T08:00:00.000Z'
        WHERE session_id = ${homePost.sessionId}`
      yield* sql`UPDATE session_messages SET created_at = '2026-10-01T08:00:00.000Z'
        WHERE session_id = ${homePost.sessionId}`

      const newerChat = yield* sessions.create({
        name: "Build failure",
        spaceId: engineering.space_id
      })
      const newerAt = "2026-10-01T12:00:00.000Z"
      yield* sql`INSERT INTO session_messages (
          session_id, message_id, seq, role, message_json, created_at, search_text, author
        ) VALUES (
          ${newerChat.sessionId}, 'msg-newer-1', 1, ${ROLE.assistant},
          ${JSON.stringify({ id: "msg-newer-1", role: ROLE.assistant, content: "Newest sub-chat reply.", created_at: newerAt })},
          ${newerAt}, 'Newest sub-chat reply.', 'assistant'
        )`
      yield* sql`UPDATE sessions
        SET last_activity = ${newerAt}, visible_message_count = 1, has_unread = 0
        WHERE session_id = ${newerChat.sessionId}`

      for (let index = 0; index < 50; index += 1) {
        const filler = yield* sessions.create({
          name: `Filler ${index}`,
          spaceId: engineering.space_id
        })
        const at = `2026-10-01T10:${String(index).padStart(2, "0")}:00.000Z`
        yield* sql`UPDATE sessions SET last_activity = ${at}, has_unread = 0
          WHERE session_id = ${filler.sessionId}`
      }

      const project = Effect.gen(function* () {
        const overview = yield* spaces.overview()
        const summary = overview.spaces.find((space) => space.key === engineering.space_id)
        if (summary === undefined) throw new Error("missing space summary")
        const topChats = (yield* sessions.list({
          spaceId: engineering.space_id,
          scope: "primary",
          limit: 50
        })).map(listedSessionToWire)
        return mobileSpace({ space: summary, chats: topChats, live: [], asks: [] })
      })

      const beforeRead = yield* project
      expect(beforeRead.preview).toEqual({ kind: "line", text: "Newest sub-chat reply." })
      expect(beforeRead.updated_at).toEqual({ kind: "at", at: newerAt })
      expect(beforeRead.has_unread).toBe(true)

      yield* readState.mark(homePost.sessionId)
      const afterRead = yield* project
      expect(afterRead.has_unread).toBe(false)
    })
  )
})
