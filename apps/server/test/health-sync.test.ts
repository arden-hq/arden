import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import {
  APP_MESSAGE_TAG,
  COMMAND_ACK_STATE,
  COMMAND_KIND,
  type MacMessage
} from "@arden-hq/relay-protocol"
import { ToolExecutionError, type ToolContext } from "@arden-hq/loop"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { HealthStore, type HealthDailySummaryInput } from "../src/persistence/health/store.js"
import { LATEST_SCHEMA_VERSION } from "../src/persistence/migrations/index.js"
import { RelayStore } from "../src/persistence/relay/store.js"
import { PhoneSession } from "../src/relay/phone.js"
import { relayLoopback } from "../src/relay/service.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { makeHealthTools } from "../src/tools/health.js"
import type { ServerRunContext } from "../src/tools/run-context.js"
import { openTurn } from "./fixtures/work-arrivals.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { present, serverRunContext } from "./kit.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const makeDay = (
  day: string,
  overrides: Partial<HealthDailySummaryInput> = {}
): HealthDailySummaryInput => ({
  day,
  timezone: "America/Los_Angeles",
  steps: 8_000,
  active_energy_kcal: 500,
  exercise_minutes: 35,
  distance_km: 6.2,
  flights_climbed: 8,
  sleep_asleep_minutes: 450,
  sleep_deep_minutes: 90,
  sleep_rem_minutes: 105,
  sleep_core_minutes: 255,
  sleep_awake_minutes: 20,
  sleep_in_bed_minutes: 480,
  sleep_start_at: `${day}T06:30:00Z`,
  sleep_end_at: `${day}T14:30:00Z`,
  resting_heart_rate_bpm: 56,
  hrv_sdnn_ms: 48,
  heart_rate_min_bpm: 48,
  heart_rate_avg_bpm: 68,
  heart_rate_max_bpm: 142,
  oxygen_saturation_pct: 98,
  respiratory_rate_bpm: 14,
  body_mass_kg: 72.5,
  workouts: [
    {
      activity_type: "running",
      duration_min: 30,
      energy_kcal: 320,
      distance_km: 5,
      start_at: `${day}T15:00:00Z`,
      end_at: `${day}T15:30:00Z`
    }
  ],
  source_updated_at: `${day}T23:00:00Z`,
  ...overrides
})

const DEVICE_ONE = "iphone-test-device-001"
const DEVICE_TWO = "iphone-test-device-002"
const DEVICE_MAIN = "iphone-main-device-001"
const TEST_ED_PUB = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
const TEST_X_PUB = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"

const pairDevice = (relay: RelayStore["Service"], dev: string, name: string) =>
  relay.addDevice({ dev, name, edPub: TEST_ED_PUB, xPub: TEST_X_PUB })

const toolContext = (): ToolContext<ServerRunContext> => ({
  toolCallId: "call-health",
  signal: new AbortController().signal,
  run: serverRunContext({ sessionId: "session-health", runId: "run-health" }),
  messages: []
})

