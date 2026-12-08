import { ToolExecutionError } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import {
  HealthStore,
  isValidCalendarDay,
  type HealthDailySummaryRecord,
  type HealthSyncStatus
} from "../persistence/health/store.js"
import { currentMillis } from "../runtime/clock.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { defaultInt, EMPTY_PARAMS, params, readToolMeta, runTool } from "./tool-kit.js"

const MAX_SUMMARY_SPAN_DAYS = 90
const STALE_SYNC_MS = 24 * 60 * 60 * 1_000
const MS_PER_DAY = 24 * 60 * 60 * 1_000

const METRIC_CATEGORIES = [
  "steps",
  "energy",
  "exercise",
  "distance",
  "sleep",
  "heart",
  "body",
  "workouts"
] as const

type HealthMetricCategory = (typeof METRIC_CATEGORIES)[number]

const TREND_METRICS = [
  "steps",
  "active_energy_kcal",
  "exercise_minutes",
  "distance_km",
  "sleep_asleep_minutes",
  "resting_heart_rate_bpm",
  "hrv_sdnn_ms",
  "body_mass_kg"
] as const

type HealthTrendMetric = (typeof TREND_METRICS)[number]

const TREND_METRIC_META: Record<
  HealthTrendMetric,
  {
    readonly label: string
    readonly unit: string
    readonly read: (record: HealthDailySummaryRecord) => number | undefined
  }
> = {
  steps: { label: "Steps", unit: "steps", read: (r) => r.steps },
  active_energy_kcal: { label: "Active energy", unit: "kcal", read: (r) => r.activeEnergyKcal },
  exercise_minutes: { label: "Exercise time", unit: "min", read: (r) => r.exerciseMinutes },
  distance_km: { label: "Distance", unit: "km", read: (r) => r.distanceKm },
  sleep_asleep_minutes: { label: "Sleep", unit: "min", read: (r) => r.sleepAsleepMinutes },
  resting_heart_rate_bpm: {
    label: "Resting heart rate",
    unit: "bpm",
    read: (r) => r.restingHeartRateBpm
  },
  hrv_sdnn_ms: { label: "HRV (SDNN)", unit: "ms", read: (r) => r.hrvSdnnMs },
  body_mass_kg: { label: "Body mass", unit: "kg", read: (r) => r.bodyMassKg }
}

const DayStringSchema = Schema.String.check(
  Schema.isMinLength(10),
  Schema.isMaxLength(10),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)
)

const formatLocalDay = (epochMillis: number, timeZone?: string): string => {
  const parts = new Intl.DateTimeFormat("en-US", {
    calendar: "gregory",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(timeZone === undefined ? {} : { timeZone })
  }).formatToParts(new Date(epochMillis))
  const year = parts.find((part) => part.type === "year")?.value ?? "1970"
  const month = parts.find((part) => part.type === "month")?.value ?? "01"
  const day = parts.find((part) => part.type === "day")?.value ?? "01"
  return `${year.padStart(4, "0")}-${month}-${day}`
}

const parseUtcDayMs = (day: string): number => {
  const [year, month, date] = day.split("-").map(Number)
  return Date.UTC(year ?? 1970, (month ?? 1) - 1, date ?? 1)
}

const formatUtcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

const shiftDay = (day: string, deltaDays: number): string =>
  formatUtcDay(parseUtcDayMs(day) + deltaDays * MS_PER_DAY)

const inclusiveSpanDays = (from: string, to: string): number =>
  Math.floor((parseUtcDayMs(to) - parseUtcDayMs(from)) / MS_PER_DAY) + 1

const assertCalendarDay = (value: string, field: string): string => {
  if (!isValidCalendarDay(value)) {
    throw new ToolExecutionError(
      `${field} must be a valid YYYY-MM-DD calendar date (received ${JSON.stringify(value)}).`
    )
  }
  return value
}

const round = (value: number, digits = 1): number => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

const average = (values: ReadonlyArray<number>): number | undefined => {
  if (values.length === 0) return undefined
  const total = values.reduce((sum, item) => sum + item, 0)
  return round(total / values.length)
}

