import { MCP_TRANSPORT } from "@arden-hq/protocol/mcp"
import { Clock, Effect, Schema, type SchemaAST } from "effect"
import { SqlClient } from "effect/unstable/sql"
import type { McpPresetId } from "@arden-hq/protocol/mcp"

import {
  McpStoredTransportSchema,
  McpStore,
  McpStoreError,
  type McpStoredServer,
  type McpStoreOperation
} from "../mcp/store.js"
import type { PersistenceDeps } from "./deps.js"
import { iso } from "../../runtime/clock.js"
import { preserveOrMap } from "./store-helpers.js"

const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" }
const TransportJsonSchema = Schema.fromJsonString(McpStoredTransportSchema)

interface ServerRow {
  readonly name: string
  readonly preset_id: McpStoredServer["presetId"]
  readonly enabled: number
  readonly transport_json: string
}

const error = (
  operation: McpStoreOperation,
  reason: McpStoreError["reason"],
  message: string,
  cause?: unknown
) => new McpStoreError({ operation, reason, message, ...(cause === undefined ? {} : { cause }) })

const storage = (operation: McpStoreOperation, message: string) =>
  preserveOrMap(
    (cause): cause is McpStoreError => cause instanceof McpStoreError,
    (cause) => error(operation, "storage", message, cause)
  )

const decodeServer = Effect.fn("SqliteMcpStore.decodeServer")(function* (
  row: ServerRow,
  operation: McpStoreOperation
) {
  const transport = yield* Schema.decodeUnknownEffect(TransportJsonSchema)(
    row.transport_json,
    strict
  ).pipe(Effect.mapError(storage(operation, `Stored MCP server ${row.name} is corrupt`)))
  if (row.enabled !== 0 && row.enabled !== 1)
    return yield* error(operation, "storage", `Stored MCP server ${row.name} has invalid state`)
  return {
    name: row.name,
    presetId: row.preset_id,
    enabled: row.enabled === 1,
    transport
  } satisfies McpStoredServer
})

const encodeTransport = (
  transport: McpStoredServer["transport"],
  operation: McpStoreOperation = "save"
) =>
  Schema.encodeEffect(TransportJsonSchema)(transport).pipe(
    Effect.mapError((cause) =>
      error(operation, "invalid", "MCP transport cannot be encoded", cause)
    )
  )

