import { ChatSearchQuerySchema } from "@arden-hq/protocol/effect/sessions"
import { SPACE_INSTRUCTIONS_INPUT } from "@arden-hq/protocol/spaces"
import { WIKI_PAGE_LIST } from "@arden-hq/protocol/wiki"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { transcriptSearchText } from "../src/persistence/transcript/search-text.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { ownerInApp } from "../src/wiki/origin.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { ownerEdit, withWikiRepository } from "./fixtures/wiki-repository.js"

const AT = "2026-11-11T10:00:00.000Z"

it("permanently deletes an archived Space and detaches its archived chats", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const spaces = yield* SpaceStore
      const sessions = yield* SessionStore
      const created = yield* spaces.create({
        name: "Temp Project",
        instructions: { kind: SPACE_INSTRUCTIONS_INPUT.written, text: "Keep it brief." }
      })
      const convId = yield* sessions.ensureSpaceConversation(created.space_id)
      const chat = yield* sessions.create({ name: "Spec notes", spaceId: created.space_id })
      const sql = yield* SqlClient.SqlClient

      expect(yield* spaces.permanentDelete(created.space_id)).toBe(false)

      const archived = yield* spaces.archive(created.space_id)
      expect(archived?.status).toBe("archived")
      expect((yield* spaces.listArchived()).map((s) => s.space_id)).toContain(created.space_id)

      const boundDeleteError = yield* Effect.flip(sessions.permanentDelete(convId))
      expect(boundDeleteError.reason).toBe("conflict")

      yield* sql`UPDATE sessions SET metadata = '{malformed' WHERE session_id = ${chat.sessionId}`

      expect(yield* spaces.permanentDelete(created.space_id)).toBe(true)
      expect((yield* spaces.listArchived()).map((s) => s.space_id)).not.toContain(created.space_id)
      expect(yield* spaces.get(created.space_id, true)).toBeNull()

      const archivedChats = yield* sessions.listArchived()
      const detachedChat = archivedChats.find((s) => s.sessionId === chat.sessionId)
      const detachedConv = archivedChats.find((s) => s.sessionId === convId)
      expect(detachedChat).toBeDefined()
      expect(detachedChat?.spaceId).toBeUndefined()
      expect(detachedConv).toBeDefined()
      expect(detachedConv?.spaceId).toBeUndefined()

      expect(yield* sessions.restore(chat.sessionId)).toBe(true)
      expect(yield* sessions.permanentDelete(convId)).toBe(true)
    })
  )
})

it("rejects invalid search scopes in ChatSearchQuerySchema", () => {
  expect(Schema.decodeUnknownExit(ChatSearchQuerySchema)({ q: "rocket" })._tag).toBe("Success")
  expect(
    Schema.decodeUnknownExit(ChatSearchQuerySchema)({ q: "rocket", scope: "archived" })._tag
  ).toBe("Success")
  expect(
    Schema.decodeUnknownExit(ChatSearchQuerySchema)({ q: "rocket", scope: "garbage" })._tag
  ).toBe("Failure")
})

it("searches archived chats by title and message content without leaking active chats", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const sessions = yield* SessionStore
      const transcript = yield* TranscriptQueries

      const live = yield* sessions.create({ name: "Active rocket launch" })
      const oldByTitle = yield* sessions.create({ name: "Archived rocket checklist" })
      const oldByBody = yield* sessions.create({ name: "Friday notes" })

      const insertMsg = (sessionId: string, messageId: string, content: string) => {
        const message = { message_id: messageId, role: ROLE.assistant, content, created_at: AT }
        return sql`INSERT INTO session_messages (
          session_id, message_id, seq, role, message_json, created_at, search_text
        ) VALUES (
          ${sessionId}, ${messageId}, 1, 'assistant', ${JSON.stringify(message)}, ${AT},
          ${transcriptSearchText(message)}
        )`
      }

      yield* insertMsg(live.sessionId, "m-live", "Rocket telemetry nominal.")
      yield* insertMsg(oldByBody.sessionId, "m-old", "Check rocket fuel valves tomorrow.")
      yield* sessions.archive(oldByTitle.sessionId)
      yield* sessions.archive(oldByBody.sessionId)

      const activePage = yield* transcript.searchChats({ query: "rocket", limit: 20 })
      expect(activePage.chats.map((c) => c.sessionId)).toEqual([live.sessionId])

      const archivedPage = yield* transcript.searchChats({
        query: "rocket",
        limit: 20,
        scope: "archived"
      })
      expect(archivedPage.chats.map((c) => [c.sessionId, c.match])).toEqual([
        [oldByTitle.sessionId, "name"],
        [oldByBody.sessionId, "message"]
      ])
    })
  )
})

it("lists, reads, and restores archived Memory pages", async () => {
  await withWikiRepository(async ({ wiki, save }) => {
    await save({
      pageId: "archive-note",
      path: "old-plan.md",
      body: "Original archived plan content.\n",
      origin: ownerEdit
    })
    const saved = await Effect.runPromise(wiki.read("archive-note"))
    const archived = await Effect.runPromise(
      wiki.archive({
        pageId: saved.pageId,
        expectedVersion: saved.version,
        expectedHead: saved.repositoryHead,
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        commit: ownerInApp("archive test page")
      })
    )
    const listed = await Effect.runPromise(wiki.listArchived())
    expect(listed.kind).toBe(WIKI_PAGE_LIST.snapshot)
    if (listed.kind !== WIKI_PAGE_LIST.snapshot) return
    expect(listed.pages.map((p) => p.pageId)).toEqual([saved.pageId])
    expect(listed.pages[0]?.resourceState).toBe("archived")

    const read = await Effect.runPromise(wiki.read(saved.pageId))
    expect(read.resourceState).toBe("archived")
    expect(read.content).toContain("Original archived plan content.")

    await Effect.runPromise(
      wiki.restoreArchived({
        pageId: archived.pageId,
        expectedVersion: archived.version,
        expectedHead: archived.repositoryHead,
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        commit: ownerInApp("restore test page")
      })
    )
    const afterRestore = await Effect.runPromise(wiki.listArchived())
    expect(afterRestore.kind === WIKI_PAGE_LIST.snapshot ? afterRestore.pages : []).toEqual([])
  })
})
