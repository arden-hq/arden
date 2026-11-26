import { OwnerPresenceInputSchema } from "@arden-hq/protocol/effect/runs"
import { DateTime, Effect, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import type { Row } from "effect/unstable/sql/SqlConnection"
import { iso } from "../../runtime/clock.js"
import { OwnerPresenceStore } from "../presence/store.js"
import { WorkStoreError } from "../work/store.js"
import type { PersistenceDeps } from "./deps.js"
import { workError } from "./work-records.js"

const PRESENCE_LEASE_MS = 30_000

export const ownerPresentSql = (sql: SqlClient.SqlClient, at: string): Statement<Row> =>
  sql`EXISTS (SELECT 1 FROM owner_presence WHERE lease_until > ${at})`

export const makeOwnerPresenceStore = ({
  writer
}: Pick<PersistenceDeps, "writer">): OwnerPresenceStore["Service"] => {
  const sql = writer.sql
  return OwnerPresenceStore.of({
    record: Effect.fn("OwnerPresenceStore.record")(function* (input) {
      const valid = yield* Schema.decodeUnknownEffect(OwnerPresenceInputSchema)(input).pipe(
        Effect.mapError((cause) => workError("invalid", "Invalid owner presence", cause))
      )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const now = DateTime.formatIso(yield* DateTime.now)
            const clients = yield* sql<{
              readonly sequence: number
            }>`SELECT sequence FROM owner_presence WHERE client_id = ${valid.client_id}`
            if (clients[0] && clients[0].sequence >= valid.sequence) return
            const lease = valid.active ? iso(Date.parse(now) + PRESENCE_LEASE_MS) : now
            yield* sql`INSERT INTO owner_presence (client_id, sequence, last_seen_at, lease_until)
              VALUES (${valid.client_id}, ${valid.sequence}, ${valid.active ? now : null}, ${lease})
              ON CONFLICT(client_id) DO UPDATE SET sequence = excluded.sequence, lease_until = excluded.lease_until,
                last_seen_at = COALESCE(excluded.last_seen_at, owner_presence.last_seen_at)`
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorkStoreError
              ? cause
              : workError("storage", "Could not update owner presence", cause)
          )
        )
    })
  })
}
