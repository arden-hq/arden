import { Schema } from "effect"

export const RETENTION = { forever: "forever", days: "days" } as const

const Period = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RETENTION.forever) }),
  Schema.Struct({
    kind: Schema.Literal(RETENTION.days),
    days: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(3650))
  })
])

export const StorageRetentionSchema = Schema.Struct({
  agent_trace: Period,
  wiki_history: Period
})

export type RetentionPeriod = typeof Period.Type
export type StorageRetentionWire = typeof StorageRetentionSchema.Type
export interface StorageRetention {
  readonly agentTrace: RetentionPeriod
  readonly wikiHistory: RetentionPeriod
}

export const DEFAULT_STORAGE_RETENTION: StorageRetention = Object.freeze({
  agentTrace: { kind: RETENTION.forever },
  wikiHistory: { kind: RETENTION.forever }
})
