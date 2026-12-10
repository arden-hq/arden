import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { RUN_PAGE_NEXT, RUN_QUESTION_STATUS } from "@arden-hq/protocol/runs"
import { spaceDecoders, spaceRoutes } from "@arden-hq/protocol/spaces"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { startServer } from "../src/index.js"
import {
  renderSpaceContext,
  spaceConversationContextSnapshot
} from "../src/context/space-render.js"
import { SPACE_DETAIL_VIEW, SpaceStore } from "../src/persistence/spaces/store.js"
import { makeSpaceReads } from "../src/persistence/sqlite/space-read.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-01T12:00:00.000Z"

const taskStatusFor = (index: number, openEnd: number, deferredEnd: number): string => {
  if (index < openEnd) return "open"
  if (index < deferredEnd) return "deferred"
  return "done"
}

const recordSql = (sql: SqlClient.SqlClient) => {
  const statements: Array<string> = []
  const recorder = new Proxy(sql, {
    apply(target, thisArg, argArray) {
      const first = argArray[0]
      if (Array.isArray(first)) {
        statements.push(first.join("?"))
      }
      return Reflect.apply(target, thisArg, argArray)
    }
  })
  return { recorder, statements }
}

const seedSpaceHistory = (
  dbPath: string,
  spaceId: string,
  prefix: string,
  fromIndex: number,
  toIndex: number,
  openEnd: number,
  deferredEnd: number
): void => {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec("BEGIN")
    const insertSession = db.prepare(
      `INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, name)
       VALUES (?, ?, ?, ?, ?, 'chat', ?)`
    )
    const insertTask = db.prepare(
      `INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'worker', 'background', 'user', ?, ?, ?)`
    )
    const insertComment = db.prepare(
      `INSERT INTO space_task_comments (space_id, item_id, author, body, created_at)
       VALUES (?, ?, 'user', ?, ?)`
    )
    const insertAttachment = db.prepare(
      `INSERT INTO space_task_attachments (space_id, item_id, name, media_type, data, size, created_by, created_at)
       VALUES (?, ?, ?, 'text/plain', X'68656C6C6F', 5, 'user', ?)`
    )
    const insertEvent = db.prepare(
      `INSERT INTO space_task_events (space_id, item_id, event_type, summary, created_at)
       VALUES (?, ?, 'created', ?, ?)`
    )
    for (let i = fromIndex; i < toIndex; i += 1) {
      insertSession.run(
        `${prefix}-sess-${i}`,
        `ref-${prefix}-sess-${i}`,
        spaceId,
        AT,
        AT,
        `Session ${i}`
      )
      const itemId = `${prefix}-task-${i}`
      const status = taskStatusFor(i, openEnd, deferredEnd)
      insertTask.run(
        itemId,
        `ref-${prefix}-task-${i}`,
        spaceId,
        `${prefix}-key-${i}`,
        `Task text ${i}`,
        status,
        AT,
        AT,
        status === "done" ? AT : null
      )
      insertComment.run(spaceId, itemId, `Comment on task ${i}`, AT)
      insertAttachment.run(spaceId, itemId, `file-${i}.txt`, AT)
      insertEvent.run(spaceId, itemId, `Event summary for task ${i}`, AT)
    }
    db.exec("COMMIT")
  } finally {
    db.close()
  }
}

