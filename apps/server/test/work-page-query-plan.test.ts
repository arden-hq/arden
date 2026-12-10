import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import {
  WORK_PAGE_SCOPE,
  WORK_PAGE_START,
  type SpaceWorkPageOptions
} from "@arden-hq/protocol/spaces/work"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { buildWorkPageQuery } from "../src/persistence/sqlite/work-page.js"
import { WorkStore } from "../src/persistence/work/store.js"
import type { WorkPageRecord } from "../src/persistence/work/task-record.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"

const explainPlan = (
  database: DatabaseSync,
  query: string,
  params: ReadonlyArray<SQLInputValue>
): ReadonlyArray<{ readonly parent: number; readonly detail: string }> =>
  database
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .all(...params)
    .map((row) => ({ parent: Number(row["parent"]), detail: String(row["detail"]) }))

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
    readonly turnId: string | null
  }> = [
    {
      itemId: "item-c",
      spaceId: "space-active",
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z",
      turnId: "turn-1"
    },
    {
      itemId: "item-b",
      spaceId: "space-active",
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z",
      turnId: "turn-2"
    },
    {
      itemId: "item-a",
      spaceId: null,
      homeSessionId: "session-1",
      updatedAt: "2026-11-05T10:00:00.000Z",
      turnId: "turn-1"
    },
    {
      itemId: "item-d",
      spaceId: "space-other",
      homeSessionId: "session-2",
      updatedAt: "2026-11-04T10:00:00.000Z",
      turnId: "turn-1"
    },
    {
      itemId: "item-e",
      spaceId: null,
      homeSessionId: null,
      updatedAt: "2026-11-03T10:00:00.000Z",
      turnId: null
    },
    {
      itemId: "item-archived",
      spaceId: "space-archived",
      homeSessionId: "session-1",
      updatedAt: "2026-11-06T10:00:00.000Z",
      turnId: "turn-1"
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
    if (row.homeSessionId !== null && row.turnId !== null) {
      const source = JSON.stringify({
        kind: "chat",
        session_id: row.homeSessionId,
        turn_id: row.turnId,
        revision: null
      })
      yield* sql`INSERT INTO space_task_sources (item_id, source_key, source, created_at)
        VALUES (${row.itemId}, ${`chat:${row.homeSessionId}:${row.turnId}`}, ${source}, ${row.updatedAt})`
    }
  }
})

