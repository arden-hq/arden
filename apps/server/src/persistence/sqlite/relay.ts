import type { CommandKind } from "@arden-hq/relay-protocol"
import { Clock, DateTime, Effect, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import {
  DEFAULT_RELAY_SETTINGS,
  RelaySettingsPatchSchema,
  RelaySettingsSchema,
  RelayStore,
  RelayStoreError,
  type PairedDevice,
  type PushTarget,
  type RelayCommandRecord,
  type RelayCommandState
} from "../relay/store.js"
import type { PersistenceDeps } from "./deps.js"
import { iso } from "../../runtime/clock.js"
import { makeSettingsDocument } from "./settings-document.js"
import { modelTurnRunStatusList } from "./status-sets.js"
import { recentNotices } from "./notices.js"
import { ownerPresentSql } from "./owner-update.js"

interface DeviceRow {
  readonly dev: string
  readonly name: string
  readonly ed_pub: string
  readonly x_pub: string
  readonly added_at: string
  readonly last_seen_at: string | null
  readonly push_token: string | null
  readonly push_env: "sandbox" | "production" | null
  readonly push_topic: string | null
}

interface CommandRow {
  readonly cid: string
  readonly kind: CommandKind
  readonly state: RelayCommandState
  readonly result_json: string | null
  readonly created_at: string
}

const failure =
  (operation: RelayStoreError["operation"], message: string) =>
  (cause: unknown): RelayStoreError =>
    cause instanceof RelayStoreError
      ? cause
      : new RelayStoreError({ operation, reason: "storage", message, cause })

const device = (row: DeviceRow): PairedDevice => ({
  dev: row.dev,
  name: row.name,
  edPub: row.ed_pub,
  xPub: row.x_pub,
  addedAt: row.added_at,
  lastSeenAt: row.last_seen_at ?? undefined,
  push:
    row.push_token === null || row.push_env === null || row.push_topic === null
      ? undefined
      : { token: row.push_token, env: row.push_env, topic: row.push_topic }
})

const DEVICE_COLUMNS =
  "dev, name, ed_pub, x_pub, added_at, last_seen_at, push_token, push_env, push_topic"
const PUSH_SEEDED_KEY = "seeded:records"
const decodeResult = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))
const now = Effect.map(DateTime.now, DateTime.formatIso)

export const recordCommandResult = (
  sql: SqlClient.SqlClient,
  input: {
    readonly cid: string
    readonly kind?: CommandKind
    readonly state: Exclude<RelayCommandState, "running">
    readonly result: Schema.Json | undefined
  }
): Statement<{ readonly cid: string }> =>
  sql<{ readonly cid: string }>`UPDATE relay_commands
    SET state = ${input.state},
      result_json = ${input.result === undefined ? null : JSON.stringify(input.result)}
    WHERE cid = ${input.cid} AND state = 'running'
      AND ${input.kind === undefined ? sql`1 = 1` : sql`kind = ${input.kind}`}
    RETURNING cid`

