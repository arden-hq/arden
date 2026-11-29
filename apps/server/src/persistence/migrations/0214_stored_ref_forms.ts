import type { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"

import { managedShortRef } from "../managed-output/ref.js"
import { namedPublicRef } from "../public-ref.js"
import type { Migration } from "./index.js"

const MANAGED_REF = /arden:managed-output\/[0-9a-f]{64}\/([0-9a-f]{64})\/(text|json)/gu
const PROCEDURE_ID = /^bp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u

const parseObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

const SETTLED = {
  tool_calls: "status IN ('running', 'ready', 'paused')",
  pending_approvals: "status IN ('pending', 'approved')"
} as const

const procedureHandles = (database: DatabaseSync): ReadonlyMap<string, string> =>
  new Map(
    database
      .prepare("SELECT id, name FROM browser_procedures")
      .all()
      .map((row) => [String(row.id), namedPublicRef(String(row.name), String(row.id))])
  )

const rewriteArguments = (
  database: DatabaseSync,
  table: keyof typeof SETTLED,
  handles: ReadonlyMap<string, string>
): void => {
  const rows = database
    .prepare(
      `SELECT rowid AS id, tool_name, arguments_json AS text FROM ${table}
       WHERE ${SETTLED[table]} AND arguments_json IS NOT NULL
         AND (instr(arguments_json, 'arden:managed-output/') > 0 OR instr(arguments_json, 'bp-') > 0)`
    )
    .all()
  const update = database.prepare(`UPDATE ${table} SET arguments_json = ? WHERE rowid = ?`)
  for (const row of rows) {
    const text = String(row.text)
    const saved = parseObject(text)
    const given = saved["procedure"] ?? saved["procedure_id"]
    const handle =
      row.tool_name === "browser_procedure" && typeof given === "string" && PROCEDURE_ID.test(given)
        ? handles.get(given)
        : undefined
    const { procedure_id: _stored, ...rest } = saved
    const rewritten = JSON.stringify(
      handle === undefined ? saved : { ...rest, procedure: handle }
    ).replace(MANAGED_REF, (_, digest: string, format: "text" | "json") =>
      managedShortRef({ digest, format })
    )
    if (rewritten !== text) update.run(rewritten, Number(row.id))
  }
}

export const storedRefForms: Migration = {
  version: 214,
  name: "stored_ref_forms",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    const handles = procedureHandles(database)
    rewriteArguments(database, "tool_calls", handles)
    rewriteArguments(database, "pending_approvals", handles)
    database.exec(`UPDATE pending_approvals
      SET payload_json = replace(payload_json, '"grant_principal":"command:global"', '"grant_principal":"global"')
      WHERE instr(payload_json, '"grant_principal":"command:global"') > 0`)
  }
}
