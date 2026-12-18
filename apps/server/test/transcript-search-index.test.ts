import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { SessionStore } from "../src/persistence/sessions/store.js"
import type { SqlitePersistence } from "../src/persistence/sqlite/layer.js"
import { appendMessagesInTransaction } from "../src/persistence/sqlite/chat-transcript.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { compileTranscriptFtsQuery } from "../src/persistence/transcript/search-query.js"
import { transcriptSearchText } from "../src/persistence/transcript/search-text.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { chatRefOf, parseChatRef } from "../src/sessions/chat-href.js"
import { sessionSearchTools } from "../src/tools/session-search.js"
import { sessionTools } from "../src/tools/sessions.js"
import { serverRunContext } from "./kit.js"
import { sqlitePersistenceLayer, withTestSqlClient } from "./fixtures/temp-database.js"

const AT = "2026-11-12T09:00:00.000Z"

const openAt = <A, E>(
  filename: string,
  body: Effect.Effect<A, E, SqlitePersistence | SqlClient.SqlClient>
): Promise<A> =>
  Effect.runPromise(
    body.pipe(
      Effect.provide(
        sqlitePersistenceLayer({ dataDir: null, filename }).pipe(
          Layer.provide(PersistenceWriteQueue.layer),
          withTestSqlClient(filename)
        )
      )
    )
  )

const withDirectory = async (run: (directory: string) => Promise<void>): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-search-index-"))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const say = Effect.fn("say")(function* (
  sessionId: string,
  messageId: string,
  seq: number,
  content: string
) {
  const sql = yield* SqlClient.SqlClient
  const message = { message_id: messageId, role: ROLE.assistant, content, created_at: AT }
  yield* sql`INSERT INTO session_messages (
      session_id, message_id, seq, role, message_json, created_at, search_text
    ) VALUES (
      ${sessionId}, ${messageId}, ${seq}, 'assistant', ${JSON.stringify(message)}, ${AT},
      ${transcriptSearchText(message)}
    )`
})

const search = Effect.fn("search")(function* (
  requestingSessionId: string,
  query: string,
  scope: { readonly sessionRef?: string } = {}
) {
  const transcript = yield* TranscriptQueries
  const page = yield* transcript.search({
    requestingSessionId,
    query,
    limit: 10,
    offset: 0,
    ...scope
  })
  return page.hits.map((hit) => [hit.messageId, hit.snippet])
})

const searchState = Effect.fn("searchState")(function* (
  requestingSessionId: string,
  query: string,
  sessionRef: string
) {
  const transcript = yield* TranscriptQueries
  const page = yield* transcript.search({
    requestingSessionId,
    query,
    limit: 10,
    offset: 0,
    sessionRef
  })
  return { hits: page.hits.map((hit) => hit.messageId).toSorted(), indexing: page.indexing }
})

const kettleNotes = async (directory: string) => {
  const filename = join(directory, "arden.db")
  const chat = await openAt(
    filename,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const sessions = yield* SessionStore
      const session = yield* sessions.create({ name: "Notes" })
      for (const seq of [1, 2, 3, 4, 5, 6, 7])
        yield* say(session.sessionId, `n${seq}`, seq, `Note ${seq} about the kettle.`)
      const refs = yield* sql<{ readonly public_ref: string }>`
        SELECT public_ref FROM sessions WHERE session_id = ${session.sessionId}`
      return { sessionId: session.sessionId, sessionRef: refs[0]?.public_ref ?? "" }
    })
  )
  return { filename, ...chat }
}

const ALL_NOTES = ["n1", "n2", "n3", "n4", "n5", "n6", "n7"]

