import { Context, Effect, Schema } from "effect"
import { storeErrorFields } from "../errors.js"

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

export const isValidCalendarDay = (value: string): boolean => {
  const match = DAY_PATTERN.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

export const CalendarDaySchema = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
  Schema.makeFilter((value) =>
    isValidCalendarDay(value) ? undefined : "must be a valid calendar day"
  )
)

const ShortIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))
const OptionalTimestampSchema = Schema.optionalKey(
  Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)))
)
const OptionalNonNegNumberSchema = Schema.optionalKey(
  Schema.NullOr(Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)))
)
const OptionalNonNegIntSchema = Schema.optionalKey(
  Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
)
const OptionalMinutesInDaySchema = Schema.optionalKey(
  Schema.NullOr(
    Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 0, maximum: 1_440 }))
  )
)
const OptionalHeartRateSchema = Schema.optionalKey(
  Schema.NullOr(
    Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 20, maximum: 250 }))
  )
)

export const HealthWorkoutSchema = Schema.Struct({
  activity_type: ShortIdSchema,
  duration_min: Schema.Number.check(
    Schema.isFinite(),
    Schema.isBetween({ minimum: 0, maximum: 1_440 })
  ),
  energy_kcal: OptionalNonNegNumberSchema,
  distance_km: OptionalNonNegNumberSchema,
  start_at: ShortIdSchema,
  end_at: ShortIdSchema
})

export type HealthWorkout = typeof HealthWorkoutSchema.Type

export const HealthDailySummaryInputSchema = Schema.Struct({
  day: CalendarDaySchema,
  timezone: ShortIdSchema,
  steps: OptionalNonNegIntSchema,
  active_energy_kcal: OptionalNonNegNumberSchema,
  exercise_minutes: OptionalNonNegNumberSchema,
  distance_km: OptionalNonNegNumberSchema,
  flights_climbed: OptionalNonNegIntSchema,
  sleep_asleep_minutes: OptionalMinutesInDaySchema,
  sleep_deep_minutes: OptionalMinutesInDaySchema,
  sleep_rem_minutes: OptionalMinutesInDaySchema,
  sleep_core_minutes: OptionalMinutesInDaySchema,
  sleep_awake_minutes: OptionalMinutesInDaySchema,
  sleep_in_bed_minutes: OptionalMinutesInDaySchema,
  sleep_start_at: OptionalTimestampSchema,
  sleep_end_at: OptionalTimestampSchema,
  resting_heart_rate_bpm: OptionalHeartRateSchema,
  hrv_sdnn_ms: Schema.optionalKey(
    Schema.NullOr(
      Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 0, maximum: 1_000 }))
    )
  ),
  heart_rate_min_bpm: OptionalHeartRateSchema,
  heart_rate_avg_bpm: OptionalHeartRateSchema,
  heart_rate_max_bpm: OptionalHeartRateSchema,
  oxygen_saturation_pct: Schema.optionalKey(
    Schema.NullOr(
      Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 0, maximum: 100 }))
    )
  ),
  respiratory_rate_bpm: Schema.optionalKey(
    Schema.NullOr(
      Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 1, maximum: 120 }))
    )
  ),
  body_mass_kg: Schema.optionalKey(
    Schema.NullOr(
      Schema.Number.check(Schema.isFinite(), Schema.isBetween({ minimum: 1, maximum: 500 }))
    )
  ),
  workouts: Schema.optionalKey(Schema.Array(HealthWorkoutSchema).check(Schema.isMaxLength(20))),
  source_updated_at: ShortIdSchema
})

export type HealthDailySummaryInput = typeof HealthDailySummaryInputSchema.Type

export const HealthSyncPayloadSchema = Schema.Struct({
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  days: Schema.Array(HealthDailySummaryInputSchema).check(Schema.isMaxLength(90)),
  synced_at: Schema.optionalKey(ShortIdSchema)
})

export type HealthSyncPayload = typeof HealthSyncPayloadSchema.Type