describe("GET /spaces/:spaceId slim detail contract", () => {
  it("keeps response payload bounded and returns exact summary counts as Space history grows", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "arden-space-detail-summary-"))
    const dbPath = join(workDir, "detail.db")
    const smallSpaceId = "space-summary-small"
    const largeSpaceId = "space-summary-large"

    const bootstrap = await startServer({ port: 0, databasePath: dbPath })
    await bootstrap.stop()

    const db = new DatabaseSync(dbPath)
    db.exec("BEGIN")
    const insertSpace = db.prepare(
      `INSERT INTO spaces (space_id, space_ref, name, name_key, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'ordinary', ?, ?)`
    )
    insertSpace.run(smallSpaceId, "small-space", "Small Space", "small space", AT, AT)
    insertSpace.run(largeSpaceId, "large-space", "Large Space", "large space", AT, AT)
    db.prepare(
      `INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, name, archived_at)
       VALUES ('sess-archived', 'ref-archived', ?, ?, ?, 'chat', 'Archived', ?)`
    ).run(largeSpaceId, AT, AT, AT)
    db.prepare(
      `INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, parent_session_id, name)
       VALUES ('sess-child', 'ref-child', ?, ?, ?, 'chat', 'large-sess-0', 'Child')`
    ).run(largeSpaceId, AT, AT)
    db.prepare(
      `INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, name)
       VALUES ('sess-conv', 'ref-conv', ?, ?, ?, 'chat', 'Space room')`
    ).run(largeSpaceId, AT, AT)
    db.prepare(
      `INSERT INTO space_conversations (space_id, session_id)
       VALUES (?, 'sess-conv')`
    ).run(largeSpaceId)
    db.exec("COMMIT")
    db.close()

    seedSpaceHistory(dbPath, smallSpaceId, "small", 0, 5, 3, 4)
    seedSpaceHistory(dbPath, largeSpaceId, "large", 0, 200, 120, 150)

    const server = await startServer({ port: 0, databasePath: dbPath })
    try {
      const smallResponse = await server.fetch(spaceRoutes.item(smallSpaceId))
      expect(smallResponse.status).toBe(200)
      const smallBody = await smallResponse.text()
      const smallRaw: unknown = JSON.parse(smallBody)
      expect(smallRaw).not.toHaveProperty("sessions")
      expect(smallRaw).not.toHaveProperty("work")
      const smallDetail = spaceDecoders.detail(smallRaw)
      expect(smallDetail.counts).toEqual({ open_tasks: 3, tasks: 5, chats: 5 })
      expect(smallDetail.conversation).toEqual({ kind: "unopened" })

      const largeResponse = await server.fetch(spaceRoutes.item(largeSpaceId))
      expect(largeResponse.status).toBe(200)
      const largeBody = await largeResponse.text()
      const largeRaw: unknown = JSON.parse(largeBody)
      expect(largeRaw).not.toHaveProperty("sessions")
      expect(largeRaw).not.toHaveProperty("work")
      const largeDetail = spaceDecoders.detail(largeRaw)

      expect(largeDetail.counts).toEqual({ open_tasks: 120, tasks: 200, chats: 201 })
      expect(largeDetail.conversation).toEqual({ kind: "opened", session_id: "sess-conv" })
      expect(Buffer.byteLength(largeBody, "utf8")).toBeLessThan(512)
      expect(
        Math.abs(Buffer.byteLength(largeBody, "utf8") - Buffer.byteLength(smallBody, "utf8"))
      ).toBeLessThan(64)
    } finally {
      await server.stop()
      await rm(workDir, { recursive: true, force: true })
    }
  })

  it("avoids task detail and transcript queries in detailSummary and honors detail options", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const created = yield* spaces.create({
          name: "Parity Space",
          instructions: { kind: "unwritten" }
        })

        yield* sql`INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, name)
          VALUES ('chat-1', 'ref-chat-1', ${created.space_id}, ${AT}, ${AT}, 'chat', 'Chat 1')`
        yield* sql`INSERT INTO sessions (session_id, public_ref, space_id, started_at, last_activity, session_type, name)
          VALUES ('chat-conv', 'ref-chat-conv', ${created.space_id}, ${AT}, ${AT}, 'chat', 'Conv Chat')`
        yield* sql`INSERT INTO space_conversations (space_id, session_id)
          VALUES (${created.space_id}, 'chat-conv')`
        yield* sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at)
          VALUES ('item-open-1', 'ref-open-1', ${created.space_id}, 'k-open-1', 'Open task 1', 'open', 'worker', 'background', 'user', ${AT}, '2026-11-01T12:00:01.000Z')`
        yield* sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at)
          VALUES ('item-open-2', 'ref-open-2', ${created.space_id}, 'k-open-2', 'Open task 2', 'open', 'worker', 'background', 'user', ${AT}, '2026-11-01T12:00:02.000Z')`
        yield* sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at, completed_at)
          VALUES ('item-done-new', 'ref-done-new', ${created.space_id}, 'k-done-new', 'Done task new', 'done', 'worker', 'background', 'user', ${AT}, '2026-11-01T12:00:03.000Z', ${AT})`
        yield* sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at, completed_at)
          VALUES ('item-done-old', 'ref-done-old', ${created.space_id}, 'k-done-old', 'Done task old', 'done', 'worker', 'background', 'user', ${AT}, '2026-11-01T12:00:00.000Z', ${AT})`
        yield* sql`INSERT INTO space_task_comments (space_id, item_id, author, body, created_at)
          VALUES (${created.space_id}, 'item-open-1', 'user', 'First comment', '2026-11-01T12:00:01.000Z')`
        yield* sql`INSERT INTO space_task_comments (space_id, item_id, author, body, created_at)
          VALUES (${created.space_id}, 'item-open-1', 'user', 'Second comment', '2026-11-01T12:00:02.000Z')`
        yield* sql`INSERT INTO space_task_comments (space_id, item_id, author, body, created_at)
          VALUES (${created.space_id}, 'item-done-old', 'user', 'Old done comment', '2026-11-01T12:00:00.000Z')`
        yield* sql`INSERT INTO space_task_attachments (space_id, item_id, name, media_type, data, size, created_by, created_at)
          VALUES (${created.space_id}, 'item-open-1', 'note.txt', 'text/plain', X'6869', 2, 'user', ${AT})`
        yield* sql`INSERT INTO space_task_attachments (space_id, item_id, name, media_type, data, size, created_by, created_at)
          VALUES (${created.space_id}, 'item-done-old', 'old.txt', 'text/plain', X'6869', 2, 'user', ${AT})`
        yield* sql`INSERT INTO space_task_events (space_id, item_id, event_type, summary, created_at)
          VALUES (${created.space_id}, 'item-open-1', 'created', 'Created', ${AT})`

        const { recorder, statements } = recordSql(sql)
        const reads = makeSpaceReads(recorder)

        const summary = yield* reads.detailSummary(created.space_id)
        const summarySql = [...statements]
        expect(summarySql).toHaveLength(1)
        for (const forbidden of [
          "space_task_events",
          "space_task_comments",
          "space_task_attachments",
          "automation_runs",
          "session_messages",
          "chat_summaries"
        ]) {
          expect(summarySql.some((query) => query.includes(forbidden))).toBe(false)
        }

        const allChats = yield* spaces.detail(created.space_id, {
          kind: SPACE_DETAIL_VIEW.context,
          recentChats: 10,
          settledTaskLimit: 10
        })
        expect(allChats).not.toBeNull()
        expect(summary?.counts).toEqual({
          open_tasks: 2,
          tasks: 4,
          chats: allChats?.sessions.length
        })
        expect(summary?.counts.chats).toBe(2)

        statements.length = 0
        const instructions = yield* reads.detail(created.space_id, {
          kind: SPACE_DETAIL_VIEW.instructions,
          openTaskLimit: 1
        })
        expect(instructions?.sessions).toEqual([])
        expect(instructions?.work.work_items.map((item) => item.item_id)).toEqual(["item-open-2"])
        expect(instructions?.work.comments).toEqual([])
        expect(instructions?.work.attachments).toEqual([])
        expect(instructions?.work.events).toEqual([])
        expect(instructions?.work.results).toEqual([])
        for (const forbidden of [
          "space_task_events",
          "space_task_comments",
          "space_task_attachments",
          "session_messages",
          "chat_summaries"
        ]) {
          expect(statements.some((query) => query.includes(forbidden))).toBe(false)
        }

        statements.length = 0
        const context = yield* reads.detail(created.space_id, {
          kind: SPACE_DETAIL_VIEW.context,
          recentChats: 1,
          settledTaskLimit: 1
        })
        expect(context?.settled_task_count).toBe(2)
        expect(context?.work.work_items.map((item) => item.item_id)).toEqual([
          "item-open-2",
          "item-open-1",
          "item-done-new"
        ])
        expect(context?.work.comments).toEqual([])
        expect(context?.work.attachments).toEqual([])
        expect(context?.work.events).toEqual([])
        expect(context?.work.results).toEqual([])

        statements.length = 0
        const board = yield* reads.detail(created.space_id, {
          kind: SPACE_DETAIL_VIEW.board,
          settledTaskLimit: 1,
          commentsPerTask: 1
        })
        expect(board?.sessions).toEqual([])
        expect(board?.work.work_items.map((item) => item.item_id)).toEqual([
          "item-open-2",
          "item-open-1",
          "item-done-new"
        ])
        expect(board?.work.comments.map((comment) => comment.body)).toEqual(["Second comment"])
        expect(board?.work.attachments.map((attachment) => attachment.name)).toEqual(["note.txt"])
        expect(board?.work.events).toEqual([])
        expect(board?.work.results).toEqual([])
        expect(statements.some((query) => query.includes("space_task_events"))).toBe(false)
        expect(statements.some((query) => query.includes("session_messages"))).toBe(false)
        expect(statements.some((query) => query.includes("chat_summaries"))).toBe(false)
      })
    )
  })

  it("preserves exact settled task counts and resolves open-question task text beyond 30 settled tasks", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const created = yield* spaces.create({
          name: "Settled Count Space",
          instructions: { kind: "unwritten" }
        })
        for (let i = 0; i < 45; i += 1) {
          const second = String(i).padStart(2, "0")
          const status = i % 5 === 0 ? "cancelled" : "done"
          yield* sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, created_by, created_at, updated_at, completed_at)
            VALUES (${`settled-${i}`}, ${`ref-settled-${i}`}, ${created.space_id}, ${`k-settled-${i}`}, ${`Settled task ${i}`}, ${status}, 'worker', 'background', 'user', ${AT}, ${`2026-11-01T12:00:${second}.000Z`}, ${AT})`
        }

        const snapshot = yield* spaceConversationContextSnapshot({
          spaceId: created.space_id,
          sessionId: "q-sess",
          spaces,
          memory: undefined,
          work: {
            questions: () =>
              Effect.succeed({
                questions: [
                  {
                    question_id: "q-old-settled",
                    run_id: "q-run",
                    turn_id: "q-turn",
                    session_id: "q-sess",
                    destination_session_id: "q-sess",
                    context: {
                      space: { space_id: created.space_id, title: created.name },
                      task: { item_id: "settled-0", text: "Settled task 0" },
                      automation: null,
                      source_chat: null
                    },
                    content: {
                      prompt: "Need confirmation on old task?",
                      detail: null,
                      choices: []
                    },
                    status: RUN_QUESTION_STATUS.open,
                    resolution: null,
                    continuation: null,
                    focus_choice: null,
                    permission_offer: null,
                    continuity_revision: null,
                    created_at: AT
                  }
                ],
                next: { kind: RUN_PAGE_NEXT.end }
              })
          }
        })
        expect(snapshot).toBeDefined()
        if (snapshot === undefined) return
        expect(snapshot.view.settledCount).toBe(45)
        expect(snapshot.view.questions[0]?.task).toBe("Settled task 0")

        const rendered = renderSpaceContext(snapshot.view, {
          maxBytes: 20_000,
          instructionsBytes: 4_000,
          pageBytes: 4_000
        })
        expect(rendered.text).toContain("Tasks (0 open, 45 settled):")
        expect(rendered.text).toContain("+30 more Tasks — use space_board_read")
        expect(rendered.text).toContain('Task "Settled task 0"')
      })
    )
  })
})
