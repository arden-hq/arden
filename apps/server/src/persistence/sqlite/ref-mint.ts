import { Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"

import { namedPublicRef, REF_SUFFIX_LENGTHS } from "../public-ref.js"

const REF_COLUMN = {
  mail: { table: "mail_compositions", column: "ref" },
  spaces: { table: "spaces", column: "space_ref" },
  tasks: { table: "space_tasks", column: "task_ref" }
} as const

export const REF_OWNER = { mail: "mail", spaces: "spaces", tasks: "tasks" } as const

type RefOwner = (typeof REF_OWNER)[keyof typeof REF_OWNER]

export const mintFreeRef = Effect.fn("RefMint.free")(function* (
  sql: SqlClient.SqlClient,
  owner: RefOwner,
  name: string,
  identity: string
) {
  const { table, column } = REF_COLUMN[owner]
  for (const length of REF_SUFFIX_LENGTHS) {
    const ref = namedPublicRef(name, identity, length)
    const taken = yield* sql`SELECT 1 FROM ${sql.literal(table)}
      WHERE ${sql.literal(column)} = ${ref} LIMIT 1`
    if (taken.length === 0) return ref
  }
  return yield* Effect.die(new Error(`No free ${column} for ${JSON.stringify(name)}`))
})

export const taskRefOf = Effect.fn("RefMint.taskRefOf")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const [row] = yield* sql<{ readonly task_ref: string }>`
    SELECT task_ref FROM space_tasks WHERE item_id = ${itemId}`
  return row === undefined ? undefined : row.task_ref
})