it("finds messages by their text and cuts snippets, and forgets a deleted chat", async () => {
  await withDirectory(async (directory) => {
    const filename = join(directory, "arden.db")
    const results = await openAt(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const { sessionId } = yield* sessions.create({ name: "Deploys" })
        const asker = yield* sessions.create({ name: "Asker" })
        yield* appendMessagesInTransaction(
          sql,
          sessionId,
          [
            {
              message_id: "m1",
              role: ROLE.assistant,
              content: "The staging cluster ran out of disk space.",
              created_at: AT
            },
            {
              message_id: "m2",
              role: ROLE.assistant,
              content: `${"alpha ".repeat(10)}needle ${"omega ".repeat(60)}`.trimEnd(),
              created_at: AT
            }
          ],
          AT,
          "post",
          "turn"
        )
        const found = yield* search(asker.sessionId, "staging")
        const syntax = yield* search(asker.sessionId, '"disk space" OR stag* OR missing')
        const long = yield* search(asker.sessionId, "needle")
        yield* sessions.archive(sessionId)
        yield* sessions.permanentDelete(sessionId)
        const afterDelete = yield* search(asker.sessionId, "staging")
        return { found, syntax, long, afterDelete }
      })
    )
    expect(results.found).toEqual([["m1", "The [staging] cluster ran out of disk space."]])
    expect(results.syntax).toEqual([["m1", "The [staging] cluster ran out of [disk] [space]."]])
    expect(results.long[0]?.[0]).toBe("m2")
    expect(results.long[0]?.[1]).toContain("[needle]")
    expect(results.long[0]?.[1]?.startsWith("…")).toBe(true)
    expect(results.long[0]?.[1]?.endsWith("…")).toBe(true)
    expect(results.long[0]?.[1]?.length).toBeGreaterThan(250)
    expect(results.afterDelete).toEqual([])
  })
})

it("keeps the main-DB FTS5 index immediately searchable across reopen without async lag", async () => {
  await withDirectory(async (directory) => {
    const { filename, sessionId, sessionRef } = await kettleNotes(directory)
    const atOpen = await openAt(filename, searchState(sessionId, "kettle", sessionRef))
    expect(atOpen).toEqual({ hits: ALL_NOTES, indexing: false })
  })
})

it("compiles FTS5 queries safely with hyphens, OR, prefixes, symbols, stemming, and relaxed coverage", () => {
  expect(compileTranscriptFtsQuery("O-1A visa").fts).toBe('"O-1A" visa')
  expect(compileTranscriptFtsQuery("Stripe OR gpt-6-luna").fts).toBe('Stripe OR "gpt-6-luna"')
  expect(compileTranscriptFtsQuery("deploy* gpt-6-luna").fts).toBe('deploy* "gpt-6-luna"')
  expect(compileTranscriptFtsQuery("C++").symbolTokens).toEqual(["c++"])
  expect(compileTranscriptFtsQuery('"C++"').symbolTokens).toEqual(["c++"])
  expect(compileTranscriptFtsQuery("C++,").symbolTokens).toEqual(["c++"])
  expect(compileTranscriptFtsQuery("deploying cats").stemmedFts).toBe("deploy* cat*")
  expect(compileTranscriptFtsQuery('"deploying parser"').stemmedFts).toBeUndefined()
  expect(compileTranscriptFtsQuery('"alpha beta gamma delta"').relaxedFts).toBeUndefined()
  expect(compileTranscriptFtsQuery('"eu-central-1" deploying').stemmedFts).toBe(
    '"eu-central-1" deploy*'
  )
  expect(compileTranscriptFtsQuery("alpha NEAR beta").fts).toBe('alpha "NEAR" beta')
  expect(compileTranscriptFtsQuery("planning staging cluster disk migration").relaxedFts).toContain(
    " OR "
  )
  expect(compileTranscriptFtsQuery("---").fts).toBeUndefined()
  expect(chatRefOf("arden:session/chat-abc/turn-9")).toBe("chat-abc")
  expect(chatRefOf("chat-abc/turn-9")).toBe("chat-abc")
  expect(parseChatRef("arden:session/chat-abc/turn-9")).toEqual({
    ref: "chat-abc",
    turnId: "turn-9"
  })
})

