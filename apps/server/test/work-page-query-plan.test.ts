import { DatabaseSync } from "node:sqlite"
import {
  WORK_PAGE_SCOPE,
  WORK_PAGE_START,
  type SpaceWorkPageOptions
} from "@arden-hq/protocol/spaces/work"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { WorkStore } from "../src/persistence/work/store.js"
import type { WorkPageRecord } from "../src/persistence/work/task-record.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"

const explainPlan = (
  database: DatabaseSync,
  query: string,
  params: ReadonlyArray<string | number>
): ReadonlyArray<string> =>
  database
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .all(...params)
    .map((row) => String(row["detail"]))

const BASE_SELECT = `
  SELECT item.item_id, item.text, item.status
  FROM space_tasks AS item
  LEFT JOIN spaces AS space ON space.space_id = item.space_id
`

const PAGE_ORDER = "ORDER BY item.updated_at DESC, item.item_id DESC LIMIT ?"

const seedWorkRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO spaces (space_id, space_ref, name, name_key, inference_policy, created_at, updated_at)
    VALUES
      ('space-active', 'active~000001', 'Active', 'active', '{"enabled":true}', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
      ('space-other', 'other~000002', 'Other', 'other', '{"enabled":true}', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`
  yield* sql`INSERT INTO spaces (space_id, space_ref, name, name_key, inference_policy, created_at, updated_at, archived_at)
    VALUES
      ('space-archived', 'archived~000003', 'Archived', 'archived', '{"enabled":true}', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z')`
  yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity)
    VALUES
      ('session-1', 'session-1-ref', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
      ('session-2', 'session-2-ref', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`

  const rows: ReadonlyArray<{
    readonly itemId: string
    readonly spaceId: string | null
    readonly homeSessionId: string | null
    readonly updatedAt: string
  }> = [
    {
      itemId: "item-c",
      spaceId: "space-active",
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z"
    },
    {
      itemId: "item-b",
      spaceId: "space-active",
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z"
    },
    {
      itemId: "item-a",
      spaceId: null,
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z"
    },
    {
      itemId: "item-d",
      spaceId: "space-other",
      homeSessionId: "session-2",
      updatedAt: "2026-11-04T10:00:00.000Z"
    },
    {
      itemId: "item-e",
      spaceId: null,
      homeSessionId: null,
      updatedAt: "2026-11-03T10:00:00.000Z"
    },
    {
      itemId: "item-archived",
      spaceId: "space-archived",
      homeSessionId: "session-1",
      updatedAt: "2026-11-06T10:00:00.000Z"
    }
  ]

  for (const row of rows) {
    yield* sql`INSERT INTO space_tasks (
      item_id, task_ref, space_id, home_session_id, stable_key, text, status, owner,
      created_at, updated_at
    ) VALUES (
      ${row.itemId}, ${`${row.itemId}~000001`}, ${row.spaceId}, ${row.homeSessionId},
      ${`key-${row.itemId}`}, ${`Task ${row.itemId}`}, 'open', 'worker',
      ${row.updatedAt}, ${row.updatedAt}
    )`
  }
})

describe("Work page query plans and pagination", () => {
  it("avoids temp B-tree sorting across all, space, and chat scopes and seeks on cursor", async () => {
    await withTempDatabaseFile(async (filename) => {
      await runTestDatabase(filename, seedWorkRows)
      const database = new DatabaseSync(filename, { readOnly: true })
      try {
        const cases: ReadonlyArray<{
          readonly label: string
          readonly sql: string
          readonly params: ReadonlyArray<string | number>
          readonly expectedIndex: string
          readonly requireSearch: boolean
        }> = [
          {
            label: "all scope first page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) ${PAGE_ORDER}`,
            params: [51],
            expectedIndex: "idx_space_tasks_updated",
            requireSearch: false
          },
          {
            label: "all scope cursor page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) AND (item.updated_at, item.item_id) < (?, ?) ${PAGE_ORDER}`,
            params: ["2026-11-05T10:00:00.000Z", "item-b", 51],
            expectedIndex: "idx_space_tasks_updated",
            requireSearch: true
          },
          {
            label: "space scope first page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) AND item.space_id = ? ${PAGE_ORDER}`,
            params: ["space-active", 51],
            expectedIndex: "idx_space_tasks_space_updated",
            requireSearch: true
          },
          {
            label: "space scope cursor page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) AND item.space_id = ? AND (item.updated_at, item.item_id) < (?, ?) ${PAGE_ORDER}`,
            params: ["space-active", "2026-11-05T10:00:00.000Z", "item-b", 51],
            expectedIndex: "idx_space_tasks_space_updated",
            requireSearch: true
          },
          {
            label: "chat scope first page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) AND item.home_session_id = ? ${PAGE_ORDER}`,
            params: ["session-1", 51],
            expectedIndex: "idx_space_tasks_home_updated",
            requireSearch: true
          },
          {
            label: "chat scope cursor page",
            sql: `${BASE_SELECT} WHERE (item.space_id IS NULL OR space.archived_at IS NULL) AND item.home_session_id = ? AND (item.updated_at, item.item_id) < (?, ?) ${PAGE_ORDER}`,
            params: ["session-1", "2026-11-05T10:00:00.000Z", "item-b", 51],
            expectedIndex: "idx_space_tasks_home_updated",
            requireSearch: true
          }
        ]

        for (const testCase of cases) {
          const steps = explainPlan(database, testCase.sql, testCase.params)
          expect(
            steps.some((step) => step.includes("USE TEMP B-TREE FOR ORDER BY")),
            `${testCase.label}: ${steps.join(" | ")}`
          ).toBe(false)
          expect(
            steps.some((step) => step.includes(testCase.expectedIndex)),
            `${testCase.label}: ${steps.join(" | ")}`
          ).toBe(true)
          if (testCase.requireSearch) {
            expect(
              steps.some((step) =>
                new RegExp(
                  `SEARCH item USING (?:COVERING )?INDEX ${testCase.expectedIndex}\\b`
                ).test(step)
              ),
              `${testCase.label}: ${steps.join(" | ")}`
            ).toBe(true)
          }
        }
      } finally {
        database.close()
      }
    })
  })

  it("paginates identically across equal timestamps, null spaces, and archived exclusions", async () => {
    await withTempDatabaseFile(async (filename) => {
      const results = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          yield* seedWorkRows
          const work = yield* WorkStore

          const collectAll = (scope: SpaceWorkPageOptions["scope"], limit: number) =>
            Effect.gen(function* () {
              const collected: Array<string> = []
              let cursor: string | null = null
              while (true) {
                const page: WorkPageRecord = yield* work.page({
                  scope,
                  start:
                    cursor === null
                      ? { kind: WORK_PAGE_START.first }
                      : { kind: WORK_PAGE_START.after, cursor },
                  limit
                })
                collected.push(...page.items.map((item) => item.item_id))
                if (page.next_cursor === null) break
                cursor = page.next_cursor
              }
              return collected
            })

          const allItems = yield* collectAll({ kind: WORK_PAGE_SCOPE.all }, 2)
          const spaceItems = yield* collectAll(
            { kind: WORK_PAGE_SCOPE.space, space_id: "space-active" },
            1
          )
          const chatItems = yield* collectAll(
            { kind: WORK_PAGE_SCOPE.chat, session_id: "session-1" },
            1
          )

          return { allItems, spaceItems, chatItems }
        })
      )

      expect(results).toEqual({
        allItems: ["item-c", "item-b", "item-a", "item-d", "item-e"],
        spaceItems: ["item-c", "item-b"],
        chatItems: ["item-c", "item-b", "item-a"]
      })
    })
  })
})
