import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { artifactHandle } from "../src/artifacts/artifact-handle.js"
import { procedureHandle } from "../src/browser/procedures/service.js"
import { managedShortRef } from "../src/persistence/managed-output/ref.js"

const AT = "2026-11-28T10:00:00.000Z"
const hex = (seed: string): string => createHash("sha256").update(seed).digest("hex")
const KNOWN = `file-${hex("known").slice(0, 32)}`
const LOST = `file-${hex("lost").slice(0, 32)}`
const OWNER = hex("owner")
const DIGEST = hex("digest")
const RAW_OUTPUT = `arden:managed-output/${OWNER}/${DIGEST}/json`
const PROCEDURE = "bp-5e8762bb-bff6-4a80-a20c-6923a1b49b9c"

const runUpTo = (database: DatabaseSync, from: number, maxVersion: number): void => {
  const subset = migrations.filter((migration) => migration.version <= maxVersion)
  try {
    for (const step of pendingMigrationSteps({ kind: "pending", from }, subset)) step.run(database)
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

const message = (database: DatabaseSync, seq: number, text: string): void => {
  database
    .prepare(
      `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, search_text)
       VALUES ('chat-1', ?, ?, 'assistant', ?, ?, ?)`
    )
    .run(`m-${seq}`, seq, JSON.stringify({ role: "assistant", content: text }), AT, text)
}

describe("0214 stored_ref_forms migration", () => {
  it("rewrites stored artifact, output and procedure ids to the names the model is given", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runUpTo(database, BASELINE_VERSION, 213)
      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('chat-1', 'chat~one', '${AT}', '${AT}', 'chat')`)
      database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
        VALUES ('run-1', 'chat-1', 'pending', '${AT}', '${AT}', '{}', 'a-1')`)
      message(database, 1, `Saved /home/conversations/chat-1/artifacts/${KNOWN}/report.md for you.`)
      message(
        database,
        2,
        `Evidence \`${KNOWN}\` and \`${LOST}\` as in /x/artifacts/${KNOWN}/report.md`
      )
      const STALE = `question:${hex("q")}`
      database.exec(`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at)
        VALUES ('${STALE}', 'run-1', 'ask-1', '{"prompt":"Which colour?"}', '${AT}')`)
      message(
        database,
        4,
        `<question_answer>{"question_id":"${STALE}","answer":"Blue"}</question_answer> see ${STALE}`
      )
      message(database, 3, `Reference: ${RAW_OUTPUT}\nSHA-256: ${DIGEST}`)
      const call = database.prepare(
        `INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at, ended_at)
         VALUES ('run-1', 'chat-1', ?, ?, ?, 0, 'paused', '${AT}', '${AT}')`
      )
      call.run(
        "c-export",
        "artifact_export",
        JSON.stringify({ artifact_ref: KNOWN, path: "out.md" })
      )
      call.run("c-lost", "artifact_export", JSON.stringify({ artifact_ref: LOST, path: "out.md" }))
      call.run("c-read", "file_read", JSON.stringify({ path: RAW_OUTPUT }))
      call.run(
        "c-proc",
        "browser_procedure",
        JSON.stringify({ procedure_id: PROCEDURE, input: {} })
      )
      database.exec(`INSERT INTO browser_procedures (id, origin, profile_ref, name, description, status, revision, updated_at)
        VALUES ('${PROCEDURE}', 'https://a.example', 'p', 'Search the catalog', 'd', 'accepted', 1, '${AT}')`)

      database.exec(`INSERT INTO pending_approvals (run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope, status, requested_at, resolved_at, resolution_json, payload_json)
        VALUES ('run-1', 'chat-1', 'c-export', 'pause', 'artifact_export', 'a', 's', 'approved', '${AT}', '${AT}', '{}',
        '{"grant_principal":"command:global"}')`)

      runUpTo(database, 213, 214)

      expect(database.prepare("SELECT payload_json AS p FROM pending_approvals").get()?.p).toBe(
        '{"grant_principal":"global"}'
      )

      const handle = artifactHandle({ filename: "report.md", ref: KNOWN })
      const text = (seq: number) =>
        String(
          database.prepare("SELECT search_text AS t FROM session_messages WHERE seq = ?").get(seq)
            ?.t
        )
      expect(text(1)).toContain(`/artifacts/${KNOWN}/report.md`)
      expect(text(2)).toBe(
        `Evidence \`${handle}\` and \`an earlier file\` as in /x/artifacts/${KNOWN}/report.md`
      )
      expect(text(3)).toBe(
        `Reference: ${managedShortRef({ digest: DIGEST, format: "json" })}\nSHA-256: ${DIGEST}`
      )
      expect(
        JSON.parse(
          String(
            database.prepare("SELECT message_json AS m FROM session_messages WHERE seq = 4").get()
              ?.m
          )
        )
      ).toEqual({
        role: "assistant",
        content: '<question_answer>{"answer":"Blue"}</question_answer> see "Which colour?"'
      })
      const args = (id: string) =>
        JSON.parse(
          String(
            database
              .prepare("SELECT arguments_json AS a FROM tool_calls WHERE tool_call_id = ?")
              .get(id)?.a
          )
        )
      expect(args("c-export")).toEqual({ artifact_ref: handle, path: "out.md" })
      expect(args("c-lost")).toEqual({ artifact_ref: LOST, path: "out.md" })
      expect(args("c-read")).toEqual({ path: managedShortRef({ digest: DIGEST, format: "json" }) })
      expect(args("c-proc")).toEqual({
        procedure: procedureHandle({ id: PROCEDURE, name: "Search the catalog" }),
        input: {}
      })
    } finally {
      database.close()
    }
  })
})