export const makeRelayStore = Effect.fn("SqliteRelayStore.make")(function* ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">) {
  const sql = writer.sql
  const document = yield* makeSettingsDocument({
    writer,
    namespace: "relay_settings",
    label: "relay settings",
    schema: RelaySettingsSchema,
    patchSchema: RelaySettingsPatchSchema,
    defaults: DEFAULT_RELAY_SETTINGS,
    error: RelayStoreError
  })

  const commandRecord = Effect.fn("SqliteRelayStore.commandRecord")(function* (row: CommandRow) {
    return {
      cid: row.cid,
      kind: row.kind,
      state: row.state,
      result: row.result_json === null ? undefined : yield* decodeResult(row.result_json),
      createdAt: row.created_at
    } satisfies RelayCommandRecord
  })

  const command = Effect.fn("SqliteRelayStore.command")(
    function* (cid: string) {
      const [row] = yield* sql<CommandRow>`
        SELECT cid, kind, state, result_json, created_at FROM relay_commands WHERE cid = ${cid}`
      return row === undefined ? undefined : yield* commandRecord(row)
    },
    Effect.mapError(failure("commands", "Could not read the phone command"))
  )

  return RelayStore.of({
    devices: () =>
      reader<DeviceRow>`SELECT ${sql.literal(DEVICE_COLUMNS)} FROM paired_devices
        WHERE revoked_at IS NULL ORDER BY added_at`.pipe(
        Effect.map((rows) => rows.map(device)),
        Effect.mapError(failure("devices", "Could not read the paired phones"))
      ),
    device: (dev) =>
      reader<DeviceRow>`SELECT ${sql.literal(DEVICE_COLUMNS)} FROM paired_devices
        WHERE dev = ${dev} AND revoked_at IS NULL`.pipe(
        Effect.map((rows) => (rows[0] === undefined ? undefined : device(rows[0]))),
        Effect.mapError(failure("devices", "Could not read the paired phone"))
      ),
    addDevice: Effect.fn("SqliteRelayStore.addDevice")(
      function* (input) {
        const at = yield* now
        const [row] = yield* writer.run(sql<DeviceRow>`
          INSERT INTO paired_devices (dev, name, ed_pub, x_pub, added_at, last_seen_at, revoked_at)
          VALUES (${input.dev}, ${input.name}, ${input.edPub}, ${input.xPub}, ${at}, ${at}, NULL)
          ON CONFLICT (dev) DO UPDATE SET
            name = excluded.name, ed_pub = excluded.ed_pub, x_pub = excluded.x_pub,
            added_at = excluded.added_at, last_seen_at = excluded.last_seen_at, revoked_at = NULL,
            push_token = NULL, push_env = NULL, push_topic = NULL
          RETURNING ${sql.literal(DEVICE_COLUMNS)}`)
        if (row === undefined) return yield* Effect.die(new Error("INSERT returned no row"))
        return device(row)
      },
      Effect.mapError(failure("device_write", "Could not save the paired phone"))
    ),
    revokeDevice: Effect.fn("SqliteRelayStore.revokeDevice")(
      function* (dev) {
        const at = yield* now
        return yield* writer.transact(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly dev: string }>`
              UPDATE paired_devices SET revoked_at = ${at}
              WHERE dev = ${dev} AND revoked_at IS NULL RETURNING dev`
            yield* sql`DELETE FROM health_daily_summaries WHERE device_id = ${dev}`
            yield* sql`DELETE FROM health_sync_state WHERE device_id = ${dev}`
            const current = yield* document.read()
            if (Object.hasOwn(current.mutedSpacesByDevice, dev)) {
              const mutedSpacesByDevice = Object.fromEntries(
                Object.entries(current.mutedSpacesByDevice).filter(([key]) => key !== dev)
              )
              yield* document.updateInTransaction({ mutedSpacesByDevice })
            }
            return rows.length > 0
          })
        )
      },
      Effect.mapError(failure("device_write", "Could not remove the paired phone"))
    ),
    touchDevice: (dev, at) =>
      writer
        .run(
          sql`UPDATE paired_devices SET last_seen_at = ${at}
            WHERE dev = ${dev} AND (last_seen_at IS NULL OR last_seen_at < ${at})`
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(failure("device_write", "Could not record when the phone was seen"))
        ),
    setPush: (dev, push: PushTarget | undefined) =>
      writer
        .run(
          sql`UPDATE paired_devices
            SET push_token = ${push?.token ?? null}, push_env = ${push?.env ?? null},
                push_topic = ${push?.topic ?? null}
            WHERE dev = ${dev} AND revoked_at IS NULL`
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(
            failure("device_write", "Could not save where the phone gets notifications")
          )
        ),
    setMutedSpaces: (dev, spaceIds) =>
      document
        .update((current) => ({
          mutedSpacesByDevice: {
            ...current.mutedSpacesByDevice,
            [dev]: [...new Set(spaceIds)]
          }
        }))
        .pipe(Effect.asVoid),
    personPresent: Effect.fn("SqliteRelayStore.personPresent")(
      function* () {
        const at = yield* now
        const [row] = yield* reader<{ readonly present: number }>`
          SELECT ${ownerPresentSql(reader, at)} AS present`
        return row?.present === 1
      },
      Effect.mapError(failure("devices", "Could not read whether you are at the Mac"))
    ),
    command,
    beginCommand: Effect.fn("SqliteRelayStore.beginCommand")(
      function* (input) {
        const at = yield* now
        const inserted = yield* writer.run(sql<{ readonly cid: string }>`
          INSERT INTO relay_commands (cid, kind, state, result_json, created_at)
          VALUES (${input.cid}, ${input.kind}, 'running', NULL, ${at})
          ON CONFLICT (cid) DO NOTHING RETURNING cid`)
        return inserted.length > 0 ? undefined : yield* command(input.cid)
      },
      Effect.mapError(failure("commands", "Could not record the phone command"))
    ),
    finishCommand: (input) =>
      writer
        .run(recordCommandResult(sql, input))
        .pipe(
          Effect.asVoid,
          Effect.mapError(failure("commands", "Could not record the phone command's result"))
        ),
    pruneCommands: (before) =>
      writer
        .run(sql`DELETE FROM relay_commands WHERE created_at < ${before}`)
        .pipe(
          Effect.asVoid,
          Effect.mapError(failure("commands", "Could not prune old phone commands"))
        ),
    executingRuns: () =>
      reader<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM chat_runs WHERE status IN ${modelTurnRunStatusList}`.pipe(
        Effect.map((rows) => rows[0]?.count ?? 0),
        Effect.mapError(failure("runs", "Could not count running work"))
      ),
    notified: (keys) =>
      keys.length === 0
        ? Effect.succeed(new Set<string>())
        : reader<{ readonly key: string }>`
            SELECT key FROM relay_push_notified WHERE key IN ${reader.in(keys)}`.pipe(
            Effect.map((rows) => new Set(rows.map((row) => row.key))),
            Effect.mapError(failure("push", "Could not read what was notified"))
          ),
    claimNotified: Effect.fn("SqliteRelayStore.claimNotified")(
      function* (key) {
        const at = iso(yield* Clock.currentTimeMillis)
        const claimed = yield* writer.run(sql<{ readonly key: string }>`
          INSERT INTO relay_push_notified (key, notified_at) VALUES (${key}, ${at})
          ON CONFLICT(key) DO NOTHING RETURNING key`)
        return claimed.length > 0
      },
      Effect.mapError(failure("push", "Could not record what was notified"))
    ),
    releaseNotified: (key) =>
      writer
        .run(sql`DELETE FROM relay_push_notified WHERE key = ${key}`)
        .pipe(
          Effect.asVoid,
          Effect.mapError(failure("push", "Could not release what was notified"))
        ),
    pushesSeeded: () =>
      reader<{ readonly key: string }>`
        SELECT key FROM relay_push_notified WHERE key = ${PUSH_SEEDED_KEY}`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(failure("push", "Could not read what was notified"))
      ),
    seedNotified: Effect.fn("SqliteRelayStore.seedNotified")(
      function* (keys) {
        const at = iso(yield* Clock.currentTimeMillis)
        yield* writer.transact(
          Effect.forEach(
            [...keys, PUSH_SEEDED_KEY],
            (key) => sql`INSERT INTO relay_push_notified (key, notified_at) VALUES (${key}, ${at})
              ON CONFLICT(key) DO NOTHING`,
            { discard: true }
          )
        )
      },
      Effect.mapError(failure("push", "Could not record what was notified"))
    ),
    pruneNotified: (before) =>
      writer
        .run(
          sql`DELETE FROM relay_push_notified
            WHERE notified_at < ${before} AND key <> ${PUSH_SEEDED_KEY}`
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(failure("push", "Could not forget old notifications"))
        ),
    notices: (query) =>
      recentNotices(reader, query).pipe(
        Effect.mapError(failure("push", "Could not read the notices to push"))
      ),
    settings: document.read,
    updateSettings: (patch) => document.update(patch)
  })
})
