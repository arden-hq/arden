import type { Migration } from "./index.js"

export const HEALTH_DAILY_SUMMARIES_TABLE = `CREATE TABLE health_daily_summaries (
      day TEXT NOT NULL CHECK(length(day) = 10),
      device_id TEXT NOT NULL CHECK(length(device_id) BETWEEN 1 AND 64),
      timezone TEXT NOT NULL CHECK(length(timezone) BETWEEN 1 AND 64),
      steps INTEGER CHECK(steps IS NULL OR steps >= 0),
      active_energy_kcal REAL CHECK(active_energy_kcal IS NULL OR active_energy_kcal >= 0),
      exercise_minutes REAL CHECK(exercise_minutes IS NULL OR exercise_minutes >= 0),
      distance_km REAL CHECK(distance_km IS NULL OR distance_km >= 0),
      flights_climbed INTEGER CHECK(flights_climbed IS NULL OR flights_climbed >= 0),
      sleep_asleep_minutes REAL CHECK(sleep_asleep_minutes IS NULL OR sleep_asleep_minutes BETWEEN 0 AND 1440),
      sleep_deep_minutes REAL CHECK(sleep_deep_minutes IS NULL OR sleep_deep_minutes BETWEEN 0 AND 1440),
      sleep_rem_minutes REAL CHECK(sleep_rem_minutes IS NULL OR sleep_rem_minutes BETWEEN 0 AND 1440),
      sleep_core_minutes REAL CHECK(sleep_core_minutes IS NULL OR sleep_core_minutes BETWEEN 0 AND 1440),
      sleep_awake_minutes REAL CHECK(sleep_awake_minutes IS NULL OR sleep_awake_minutes BETWEEN 0 AND 1440),
      sleep_in_bed_minutes REAL CHECK(sleep_in_bed_minutes IS NULL OR sleep_in_bed_minutes BETWEEN 0 AND 1440),
      sleep_start_at TEXT,
      sleep_end_at TEXT,
      resting_heart_rate_bpm REAL CHECK(resting_heart_rate_bpm IS NULL OR resting_heart_rate_bpm BETWEEN 20 AND 250),
      hrv_sdnn_ms REAL CHECK(hrv_sdnn_ms IS NULL OR hrv_sdnn_ms BETWEEN 0 AND 1000),
      heart_rate_min_bpm REAL CHECK(heart_rate_min_bpm IS NULL OR heart_rate_min_bpm BETWEEN 20 AND 250),
      heart_rate_avg_bpm REAL CHECK(heart_rate_avg_bpm IS NULL OR heart_rate_avg_bpm BETWEEN 20 AND 250),
      heart_rate_max_bpm REAL CHECK(heart_rate_max_bpm IS NULL OR heart_rate_max_bpm BETWEEN 20 AND 250),
      oxygen_saturation_pct REAL CHECK(oxygen_saturation_pct IS NULL OR oxygen_saturation_pct BETWEEN 0 AND 100),
      respiratory_rate_bpm REAL CHECK(respiratory_rate_bpm IS NULL OR respiratory_rate_bpm BETWEEN 1 AND 120),
      body_mass_kg REAL CHECK(body_mass_kg IS NULL OR body_mass_kg BETWEEN 1 AND 500),
      workouts_json TEXT CHECK(workouts_json IS NULL OR json_valid(workouts_json)),
      source_updated_at TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      PRIMARY KEY (day, device_id)
    )`

export const HEALTH_DAILY_SUMMARIES_DAY_INDEX =
  "CREATE INDEX health_daily_summaries_day ON health_daily_summaries(day DESC)"

export const HEALTH_SYNC_STATE_TABLE = `CREATE TABLE health_sync_state (
      device_id TEXT PRIMARY KEY CHECK(length(device_id) BETWEEN 1 AND 64),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      last_synced_at TEXT NOT NULL,
      earliest_day TEXT,
      latest_day TEXT,
      days_count INTEGER NOT NULL DEFAULT 0 CHECK(days_count >= 0)
    )`

export const healthDailySummaries: Migration = {
  version: 226,
  name: "health_daily_summaries",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    database.exec(HEALTH_DAILY_SUMMARIES_TABLE)
    database.exec(HEALTH_DAILY_SUMMARIES_DAY_INDEX)
    database.exec(HEALTH_SYNC_STATE_TABLE)
  }
}
