import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

it("a chat whose automation was deleted still answers its permission with no inherited mode", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const chat = yield* (yield* SessionStore).create({ name: "Left behind" })
      yield* sql`UPDATE sessions SET origin_automation_id = 'automation:deleted' WHERE session_id = ${chat.sessionId}`
      const permission = yield* (yield* ApprovalPolicyStore).session(chat.sessionId)
      expect(permission).toEqual({ kind: "inherited", mode: { kind: "unset" } })
    })
  )
})