describe("Apple Health sync persistence, route, relay command, and built-in tools", () => {
  it("runs migration 0226, upserts daily summaries idempotently, and deduplicates multi-device days by newest update", async () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(226)

    const result = await withTempDatabase(
      Effect.gen(function* () {
        const health = yield* HealthStore
        const relay = yield* RelayStore
        const sql = yield* SqlClient.SqlClient

        yield* pairDevice(relay, DEVICE_ONE, "iPhone One")
        yield* pairDevice(relay, DEVICE_TWO, "iPhone Two")

        const first = yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          days: [makeDay("2026-12-01", { steps: 7_500 }), makeDay("2026-12-02", { steps: 9_100 })]
        })

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          days: [
            makeDay("2026-12-02", {
              steps: 10_400,
              source_updated_at: "2026-12-02T23:45:00Z"
            })
          ]
        })

        yield* health.upsertSync({
          deviceId: DEVICE_TWO,
          enabled: true,
          days: [
            makeDay("2026-12-02", {
              steps: 11_200,
              source_updated_at: "2026-12-02T23:55:00Z"
            })
          ]
        })

        const bothDays = yield* health.listDays({ from: "2026-12-01", to: "2026-12-05" })

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: false,
          days: []
        })

        const [rawCount] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM health_daily_summaries`
        const days = yield* health.listDays({ from: "2026-12-01", to: "2026-12-05" })
        const status = yield* health.status()
        const latestDay = yield* health.latestDay()

        return {
          syncedFirst: first.syncedDays,
          bothDays: bothDays.map((d) => ({
            day: d.day,
            deviceId: d.deviceId,
            deviceCount: d.deviceCount,
            steps: d.steps,
            workouts: d.workouts.length
          })),
          rawRows: rawCount?.count ?? 0,
          days: days.map((d) => ({
            day: d.day,
            deviceId: d.deviceId,
            deviceCount: d.deviceCount,
            steps: d.steps,
            workouts: d.workouts.length
          })),
          latestDay,
          totalDays: status.totalDays,
          earliestDay: status.earliestDay,
          statusEnabled: status.enabled,
          deviceStates: status.devices.map((d) => ({
            deviceId: d.deviceId,
            enabled: d.enabled,
            daysCount: d.daysCount
          }))
        }
      })
    )

    expect(result).toEqual({
      syncedFirst: 2,
      bothDays: [
        { day: "2026-12-01", deviceId: DEVICE_ONE, deviceCount: 1, steps: 7_500, workouts: 1 },
        { day: "2026-12-02", deviceId: DEVICE_TWO, deviceCount: 2, steps: 11_200, workouts: 1 }
      ],
      rawRows: 1,
      days: [
        { day: "2026-12-02", deviceId: DEVICE_TWO, deviceCount: 1, steps: 11_200, workouts: 1 }
      ],
      latestDay: "2026-12-02",
      totalDays: 1,
      earliestDay: "2026-12-02",
      statusEnabled: true,
      deviceStates: [
        { deviceId: DEVICE_ONE, enabled: false, daysCount: 0 },
        { deviceId: DEVICE_TWO, enabled: true, daysCount: 1 }
      ]
    })
  })

  it("deletes rows on opt-out, rejects stale enabled replay, and removes data on phone unpair", async () => {
    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const health = yield* HealthStore
        const relay = yield* RelayStore
        const sql = yield* SqlClient.SqlClient

        yield* pairDevice(relay, DEVICE_ONE, "iPhone One")

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          syncedAt: "2026-12-05T10:00:00Z",
          days: [
            makeDay("2026-12-05", {
              steps: 9_000,
              source_updated_at: "2026-12-05T10:00:00Z"
            })
          ]
        })

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: false,
          syncedAt: "2026-12-05T11:00:00Z",
          days: []
        })

        const captureReason = (
          effect: Effect.Effect<unknown, { readonly reason: string }>
        ): Effect.Effect<string | undefined> =>
          effect.pipe(
            Effect.as<string | undefined>(undefined),
            Effect.catch((error) => Effect.succeed(error.reason))
          )

        const staleWithSyncedAtReason = yield* captureReason(
          health.upsertSync({
            deviceId: DEVICE_ONE,
            enabled: true,
            syncedAt: "2026-12-05T10:30:00Z",
            days: [
              makeDay("2026-12-05", {
                steps: 9_500,
                source_updated_at: "2026-12-05T10:30:00Z"
              })
            ]
          })
        )

        const staleWithoutSyncedAtReason = yield* captureReason(
          health.upsertSync({
            deviceId: DEVICE_ONE,
            enabled: true,
            days: [
              makeDay("2026-12-05", {
                steps: 9_600,
                source_updated_at: "2026-12-05T10:45:00Z"
              })
            ]
          })
        )

        const daysAfterOptOut = yield* health.listDays({ from: "2026-12-01", to: "2026-12-10" })
        const statusAfterOptOut = yield* health.status()

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          syncedAt: "2026-12-05T12:00:00Z",
          days: [
            makeDay("2026-12-05", {
              steps: 10_200,
              source_updated_at: "2026-12-05T12:00:00Z"
            })
          ]
        })

        const daysAfterReenable = yield* health.listDays({ from: "2026-12-01", to: "2026-12-10" })

        yield* relay.revokeDevice(DEVICE_ONE)

        const [rawAfterRevoke] = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM health_daily_summaries WHERE device_id = ${DEVICE_ONE}`
        const daysAfterRevoke = yield* health.listDays({ from: "2026-12-01", to: "2026-12-10" })
        const statusAfterRevoke = yield* health.status()
        const uploadAfterRevokeReason = yield* captureReason(
          health.upsertSync({
            deviceId: DEVICE_ONE,
            enabled: true,
            syncedAt: "2026-12-05T13:00:00Z",
            days: [makeDay("2026-12-05", { source_updated_at: "2026-12-05T13:00:00Z" })]
          })
        )

        return {
          staleWithSyncedAtReason,
          staleWithoutSyncedAtReason,
          daysAfterOptOutCount: daysAfterOptOut.length,
          statusAfterOptOutEnabled: statusAfterOptOut.enabled,
          statusAfterOptOutTotalDays: statusAfterOptOut.totalDays,
          reenabledSteps: daysAfterReenable[0]?.steps,
          rawAfterRevoke: rawAfterRevoke?.count ?? 0,
          daysAfterRevokeCount: daysAfterRevoke.length,
          devicesAfterRevokeCount: statusAfterRevoke.devices.length,
          uploadAfterRevokeReason
        }
      })
    )

    expect(outcome).toEqual({
      staleWithSyncedAtReason: "conflict",
      staleWithoutSyncedAtReason: "conflict",
      daysAfterOptOutCount: 0,
      statusAfterOptOutEnabled: false,
      statusAfterOptOutTotalDays: 0,
      reenabledSteps: 10_200,
      rawAfterRevoke: 0,
      daysAfterRevokeCount: 0,
      devicesAfterRevokeCount: 0,
      uploadAfterRevokeReason: "conflict"
    })
  })

  it("ignores older source_updated_at and preserves existing non-null metrics when incoming values are null", async () => {
    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const health = yield* HealthStore
        const relay = yield* RelayStore

        yield* pairDevice(relay, DEVICE_ONE, "iPhone One")

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          syncedAt: "2026-12-06T12:00:00Z",
          days: [
            makeDay("2026-12-06", {
              steps: 1_000,
              sleep_asleep_minutes: 450,
              resting_heart_rate_bpm: 55,
              source_updated_at: "2026-12-06T12:00:00Z"
            })
          ]
        })

        const staleDayReceipt = yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          syncedAt: "2026-12-06T12:05:00Z",
          days: [
            makeDay("2026-12-06", {
              steps: 500,
              sleep_asleep_minutes: 300,
              source_updated_at: "2026-12-06T11:00:00Z"
            })
          ]
        })

        const afterStaleDay = yield* health.listDays({ from: "2026-12-06", to: "2026-12-06" })

        yield* health.upsertSync({
          deviceId: DEVICE_ONE,
          enabled: true,
          syncedAt: "2026-12-06T13:00:00Z",
          days: [
            {
              day: "2026-12-06",
              timezone: "America/Los_Angeles",
              steps: 1_500,
              sleep_asleep_minutes: null,
              resting_heart_rate_bpm: null,
              source_updated_at: "2026-12-06T13:00:00Z"
            }
          ]
        })

        const afterPartialNull = yield* health.listDays({ from: "2026-12-06", to: "2026-12-06" })

        return {
          staleDaySyncedCount: staleDayReceipt.syncedDays,
          afterStaleSteps: afterStaleDay[0]?.steps,
          afterStaleSleep: afterStaleDay[0]?.sleepAsleepMinutes,
          afterNullSteps: afterPartialNull[0]?.steps,
          afterNullSleep: afterPartialNull[0]?.sleepAsleepMinutes,
          afterNullRhr: afterPartialNull[0]?.restingHeartRateBpm,
          afterNullWorkouts: afterPartialNull[0]?.workouts.length
        }
      })
    )

    expect(outcome).toEqual({
      staleDaySyncedCount: 0,
      afterStaleSteps: 1_000,
      afterStaleSleep: 450,
      afterNullSteps: 1_500,
      afterNullSleep: 450,
      afterNullRhr: 55,
      afterNullWorkouts: 1
    })
  })

  it("defaults health_summary and health_trends end date to local timezone calendar day", async () => {
    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const health = yield* HealthStore
        const ctx = toolContext()

        const laTools = makeHealthTools(health, {
          now: () => Date.parse("2026-12-08T03:00:00Z"),
          timeZone: "America/Los_Angeles"
        })
        const laByName = new Map(laTools.map((tool) => [tool.definition.name, tool]))
        const laSummary = yield* Effect.promise(() =>
          present(laByName.get("health_summary"), "health_summary").execute({}, ctx)
        )
        const laTrends = yield* Effect.promise(() =>
          present(laByName.get("health_trends"), "health_trends").execute(
            { metric: "steps", days: 7 },
            ctx
          )
        )

        const tokyoTools = makeHealthTools(health, {
          now: () => Date.parse("2026-12-08T22:00:00Z"),
          timeZone: "Asia/Tokyo"
        })
        const tokyoByName = new Map(tokyoTools.map((tool) => [tool.definition.name, tool]))
        const tokyoSummary = yield* Effect.promise(() =>
          present(tokyoByName.get("health_summary"), "health_summary").execute({}, ctx)
        )

        return {
          laSummaryData: laSummary.data,
          laTrendsData: laTrends.data,
          tokyoSummaryData: tokyoSummary.data
        }
      })
    )

    expect(outcome.laSummaryData).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-07"
    })
    expect(outcome.laTrendsData).toMatchObject({
      current: { to: "2026-12-07" }
    })
    expect(outcome.tokyoSummaryData).toMatchObject({
      to: "2026-12-09"
    })
  })

  it("executes health_status, health_summary, and health_trends tools with expected outputs and validation", async () => {
    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const health = yield* HealthStore
        const relay = yield* RelayStore
        const tools = makeHealthTools(health)
        const byName = new Map(tools.map((tool) => [tool.definition.name, tool]))
        const statusTool = present(byName.get("health_status"), "health_status")
        const summaryTool = present(byName.get("health_summary"), "health_summary")
        const trendsTool = present(byName.get("health_trends"), "health_trends")
        const ctx = toolContext()

        yield* pairDevice(relay, DEVICE_MAIN, "Main iPhone")

        const emptyStatus = yield* Effect.promise(() => statusTool.execute({}, ctx))

        const previousWeek = [
          "2026-11-24",
          "2026-11-25",
          "2026-11-26",
          "2026-11-27",
          "2026-11-28",
          "2026-11-29",
          "2026-11-30"
        ].map((day) => makeDay(day, { steps: 6_000, sleep_asleep_minutes: 420 }))

        const currentWeek = [
          { day: "2026-12-01", steps: 8_000 },
          { day: "2026-12-02", steps: 9_000 },
          { day: "2026-12-03", steps: 10_000 },
          { day: "2026-12-04", steps: 9_000 },
          { day: "2026-12-05", steps: 9_000 },
          { day: "2026-12-06", steps: 9_000 },
          { day: "2026-12-07", steps: 9_000 }
        ].map(({ day, steps }) => makeDay(day, { steps, sleep_asleep_minutes: 480 }))

        yield* health.upsertSync({
          deviceId: DEVICE_MAIN,
          enabled: true,
          days: [...previousWeek, ...currentWeek]
        })

        const syncedStatus = yield* Effect.promise(() => statusTool.execute({}, ctx))
        const summary = yield* Effect.promise(() =>
          summaryTool.execute(
            { from: "2026-12-01", to: "2026-12-03", metrics: ["steps", "workouts"] },
            ctx
          )
        )
        const trends = yield* Effect.promise(() =>
          trendsTool.execute({ metric: "steps", days: 7, end_day: "2026-12-07" }, ctx)
        )

        const badRangeError = yield* Effect.promise(() =>
          summaryTool
            .execute({ from: "2026-12-10", to: "2026-12-01" }, ctx)
            .then(() => undefined)
            .catch((err: unknown) => err)
        )
        const wideRangeError = yield* Effect.promise(() =>
          summaryTool
            .execute({ from: "2026-01-01", to: "2026-06-01" }, ctx)
            .then(() => undefined)
            .catch((err: unknown) => err)
        )

        return {
          emptyStatusText: emptyStatus.content,
          syncedStatusData: syncedStatus.data,
          summaryData: summary.data,
          trendsData: trends.data,
          badRangeIsToolError: badRangeError instanceof ToolExecutionError,
          wideRangeIsToolError: wideRangeError instanceof ToolExecutionError
        }
      })
    )

    expect(outcome.emptyStatusText).toContain("has not synced")
    expect(outcome.syncedStatusData).toMatchObject({
      enabled: true,
      earliest_day: "2026-11-24",
      latest_day: "2026-12-07",
      total_days: 14
    })
    expect(outcome.summaryData).toEqual({
      from: "2026-12-01",
      to: "2026-12-03",
      span_days: 3,
      days_with_data: 3,
      missing_days: 0,
      last_synced_at: expect.any(String),
      stale: false,
      aggregates: { steps_total: 27_000, steps_avg: 9_000 },
      days: [
        expect.objectContaining({
          day: "2026-12-01",
          steps: 8_000,
          workouts: expect.any(Array)
        }),
        expect.objectContaining({
          day: "2026-12-02",
          steps: 9_000
        }),
        expect.objectContaining({
          day: "2026-12-03",
          steps: 10_000
        })
      ]
    })
    expect(JSON.stringify(outcome.summaryData)).not.toContain("sleep_asleep_minutes")

    expect(outcome.trendsData).toMatchObject({
      metric: "steps",
      window_days: 7,
      current: {
        from: "2026-12-01",
        to: "2026-12-07",
        days_with_data: 7,
        missing_days: 0,
        average: 9_000,
        min: { day: "2026-12-01", value: 8_000 },
        max: { day: "2026-12-03", value: 10_000 }
      },
      previous: {
        from: "2026-11-24",
        to: "2026-11-30",
        days_with_data: 7,
        missing_days: 0,
        average: 6_000
      },
      delta_percent: 50
    })
    expect(outcome.badRangeIsToolError).toBe(true)
    expect(outcome.wideRangeIsToolError).toBe(true)
  })

  it("routes sync_health from PhoneSession to POST /mobile/health/sync with verified device_id and rejects CLI callers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-health-sync-"))
    try {
      const server = await startServerWithLocalAccess({
        port: 0,
        databasePath: join(directory, "arden.db"),
        localAccess: access,
        runner: openTurn,
        memory: false,
        sharedSkillRoots: []
      })
      try {
        const cliAttempt = await server.fetch("/mobile/health/sync", {
          method: "POST",
          headers: {
            [LOCAL_CAPABILITY_HEADER]: access.cliCapability,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            device_id: "cli-attempt",
            version: 1,
            enabled: true,
            days: [makeDay("2026-12-06")]
          })
        })
        expect(cliAttempt.status).toBe(403)

        const phoneLoopback = relayLoopback(
          { _tag: "TcpAddress", hostname: "127.0.0.1", port: server.port },
          access
        )
        const sent: MacMessage[] = []
        const session = new PhoneSession({
          dev: "iphone-verified-dev-01",
          loopback: phoneLoopback,
          commands: {
            begin: async () => undefined,
            finish: async () => undefined,
            find: async () => undefined
          },
          registerPush: async () => undefined,
          setKeepAwake: async () => undefined,
          setMutedSpaces: async () => undefined,
          log: () => undefined
        })
        session.attach((message) => {
          sent.push(message)
        })

        await session.command({
          t: APP_MESSAGE_TAG.cmd,
          cid: "health-cid-1",
          ts: Date.now(),
          kind: COMMAND_KIND.sync_health,
          args: {
            version: 1,
            enabled: true,
            days: [makeDay("2026-12-06", { steps: 12_345 })]
          }
        })

        expect(sent).toEqual([
          {
            t: APP_MESSAGE_TAG.cmd_ack,
            cid: "health-cid-1",
            state: COMMAND_ACK_STATE.done,
            result: {
              synced_days: 1,
              last_synced_at: expect.any(String)
            }
          }
        ])

        await session.command({
          t: APP_MESSAGE_TAG.cmd,
          cid: "health-cid-bad",
          ts: Date.now(),
          kind: COMMAND_KIND.sync_health,
          args: {
            version: 2,
            enabled: true,
            days: []
          }
        })

        expect(sent[1]).toEqual({
          t: APP_MESSAGE_TAG.cmd_ack,
          cid: "health-cid-bad",
          state: COMMAND_ACK_STATE.rejected,
          result: { message: "Arden could not read that." }
        })

        session.close()
      } finally {
        await server.stop()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
