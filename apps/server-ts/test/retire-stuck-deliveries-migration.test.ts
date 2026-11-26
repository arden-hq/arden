import { sha256Hex } from "@arden-hq/std/hash"
import { Schema } from "effect"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { RunDeliveryPayloadSchema } from "../src/persistence/deliveries/model.js"
import { baselineStatements } from "../src/persistence/migrations/0001_baseline.js"
import { retireStuckDeliveries } from "../src/persistence/migrations/0202_retire_stuck_deliveries.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"

const AT = "2026-11-20T21:42:00.000Z"
const NEXT = "2026-11-26T10:48:42.000Z"

const workerUpdatePayload = (index: number) =>
  JSON.stringify({
    kind: "result",
    progress: true,
    sessionId: "parent-chat",
    context: {
      origin: { kind: "chat", session_id: "parent-chat", turn_id: `turn-${index}` },
      task: null
    },
    runIds: [`worker-run-${index}`],
    questionId: null
  })

const createPre202Database = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:")
  for (const statement of baselineStatements) database.exec(statement)
  database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
  const before202 = migrations.filter(
    (migration) => migration.version < retireStuckDeliveries.version
  )
  for (const step of pendingMigrationSteps(
    { kind: "pending", from: BASELINE_VERSION, bridge: undefined },
    before202
  )) {
    step.run(database)
  }
  database.exec("PRAGMA foreign_keys = ON")
  return database
}

describe("migration 0202 retire_stuck_deliveries", () => {
  it("retires stuck work, communication, and post deliveries while keeping healthy and script_result rows intact and stays idempotent", () => {
    const database = createPre202Database()
    try {
      const insert = database.prepare(`INSERT INTO automation_deliveries (
        delivery_id, subject, body, payload, status, created_at, destinations,
        attempt_count, next_attempt_at, last_error
      ) VALUES (?, ?, ?, ?, 'pending', ?, '[]', ?, ?, ?)`)

      const stuckWorkerIds = Array.from({ length: 8 }, (_, index) => {
        const id = sha256Hex(`stuck-worker-${index}`)
        insert.run(
          id,
          "Worker update",
          `Progress ${index}`,
          workerUpdatePayload(index),
          AT,
          12_110 + index * 300,
          NEXT,
          "ChatMessageConflictError: Arrival destination or content changed"
        )
        return id
      })
      const lowAttemptConflictId = sha256Hex("low-attempt-conflict")
      insert.run(
        lowAttemptConflictId,
        "Worker update",
        "Early mismatch",
        workerUpdatePayload(99),
        AT,
        2,
        NEXT,
        "ChatMessageConflictError: Arrival destination or content changed"
      )
      const stuckCommId = sha256Hex("stuck-communication")
      insert.run(
        stuckCommId,
        "Communication",
        "Envelope",
        JSON.stringify({ kind: "communication", visible: true, destinationSessionId: "gone" }),
        AT,
        25,
        NEXT,
        "Static communication destination is unavailable"
      )
      const stuckPostId = sha256Hex("stuck-post")
      insert.run(
        stuckPostId,
        "post",
        "Update",
        JSON.stringify({
          kind: "post",
          automationId: "auto-1",
          runId: "run-1",
          sessionId: "chat-1",
          messageId: "post:1",
          text: "Update",
          itemIds: []
        }),
        AT,
        20,
        NEXT,
        "Post failed"
      )
      const healthyId = sha256Hex("healthy-retrying")
      insert.run(
        healthyId,
        "Worker completed",
        "Healthy result",
        workerUpdatePayload(100),
        AT,
        3,
        NEXT,
        "Arrival waits for the current Chat turn"
      )
      const abandonedScriptId = sha256Hex("abandoned-script")
      insert.run(
        abandonedScriptId,
        "Script result",
        "Script output",
        JSON.stringify({
          kind: "script_result",
          sessionId: "parent-chat",
          sessionRef: "parent-ref",
          originRunId: "origin-run",
          workflowRef: "wf-1",
          attempt: 1,
          status: "succeeded",
          preview: null,
          sourceRefs: []
        }),
        AT,
        20,
        null,
        "Script result could not be delivered to Chat"
      )

      retireStuckDeliveries.up(database)

      const readAll = () =>
        database
          .prepare(
            `SELECT delivery_id, status, attempt_count, next_attempt_at, last_error, payload
             FROM automation_deliveries ORDER BY delivery_id`
          )
          .all()
          .map((row) => ({
            delivery_id: String(row.delivery_id),
            status: String(row.status),
            attempt_count: Number(row.attempt_count),
            next_attempt_at: row.next_attempt_at === null ? null : String(row.next_attempt_at),
            last_error: row.last_error === null ? null : String(row.last_error),
            payload: String(row.payload)
          }))

      const afterFirst = readAll()
      const byId = new Map(afterFirst.map((row) => [row.delivery_id, row]))

      for (const id of [...stuckWorkerIds, lowAttemptConflictId]) {
        const row = byId.get(id)
        expect(row).toMatchObject({ status: "discarded", next_attempt_at: null })
        const decoded = Schema.decodeUnknownSync(RunDeliveryPayloadSchema)(
          JSON.parse(row?.payload ?? "{}")
        )
        expect(decoded).toMatchObject({
          settlement: { reason: "delivery_failed", mode: "discarded" }
        })
      }

      expect(byId.get(stuckCommId)).toMatchObject({ status: "discarded", next_attempt_at: null })
      expect(byId.get(stuckPostId)).toMatchObject({ status: "discarded", next_attempt_at: null })
      expect(JSON.parse(byId.get(stuckPostId)?.payload ?? "{}")).toMatchObject({
        withdrawal: { reason: "undeliverable" }
      })

      expect(byId.get(healthyId)).toMatchObject({
        status: "pending",
        attempt_count: 3,
        next_attempt_at: NEXT
      })
      expect(byId.get(abandonedScriptId)).toMatchObject({
        status: "pending",
        attempt_count: 20,
        next_attempt_at: null
      })

      retireStuckDeliveries.up(database)
      expect(readAll()).toEqual(afterFirst)
    } finally {
      database.close()
    }
  })
})