export const MobileHealthSyncRequestSchema = Schema.Struct({
  device_id: ShortIdSchema,
  version: Schema.Literal(1),
  enabled: Schema.Boolean,
  days: Schema.Array(HealthDailySummaryInputSchema).check(Schema.isMaxLength(90)),
  synced_at: Schema.optionalKey(ShortIdSchema)
})

export type MobileHealthSyncRequest = typeof MobileHealthSyncRequestSchema.Type

export const MobileHealthSyncResponseSchema = Schema.Struct({
  synced_days: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  last_synced_at: Schema.String
})

export type MobileHealthSyncResponse = typeof MobileHealthSyncResponseSchema.Type

export class HealthStoreError extends Schema.TaggedError<HealthStoreError>()("HealthStoreError", {
  ...storeErrorFields({
    operations: ["upsert_sync", "delete_device", "status", "list_days", "latest_day"],
    reasons: ["invalid", "conflict", "storage"]
  })
}) {}

export interface HealthDailySummaryRecord {
  readonly day: string
  readonly deviceId: string
  readonly deviceCount: number
  readonly timezone: string
  readonly steps: number | undefined
  readonly activeEnergyKcal: number | undefined
  readonly exerciseMinutes: number | undefined
  readonly distanceKm: number | undefined
  readonly flightsClimbed: number | undefined
  readonly sleepAsleepMinutes: number | undefined
  readonly sleepDeepMinutes: number | undefined
  readonly sleepRemMinutes: number | undefined
  readonly sleepCoreMinutes: number | undefined
  readonly sleepAwakeMinutes: number | undefined
  readonly sleepInBedMinutes: number | undefined
  readonly sleepStartAt: string | undefined
  readonly sleepEndAt: string | undefined
  readonly restingHeartRateBpm: number | undefined
  readonly hrvSdnnMs: number | undefined
  readonly heartRateMinBpm: number | undefined
  readonly heartRateAvgBpm: number | undefined
  readonly heartRateMaxBpm: number | undefined
  readonly oxygenSaturationPct: number | undefined
  readonly respiratoryRateBpm: number | undefined
  readonly bodyMassKg: number | undefined
  readonly workouts: ReadonlyArray<HealthWorkout>
  readonly sourceUpdatedAt: string
  readonly syncedAt: string
}

export interface HealthSyncDeviceStatus {
  readonly deviceId: string
  readonly deviceName: string | undefined
  readonly enabled: boolean
  readonly lastSyncedAt: string
  readonly earliestDay: string | undefined
  readonly latestDay: string | undefined
  readonly daysCount: number
}

export interface HealthSyncStatus {
  readonly devices: ReadonlyArray<HealthSyncDeviceStatus>
  readonly enabled: boolean
  readonly lastSyncedAt: string | undefined
  readonly earliestDay: string | undefined
  readonly latestDay: string | undefined
  readonly totalDays: number
}

export interface HealthSyncReceipt {
  readonly syncedDays: number
  readonly lastSyncedAt: string
}

export class HealthStore extends Context.Service<
  HealthStore,
  {
    readonly upsertSync: (input: {
      readonly deviceId: string
      readonly enabled: boolean
      readonly days: ReadonlyArray<HealthDailySummaryInput>
      readonly syncedAt?: string | undefined
    }) => Effect.Effect<HealthSyncReceipt, HealthStoreError>
    readonly deleteDevice: (deviceId: string) => Effect.Effect<void, HealthStoreError>
    readonly status: () => Effect.Effect<HealthSyncStatus, HealthStoreError>
    readonly listDays: (query: {
      readonly from: string
      readonly to: string
    }) => Effect.Effect<ReadonlyArray<HealthDailySummaryRecord>, HealthStoreError>
    readonly latestDay: () => Effect.Effect<string | undefined, HealthStoreError>
  }
>()("@arden-hq/server/persistence/health/HealthStore") {}
