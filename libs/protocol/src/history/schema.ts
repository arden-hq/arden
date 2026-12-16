import { Schema } from "effect"

export const RECORDED_HISTORY_THROUGH = { head: "head", version: "version" } as const
export const RECORDED_HISTORY_NEXT = { end: "end", more: "more" } as const
export const RECORDED_HISTORY_ENTRY_KIND = {
  baseline: "baseline",
  created: "created",
  changed: "changed"
} as const

export const RecordedHistoryEntrySchema = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThan(0)),
  kind: Schema.Literals(Object.values(RECORDED_HISTORY_ENTRY_KIND)),
  recorded_at: Schema.String,
  state: Schema.Record(Schema.String, Schema.Json)
})

export const RecordedHistoryPageSchema = Schema.Struct({
  entries: Schema.Array(RecordedHistoryEntrySchema),
  through_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  next: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RECORDED_HISTORY_NEXT.end) }),
    Schema.Struct({
      kind: Schema.Literal(RECORDED_HISTORY_NEXT.more),
      after_version: Schema.Int.check(Schema.isGreaterThan(0))
    })
  ]),
  coverage: Schema.Literals(["from_creation", "from_baseline", "pending_baseline"])
})

export type RecordedHistoryPage = typeof RecordedHistoryPageSchema.Type

export const RecordedHistoryQuerySchema = Schema.Union([
  Schema.Struct({
    after_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    through: Schema.Literal(RECORDED_HISTORY_THROUGH.head)
  }),
  Schema.Struct({
    after_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
    through: Schema.Literal(RECORDED_HISTORY_THROUGH.version),
    through_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  })
])

export type RecordedHistoryQuery = typeof RecordedHistoryQuerySchema.Type

export type RecordedHistoryInput = { readonly id: string } & RecordedHistoryQuery