const sameKeys = (left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean =>
  left.length === right.length && left.every((key, index) => key === right[index])

const sameTransport = (
  left: McpStoredServer["transport"],
  right: McpStoredServer["transport"]
): boolean => {
  if (left.type !== right.type) return false
  if (left.type === MCP_TRANSPORT.stdio && right.type === MCP_TRANSPORT.stdio) {
    return (
      left.command === right.command &&
      left.cwd === right.cwd &&
      sameKeys(left.args, right.args) &&
      sameKeys(left.environmentKeys, right.environmentKeys)
    )
  }
  return (
    left.type === MCP_TRANSPORT.http &&
    right.type === MCP_TRANSPORT.http &&
    left.url === right.url &&
    left.auth === right.auth &&
    sameKeys(left.headerKeys, right.headerKeys)
  )
}

const nextRevision = (sql: SqlClient.SqlClient, now: string) => sql`strftime('%Y-%m-%dT%H:%M:%fZ',
  max(julianday(${now}), julianday(updated_at) + 1.0 / 86400000))`

const clockNow = Effect.map(Clock.currentTimeMillis, iso)

const dropConnectionGrants = (sql: SqlClient.SqlClient, names: ReadonlyArray<string>) =>
  sql`DELETE FROM permission_rules
    WHERE ${sql.in("server_name", names)} AND list_kind != 'global' AND decision = 'allow'`

export const makeMcpStore = ({ writer }: Pick<PersistenceDeps, "writer">): McpStore["Service"] => {
  const sql = writer.sql
  const get = Effect.fn("SqliteMcpStore.get")(function* (name: string) {
    const rows = yield* sql<ServerRow>`
      SELECT name, preset_id, enabled, transport_json FROM mcp_servers WHERE name = ${name}`.pipe(
      Effect.mapError(storage("get", "Could not read MCP server"))
    )
    return rows[0] === undefined ? null : yield* decodeServer(rows[0], "get")
  })

  return McpStore.of({
    get,
    list: Effect.fn("SqliteMcpStore.list")(function* () {
      const rows = yield* sql<ServerRow>`
        SELECT name, preset_id, enabled, transport_json FROM mcp_servers ORDER BY name`.pipe(
        Effect.mapError(storage("list", "Could not read MCP servers"))
      )
      return yield* Effect.forEach(rows, (row) => decodeServer(row, "list"))
    }),
    create: Effect.fn("SqliteMcpStore.create")(function* (server: McpStoredServer) {
      const transport = yield* encodeTransport(server.transport, "create")
      const updatedAt = yield* clockNow
      const rows = yield* writer
        .transact(
          sql<{ readonly name: string }>`
            INSERT INTO mcp_servers (name, preset_id, enabled, transport_json, updated_at)
            VALUES (${server.name}, ${server.presetId}, ${server.enabled ? 1 : 0}, ${transport}, ${updatedAt})
            ON CONFLICT(name) DO NOTHING RETURNING name`
        )
        .pipe(Effect.mapError(storage("create", "Could not create MCP server")))
      if (rows.length !== 1) return yield* error("create", "conflict", "MCP server already exists")
      return server
    }),
    installPreset: Effect.fn("SqliteMcpStore.installPreset")(function* (
      presetId: McpPresetId,
      servers: ReadonlyArray<McpStoredServer>
    ) {
      if (servers.length === 0 || servers.some((s) => s.presetId !== presetId))
        return yield* error("install_preset", "invalid", "MCP preset servers are invalid")
      const names = new Set(servers.map((s) => s.name))
      if (names.size !== servers.length)
        return yield* error("install_preset", "invalid", "MCP preset server names are not unique")
      const updatedAt = yield* clockNow
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const rows = yield* sql<ServerRow>`
              SELECT name, preset_id, enabled, transport_json FROM mcp_servers`
            const unexpected = rows.find((r) => r.preset_id === presetId && !names.has(r.name))
            if (unexpected !== undefined)
              return yield* error(
                "install_preset",
                "conflict",
                `MCP preset owns unexpected server ${unexpected.name}`
              )
            const installed: McpStoredServer[] = []
            for (const server of servers) {
              const row = rows.find((c) => c.name === server.name)
              if (row !== undefined) {
                const existing = yield* decodeServer(row, "install_preset")
                if (
                  existing.name !== server.name ||
                  existing.presetId !== server.presetId ||
                  !sameTransport(existing.transport, server.transport)
                ) {
                  return yield* error(
                    "install_preset",
                    "conflict",
                    `MCP server ${server.name} conflicts with the trusted preset`
                  )
                }
                installed.push(existing)
                continue
              }
              const transport = yield* encodeTransport(server.transport, "install_preset")
              yield* sql`
                INSERT INTO mcp_servers (name, preset_id, enabled, transport_json, updated_at)
                VALUES (${server.name}, ${server.presetId}, ${server.enabled ? 1 : 0}, ${transport}, ${updatedAt})`
              installed.push(server)
            }
            return installed.sort((l, r) => l.name.localeCompare(r.name))
          })
        )
        .pipe(Effect.mapError(storage("install_preset", "Could not install MCP preset")))
    }),
    save: Effect.fn("SqliteMcpStore.save")(function* (server: McpStoredServer) {
      const transport = yield* encodeTransport(server.transport)
      const now = yield* clockNow
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly name: string }>`
              UPDATE mcp_servers SET preset_id = ${server.presetId}, enabled = ${server.enabled ? 1 : 0},
                transport_json = ${transport}, updated_at = ${nextRevision(sql, now)}
              WHERE name = ${server.name} RETURNING name`
            if (rows.length !== 1)
              return yield* error("save", "not_found", "MCP server was removed")
            yield* dropConnectionGrants(sql, [server.name])
            return server
          })
        )
        .pipe(Effect.mapError(storage("save", "Could not complete MCP server update")))
    }),
    invalidatePermissions: Effect.fn("SqliteMcpStore.invalidatePermissions")(function* (
      names: ReadonlyArray<string>
    ) {
      if (names.length === 0) return
      const now = yield* clockNow
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* sql`UPDATE mcp_servers SET updated_at = ${nextRevision(sql, now)} WHERE ${sql.in("name", names)}`
            yield* dropConnectionGrants(sql, names)
          })
        )
        .pipe(
          Effect.mapError(
            storage("invalidate_permissions", "Could not invalidate MCP account permissions")
          )
        )
    }),
    forgetGlobalRules: Effect.fn("SqliteMcpStore.forgetGlobalRules")(function* (name: string) {
      yield* writer
        .transact(
          sql`DELETE FROM permission_rules WHERE server_name = ${name} AND list_kind = 'global'`
        )
        .pipe(Effect.mapError(storage("forget_global_rules", "Could not clear the server's rules")))
    }),
    setEnabled: Effect.fn("SqliteMcpStore.setEnabled")(function* (name: string, enabled: boolean) {
      const now = yield* clockNow
      yield* writer
        .transact(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly name: string }>`
              UPDATE mcp_servers SET enabled = ${enabled ? 1 : 0}, updated_at = ${nextRevision(sql, now)}
              WHERE name = ${name} RETURNING name`
            if (rows.length !== 1)
              return yield* error("set_enabled", "not_found", "MCP server was not found")
          })
        )
        .pipe(Effect.mapError(storage("set_enabled", "Could not complete MCP server state update")))
      const server = yield* get(name)
      if (server === null)
        return yield* error("set_enabled", "not_found", "MCP server was not found")
      return server
    }),
    remove: Effect.fn("SqliteMcpStore.remove")(function* (name: string) {
      yield* writer
        .transact(
          Effect.gen(function* () {
            const rows = yield* sql<{ readonly name: string }>`
              DELETE FROM mcp_servers WHERE name = ${name} RETURNING name`
            if (rows.length !== 1)
              return yield* error("remove", "not_found", "MCP server was not found")
          })
        )
        .pipe(Effect.mapError(storage("remove", "Could not complete MCP server removal")))
    })
  })
}