const isStaleSync = (lastSyncedAt: string | undefined, nowMillis: number): boolean => {
  if (lastSyncedAt === undefined) return false
  const parsed = Date.parse(lastSyncedAt)
  return Number.isFinite(parsed) && nowMillis - parsed > STALE_SYNC_MS
}

const renderStatusMarkdown = (status: HealthSyncStatus, nowMillis: number): string => {
  if (status.devices.length === 0) {
    return [
      "# Apple Health status",
      "",
      "Apple Health has not synced from an iPhone yet.",
      "To enable it, open the Arden iOS app -> Settings -> Apple Health and turn on syncing."
    ].join("\n")
  }
  const lines = [
    "# Apple Health status",
    "",
    `- Syncing enabled: ${status.enabled ? "yes" : "no"}`,
    `- Last synced: ${status.lastSyncedAt ?? "never"}`,
    `- Days stored: ${status.totalDays}`,
    ...(status.earliestDay !== undefined && status.latestDay !== undefined
      ? [`- Date coverage: ${status.earliestDay} to ${status.latestDay}`]
      : []),
    ...(isStaleSync(status.lastSyncedAt, nowMillis)
      ? ["- Notice: Last sync is more than 24 hours old. Open the Arden iOS app to refresh."]
      : []),
    "",
    "## Devices",
    ...status.devices.map(
      (device) =>
        `- ${device.deviceName ?? device.deviceId}: ${device.enabled ? "enabled" : "paused"}, ${device.daysCount} day(s), last synced ${device.lastSyncedAt}`
    )
  ]
  return lines.join("\n")
}

const buildDaySummaryData = (
  record: HealthDailySummaryRecord,
  selected: ReadonlySet<HealthMetricCategory>
): Record<string, Schema.Json> => {
  const row: Record<string, Schema.Json> = {
    day: record.day,
    timezone: record.timezone,
    source_updated_at: record.sourceUpdatedAt,
    ...(record.deviceCount > 1 ? { device_count: record.deviceCount } : {})
  }
  if (selected.has("steps")) {
    if (record.steps !== undefined) row["steps"] = record.steps
    if (record.flightsClimbed !== undefined) row["flights_climbed"] = record.flightsClimbed
  }
  if (selected.has("energy") && record.activeEnergyKcal !== undefined)
    row["active_energy_kcal"] = round(record.activeEnergyKcal)
  if (selected.has("exercise") && record.exerciseMinutes !== undefined)
    row["exercise_minutes"] = round(record.exerciseMinutes)
  if (selected.has("distance") && record.distanceKm !== undefined)
    row["distance_km"] = round(record.distanceKm, 2)
  if (selected.has("sleep")) {
    if (record.sleepAsleepMinutes !== undefined)
      row["sleep_asleep_minutes"] = round(record.sleepAsleepMinutes)
    if (record.sleepDeepMinutes !== undefined)
      row["sleep_deep_minutes"] = round(record.sleepDeepMinutes)
    if (record.sleepRemMinutes !== undefined)
      row["sleep_rem_minutes"] = round(record.sleepRemMinutes)
    if (record.sleepCoreMinutes !== undefined)
      row["sleep_core_minutes"] = round(record.sleepCoreMinutes)
    if (record.sleepAwakeMinutes !== undefined)
      row["sleep_awake_minutes"] = round(record.sleepAwakeMinutes)
    if (record.sleepInBedMinutes !== undefined)
      row["sleep_in_bed_minutes"] = round(record.sleepInBedMinutes)
    if (record.sleepStartAt !== undefined) row["sleep_start_at"] = record.sleepStartAt
    if (record.sleepEndAt !== undefined) row["sleep_end_at"] = record.sleepEndAt
  }
  if (selected.has("heart")) {
    if (record.restingHeartRateBpm !== undefined)
      row["resting_heart_rate_bpm"] = round(record.restingHeartRateBpm)
    if (record.hrvSdnnMs !== undefined) row["hrv_sdnn_ms"] = round(record.hrvSdnnMs)
    if (record.heartRateMinBpm !== undefined)
      row["heart_rate_min_bpm"] = round(record.heartRateMinBpm)
    if (record.heartRateAvgBpm !== undefined)
      row["heart_rate_avg_bpm"] = round(record.heartRateAvgBpm)
    if (record.heartRateMaxBpm !== undefined)
      row["heart_rate_max_bpm"] = round(record.heartRateMaxBpm)
    if (record.oxygenSaturationPct !== undefined)
      row["oxygen_saturation_pct"] = round(record.oxygenSaturationPct)
    if (record.respiratoryRateBpm !== undefined)
      row["respiratory_rate_bpm"] = round(record.respiratoryRateBpm)
  }
  if (selected.has("body") && record.bodyMassKg !== undefined)
    row["body_mass_kg"] = round(record.bodyMassKg)
  if (selected.has("workouts") && record.workouts.length > 0) {
    row["workouts"] = record.workouts.map((workout) => ({
      activity_type: workout.activity_type,
      duration_min: round(workout.duration_min),
      ...(workout.energy_kcal === undefined ? {} : { energy_kcal: workout.energy_kcal }),
      ...(workout.distance_km === undefined ? {} : { distance_km: workout.distance_km }),
      start_at: workout.start_at,
      end_at: workout.end_at
    }))
  }
  return row
}

