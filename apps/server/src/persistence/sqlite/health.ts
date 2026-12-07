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

export const makeHealthStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): HealthStore["Service"] =>
  HealthStore.of({
    upsertSync: Effect.fn("SqliteHealthStore.upsertSync")(function* (input: {
      readonly deviceId: string
      readonly enabled: boolean
      readonly days: ReadonlyArray<HealthDailySummaryInput>
    }) {
      const now = DateTime.formatIso(yield* DateTime.now)
      const enabledFlag = input.enabled ? 1 : 0
      yield* writer
        .transact(
          Effect.gen(function* () {
            for (const day of input.days) {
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
                  ${workoutsJson}, ${day.source_updated_at}, ${now}
                )
                ON CONFLICT(day, device_id) DO UPDATE SET
                  timezone = excluded.timezone,
                  steps = excluded.steps,
                  active_energy_kcal = excluded.active_energy_kcal,
                  exercise_minutes = excluded.exercise_minutes,
                  distance_km = excluded.distance_km,
                  flights_climbed = excluded.flights_climbed,
                  sleep_asleep_minutes = excluded.sleep_asleep_minutes,
                  sleep_deep_minutes = excluded.sleep_deep_minutes,
                  sleep_rem_minutes = excluded.sleep_rem_minutes,
                  sleep_core_minutes = excluded.sleep_core_minutes,
                  sleep_awake_minutes = excluded.sleep_awake_minutes,
                  sleep_in_bed_minutes = excluded.sleep_in_bed_minutes,
                  sleep_start_at = excluded.sleep_start_at,
                  sleep_end_at = excluded.sleep_end_at,
                  resting_heart_rate_bpm = excluded.resting_heart_rate_bpm,
                  hrv_sdnn_ms = excluded.hrv_sdnn_ms,
                  heart_rate_min_bpm = excluded.heart_rate_min_bpm,
                  heart_rate_avg_bpm = excluded.heart_rate_avg_bpm,
                  heart_rate_max_bpm = excluded.heart_rate_max_bpm,
                  oxygen_saturation_pct = excluded.oxygen_saturation_pct,
                  respiratory_rate_bpm = excluded.respiratory_rate_bpm,
                  body_mass_kg = excluded.body_mass_kg,
                  workouts_json = excluded.workouts_json,
                  source_updated_at = excluded.source_updated_at,
                  synced_at = excluded.synced_at`
            }
            const [bounds] = yield* writer.sql<DeviceBoundsRow>`
              SELECT MIN(day) AS earliest_day, MAX(day) AS latest_day, COUNT(*) AS days_count
              FROM health_daily_summaries
              WHERE device_id = ${input.deviceId}`
            yield* writer.sql`
              INSERT INTO health_sync_state (
                device_id, enabled, last_synced_at, earliest_day, latest_day, days_count
              ) VALUES (
                ${input.deviceId}, ${enabledFlag}, ${now},
                ${bounds?.earliest_day ?? null}, ${bounds?.latest_day ?? null},
                ${bounds?.days_count ?? 0}
              )
              ON CONFLICT(device_id) DO UPDATE SET
                enabled = excluded.enabled,
                last_synced_at = excluded.last_synced_at,
                earliest_day = excluded.earliest_day,
                latest_day = excluded.latest_day,
                days_count = excluded.days_count`
          })
        )
        .pipe(
          Effect.mapError(storageError("upsert_sync", "Could not save synced Apple Health data"))
        )
      return { syncedDays: input.days.length, lastSyncedAt: now }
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
        LEFT JOIN paired_devices AS d ON d.dev = s.device_id
        ORDER BY s.last_synced_at DESC`.pipe(
        Effect.mapError(storageError("status", "Could not read Apple Health sync status"))
      )
      const [aggregate] = yield* reader<DeviceBoundsRow>`
        SELECT MIN(day) AS earliest_day, MAX(day) AS latest_day, COUNT(DISTINCT day) AS days_count
        FROM health_daily_summaries`.pipe(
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
          day, device_id, timezone,
          steps, active_energy_kcal, exercise_minutes, distance_km, flights_climbed,
          sleep_asleep_minutes, sleep_deep_minutes, sleep_rem_minutes,
          sleep_core_minutes, sleep_awake_minutes, sleep_in_bed_minutes,
          sleep_start_at, sleep_end_at,
          resting_heart_rate_bpm, hrv_sdnn_ms,
          heart_rate_min_bpm, heart_rate_avg_bpm, heart_rate_max_bpm,
          oxygen_saturation_pct, respiratory_rate_bpm, body_mass_kg,
          workouts_json, source_updated_at, synced_at
        FROM health_daily_summaries
        WHERE day >= ${query.from} AND day <= ${query.to}
        ORDER BY day ASC, source_updated_at DESC, synced_at DESC`.pipe(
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
        SELECT MAX(day) AS latest_day FROM health_daily_summaries`.pipe(
        Effect.mapError(storageError("latest_day", "Could not read latest Apple Health day"))
      )
      return row?.latest_day ?? undefined
    })
  })
