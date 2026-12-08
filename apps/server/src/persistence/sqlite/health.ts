import { DateTime, Effect, Option, Schema } from "effect"
import type { PersistenceDeps } from "./deps.js"
import {
  HealthStore,
  HealthStoreError,
  HealthWorkoutSchema,
  type HealthDailySummaryInput,
  type HealthDailySummaryRecord,
  type HealthSyncDeviceStatus,
  type HealthWorkout
} from "../health/store.js"

const WorkoutsJsonSchema = Schema.fromJsonString(Schema.Array(HealthWorkoutSchema))
const decodeWorkoutsJson = Schema.decodeUnknownOption(WorkoutsJsonSchema)

interface HealthDayRow {
  readonly day: string
  readonly device_id: string
  readonly timezone: string
  readonly steps: number | null
  readonly active_energy_kcal: number | null
  readonly exercise_minutes: number | null
  readonly distance_km: number | null
  readonly flights_climbed: number | null
  readonly sleep_asleep_minutes: number | null
  readonly sleep_deep_minutes: number | null
  readonly sleep_rem_minutes: number | null
  readonly sleep_core_minutes: number | null
  readonly sleep_awake_minutes: number | null
  readonly sleep_in_bed_minutes: number | null
  readonly sleep_start_at: string | null
  readonly sleep_end_at: string | null
  readonly resting_heart_rate_bpm: number | null
  readonly hrv_sdnn_ms: number | null
  readonly heart_rate_min_bpm: number | null
  readonly heart_rate_avg_bpm: number | null
  readonly heart_rate_max_bpm: number | null
  readonly oxygen_saturation_pct: number | null
  readonly respiratory_rate_bpm: number | null
  readonly body_mass_kg: number | null
  readonly workouts_json: string | null
  readonly source_updated_at: string
  readonly synced_at: string
}

interface HealthSyncStateRow {
  readonly device_id: string
  readonly device_name: string | null
  readonly enabled: number
  readonly last_synced_at: string
  readonly earliest_day: string | null
  readonly latest_day: string | null
  readonly days_count: number
}

interface DeviceBoundsRow {
  readonly earliest_day: string | null
  readonly latest_day: string | null
  readonly days_count: number
}

const storageError =
  (operation: HealthStoreError["operation"], message: string) =>
  (cause: unknown): HealthStoreError =>
    cause instanceof HealthStoreError
      ? cause
      : new HealthStoreError({ operation, reason: "storage", message, cause })

const parseWorkouts = (raw: string | null): ReadonlyArray<HealthWorkout> => {
  if (raw === null || raw.trim().length === 0) return []
  return Option.getOrElse(decodeWorkoutsJson(raw), () => [])
}

const toRecord = (row: HealthDayRow, deviceCount: number): HealthDailySummaryRecord => ({
  day: row.day,
  deviceId: row.device_id,
  deviceCount,
  timezone: row.timezone,
  steps: row.steps ?? undefined,
  activeEnergyKcal: row.active_energy_kcal ?? undefined,
  exerciseMinutes: row.exercise_minutes ?? undefined,
  distanceKm: row.distance_km ?? undefined,
  flightsClimbed: row.flights_climbed ?? undefined,
  sleepAsleepMinutes: row.sleep_asleep_minutes ?? undefined,
  sleepDeepMinutes: row.sleep_deep_minutes ?? undefined,
  sleepRemMinutes: row.sleep_rem_minutes ?? undefined,
  sleepCoreMinutes: row.sleep_core_minutes ?? undefined,
  sleepAwakeMinutes: row.sleep_awake_minutes ?? undefined,
  sleepInBedMinutes: row.sleep_in_bed_minutes ?? undefined,
  sleepStartAt: row.sleep_start_at ?? undefined,
  sleepEndAt: row.sleep_end_at ?? undefined,
  restingHeartRateBpm: row.resting_heart_rate_bpm ?? undefined,
  hrvSdnnMs: row.hrv_sdnn_ms ?? undefined,
  heartRateMinBpm: row.heart_rate_min_bpm ?? undefined,
  heartRateAvgBpm: row.heart_rate_avg_bpm ?? undefined,
  heartRateMaxBpm: row.heart_rate_max_bpm ?? undefined,
  oxygenSaturationPct: row.oxygen_saturation_pct ?? undefined,
  respiratoryRateBpm: row.respiratory_rate_bpm ?? undefined,
  bodyMassKg: row.body_mass_kg ?? undefined,
  workouts: parseWorkouts(row.workouts_json),
  sourceUpdatedAt: row.source_updated_at,
  syncedAt: row.synced_at
})

