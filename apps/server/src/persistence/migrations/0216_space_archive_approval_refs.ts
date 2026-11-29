import type { DatabaseSync } from "node:sqlite"
import { Option, Schema } from "effect"

import type { Migration } from "./index.js"

const parseObject = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
)

export const spaceArchiveApprovalRefs: Migration = {
  version: 216,
  name: "space_archive_approval_refs",
  foreignKeys: { kind: "enforced" },
  up: (database: DatabaseSync) => {
    const updatePayload = database.prepare(
      "UPDATE pending_approvals SET payload_json = ? WHERE run_id = ? AND tool_call_id = ?"
    )
    const rows = database
      .prepare(
        `SELECT run_id, tool_call_id, payload_json FROM pending_approvals
         WHERE tool_name = 'space_archive' AND status IN ('pending', 'approved') AND payload_json IS NOT NULL`
      )
      .all()
    for (const row of rows) {
      const parsed = parseObject(String(row.payload_json))
      if (Option.isNone(parsed)) continue
      const payload = parsed.value
      const data = payload["approval_data"]
      if (
        typeof data !== "object" ||
        data === null ||
        Array.isArray(data) ||
        typeof (data as Record<string, unknown>)["space_id"] !== "string"
      )
        continue
      const approvalData = { ...(data as Record<string, unknown>) }
      const spaceId = String(approvalData["space_id"])
      const found = database
        .prepare("SELECT space_ref FROM spaces WHERE space_id = ?")
        .get(spaceId) as { readonly space_ref?: unknown } | undefined
      delete approvalData["space_id"]
      approvalData["space_ref"] = typeof found?.space_ref === "string" ? found.space_ref : spaceId
      updatePayload.run(
        JSON.stringify({ ...payload, approval_data: approvalData }),
        String(row.run_id),
        String(row.tool_call_id)
      )
    }
  }
}