const formatDayLine = (
  record: HealthDailySummaryRecord,
  selected: ReadonlySet<HealthMetricCategory>
): string => {
  const parts: string[] = []
  if (selected.has("steps") && record.steps !== undefined) parts.push(`${record.steps} steps`)
  if (selected.has("energy") && record.activeEnergyKcal !== undefined)
    parts.push(`${round(record.activeEnergyKcal)} kcal`)
  if (selected.has("exercise") && record.exerciseMinutes !== undefined)
    parts.push(`${round(record.exerciseMinutes)} min exercise`)
  if (selected.has("distance") && record.distanceKm !== undefined)
    parts.push(`${round(record.distanceKm, 2)} km`)
  if (selected.has("sleep") && record.sleepAsleepMinutes !== undefined)
    parts.push(`${round(record.sleepAsleepMinutes / 60, 1)}h sleep`)
  if (selected.has("heart")) {
    if (record.restingHeartRateBpm !== undefined)
      parts.push(`RHR ${round(record.restingHeartRateBpm)} bpm`)
    if (record.hrvSdnnMs !== undefined) parts.push(`HRV ${round(record.hrvSdnnMs)} ms`)
  }
  if (selected.has("body") && record.bodyMassKg !== undefined)
    parts.push(`${round(record.bodyMassKg)} kg`)
  if (selected.has("workouts") && record.workouts.length > 0)
    parts.push(
      `${record.workouts.length} workout(s): ${record.workouts.map((w) => `${w.activity_type} (${round(w.duration_min)} min)`).join(", ")}`
    )
  const suffix = record.deviceCount > 1 ? ` [${record.deviceCount} devices; newest used]` : ""
  return `- ${record.day}: ${parts.length > 0 ? parts.join(", ") : "no matching metrics"}${suffix}`
}

const summarizeWindow = (
  records: ReadonlyArray<HealthDailySummaryRecord>,
  read: (record: HealthDailySummaryRecord) => number | undefined
) => {
  const points = records.flatMap((record) => {
    const value = read(record)
    return value === undefined ? [] : [{ day: record.day, value }]
  })
  const [first] = points
  if (first === undefined) return undefined
  let min = first
  let max = first
  let total = 0
  for (const point of points) {
    total += point.value
    if (point.value < min.value) min = point
    if (point.value > max.value) max = point
  }
  return {
    daysWithData: points.length,
    average: round(total / points.length, 2),
    min: { day: min.day, value: round(min.value, 2) },
    max: { day: max.day, value: round(max.value, 2) }
  }
}

