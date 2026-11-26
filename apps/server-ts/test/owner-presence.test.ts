import { DatabaseSync } from "node:sqlite"
import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { runEncoders, runRoutes } from "@arden-hq/protocol/runs"
import { Effect } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0001_baseline.js"
import {
  BASELINE_VERSION,
  LATEST_SCHEMA_VERSION,
  migrations
} from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { OwnerPresenceStore } from "../src/persistence/presence/store.js"
import { RelayStore } from "../src/persistence/relay/store.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const modelHost = {
  models: [
    {
      id: "fixture-model",
      name: "Fixture model",
      provider: { id: "fixture", name: "Fixture" },
      reasoningEfforts: [],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: "fixture-model",
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
} as const

describe("owner presence and home retirement", () => {
  it("records owner presence monotonically and drives relay personPresent", async () => {
    const observed = await withTempDatabase(
      Effect.gen(function* () {
        const presence = yield* OwnerPresenceStore
        const relay = yield* RelayStore
        const initial = yield* relay.personPresent()
        yield* presence.record({ client_id: "desktop-1", sequence: 2, active: true })
        const afterActive = yield* relay.personPresent()
        yield* presence.record({ client_id: "desktop-1", sequence: 1, active: false })
        const afterStale = yield* relay.personPresent()
        yield* presence.record({ client_id: "desktop-1", sequence: 3, active: false })
        const afterInactive = yield* relay.personPresent()
        return { initial, afterActive, afterStale, afterInactive }
      })
    )
    expect(observed).toEqual({
      initial: false,
      afterActive: true,
      afterStale: true,
      afterInactive: false
    })
  })

  it("serves POST /owner/presence and reshaped GET /mobile/home without letter fields", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-owner-presence-"))
    const databasePath = join(directory, "arden.db")
    try {
      const server = await startServerWithLocalAccess({
        port: 0,
        databasePath,
        modelHost,
        localAccess: access
      })
      try {
        const presenceResponse = await server.fetch(runRoutes.ownerPresence, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [LOCAL_CAPABILITY_HEADER]: access.capability
          },
          body: runEncoders.ownerPresence({ client_id: "desktop-1", sequence: 1, active: true })
        })
        expect(presenceResponse.status).toBe(200)
        expect(await presenceResponse.json()).toEqual({ ok: true })

        const legacyPresence = await server.fetch("/home/presence", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [LOCAL_CAPABILITY_HEADER]: access.capability
          },
          body: JSON.stringify({ client_id: "desktop-1", sequence: 2, active: true })
        })
        expect(legacyPresence.status).toBe(404)

        const homeResponse = await server.fetch("/mobile/home", {
          headers: { [LOCAL_CAPABILITY_HEADER]: access.phoneCapability }
        })
        expect(homeResponse.status).toBe(200)
        const home = (await homeResponse.json()) as Record<string, unknown>
        expect(Object.keys(home).toSorted()).toEqual(["asks", "cursor"])
        expect(home.asks).toEqual([])
      } finally {
        await server.stop()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("migrates home_letter retirement while preserving owner_presence and non-letter usage", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      const before = migrations.filter((migration) => migration.version < 202)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION, bridge: undefined },
        before
      ))
        step.run(database)

      database.exec(`INSERT INTO scheduled_tasks (
          task_id, automation_ref, name, prompt, triggers, enabled, created_at, handler, builtin, purpose
        ) VALUES (
          'builtin-home-letter', 'builtin-home-letter', 'Home', 'Write a letter', '[]', 1,
          '2026-11-01T00:00:00Z', 'home_letter', 1, 'system'
        )`)
      database.exec(`INSERT INTO automation_runs (
          task_id, automation_ref, purpose, handler, started_at, status, trigger_json
        ) VALUES (
          'builtin-home-letter', 'builtin-home-letter', 'system', 'home_letter',
          '2026-11-01T08:00:00Z', 'completed',
          '{"source":"home","queued_at":"2026-11-01T08:00:00Z","window_id":"w1","fingerprint":"fp"}'
        )`)
      database.exec(`INSERT INTO home_presence (client_id, sequence, last_seen_at, lease_until)
        VALUES ('desktop-1', 7, '2026-11-26T10:00:00Z', '2026-11-26T10:00:30Z')`)
      database.exec(`INSERT INTO usage_daily (
          day, space_id, origin, session_type, model_id, kind,
          total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
        ) VALUES
          ('2026-11-26', '', 'user', 'chat', 'gpt-5', 'letter_subject', 500, 50, 0, 0, 2, 0.01),
          ('2026-11-26', '', 'user', 'chat', 'gpt-5', 'recipe_draft', 900, 100, 0, 0, 1, 0.02),
          ('2026-11-26', '', 'user', 'chat', 'gpt-5', 'chat', 2000, 300, 0, 0, 3, 0.05)`)

      const upgrade = migrations.filter((migration) => migration.version >= 202)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: 201, bridge: undefined },
        upgrade
      ))
        step.run(database)

      expect(database.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION
      })
      expect(
        database.prepare("SELECT task_id FROM scheduled_tasks WHERE handler = 'home_letter'").all()
      ).toEqual([])
      expect(
        database.prepare("SELECT id FROM automation_runs WHERE handler = 'home_letter'").all()
      ).toEqual([])
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('home_letter', 'home_letters', 'letter_subjects', 'home_presence')"
          )
          .all()
      ).toEqual([])
      expect(
        database.prepare("SELECT client_id, sequence, lease_until FROM owner_presence").all()
      ).toEqual([{ client_id: "desktop-1", sequence: 7, lease_until: "2026-11-26T10:00:30Z" }])
      expect(
        database.prepare("SELECT kind, total_tokens, cost FROM usage_daily ORDER BY kind").all()
      ).toEqual([
        { kind: "chat", total_tokens: 2000, cost: 0.05 },
        { kind: "recipe_draft", total_tokens: 900, cost: 0.02 }
      ])
    } finally {
      database.close()
    }
  })
})
