import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

export type RetireBackfillCheck =
  | {
      readonly backfill: string
      readonly remaining: string
      readonly repair?: (database: DatabaseSync) => void
    }
  | {
      readonly backfill: string
      readonly hasRemaining: (database: DatabaseSync) => boolean
      readonly repair?: (database: DatabaseSync) => void
    }

const hasRemainingRows = (database: DatabaseSync, check: RetireBackfillCheck): boolean => {
  if ("hasRemaining" in check) return check.hasRemaining(database)
  const left = database.prepare(`SELECT EXISTS (${check.remaining}) AS left`).get()
  return left?.left === 1
}

export const retireBackfill = ({
  version,
  backfill,
  remaining
}: {
  readonly version: number
  readonly backfill: string
  readonly remaining: string
}): Migration =>
  retireBackfills({
    version,
    name: `retire_${backfill}`,
    backfills: [{ backfill, remaining }]
  })

export const retireBackfills = ({
  version,
  name,
  backfills,
  after
}: {
  readonly version: number
  readonly name: string
  readonly backfills: ReadonlyArray<RetireBackfillCheck>
  readonly after?: (database: DatabaseSync) => void
}): Migration => ({
  version,
  name,
  foreignKeys: { kind: "enforced" },
  up: (database: DatabaseSync): void => {
    for (const check of backfills) {
      if (hasRemainingRows(database, check))
        throw new Error(
          `This data still has rows from before the ${check.backfill} conversion. Open the Arden release before this one, let it finish converting, then update.`
        )
    }
    for (const check of backfills) check.repair?.(database)
    const forget = database.prepare("DELETE FROM data_backfills WHERE name = ?")
    for (const check of backfills) forget.run(check.backfill)
    after?.(database)
  }
})
