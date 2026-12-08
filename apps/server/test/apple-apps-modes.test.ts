import {
  APPLE_APP,
  APPLE_APP_MODE,
  APPLE_APP_MODES_UPDATE,
  APPLE_APPS_ROUTES,
  APPLE_APPS_STATUS,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  appleAppsDecoders,
  appleAppsRequests,
  DEFAULT_APPLE_APP_MODES,
  type AppleAppsLiveStatus
} from "@arden-hq/protocol/apple-apps"
import { LOCAL_CAPABILITY_HEADER } from "@arden-hq/protocol/daemon"
import { sleep } from "@arden-hq/std/sleep"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { APPLE_APPS_SERVER_NAME } from "../src/mcp/apple-apps.js"
import { McpConnectionError } from "../src/mcp/errors.js"
import { McpConnections, mcpConnectionsLayer } from "../src/mcp/service.js"
import { AppleAppsStore } from "../src/persistence/apple-apps/store.js"
import { ConnectionItemStore } from "../src/persistence/connections/store.js"
import { APPLE_APPS_SETTINGS_NAMESPACE } from "../src/persistence/sqlite/apple-apps.js"
import { startServerWithLocalAccess } from "../src/server.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { openTurn } from "./fixtures/work-arrivals.js"
import { present } from "./kit.js"

const access = {
  host: "app" as const,
  capability: "desktop-secret-0000000000000000000000",
  rendererOrigin: "http://127.0.0.1",
  cliCapability: "command-line-secret-00000000000000000",
  phoneCapability: "phone-secret-0000000000000000000000000"
}

const headers = {
  [LOCAL_CAPABILITY_HEADER]: access.capability,
  "content-type": "application/json"
}

const READY_STATUS: AppleAppsLiveStatus = {
  kind: APPLE_APPS_STATUS.ready,
  checked_at: "2026-12-07T20:00:00.000Z",
  full_disk_access: APPLE_FDA_STATUS.granted,
  calendar: APPLE_TCC_STATUS.granted,
  reminders: APPLE_TCC_STATUS.granted,
  contacts: APPLE_TCC_STATUS.granted,
  notes: {
    read_sqlite: APPLE_FDA_STATUS.granted,
    automation: APPLE_AUTOMATION_STATUS.granted
  },
  messages: {
    read_sqlite: APPLE_FDA_STATUS.granted,
    automation: APPLE_AUTOMATION_STATUS.granted
  }
}

const makeFakeAppleMcpScript = (tracePath: string) => `#!/usr/bin/env node
import { appendFileSync } from "node:fs"
import readline from "node:readline"
appendFileSync(${JSON.stringify(tracePath)}, JSON.stringify({ event: "argv", argv: process.argv.slice(2) }) + "\\n")
const TOOLS = [
  {
    name: "mac_calendar_search",
    title: "Search Mac Calendar",
    description: "Search Calendar events.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "mac_calendar_create_event",
    title: "Create Mac Calendar Event",
    description: "Create a Calendar event.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: "mac_contacts_search",
    title: "Search Mac Contacts",
    description: "Search Contacts.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "mac_notes_read",
    title: "Read Mac Note",
    description: "Read a note.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "mac_notes_create",
    title: "Create Mac Note",
    description: "Create a note.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: "mac_messages_read_chat",
    title: "Read Mac Messages Chat",
    description: "Read chat messages.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "mac_messages_send",
    title: "Send Mac Message",
    description: "Send a message.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }
]
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n")
rl.on("line", (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (req.method === "arden/setAppModes") {
    appendFileSync(${JSON.stringify(tracePath)}, JSON.stringify({ event: "setAppModes", params: req.params }) + "\\n")
    send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })
    return
  }
  if (req.id === undefined) return
  if (req.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "arden-apple", version: "1" }
      }
    })
  }
  if (req.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } })
  }
  if (req.method === "tools/call") {
    const { name } = req.params ?? {}
    return send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ called: name }) }],
        structuredContent: { called: name }
      }
    })
  }
  send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } })
})
`

const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  label: string
): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await predicate()) return
    await sleep(25)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