it("handles hyphenated tokens, C++ precision, stemming, title search, role/date filters, and citation drill-down", async () => {
  await withDirectory(async (directory) => {
    const filename = join(directory, "arden.db")
    const outcome = await openAt(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const transcript = yield* TranscriptQueries
        const asker = yield* sessions.create({ name: "Asker" })
        const visa = yield* sessions.create({ name: "O-1A Visa Strategy" })
        const cpp = yield* sessions.create({ name: "Compiler Choices" })
        const archived = yield* sessions.create({ name: "Old Incident" })
        const refOf = Effect.fn("refOf")(function* (sessionId: string) {
          const [row] = yield* sql<{ readonly public_ref: string }>`
            SELECT public_ref FROM sessions WHERE session_id = ${sessionId}`
          return row?.public_ref ?? ""
        })
        const visaRef = yield* refOf(visa.sessionId)
        const cppRef = yield* refOf(cpp.sessionId)

        yield* appendMessagesInTransaction(
          sql,
          visa.sessionId,
          [
            {
              message_id: "v1",
              role: ROLE.user,
              content: "Let's finalize the O-1A checklist and deploy the portal.",
              created_at: "2026-11-10T10:00:00.000Z"
            },
            {
              message_id: "v2",
              role: ROLE.tool,
              content: "Giant tool output mentioning O-1A and secret-tool-token.",
              created_at: "2026-11-10T10:05:00.000Z"
            },
            {
              message_id: "v3",
              role: ROLE.assistant,
              content: "Done — the portal is live with the checklist.",
              created_at: "2026-11-10T10:06:00.000Z"
            }
          ],
          "2026-11-10T10:06:00.000Z",
          "post",
          "turn-v"
        )
        yield* appendMessagesInTransaction(
          sql,
          cpp.sessionId,
          [
            {
              message_id: "c1",
              role: ROLE.user,
              content: "Option C looks slower than rewriting the kernel in C++.",
              created_at: "2026-11-15T14:30:00.000Z"
            },
            {
              message_id: "c2",
              role: ROLE.assistant,
              content: "Agreed, Option C loses on memory layout.",
              created_at: "2026-11-15T14:35:00.000Z"
            }
          ],
          "2026-11-15T14:35:00.000Z",
          "post",
          "turn-c"
        )
        yield* appendMessagesInTransaction(
          sql,
          archived.sessionId,
          [
            {
              message_id: "a1",
              role: ROLE.user,
              content: "Archived postmortem for cobalt outage.",
              created_at: "2026-11-01T08:00:00.000Z"
            }
          ],
          "2026-11-01T08:00:00.000Z",
          "post",
          "turn-a"
        )
        yield* sessions.archive(archived.sessionId)

        const hyphen = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "O-1A OR gpt-6-luna",
          roles: [ROLE.user, ROLE.assistant],
          limit: 10,
          offset: 0
        })
        const cppHits = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "C++",
          sessionRef: cppRef,
          limit: 10,
          offset: 0
        })
        const stemmed = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "deploying",
          limit: 10,
          offset: 0
        })
        const titleOnly = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "Strategy",
          includeTitles: true,
          limit: 10,
          offset: 0
        })
        const archivedExcluded = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "cobalt",
          limit: 10,
          offset: 0
        })
        const archivedIncluded = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "cobalt",
          includeArchived: true,
          limit: 10,
          offset: 0
        })

        const searchTools = yield* sessionSearchTools
        const readTools = yield* sessionTools
        const searchTool = searchTools.find(
          (t) => t.definition.name === "session_search_transcripts"
        )
        const listTool = readTools.find((t) => t.definition.name === "session_list")
        const readTool = readTools.find((t) => t.definition.name === "session_read")
        if (!searchTool || !listTool || !readTool) throw new Error("Missing session tools")

        const ctx = {
          toolCallId: "tc-1",
          signal: new AbortController().signal,
          messages: [],
          run: serverRunContext({
            sessionId: asker.sessionId,
            runId: "run-1"
          })
        }

        const defaultToolRoleHidden = yield* Effect.promise(() =>
          Promise.resolve(searchTool.execute({ query: "secret-tool-token" }, ctx))
        )
        const explicitToolRoleFound = yield* Effect.promise(() =>
          Promise.resolve(searchTool.execute({ query: "secret-tool-token", roles: ["tool"] }, ctx))
        )
        const listedWindow = yield* Effect.promise(() =>
          Promise.resolve(listTool.execute({ after: "2026-11-12", before: "2026-11-20" }, ctx))
        )
        const readViaCitation = yield* Effect.promise(() =>
          Promise.resolve(
            readTool.execute(
              {
                session_ref: `arden:session/${visaRef}/turn-v`,
                role_filter: ["user", "assistant"],
                limit: 10
              },
              ctx
            )
          )
        )

        return {
          discoveries: [
            searchTool.definition.discovery,
            listTool.definition.discovery,
            readTool.definition.discovery
          ],
          hyphenIds: hyphen.hits.map((h) => h.messageId),
          cppIds: cppHits.hits.map((h) => h.messageId),
          stemmedIds: stemmed.hits.map((h) => h.messageId),
          titleOnlySessions: (titleOnly.titleMatches ?? []).map((h) => h.sessionRef),
          titleOnlyMessageHits: titleOnly.hits.length,
          visaRef,
          archivedExcludedCount: archivedExcluded.hits.length,
          archivedIncludedIds: archivedIncluded.hits.map((h) => h.messageId),
          defaultToolRoleHidden: defaultToolRoleHidden.content,
          explicitToolRoleFound: explicitToolRoleFound.content,
          listedWindow: listedWindow.content,
          readViaCitation: readViaCitation.content
        }
      })
    )

    expect(outcome.discoveries).toEqual([
      { group: "sessions" },
      { group: "sessions" },
      { group: "sessions" }
    ])
    expect(outcome.hyphenIds).toEqual(["v1"])
    expect(outcome.cppIds).toEqual(["c1"])
    expect(outcome.stemmedIds).toEqual(["v1"])
    expect(outcome.titleOnlySessions).toEqual([outcome.visaRef])
    expect(outcome.titleOnlyMessageHits).toBe(0)
    expect(outcome.archivedExcludedCount).toBe(0)
    expect(outcome.archivedIncludedIds).toEqual(["a1"])
    expect(outcome.defaultToolRoleHidden).toContain("No readable matches")
    expect(outcome.explicitToolRoleFound).toContain("[secret]-[tool]-[token]")
    expect(outcome.listedWindow).toContain("Compiler Choices")
    expect(outcome.listedWindow).not.toContain("O-1A Visa Strategy")
    expect(outcome.readViaCitation).toContain("2026-11-10 10:00Z [user]")
    expect(outcome.readViaCitation).toContain("2026-11-10 10:06Z [assistant]")
    expect(outcome.readViaCitation).not.toContain("secret-tool-token")
  })
})

