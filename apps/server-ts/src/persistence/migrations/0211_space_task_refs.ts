import type { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"

import { namedPublicRef, REF_SUFFIX_LENGTHS } from "../public-ref.js"
import type { Migration } from "./index.js"

export const SPACE_REF_COLUMN = "ALTER TABLE spaces ADD COLUMN space_ref TEXT"

export const SPACE_REF_INDEX =
  "CREATE UNIQUE INDEX idx_spaces_space_ref ON spaces(space_ref) WHERE space_ref IS NOT NULL"

export const TASK_REF_COLUMN = "ALTER TABLE space_tasks ADD COLUMN task_ref TEXT"

export const TASK_REF_INDEX =
  "CREATE UNIQUE INDEX idx_space_tasks_task_ref ON space_tasks(task_ref) WHERE task_ref IS NOT NULL"

export const MAIN_SPACE_REF = "main~000000"

export const MAIN_SPACE_REF_STATEMENT = `UPDATE spaces SET space_ref = '${MAIN_SPACE_REF}'
  WHERE kind = 'main' AND space_ref IS NULL`

const parseObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

const mintRefs = (
  database: DatabaseSync,
  config: {
    readonly table: "spaces" | "space_tasks"
    readonly idColumn: "space_id" | "item_id"
    readonly refColumn: "space_ref" | "task_ref"
    readonly nameColumn: "name" | "text"
    readonly orderColumn: "created_at"
  }
): void => {
  const rows = database
    .prepare(
      `SELECT ${config.idColumn} AS id, ${config.nameColumn} AS name FROM ${config.table}
       WHERE ${config.refColumn} IS NULL ORDER BY ${config.orderColumn}, ${config.idColumn}`
    )
    .all()
    .map((row) => ({ id: String(row.id), name: String(row.name) }))
  const taken = new Set(
    database
      .prepare(
        `SELECT ${config.refColumn} AS ref FROM ${config.table} WHERE ${config.refColumn} IS NOT NULL`
      )
      .all()
      .map((row) => String(row.ref))
  )
  const update = database.prepare(
    `UPDATE ${config.table} SET ${config.refColumn} = ? WHERE ${config.idColumn} = ?`
  )
  for (const row of rows) {
    const ref = REF_SUFFIX_LENGTHS.map((length) => namedPublicRef(row.name, row.id, length)).find(
      (candidate) => !taken.has(candidate)
    )
    if (ref === undefined)
      throw new Error(`No free ${config.refColumn} for ${JSON.stringify(row.name)}`)
    taken.add(ref)
    update.run(ref, row.id)
  }
}

const mintReceiptRefs = (database: DatabaseSync): void => {
  const receipts = database
    .prepare(
      `SELECT proposal_id, settlement_task_json AS json FROM task_proposals
       WHERE settlement_task_json IS NOT NULL AND json_extract(settlement_task_json, '$.task_ref') IS NULL`
    )
    .all()
    .map((row) => ({ proposal_id: String(row.proposal_id), json: String(row.json) }))
  const live = database.prepare("SELECT task_ref FROM space_tasks WHERE item_id = ?")
  const taken = new Set(
    database
      .prepare("SELECT task_ref AS ref FROM space_tasks")
      .all()
      .map((row) => String(row.ref))
  )
  const update = database.prepare(
    "UPDATE task_proposals SET settlement_task_json = ? WHERE proposal_id = ?"
  )
  for (const receipt of receipts) {
    const saved = parseObject(receipt.json)
    const itemId = String(saved["item_id"])
    const current = live.get(itemId)
    const ref =
      current === undefined
        ? REF_SUFFIX_LENGTHS.map((length) =>
            namedPublicRef(String(saved["text"]), itemId, length)
          ).find((candidate) => !taken.has(candidate))
        : String(current["task_ref"])
    if (ref === undefined) throw new Error(`No free task_ref for proposal ${receipt.proposal_id}`)
    taken.add(ref)
    update.run(JSON.stringify({ ...saved, task_ref: ref }), receipt.proposal_id)
  }
}

const SPACE_ID_TOOLS = new Set([
  "task_start",
  "task_update",
  "task_wait",
  "task_finish",
  "task_comment",
  "space_settings_update",
  "space_archive",
  "session_move"
])

const TASK_ITEM_TOOLS = new Map([
  ["task_save_result", "item_id"],
  ["task_move_here", "item_id"],
  ["spawn_agent", "task_item_id"]
])

const convertCallArguments = (
  database: DatabaseSync,
  tool: string,
  saved: Record<string, unknown>
): Record<string, unknown> | undefined => {
  const converted: Record<string, unknown> = { ...saved }
  let changed = false
  if (SPACE_ID_TOOLS.has(tool) && "space_id" in converted) {
    const id = converted["space_id"]
    const row =
      typeof id === "string"
        ? database.prepare("SELECT space_ref FROM spaces WHERE space_id = ?").get(id)
        : undefined
    delete converted["space_id"]
    converted["space_ref"] = row?.["space_ref"] ?? id
    changed = true
  }
  if (
    "expected_updated_at" in converted &&
    (tool.startsWith("task_") || tool === "space_settings_update")
  ) {
    delete converted["expected_updated_at"]
    changed = true
  }
  const taskKey = TASK_ITEM_TOOLS.get(tool)
  if (taskKey !== undefined && taskKey in converted) {
    const id = converted[taskKey]
    const row =
      typeof id === "string"
        ? database.prepare("SELECT task_ref FROM space_tasks WHERE item_id = ?").get(id)
        : undefined
    delete converted[taskKey]
    converted["task_ref"] = row?.["task_ref"] ?? id
    changed = true
  }
  return changed ? converted : undefined
}

const convertUnsettledCalls = (database: DatabaseSync): void => {
  const tables = [
    {
      select: `SELECT run_id, tool_call_id, tool_name, arguments_json FROM tool_calls
        WHERE status IN ('running', 'ready', 'paused')`,
      update: "UPDATE tool_calls SET arguments_json = ? WHERE run_id = ? AND tool_call_id = ?"
    },
    {
      select: `SELECT run_id, tool_call_id, tool_name, arguments_json FROM pending_approvals
        WHERE status IN ('pending', 'approved') AND arguments_json IS NOT NULL`,
      update:
        "UPDATE pending_approvals SET arguments_json = ? WHERE run_id = ? AND tool_call_id = ?"
    }
  ]
  for (const table of tables) {
    const update = database.prepare(table.update)
    const rows = database
      .prepare(table.select)
      .all()
      .map((row) => ({
        run_id: String(row.run_id),
        tool_call_id: String(row.tool_call_id),
        tool_name: String(row.tool_name),
        arguments_json: String(row.arguments_json)
      }))
    for (const row of rows) {
      const converted = convertCallArguments(
        database,
        row.tool_name,
        parseObject(row.arguments_json)
      )
      if (converted !== undefined)
        update.run(JSON.stringify(converted), row.run_id, row.tool_call_id)
    }
  }
}

export const spaceTaskRefs: Migration = {
  version: 211,
  name: "space_task_refs",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(SPACE_REF_COLUMN)
    database.exec(SPACE_REF_INDEX)
    database.exec(TASK_REF_COLUMN)
    database.exec(TASK_REF_INDEX)
    database.exec(MAIN_SPACE_REF_STATEMENT)
    mintRefs(database, {
      table: "spaces",
      idColumn: "space_id",
      refColumn: "space_ref",
      nameColumn: "name",
      orderColumn: "created_at"
    })
    mintRefs(database, {
      table: "space_tasks",
      idColumn: "item_id",
      refColumn: "task_ref",
      nameColumn: "text",
      orderColumn: "created_at"
    })
    mintReceiptRefs(database)
    convertUnsettledCalls(database)
  }
}