describe("Apple Apps per-app mode persistence, MCP enforcement, and HTTP routes", () => {
  it("persists defaults in monitor_state under apple_apps_settings and updates modes atomically", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* AppleAppsStore
        const sql = yield* SqlClient.SqlClient
        const initial = yield* store.modes()
        const [row] = yield* sql<{ readonly namespace: string }>`
          SELECT namespace FROM monitor_state WHERE namespace = ${APPLE_APPS_SETTINGS_NAMESPACE}`
        const afterNotes = yield* store.updateModes({
          kind: APPLE_APP_MODES_UPDATE.app,
          app: APPLE_APP.notes,
          mode: APPLE_APP_MODE.read
        })
        const afterAll = yield* store.updateModes({
          kind: APPLE_APP_MODES_UPDATE.all,
          modes: {
            calendar: APPLE_APP_MODE.read,
            reminders: APPLE_APP_MODE.off,
            contacts: APPLE_APP_MODE.off,
            notes: APPLE_APP_MODE.act,
            messages: APPLE_APP_MODE.read
          }
        })
        const reread = yield* store.modes()
        return { initial, namespace: row?.namespace, afterNotes, afterAll, reread }
      })
    )

    expect(result).toEqual({
      initial: DEFAULT_APPLE_APP_MODES,
      namespace: "apple_apps_settings",
      afterNotes: { ...DEFAULT_APPLE_APP_MODES, notes: "read" },
      afterAll: {
        calendar: "read",
        reminders: "off",
        contacts: "off",
        notes: "act",
        messages: "read"
      },
      reread: {
        calendar: "read",
        reminders: "off",
        contacts: "off",
        notes: "act",
        messages: "read"
      }
    })
  })

  it("passes --modes JSON at launch, sends live arden/setAppModes notifications, filters bindings, and gates call() authoritatively", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-apple-modes-mcp-"))
    const scriptPath = join(directory, "fake-arden-apple.mjs")
    const tracePath = join(directory, "trace.jsonl")
    await writeFile(scriptPath, makeFakeAppleMcpScript(tracePath), "utf8")
    await chmod(scriptPath, 0o755)

    try {
      const outcome = await withTempDatabase(
        Effect.scoped(
          Effect.gen(function* () {
            const mcp = yield* McpConnections
            yield* Effect.promise(() =>
              waitFor(
                () => mcp.bindings().some((binding) => binding.fullName === "mac_calendar_search"),
                "apple_apps initial bindings"
              )
            )

            const defaultBindings = mcp
              .bindings()
              .map((b) => b.fullName)
              .sort()
            const defaultRunBindings = mcp
              .runBindings()
              .map((b) => b.fullName)
              .sort()

            const controller = new AbortController()
            const offCallError = yield* Effect.promise(() =>
              mcp
                .call({
                  serverName: APPLE_APPS_SERVER_NAME,
                  remoteName: "mac_notes_read",
                  contract: "ignored",
                  arguments: {},
                  signal: controller.signal
                })
                .then(() => undefined)
                .catch((err: unknown) => err)
            )

            yield* mcp.appleApps.updateModes({
              kind: APPLE_APP_MODES_UPDATE.app,
              app: APPLE_APP.notes,
              mode: APPLE_APP_MODE.read
            })

            const readBindings = mcp
              .bindings()
              .map((b) => b.fullName)
              .sort()
            const notesReadBinding = present(
              mcp.bindings().find((b) => b.fullName === "mac_notes_read"),
              "mac_notes_read"
            )
            const notesReadResult = yield* Effect.promise(() =>
              mcp.call({
                serverName: APPLE_APPS_SERVER_NAME,
                remoteName: "mac_notes_read",
                contract: notesReadBinding.contract,
                arguments: {},
                signal: controller.signal
              })
            )

            yield* mcp.appleApps.updateModes({
              kind: APPLE_APP_MODES_UPDATE.app,
              app: APPLE_APP.notes,
              mode: APPLE_APP_MODE.act
            })
            const notesCreateBinding = present(
              mcp.bindings().find((b) => b.fullName === "mac_notes_create"),
              "mac_notes_create"
            )
            const notesCreateAllowed = yield* Effect.promise(() =>
              mcp.call({
                serverName: APPLE_APPS_SERVER_NAME,
                remoteName: "mac_notes_create",
                contract: notesCreateBinding.contract,
                arguments: {},
                signal: controller.signal
              })
            )

            yield* mcp.appleApps.updateModes({
              kind: APPLE_APP_MODES_UPDATE.app,
              app: APPLE_APP.notes,
              mode: APPLE_APP_MODE.read
            })
            const notesCreateBlocked = yield* Effect.promise(() =>
              mcp
                .call({
                  serverName: APPLE_APPS_SERVER_NAME,
                  remoteName: "mac_notes_create",
                  contract: notesCreateBinding.contract,
                  arguments: {},
                  signal: controller.signal
                })
                .then(() => undefined)
                .catch((err: unknown) => err)
            )

            yield* Effect.promise(() =>
              waitFor(async () => {
                const lines = (await readFile(tracePath, "utf8").catch(() => ""))
                  .trim()
                  .split("\n")
                  .filter(Boolean)
                return lines.length >= 4
              }, "trace lines").catch(() => undefined)
            )
            const traceRaw = yield* Effect.promise(() => readFile(tracePath, "utf8"))
            const trace: ReadonlyArray<unknown> = traceRaw
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line): unknown => JSON.parse(line))

            return {
              defaultBindings,
              defaultRunBindings,
              offCallError:
                offCallError instanceof McpConnectionError
                  ? { reason: offCallError.reason, message: offCallError.message }
                  : undefined,
              readBindings,
              notesReadStructured: notesReadResult.structuredContent,
              notesCreateAllowedStructured: notesCreateAllowed.structuredContent,
              notesCreateBlocked:
                notesCreateBlocked instanceof McpConnectionError
                  ? { reason: notesCreateBlocked.reason, message: notesCreateBlocked.message }
                  : undefined,
              trace
            }
          }).pipe(
            Effect.provide(
              mcpConnectionsLayer(undefined, {
                bundled: [
                  {
                    name: APPLE_APPS_SERVER_NAME,
                    title: "Apple Apps",
                    command: scriptPath,
                    args: ["mcp"]
                  }
                ],
                appleAppsStatusProbe: () => Effect.succeed(READY_STATUS)
              })
            )
          )
        )
      )

      expect(outcome.defaultBindings).toEqual([
        "mac_calendar_create_event",
        "mac_calendar_search",
        "mac_contacts_search"
      ])
      expect(outcome.defaultRunBindings).toEqual(outcome.defaultBindings)
      expect(outcome.offCallError).toEqual({
        reason: "invalid",
        message: "Apple Notes is set to off in Settings > Connections."
      })
      expect(outcome.readBindings).toEqual([
        "mac_calendar_create_event",
        "mac_calendar_search",
        "mac_contacts_search",
        "mac_notes_read"
      ])
      expect(outcome.notesReadStructured).toEqual({ called: "mac_notes_read" })
      expect(outcome.notesCreateAllowedStructured).toEqual({ called: "mac_notes_create" })
      expect(outcome.notesCreateBlocked).toEqual({
        reason: "invalid",
        message: "Apple Notes is set to read-only in Settings > Connections."
      })

      expect(outcome.trace[0]).toEqual({
        event: "argv",
        argv: ["mcp", "--modes", JSON.stringify(DEFAULT_APPLE_APP_MODES)]
      })
      const setModeEvents = outcome.trace.filter(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          "event" in entry &&
          entry.event === "setAppModes"
      )
      expect(setModeEvents).toContainEqual({
        event: "setAppModes",
        params: { modes: { ...DEFAULT_APPLE_APP_MODES, notes: "read" } }
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("delivers mode updates made while apple_apps is starting and requests an imessage baseline when Messages transitions from off to read", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-apple-modes-starting-"))
    const scriptPath = join(directory, "slow-arden-apple.mjs")
    const tracePath = join(directory, "trace.jsonl")
    const slowScript = makeFakeAppleMcpScript(tracePath)
      .replace(
        'if (req.method === "initialize") {',
        'if (req.method === "initialize") { setTimeout(() => {'
      )
      .replace(
        'serverInfo: { name: "arden-apple", version: "1" }\n      }\n    })',
        'serverInfo: { name: "arden-apple", version: "1" }\n      }\n    }) }, 180); return'
      )
    await writeFile(scriptPath, slowScript, "utf8")
    await chmod(scriptPath, 0o755)

    try {
      const outcome = await withTempDatabase(
        Effect.scoped(
          Effect.gen(function* () {
            const mcp = yield* McpConnections
            const items = yield* ConnectionItemStore

            yield* items.saveFetch({
              source: "imessage",
              account: "local",
              cursor: "100",
              pollAfter: undefined,
              since: undefined,
              advanceWatchedFrom: true,
              items: []
            })

            yield* mcp.appleApps.updateModes({
              kind: APPLE_APP_MODES_UPDATE.app,
              app: APPLE_APP.messages,
              mode: APPLE_APP_MODE.read
            })

            const imessageCursorAfterEnable = yield* items.cursor("imessage", "local")

            yield* Effect.promise(() =>
              waitFor(
                () =>
                  mcp.bindings().some((binding) => binding.fullName === "mac_messages_read_chat"),
                "apple_apps connected with messages=read"
              )
            )
            yield* Effect.promise(() =>
              waitFor(async () => {
                const text = await readFile(tracePath, "utf8").catch(() => "")
                return text.includes('"messages":"read"')
              }, "setAppModes delivered after connect")
            )

            const trace = (yield* Effect.promise(() => readFile(tracePath, "utf8")))
              .trim()
              .split("\n")
              .filter(Boolean)
              .map((line): unknown => JSON.parse(line))

            return {
              needsBaselineAfterEnable: imessageCursorAfterEnable?.needsBaseline,
              trace
            }
          }).pipe(
            Effect.provide(
              mcpConnectionsLayer(undefined, {
                bundled: [
                  {
                    name: APPLE_APPS_SERVER_NAME,
                    title: "Apple Apps",
                    command: scriptPath,
                    args: ["mcp"]
                  }
                ],
                appleAppsStatusProbe: () => Effect.succeed(READY_STATUS)
              })
            )
          )
        )
      )

      expect(outcome.needsBaselineAfterEnable).toBe(true)
      expect(outcome.trace).toContainEqual({
        event: "setAppModes",
        params: { modes: { ...DEFAULT_APPLE_APP_MODES, messages: "read" } }
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("serves GET /apple-apps and PUT /apple-apps/modes and rejects contacts=act", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-apple-modes-http-"))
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
        const initialRes = await server.fetch(APPLE_APPS_ROUTES.state, { headers })
        expect(initialRes.status).toBe(200)
        const initial = appleAppsDecoders.state(await initialRes.json())
        expect(initial.modes).toEqual(DEFAULT_APPLE_APP_MODES)
        expect(["unavailable", "ready"]).toContain(initial.status.kind)

        const updateRes = await server.fetch(APPLE_APPS_ROUTES.modes, {
          method: "PUT",
          headers,
          body: appleAppsRequests.updateModes({
            kind: APPLE_APP_MODES_UPDATE.app,
            app: APPLE_APP.messages,
            mode: APPLE_APP_MODE.read
          })
        })
        expect(updateRes.status).toBe(200)
        const updated = appleAppsDecoders.state(await updateRes.json())
        expect(updated.modes).toEqual({ ...DEFAULT_APPLE_APP_MODES, messages: "read" })

        const rereadRes = await server.fetch(`${APPLE_APPS_ROUTES.state}?refresh=1`, { headers })
        expect(rereadRes.status).toBe(200)
        expect(appleAppsDecoders.state(await rereadRes.json()).modes).toEqual({
          ...DEFAULT_APPLE_APP_MODES,
          messages: "read"
        })

        const badContactsRes = await server.fetch(APPLE_APPS_ROUTES.modes, {
          method: "PUT",
          headers,
          body: JSON.stringify({
            kind: APPLE_APP_MODES_UPDATE.app,
            app: APPLE_APP.contacts,
            mode: APPLE_APP_MODE.act
          })
        })
        expect(badContactsRes.status).toBe(400)
      } finally {
        await server.stop()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