export const makeHealthTools = (
  health: HealthStore["Service"],
  options?: {
    readonly now?: () => number
    readonly timeZone?: string
  }
): ReadonlyArray<ServerTool> => {
  const now = options?.now ?? currentMillis
  const todayLocalDay = (): string => formatLocalDay(now(), options?.timeZone)
  const statusTool = defineServerTool({
    name: "health_status",
    summary: "Checks whether Apple Health is syncing from iPhone.",
    discovery: { group: "health" },
    description:
      "Check Apple Health sync status from paired iPhones, including enabled state, last sync timestamp, and date range stored locally.",
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      display_name: "Check Apple Health status",
      source: "_health",
      destructive: false,
      default_approval: "approve",
      scopes: ["all", "space", "agent_research"],
      approval_preview: "Check whether Apple Health is syncing from iPhone."
    }),
    execute: async (_input, ctx) => {
      const status = await runTool(health.status(), ctx.signal, "Apple Health status not read")
      const nowMillis = now()
      const stale = isStaleSync(status.lastSyncedAt, nowMillis)
      return {
        result: renderStatusMarkdown(status, nowMillis),
        preview:
          status.devices.length === 0
            ? "Apple Health has not synced yet."
            : `Apple Health: ${status.totalDays} day(s) synced.`,
        data: {
          enabled: status.enabled,
          stale,
          last_synced_at: status.lastSyncedAt ?? null,
          earliest_day: status.earliestDay ?? null,
          latest_day: status.latestDay ?? null,
          total_days: status.totalDays,
          devices: status.devices.map((device) => ({
            device_id: device.deviceId,
            device_name: device.deviceName ?? null,
            enabled: device.enabled,
            last_synced_at: device.lastSyncedAt,
            earliest_day: device.earliestDay ?? null,
            latest_day: device.latestDay ?? null,
            days_count: device.daysCount
          }))
        }
      }
    }
  })

  const summaryTool = defineServerTool({
    name: "health_summary",
    summary: "Reads daily Apple Health summaries for a date range.",
    discovery: { group: "health" },
    description:
      "Read daily Apple Health rollups (activity, sleep, heart metrics, body mass, and workouts) synced from iPhone for a date range up to 90 days.",
    parameters: params({
      from: Schema.optionalKey(
        DayStringSchema.annotate({
          description: "Start date inclusive as YYYY-MM-DD. Defaults to 6 days before to."
        })
      ),
      to: Schema.optionalKey(
        DayStringSchema.annotate({
          description: "End date inclusive as YYYY-MM-DD. Defaults to today."
        })
      ),
      metrics: Schema.optionalKey(
        Schema.Array(Schema.Literals(METRIC_CATEGORIES)).annotate({
          description:
            "Metric categories to include (steps, energy, exercise, distance, sleep, heart, body, workouts). Omit for all."
        })
      )
    }),
    metadata: readToolMeta({
      display_name: "Read Apple Health summary",
      source: "_health",
      destructive: false,
      default_approval: "approve",
      scopes: ["all", "space", "agent_research"],
      approval_preview: "Read synced daily Apple Health summaries."
    }),
    execute: async (input, ctx) => {
      const to = input.to === undefined ? todayLocalDay() : assertCalendarDay(input.to, "to")
      const from =
        input.from === undefined ? shiftDay(to, -6) : assertCalendarDay(input.from, "from")
      if (from > to) {
        throw new ToolExecutionError(
          `from (${from}) must be on or before to (${to}). Pass a valid date range.`
        )
      }
      const span = inclusiveSpanDays(from, to)
      if (span > MAX_SUMMARY_SPAN_DAYS) {
        throw new ToolExecutionError(
          `Date range spans ${span} days, which exceeds the ${MAX_SUMMARY_SPAN_DAYS}-day limit. Narrow from and to to at most ${MAX_SUMMARY_SPAN_DAYS} days.`
        )
      }
      const selected = new Set<HealthMetricCategory>(
        input.metrics === undefined || input.metrics.length === 0
          ? METRIC_CATEGORIES
          : input.metrics
      )
      const [status, days] = await Promise.all([
        runTool(health.status(), ctx.signal, "Apple Health status not read"),
        runTool(health.listDays({ from, to }), ctx.signal, "Apple Health summaries not read")
      ])
      const missingDays = Math.max(0, span - days.length)
      const stale = isStaleSync(status.lastSyncedAt, now())
      const stepValues = days.flatMap((d) => (d.steps === undefined ? [] : [d.steps]))
      const energyValues = days.flatMap((d) =>
        d.activeEnergyKcal === undefined ? [] : [d.activeEnergyKcal]
      )
      const sleepValues = days.flatMap((d) =>
        d.sleepAsleepMinutes === undefined ? [] : [d.sleepAsleepMinutes]
      )
      const rhrValues = days.flatMap((d) =>
        d.restingHeartRateBpm === undefined ? [] : [d.restingHeartRateBpm]
      )
      const hrvValues = days.flatMap((d) => (d.hrvSdnnMs === undefined ? [] : [d.hrvSdnnMs]))
      const totals: Record<string, Schema.Json> = {
        ...(selected.has("steps") && stepValues.length > 0
          ? {
              steps_total: stepValues.reduce((sum, n) => sum + n, 0),
              steps_avg: average(stepValues) ?? null
            }
          : {}),
        ...(selected.has("energy") && energyValues.length > 0
          ? {
              active_energy_kcal_total: round(energyValues.reduce((sum, n) => sum + n, 0)),
              active_energy_kcal_avg: average(energyValues) ?? null
            }
          : {}),
        ...(selected.has("sleep") && sleepValues.length > 0
          ? { sleep_asleep_minutes_avg: average(sleepValues) ?? null }
          : {}),
        ...(selected.has("heart") && rhrValues.length > 0
          ? { resting_heart_rate_bpm_avg: average(rhrValues) ?? null }
          : {}),
        ...(selected.has("heart") && hrvValues.length > 0
          ? { hrv_sdnn_ms_avg: average(hrvValues) ?? null }
          : {})
      }
      const lines = [
        `# Apple Health summary (${from} to ${to})`,
        "",
        `- Days with data: ${days.length} of ${span} (${missingDays} missing)`,
        `- Last synced: ${status.lastSyncedAt ?? "never"}`,
        ...(stale
          ? [
              "- Warning: Apple Health sync is more than 24 hours old; recent days may be incomplete."
            ]
          : []),
        "",
        ...(days.length === 0
          ? ["No synced Apple Health records found in this date range."]
          : days.map((record) => formatDayLine(record, selected)))
      ]
      return {
        result: lines.join("\n"),
        preview: `Apple Health summary: ${days.length}/${span} day(s) from ${from} to ${to}.`,
        data: {
          from,
          to,
          span_days: span,
          days_with_data: days.length,
          missing_days: missingDays,
          last_synced_at: status.lastSyncedAt ?? null,
          stale,
          aggregates: totals,
          days: days.map((record) => buildDaySummaryData(record, selected))
        }
      }
    }
  })

  const trendsTool = defineServerTool({
    name: "health_trends",
    summary: "Compares an Apple Health metric over recent days.",
    discovery: { group: "health" },
    description:
      "Analyze a single Apple Health metric over a recent window (7 to 90 days) and compare its average against the immediately preceding window of the same length.",
    parameters: params({
      metric: Schema.Literals(TREND_METRICS).annotate({
        description:
          "Metric to analyze: steps, active_energy_kcal, exercise_minutes, distance_km, sleep_asleep_minutes, resting_heart_rate_bpm, hrv_sdnn_ms, or body_mass_kg."
      }),
      days: defaultInt("Number of recent days to analyze (7 to 90). Defaults to 14.", 14, {
        min: 7,
        max: 90
      }),
      end_day: Schema.optionalKey(
        DayStringSchema.annotate({
          description: "Last day of the window as YYYY-MM-DD. Defaults to the latest synced day."
        })
      )
    }),
    metadata: readToolMeta({
      display_name: "Check Apple Health trends",
      source: "_health",
      destructive: false,
      default_approval: "approve",
      scopes: ["all", "space", "agent_research"],
      approval_preview: "Compare an Apple Health metric over recent days."
    }),
    execute: async (input, ctx) => {
      const meta = TREND_METRIC_META[input.metric]
      const [status, latestSyncedDay] = await Promise.all([
        runTool(health.status(), ctx.signal, "Apple Health status not read"),
        input.end_day === undefined
          ? runTool(health.latestDay(), ctx.signal, "Apple Health latest day not read")
          : Promise.resolve(undefined)
      ])
      const endDay =
        input.end_day !== undefined
          ? assertCalendarDay(input.end_day, "end_day")
          : (latestSyncedDay ?? todayLocalDay())
      const currentFrom = shiftDay(endDay, -(input.days - 1))
      const previousTo = shiftDay(currentFrom, -1)
      const previousFrom = shiftDay(previousTo, -(input.days - 1))

      const [currentRecords, previousRecords] = await Promise.all([
        runTool(
          health.listDays({ from: currentFrom, to: endDay }),
          ctx.signal,
          "Apple Health current window not read"
        ),
        runTool(
          health.listDays({ from: previousFrom, to: previousTo }),
          ctx.signal,
          "Apple Health previous window not read"
        )
      ])

      const currentSummary = summarizeWindow(currentRecords, meta.read)
      const previousSummary = summarizeWindow(previousRecords, meta.read)
      const deltaPercent =
        currentSummary !== undefined &&
        previousSummary !== undefined &&
        previousSummary.average !== 0
          ? round(
              ((currentSummary.average - previousSummary.average) / previousSummary.average) * 100,
              1
            )
          : undefined
      const stale = isStaleSync(status.lastSyncedAt, now())
      const lines = [
        `# Apple Health trend: ${meta.label}`,
        "",
        `- Current window: ${currentFrom} to ${endDay} (${currentSummary?.daysWithData ?? 0} of ${input.days} days with data)`,
        ...(currentSummary === undefined
          ? ["- Current window stats: no data"]
          : [
              `- Current average: ${currentSummary.average} ${meta.unit}`,
              `- Current min: ${currentSummary.min.value} ${meta.unit} (${currentSummary.min.day})`,
              `- Current max: ${currentSummary.max.value} ${meta.unit} (${currentSummary.max.day})`
            ]),
        `- Previous window: ${previousFrom} to ${previousTo} (${previousSummary?.daysWithData ?? 0} of ${input.days} days with data)`,
        ...(previousSummary === undefined
          ? ["- Previous average: no data"]
          : [`- Previous average: ${previousSummary.average} ${meta.unit}`]),
        ...(deltaPercent === undefined
          ? []
          : [
              `- Change vs previous window: ${deltaPercent > 0 ? `+${deltaPercent}` : deltaPercent}%`
            ]),
        `- Last synced: ${status.lastSyncedAt ?? "never"}`,
        ...(stale ? ["- Warning: Apple Health sync is more than 24 hours old."] : [])
      ]
      return {
        result: lines.join("\n"),
        preview:
          currentSummary === undefined
            ? `No ${meta.label} data from ${currentFrom} to ${endDay}.`
            : `${meta.label}: avg ${currentSummary.average} ${meta.unit} (${currentFrom} to ${endDay}).`,
        data: {
          metric: input.metric,
          label: meta.label,
          unit: meta.unit,
          window_days: input.days,
          last_synced_at: status.lastSyncedAt ?? null,
          stale,
          current: {
            from: currentFrom,
            to: endDay,
            days_with_data: currentSummary?.daysWithData ?? 0,
            missing_days: input.days - (currentSummary?.daysWithData ?? 0),
            average: currentSummary?.average ?? null,
            min: currentSummary?.min ?? null,
            max: currentSummary?.max ?? null
          },
          previous: {
            from: previousFrom,
            to: previousTo,
            days_with_data: previousSummary?.daysWithData ?? 0,
            missing_days: input.days - (previousSummary?.daysWithData ?? 0),
            average: previousSummary?.average ?? null
          },
          delta_percent: deltaPercent ?? null
        }
      }
    }
  })

  return [statusTool, summaryTool, trendsTool]
}

export const healthTools = Effect.gen(function* () {
  const health = yield* HealthStore
  return makeHealthTools(health)
})
