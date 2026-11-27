import { Schema } from "effect"
import { projectedDecoderFor, routeFor } from "../common/boundary.js"

export const RETENTION = { forever: "forever", days: "days" } as const

const Period = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RETENTION.forever) }),
  Schema.Struct({
    kind: Schema.Literal(RETENTION.days),
    days: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(3650))
  })
])

const StorageRetentionInputSchema = Schema.Struct({ agentTrace: Period, wikiHistory: Period })

export const StorageRetentionSchema = Schema.Struct({
  agent_trace: Period,
  wiki_history: Period
})

export type RetentionPeriod = typeof Period.Type
export type StorageRetention = typeof StorageRetentionInputSchema.Type

export const DEFAULT_STORAGE_RETENTION: StorageRetention = Object.freeze({
  agentTrace: { kind: RETENTION.forever },
  wikiHistory: { kind: RETENTION.forever }
})

export const decodeStorageRetention = projectedDecoderFor(
  StorageRetentionSchema,
  (value): StorageRetention => ({
    agentTrace: value.agent_trace,
    wikiHistory: value.wiki_history
  }),
  "Invalid retention settings"
)

export const encodeStorageRetention = routeFor(
  StorageRetentionInputSchema,
  (value) => JSON.stringify({ agent_trace: value.agentTrace, wiki_history: value.wikiHistory }),
  "Invalid retention settings"
)