const nullable = <T>(value: T | null | undefined): T | null => value ?? null

const parseTimestampMs = (value: string): number | undefined => {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const isOlderTimestamp = (candidate: string, baseline: string): boolean => {
  const candidateMs = parseTimestampMs(candidate)
  const baselineMs = parseTimestampMs(baseline)
  if (candidateMs !== undefined && baselineMs !== undefined) {
    return candidateMs < baselineMs
  }
  return candidate < baseline
}

const isOlderOrEqualTimestamp = (candidate: string, baseline: string): boolean => {
  const candidateMs = parseTimestampMs(candidate)
  const baselineMs = parseTimestampMs(baseline)
  if (candidateMs !== undefined && baselineMs !== undefined) {
    return candidateMs <= baselineMs
  }
  return candidate <= baseline
}

const latestDayUpdatedAt = (days: ReadonlyArray<HealthDailySummaryInput>): string | undefined => {
  let latest: string | undefined
  for (const day of days) {
    if (latest === undefined || isOlderTimestamp(latest, day.source_updated_at)) {
      latest = day.source_updated_at
    }
  }
  return latest
}

export const makeHealthStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): HealthStore["Service"] =>
  HealthStore.of({
    upsertSync: Effect.fn("SqliteHealthStore.upsertSync")(function* (input: {
      readonly deviceId: string
      readonly enabled: boolean
      readonly days: ReadonlyArray<HealthDailySummaryInput>
      readonly syncedAt?: string | undefined
    }) {
      const serverNow = DateTime.formatIso(yield* DateTime.now)
      if (input.syncedAt !== undefined && parseTimestampMs(input.syncedAt) === undefined) {
        return yield* new HealthStoreError({
          operation: "upsert_sync",
          reason: "invalid",
          message: "synced_at must be a valid ISO timestamp"
        })
      }
      const effectiveSyncedAt = input.syncedAt ?? serverNow
      const appliedDays = yield* writer
        .transact(
          Effect.gen(function* () {
            const [paired] = yield* writer.sql<{ readonly revoked_at: string | null }>`
              SELECT revoked_at FROM paired_devices WHERE dev = ${input.deviceId}`
            if (paired !== undefined && paired.revoked_at !== null) {
              return yield* new HealthStoreError({
                operation: "upsert_sync",
                reason: "conflict",
                message: "Apple Health sync rejected for revoked device"
              })
            }

            const [existingState] = yield* writer.sql<{
              readonly enabled: number
              readonly last_synced_at: string
            }>`
              SELECT enabled, last_synced_at
              FROM health_sync_state
              WHERE device_id = ${input.deviceId}`
            if (existingState !== undefined) {
              if (
                input.syncedAt !== undefined &&
                isOlderTimestamp(input.syncedAt, existingState.last_synced_at)
              ) {
                return yield* new HealthStoreError({
                  operation: "upsert_sync",
                  reason: "conflict",
                  message: "Stale Apple Health sync rejected because newer state is stored"
                })
              }
              if (existingState.enabled === 0 && input.enabled) {
                const candidateTimestamp = input.syncedAt ?? latestDayUpdatedAt(input.days)
                if (
                  candidateTimestamp !== undefined &&
                  isOlderOrEqualTimestamp(candidateTimestamp, existingState.last_synced_at)
                ) {
                  return yield* new HealthStoreError({
                    operation: "upsert_sync",
                    reason: "conflict",
                    message: "Stale Apple Health sync rejected after opt-out"
                  })
                }
              }
            }

            if (!input.enabled) {
              yield* writer.sql`
                DELETE FROM health_daily_summaries WHERE device_id = ${input.deviceId}`
              yield* writer.sql`
                INSERT INTO health_sync_state (
                  device_id, enabled, last_synced_at, earliest_day, latest_day, days_count
                ) VALUES (
                  ${input.deviceId}, 0, ${effectiveSyncedAt}, NULL, NULL, 0
                )
                ON CONFLICT(device_id) DO UPDATE SET
                  enabled = 0,
                  last_synced_at = excluded.last_synced_at,
                  earliest_day = NULL,
                  latest_day = NULL,
                  days_count = 0`
              return 0
            }

            let syncedCount = 0
            for (const day of input.days) {
              const [existingDay] = yield* writer.sql<{ readonly source_updated_at: string }>`
                SELECT source_updated_at
                FROM health_daily_summaries
                WHERE day = ${day.day} AND device_id = ${input.deviceId}`
              if (
                existingDay !== undefined &&
                isOlderTimestamp(day.source_updated_at, existingDay.source_updated_at)
              ) {
                continue
              }
              const workoutsJson = day.workouts === undefined ? null : JSON.stringify(day.workouts)
              yield* writer.sql`
                INSERT INTO health_daily_summaries (
                  day, device_id, timezone,
                  steps, active_energy_kcal, exercise_minutes, distance_km, flights_climbed,
                  sleep_asleep_minutes, sleep_deep_minutes, sleep_rem_minutes,
                  sleep_core_minutes, sleep_awake_minutes, sleep_in_bed_minutes,
                  sleep_start_at, sleep_end_at,
                  resting_heart_rate_bpm, hrv_sdnn_ms,
                  heart_rate_min_bpm, heart_rate_avg_bpm, heart_rate_max_bpm,
                  oxygen_saturation_pct, respiratory_rate_bpm, body_mass_kg,
                  workouts_json, source_updated_at, synced_at
                ) VALUES (
                  ${day.day}, ${input.deviceId}, ${day.timezone},
                  ${nullable(day.steps)}, ${nullable(day.active_energy_kcal)},
                  ${nullable(day.exercise_minutes)}, ${nullable(day.distance_km)},
                  ${nullable(day.flights_climbed)},
                  ${nullable(day.sleep_asleep_minutes)}, ${nullable(day.sleep_deep_minutes)},
                  ${nullable(day.sleep_rem_minutes)}, ${nullable(day.sleep_core_minutes)},
                  ${nullable(day.sleep_awake_minutes)}, ${nullable(day.sleep_in_bed_minutes)},
                  ${nullable(day.sleep_start_at)}, ${nullable(day.sleep_end_at)},
                  ${nullable(day.resting_heart_rate_bpm)}, ${nullable(day.hrv_sdnn_ms)},
                  ${nullable(day.heart_rate_min_bpm)}, ${nullable(day.heart_rate_avg_bpm)},
                  ${nullable(day.heart_rate_max_bpm)},
                  ${nullable(day.oxygen_saturation_pct)}, ${nullable(day.respiratory_rate_bpm)},
                  ${nullable(day.body_mass_kg)},
                  ${workoutsJson}, ${day.source_updated_at}, ${effectiveSyncedAt}
                )
                ON CONFLICT(day, device_id) DO UPDATE SET
                  timezone = excluded.timezone,
                  steps = COALESCE(excluded.steps, health_daily_summaries.steps),
                  active_energy_kcal = COALESCE(excluded.active_energy_kcal, health_daily_summaries.active_energy_kcal),
                  exercise_minutes = COALESCE(excluded.exercise_minutes, health_daily_summaries.exercise_minutes),
                  distance_km = COALESCE(excluded.distance_km, health_daily_summaries.distance_km),
                  flights_climbed = COALESCE(excluded.flights_climbed, health_daily_summaries.flights_climbed),
                  sleep_asleep_minutes = COALESCE(excluded.sleep_asleep_minutes, health_daily_summaries.sleep_asleep_minutes),
                  sleep_deep_minutes = COALESCE(excluded.sleep_deep_minutes, health_daily_summaries.sleep_deep_minutes),
                  sleep_rem_minutes = COALESCE(excluded.sleep_rem_minutes, health_daily_summaries.sleep_rem_minutes),
                  sleep_core_minutes = COALESCE(excluded.sleep_core_minutes, health_daily_summaries.sleep_core_minutes),
                  sleep_awake_minutes = COALESCE(excluded.sleep_awake_minutes, health_daily_summaries.sleep_awake_minutes),
                  sleep_in_bed_minutes = COALESCE(excluded.sleep_in_bed_minutes, health_daily_summaries.sleep_in_bed_minutes),
                  sleep_start_at = COALESCE(excluded.sleep_start_at, health_daily_summaries.sleep_start_at),
                  sleep_end_at = COALESCE(excluded.sleep_end_at, health_daily_summaries.sleep_end_at),
                  resting_heart_rate_bpm = COALESCE(excluded.resting_heart_rate_bpm, health_daily_summaries.resting_heart_rate_bpm),
                  hrv_sdnn_ms = COALESCE(excluded.hrv_sdnn_ms, health_daily_summaries.hrv_sdnn_ms),
                  heart_rate_min_bpm = COALESCE(excluded.heart_rate_min_bpm, health_daily_summaries.heart_rate_min_bpm),
                  heart_rate_avg_bpm = COALESCE(excluded.heart_rate_avg_bpm, health_daily_summaries.heart_rate_avg_bpm),
                  heart_rate_max_bpm = COALESCE(excluded.heart_rate_max_bpm, health_daily_summaries.heart_rate_max_bpm),
                  oxygen_saturation_pct = COALESCE(excluded.oxygen_saturation_pct, health_daily_summaries.oxygen_saturation_pct),
                  respiratory_rate_bpm = COALESCE(excluded.respiratory_rate_bpm, health_daily_summaries.respiratory_rate_bpm),
                  body_mass_kg = COALESCE(excluded.body_mass_kg, health_daily_summaries.body_mass_kg),
                  workouts_json = COALESCE(excluded.workouts_json, health_daily_summaries.workouts_json),
                  source_updated_at = excluded.source_updated_at,
                  synced_at = excluded.synced_at`
              syncedCount += 1
            }
            const [bounds] = yield* writer.sql<DeviceBoundsRow>`
              SELECT MIN(day) AS earliest_day, MAX(day) AS latest_day, COUNT(*) AS days_count
              FROM health_daily_summaries
              WHERE device_id = ${input.deviceId}`
            yield* writer.sql`
              INSERT INTO health_sync_state (
                device_id, enabled, last_synced_at, earliest_day, latest_day, days_count
              ) VALUES (
                ${input.deviceId}, 1, ${effectiveSyncedAt},
                ${bounds?.earliest_day ?? null}, ${bounds?.latest_day ?? null},
                ${bounds?.days_count ?? 0}
              )
              ON CONFLICT(device_id) DO UPDATE SET
                enabled = 1,
                last_synced_at = excluded.last_synced_at,
                earliest_day = excluded.earliest_day,
                latest_day = excluded.latest_day,
                days_count = excluded.days_count`
            return syncedCount
          })
        )
        .pipe(
          Effect.mapError(storageError("upsert_sync", "Could not save synced Apple Health data"))
        )
      return { syncedDays: appliedDays, lastSyncedAt: effectiveSyncedAt }
    }),

    deleteDevice: Effect.fn("SqliteHealthStore.deleteDevice")(function* (deviceId: string) {
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* writer.sql`DELETE FROM health_daily_summaries WHERE device_id = ${deviceId}`
            yield* writer.sql`DELETE FROM health_sync_state WHERE device_id = ${deviceId}`
          })
        )
        .pipe(
          Effect.mapError(
            storageError("delete_device", "Could not delete Apple Health device data")
          )
        )
    }),

    status: Effect.fn("SqliteHealthStore.status")(function* () {
      const rows = yield* reader<HealthSyncStateRow>`
        SELECT
          s.device_id,
          d.name AS device_name,
          s.enabled,
          s.last_synced_at,
          s.earliest_day,
          s.latest_day,
          s.days_count
        FROM health_sync_state AS s
        INNER JOIN paired_devices AS d ON d.dev = s.device_id AND d.revoked_at IS NULL
        ORDER BY s.last_synced_at DESC`.pipe(
        Effect.mapError(storageError("status", "Could not read Apple Health sync status"))
      )
      const [aggregate] = yield* reader<DeviceBoundsRow>`
        SELECT
          MIN(h.day) AS earliest_day,
          MAX(h.day) AS latest_day,
          COUNT(DISTINCT h.day) AS days_count
        FROM health_daily_summaries AS h
        INNER JOIN health_sync_state AS s ON s.device_id = h.device_id AND s.enabled = 1
        INNER JOIN paired_devices AS d ON d.dev = h.device_id AND d.revoked_at IS NULL`.pipe(
        Effect.mapError(storageError("status", "Could not read Apple Health day range"))
      )
      const devices: ReadonlyArray<HealthSyncDeviceStatus> = rows.map((row) => ({
        deviceId: row.device_id,
        deviceName: row.device_name ?? undefined,
        enabled: row.enabled === 1,
        lastSyncedAt: row.last_synced_at,
        earliestDay: row.earliest_day ?? undefined,
        latestDay: row.latest_day ?? undefined,
        daysCount: row.days_count
      }))
      return {
        devices,
        enabled: devices.some((device) => device.enabled),
        lastSyncedAt: devices[0]?.lastSyncedAt,
        earliestDay: aggregate?.earliest_day ?? undefined,
        latestDay: aggregate?.latest_day ?? undefined,
        totalDays: aggregate?.days_count ?? 0
      }
    }),

    listDays: Effect.fn("SqliteHealthStore.listDays")(function* (query: {
      readonly from: string
      readonly to: string
    }) {
      const rows = yield* reader<HealthDayRow>`
        SELECT
          h.day, h.device_id, h.timezone,
          h.steps, h.active_energy_kcal, h.exercise_minutes, h.distance_km, h.flights_climbed,
          h.sleep_asleep_minutes, h.sleep_deep_minutes, h.sleep_rem_minutes,
          h.sleep_core_minutes, h.sleep_awake_minutes, h.sleep_in_bed_minutes,
          h.sleep_start_at, h.sleep_end_at,
          h.resting_heart_rate_bpm, h.hrv_sdnn_ms,
          h.heart_rate_min_bpm, h.heart_rate_avg_bpm, h.heart_rate_max_bpm,
          h.oxygen_saturation_pct, h.respiratory_rate_bpm, h.body_mass_kg,
          h.workouts_json, h.source_updated_at, h.synced_at
        FROM health_daily_summaries AS h
        INNER JOIN health_sync_state AS s ON s.device_id = h.device_id AND s.enabled = 1
        INNER JOIN paired_devices AS d ON d.dev = h.device_id AND d.revoked_at IS NULL
        WHERE h.day >= ${query.from} AND h.day <= ${query.to}
        ORDER BY h.day ASC, h.source_updated_at DESC, h.synced_at DESC`.pipe(
        Effect.mapError(storageError("list_days", "Could not read Apple Health daily summaries"))
      )
      const byDay = new Map<string, { readonly row: HealthDayRow; count: number }>()
      for (const row of rows) {
        const existing = byDay.get(row.day)
        if (existing === undefined) {
          byDay.set(row.day, { row, count: 1 })
        } else {
          existing.count += 1
        }
      }
      return [...byDay.values()].map(({ row, count }) => toRecord(row, count))
    }),

    latestDay: Effect.fn("SqliteHealthStore.latestDay")(function* () {
      const [row] = yield* reader<{ readonly latest_day: string | null }>`
        SELECT MAX(h.day) AS latest_day
        FROM health_daily_summaries AS h
        INNER JOIN health_sync_state AS s ON s.device_id = h.device_id AND s.enabled = 1
        INNER JOIN paired_devices AS d ON d.dev = h.device_id AND d.revoked_at IS NULL`.pipe(
        Effect.mapError(storageError("latest_day", "Could not read latest Apple Health day"))
      )
      return row?.latest_day ?? undefined
    })
  })