it("handles SQL symbol filtering before grouping, long token snippet clamping, invalid dates, agent-authored user messages, NEAR queries, and turn-centered reads", async () => {
  await withDirectory(async (directory) => {
    const filename = join(directory, "arden.db")
    const outcome = await openAt(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const transcript = yield* TranscriptQueries
        const asker = yield* sessions.create({ name: "Asker" })
        const mixed = yield* sessions.create({ name: "Mixed C and C++" })
        const longChat = yield* sessions.create({ name: "Long Citation Chat" })
        const archivedChat = yield* sessions.create({ name: "Archived Searchable" })
        const refOf = Effect.fn("refOf2")(function* (sessionId: string) {
          const [row] = yield* sql<{ readonly public_ref: string }>`
            SELECT public_ref FROM sessions WHERE session_id = ${sessionId}`
          return row?.public_ref ?? ""
        })
        const longRef = yield* refOf(longChat.sessionId)
        const longToken = `prefix${"x".repeat(1_050)}`

        yield* appendMessagesInTransaction(
          sql,
          mixed.sessionId,
          [
            {
              message_id: "m-c-only",
              role: ROLE.user,
              content: "C C C C C is fast for embedded loops.",
              created_at: "2026-11-10T10:00:00.000Z"
            },
            {
              message_id: "m-cpp",
              role: ROLE.user,
              content: "We moved the parser to C++ today.",
              created_at: "2026-11-10T10:01:00.000Z"
            },
            {
              message_id: "m-long",
              role: ROLE.assistant,
              content: `Blob ${longToken} done.`,
              created_at: "2026-11-10T10:02:00.000Z"
            },
            {
              message_id: "m-agent-user",
              role: ROLE.user,
              sent_from: "subagent-1",
              content: "Subagent report mentioning zebra-directive and zephyr.",
              created_at: "2026-11-10T10:03:00.000Z"
            },
            {
              message_id: "m-human-zephyr",
              role: ROLE.user,
              content:
                "Human note with extra surrounding context discussing the zephyr release schedule.",
              created_at: "2026-11-10T10:03:30.000Z"
            },
            {
              message_id: "m-near",
              role: ROLE.user,
              content: "Coffee shop near the station.",
              created_at: "2026-11-10T10:04:00.000Z"
            }
          ],
          "2026-11-10T10:04:00.000Z",
          "post",
          "turn-m"
        )

        const manyMessages = Array.from({ length: 70 }, (_, idx) => ({
          message_id: `lc-${idx}`,
          role: idx % 2 === 0 ? ROLE.user : ROLE.assistant,
          content: idx === 3 ? "EARLY_TURN_ANCHOR_FACT" : `Filler turn message number ${idx}.`,
          created_at: `2026-11-11T10:${String(Math.floor(idx / 60)).padStart(2, "0")}:${String(idx % 60).padStart(2, "0")}.000Z`
        }))
        yield* appendMessagesInTransaction(
          sql,
          longChat.sessionId,
          manyMessages.slice(0, 6),
          "2026-11-11T10:00:05.000Z",
          "post",
          "turn-early"
        )
        yield* appendMessagesInTransaction(
          sql,
          longChat.sessionId,
          manyMessages.slice(6),
          "2026-11-11T10:01:10.000Z",
          "post",
          "turn-late"
        )
        yield* appendMessagesInTransaction(
          sql,
          archivedChat.sessionId,
          [
            {
              message_id: "arch-1",
              role: ROLE.user,
              content: "Archived note for list check.",
              created_at: "2026-11-12T10:00:00.000Z"
            }
          ],
          "2026-11-12T10:00:00.000Z",
          "post",
          "turn-arch"
        )
        yield* sessions.archive(archivedChat.sessionId)

        const cppAcrossChats = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "C++",
          limit: 10,
          offset: 0
        })
        const longSnippet = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "prefix*",
          limit: 10,
          offset: 0
        })
        const userOnlyAgent = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "zebra-directive",
          roles: [ROLE.user],
          limit: 10,
          offset: 0
        })
        const defaultAgent = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "zebra-directive",
          roles: [ROLE.user, ROLE.assistant, ROLE.interaction],
          limit: 10,
          offset: 0
        })
        const userOnlyZephyr = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "zephyr",
          roles: [ROLE.user],
          limit: 10,
          offset: 0
        })
        const nearQuery = yield* transcript.search({
          requestingSessionId: asker.sessionId,
          query: "Coffee NEAR station",
          limit: 10,
          offset: 0
        })

        const searchTools = yield* sessionSearchTools
        const readTools = yield* sessionTools
        const searchTool = searchTools.find(
          (t) => t.definition.name === "session_search_transcripts"
        )
        const listTool = readTools.find((t) => t.definition.name === "session_list")
        const readTool = readTools.find((t) => t.definition.name === "session_read")
        if (!searchTool || !listTool || !readTool) throw new Error("Missing session tools")

        const ctx = {
          toolCallId: "tc-2",
          signal: new AbortController().signal,
          messages: [],
          run: serverRunContext({ sessionId: asker.sessionId, runId: "run-2" })
        }

        const badDateError = yield* Effect.promise(async () => {
          try {
            await searchTool.execute({ query: "C++", after: "2026-02-30" }, ctx)
            return null
          } catch (error) {
            return String(error)
          }
        })
        const invertedRangeError = yield* Effect.promise(async () => {
          try {
            await searchTool.execute(
              { query: "C++", after: "2026-11-20", before: "2026-11-10" },
              ctx
            )
            return null
          } catch (error) {
            return String(error)
          }
        })
        const nonIsoDateError = yield* Effect.promise(async () => {
          try {
            await searchTool.execute({ query: "C++", after: "1" }, ctx)
            return null
          } catch (error) {
            return String(error)
          }
        })
        const missingTurnError = yield* Effect.promise(async () => {
          try {
            await readTool.execute(
              { session_ref: `arden:session/${longRef}/nonexistent-turn`, limit: 10 },
              ctx
            )
            return null
          } catch (error) {
            return String(error)
          }
        })
        const earlyTurnRead = yield* Effect.promise(() =>
          Promise.resolve(
            readTool.execute({ session_ref: `arden:session/${longRef}/turn-early`, limit: 10 }, ctx)
          )
        )
        const mixedRef = yield* refOf(mixed.sessionId)
        const mixedRead = yield* Effect.promise(() =>
          Promise.resolve(readTool.execute({ session_ref: mixedRef, limit: 10 }, ctx))
        )
        const listedWithArchived = yield* Effect.promise(() =>
          Promise.resolve(listTool.execute({ include_archived: true, limit: 20 }, ctx))
        )

        return {
          cppAcrossChats,
          longSnippet,
          userOnlyAgent,
          userOnlyZephyr,
          defaultAgent,
          nearQuery,
          badDateError,
          nonIsoDateError,
          invertedRangeError,
          missingTurnError,
          earlyTurnContent: earlyTurnRead.content,
          mixedContent: mixedRead.content,
          listedWithArchived: listedWithArchived.content
        }
      })
    )

    expect(outcome.cppAcrossChats.hits.map((h) => [h.messageId, h.matchCount])).toEqual([
      ["m-cpp", 1]
    ])
    expect(outcome.longSnippet.hits).toHaveLength(1)
    expect(outcome.longSnippet.hits[0]?.snippet.length ?? 9999).toBeLessThanOrEqual(800)
    expect(outcome.userOnlyAgent.hits).toEqual([])
    expect(outcome.userOnlyZephyr.hits.map((h) => [h.messageId, h.matchCount])).toEqual([
      ["m-human-zephyr", 1]
    ])
    expect(outcome.defaultAgent.hits[0]?.author).toBe("agent-message")
    expect(outcome.nearQuery.hits.map((h) => h.messageId)).toEqual(["m-near"])
    expect(outcome.badDateError).toContain("valid ISO date")
    expect(outcome.nonIsoDateError).toContain("valid ISO date")
    expect(outcome.invertedRangeError).toContain("on or before")
    expect(outcome.missingTurnError).toContain("was not found")
    expect(outcome.earlyTurnContent).toContain("EARLY_TURN_ANCHOR_FACT")
    expect(outcome.mixedContent).toContain(
      "[agent-message] Subagent report mentioning zebra-directive and zephyr."
    )
    expect(outcome.listedWithArchived).toContain("Archived Searchable")
  })
})