describe("Work page query plans and pagination", () => {
  it("explains production makeWorkPage SQL without temp B-tree sorting and seeks on both cursor columns across all, space, chat, and turn scopes", async () => {
    await withTempDatabaseFile(async (filename) => {
      const cursor = { updatedAt: "2026-11-05T10:00:00.000Z", itemId: "item-b" }
      const cases: ReadonlyArray<{
        readonly label: string
        readonly scope: SpaceWorkPageOptions["scope"]
        readonly cursor: { readonly updatedAt: string; readonly itemId: string } | null
        readonly expectedIndex: string
        readonly expectedSearchPattern: RegExp | null
      }> = [
        {
          label: "all scope first page",
          scope: { kind: WORK_PAGE_SCOPE.all },
          cursor: null,
          expectedIndex: "idx_space_tasks_updated",
          expectedSearchPattern: null
        },
        {
          label: "all scope cursor page",
          scope: { kind: WORK_PAGE_SCOPE.all },
          cursor,
          expectedIndex: "idx_space_tasks_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_updated \(\(updated_at,item_id\)<\(\?,\?\)\)/
        },
        {
          label: "space scope first page",
          scope: { kind: WORK_PAGE_SCOPE.space, space_id: "space-active" },
          cursor: null,
          expectedIndex: "idx_space_tasks_space_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_space_updated \(space_id=\?\)/
        },
        {
          label: "space scope cursor page",
          scope: { kind: WORK_PAGE_SCOPE.space, space_id: "space-active" },
          cursor,
          expectedIndex: "idx_space_tasks_space_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_space_updated \(space_id=\? AND \(updated_at,item_id\)<\(\?,\?\)\)/
        },
        {
          label: "chat scope first page",
          scope: { kind: WORK_PAGE_SCOPE.chat, session_id: "session-1" },
          cursor: null,
          expectedIndex: "idx_space_tasks_home_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_home_updated \(home_session_id=\?\)/
        },
        {
          label: "chat scope cursor page",
          scope: { kind: WORK_PAGE_SCOPE.chat, session_id: "session-1" },
          cursor,
          expectedIndex: "idx_space_tasks_home_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_home_updated \(home_session_id=\? AND \(updated_at,item_id\)<\(\?,\?\)\)/
        },
        {
          label: "turn scope first page",
          scope: { kind: WORK_PAGE_SCOPE.turn, session_id: "session-1", turn_id: "turn-1" },
          cursor: null,
          expectedIndex: "idx_space_tasks_home_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_home_updated \(home_session_id=\?\)/
        },
        {
          label: "turn scope cursor page",
          scope: { kind: WORK_PAGE_SCOPE.turn, session_id: "session-1", turn_id: "turn-1" },
          cursor,
          expectedIndex: "idx_space_tasks_home_updated",
          expectedSearchPattern:
            /SEARCH item USING (?:COVERING )?INDEX idx_space_tasks_home_updated \(home_session_id=\? AND \(updated_at,item_id\)<\(\?,\?\)\)/
        }
      ]

      const toSqlInputValue = (value: unknown): SQLInputValue => {
        if (
          value === null ||
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "bigint" ||
          value instanceof Uint8Array
        )
          return value
        throw new Error(`Unexpected SQL bind parameter: ${typeof value}`)
      }

      const compiledCases = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          yield* seedWorkRows
          const sql = yield* SqlClient.SqlClient
          return cases.map((testCase) => {
            const [query, params] = buildWorkPageQuery(sql, {
              scope: testCase.scope,
              cursor: testCase.cursor,
              limit: 50
            }).compile()
            return {
              ...testCase,
              query,
              params: params.map(toSqlInputValue)
            }
          })
        })
      )

      const database = new DatabaseSync(filename, { readOnly: true })
      try {
        for (const testCase of compiledCases) {
          const steps = explainPlan(database, testCase.query, testCase.params)
          const topLevelSteps = steps.filter((step) => step.parent === 0)
          const summary = steps.map((step) => step.detail).join(" | ")
          expect(
            topLevelSteps.some(
              (step) => step.detail.includes("TEMP B-TREE") && step.detail.includes("ORDER BY")
            ),
            `${testCase.label}: ${summary}`
          ).toBe(false)
          expect(
            topLevelSteps.some((step) => step.detail.includes(testCase.expectedIndex)),
            `${testCase.label}: ${summary}`
          ).toBe(true)
          const { expectedSearchPattern } = testCase
          if (expectedSearchPattern !== null) {
            expect(
              topLevelSteps.some((step) => expectedSearchPattern.test(step.detail)),
              `${testCase.label}: ${summary}`
            ).toBe(true)
          }
        }
      } finally {
        database.close()
      }
    })
  })

  it("paginates identically across all, space, chat, and turn scopes with equal timestamps, null spaces, and archived exclusions", async () => {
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
          const turnItems = yield* collectAll(
            { kind: WORK_PAGE_SCOPE.turn, session_id: "session-1", turn_id: "turn-1" },
            1
          )

          return { allItems, spaceItems, chatItems, turnItems }
        })
      )

      expect(results).toEqual({
        allItems: ["item-c", "item-b", "item-a", "item-d", "item-e"],
        spaceItems: ["item-c", "item-b"],
        chatItems: ["item-c", "item-b", "item-a"],
        turnItems: ["item-c", "item-a"]
      })
    })
  })
})
