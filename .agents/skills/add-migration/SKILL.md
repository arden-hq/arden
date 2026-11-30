---
name: add-migration
description: Use when a change adds, alters, or removes a SQLite table, column, index, or trigger in apps/server.
---

# Add a database migration

Use this when a change adds, changes or removes a table, column, index or trigger.
It is one real change shown file by file: migration 178 added `hold_started_at` to
`automation_event_queue`. Copy its shape.

## 1. Write the migration

Take the next number: the last entry of `migrations` in
`apps/server/src/persistence/migrations/index.ts` plus one. The file name is
that number in four digits and the name in snake case.

`apps/server/src/persistence/migrations/0178_task_hold_started_at.ts`:

```ts
import type { Migration } from "./index.js"

export const taskHoldStartedAt: Migration = {
  version: 178,
  name: "task_hold_started_at",
  foreignKeys: { kind: "enforced" },
  up: (database) =>
    database.exec(`ALTER TABLE automation_event_queue ADD COLUMN hold_started_at TEXT
      CHECK(hold_started_at IS NULL OR claimed_at IS NOT NULL)`)
}
```

`foreignKeys` is `enforced` when the migration adds tables, columns or indexes,
rewrites values, or drops a table nothing references. For a table rebuild, read
the comment on `MigrationForeignKeys` in `index.ts`. A rewrite of many rows is a
backfill in `apps/server/src/persistence/sqlite/backfills/index.ts`, not a
migration.

## 2. Register it

In `apps/server/src/persistence/migrations/index.ts`, add the import after the
import of the migration before yours and the name at the end of `migrations`:

```ts
import { taskHoldStartedAt } from "./0178_task_hold_started_at.js"
…
  interactionRole,
  taskHoldStartedAt
]
```

## 3. Declare the same schema

The schema of a new database is declared in
`apps/server/src/persistence/schema/sections`. Find the section that holds the
table and add the same statements, one string each. In `automation.ts`:

```ts
    `ALTER TABLE automation_event_queue ADD COLUMN hold_started_at TEXT
      CHECK(hold_started_at IS NULL OR claimed_at IS NOT NULL)`,
```

If `apps/server/test/persistence-schema.test.ts` lists the table's columns,
add the new ones there in the same order.

## 4. Pin the SQL

Run the check below once. It fails and prints the hash of your migration's SQL.
Add it under your number, after the last line of `apps/server/test/fixtures/migration-sql-pins.ts`:

```ts
  178: "e7054e2316d5445e65d9e7d828ec4dfc5511db1296ddd8541abd3285137672fd",
```

Never change the pin or the file of a migration that is already on `main`. Write
a new migration.

## Check

```bash
cd apps/server && bunx vitest run test/schema-migrations.test.ts test/persistence-schema.test.ts
```

It takes about 10 seconds and must end with:

```
 Test Files  2 passed (2)
```

What each failure means:

- `Migration <name> has version N; expected M`: the number is wrong, or the name
  is not last in `migrations` (step 2).
- `every migration runs the SQL pinned for it`: the pin is missing or old (step 4).
- `the baseline plus every migration builds exactly the schema sections declare`:
  the section and the migration disagree (step 3). The output shows both SQL texts.
