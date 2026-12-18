import { PauseRequested } from "@arden-hq/loop"
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { makeMcpRuntime } from "../src/mcp/runtime.js"
import { KeyedSerialQueue } from "../src/mcp/serial.js"
import { makeMcpTool } from "../src/mcp/tool.js"
import { makeMcpServerSecrets } from "../src/mcp/vault.js"
import { cleanApprovalDraft } from "../src/persistence/tools/approval-draft.js"
import type { McpStore } from "../src/persistence/mcp/store.js"
import { makeCodeModeSdk } from "../src/tools/code-mode-sdk.js"
import { reachToolEntries } from "../src/tools/tool-catalog.js"
import { partialService, present, serverRunContext } from "./kit.js"

const FAKE_APPLE_MCP = `#!/usr/bin/env node
import readline from "node:readline"
const TOOLS = [
  {
    name: "mac_calendar_list_calendars",
    title: "List Mac Calendars",
    description: "List calendars in Calendar app.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: "mac_calendar_create_event",
    title: "Create Mac Calendar Event",
    description: "Create an event in Calendar app.",
    inputSchema: {
      type: "object",
      required: ["title", "start"],
      properties: {
        title: { type: "string" },
        start: { type: "string" },
        calendar_id: { type: "string" }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: "mac_reminders_delete",
    title: "Delete Reminder",
    description: "Delete a reminder from Reminders app.",
    inputSchema: {
      type: "object",
      required: ["reminder_ref"],
      properties: { reminder_ref: { type: "string" } },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  }
]
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n")
rl.on("line", (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (req.id === undefined) return
  if (req.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: req.params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "arden-apple", version: "1" }
      }
    })
  }
  if (req.method === "tools/list") {
    return send({ jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } })
  }
  if (req.method === "tools/call") {
    const { name, arguments: args = {} } = req.params ?? {}
    if (name === "mac_calendar_list_calendars") {
      const calendars = [{ id: "CAL-1", title: "Home", writable: true, default: true }]
      return send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ calendars }) }],
          structuredContent: { calendars }
        }
      })
    }
    if (name === "mac_calendar_create_event") {
      const created = { id: "EV-2", title: args.title, start: args.start }
      return send({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          content: [{ type: "text", text: JSON.stringify(created) }],
          structuredContent: created
        }
      })
    }
    if (name === "mac_reminders_delete" && args.reminder_ref === "missing") {
      return send({
        jsonrpc: "2.0",
        id: req.id,
        result: { isError: true, content: [{ type: "text", text: "No reminder has this id." }] }
      })
    }
    return send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ deleted: args.reminder_ref }) }],
        structuredContent: { deleted: args.reminder_ref }
      }
    })
  }
  send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } })
})
`

let directory = ""
let helperScript = ""

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "arden-apple-mcp-"))
  helperScript = join(directory, "arden-apple-mcp.mjs")
  await writeFile(helperScript, FAKE_APPLE_MCP, "utf8")
  await chmod(helperScript, 0o755)
})

afterAll(async () => {
  if (directory !== "") await rm(directory, { recursive: true, force: true })
})

const makeRuntime = () =>
  makeMcpRuntime({
    store: partialService<McpStore["Service"]>("McpStore", {}),
    vault: undefined,
    credentials: new KeyedSerialQueue(),
    operations: new KeyedSerialQueue(),
    secrets: makeMcpServerSecrets(undefined),
    tokenAuth: { identify: async () => null, headers: async () => undefined }
  })

describe("Bundled native Apple Apps MCP server", () => {
  it("exposes flat verb names, hides from user connector snapshot, auto-approves reads, and shows structured approval cards", async () => {
    const runtime = makeRuntime()
    try {
      const started = runtime.startBundled({
        name: "apple_apps",
        title: "Apple Apps",
        command: process.execPath,
        args: [helperScript]
      })
      const connected = await runtime.connect(started.config)
      expect(connected.status).toBe("connected")
      expect(runtime.isBundled("apple_apps")).toBe(true)
      expect(runtime.snapshot()).toEqual([])

      const bindings = runtime.bindings()
      expect(bindings.map((b) => b.fullName)).toEqual([
        "mac_calendar_list_calendars",
        "mac_calendar_create_event",
        "mac_reminders_delete"
      ])

      const listBinding = present(
        bindings.find((b) => b.fullName === "mac_calendar_list_calendars"),
        "list binding"
      )
      const createBinding = present(
        bindings.find((b) => b.fullName === "mac_calendar_create_event"),
        "create binding"
      )
      const deleteBinding = present(
        bindings.find((b) => b.fullName === "mac_reminders_delete"),
        "delete binding"
      )

      expect(listBinding.defaultApproval).toBe("approve")
      expect(createBinding.defaultApproval).toBe("ask")
      expect(deleteBinding.defaultApproval).toBe("ask")
      expect(deleteBinding.destructive).toBe(true)

      const connections = {
        call: async (input: {
          readonly serverName: string
          readonly remoteName: string
          readonly arguments: Readonly<Record<string, unknown>>
        }) => {
          const entry = runtime.get(input.serverName)
          if (entry?.client === undefined) throw new Error("not connected")
          return CallToolResultSchema.parse(
            await entry.client.callTool({
              name: input.remoteName,
              arguments: { ...input.arguments }
            })
          )
        }
      }

      const tools = bindings.map((binding) => makeMcpTool({ binding, connections }))
      const catalog = reachToolEntries(
        tools.map((t) => t.entry(() => ({ type: "object", properties: {} }))),
        {
          scope: "all",
          tools: new Map(tools.map((t) => [t.definition.name, t])),
          bus: { sdk: makeCodeModeSdk(tools), readOnly: false }
        }
      )
      expect(
        catalog.every(
          (e) =>
            e.meta.host?.["reach"] === "code_mode" &&
            String(e.meta.host["sdk"]).startsWith("arden.mcp.apple_apps.")
        )
      ).toBe(true)

      const ctx = {
        toolCallId: "call-1",
        signal: new AbortController().signal,
        run: serverRunContext(),
        messages: []
      }

      const listTool = present(
        tools.find((t) => t.definition.name === "mac_calendar_list_calendars"),
        "list tool"
      )
      const listed = await listTool.execute({}, ctx)
      expect(listed.content).toContain("Home")

      const createTool = present(
        tools.find((t) => t.definition.name === "mac_calendar_create_event"),
        "create tool"
      )
      const createPause = await createTool
        .execute({ title: "Dentist", start: "2026-11-18T09:30" }, ctx, { decision: "ask" })
        .catch((cause: unknown) => cause)
      expect(createPause).toBeInstanceOf(PauseRequested)
      const createCard = cleanApprovalDraft(
        createPause instanceof PauseRequested ? createPause.presentation : undefined
      )
      expect(createCard).toEqual({
        title: "Create Mac Calendar Event on Apple Apps?",
        fields: [
          { label: "Title", value: "Dentist" },
          { label: "Start", value: "2026-11-18T09:30" }
        ]
      })

      const deleteTool = present(
        tools.find((t) => t.definition.name === "mac_reminders_delete"),
        "delete tool"
      )
      const deletePause = await deleteTool
        .execute({ reminder_ref: "REM-1" }, ctx, { decision: "ask" })
        .catch((cause: unknown) => cause)
      expect(deletePause).toBeInstanceOf(PauseRequested)
      const deleteCard = cleanApprovalDraft(
        deletePause instanceof PauseRequested ? deletePause.presentation : undefined
      )
      expect(deleteCard?.title).toBe("Delete Reminder on Apple Apps?")
      expect(deleteCard?.fields).toEqual([{ label: "Reminder ref", value: "REM-1" }])
      expect(deleteCard?.note).toMatch(/no undo/i)

      await expect(
        deleteTool.execute(
          { reminder_ref: "missing" },
          { ...ctx, approval: { approved: true, feedback: null } }
        )
      ).rejects.toMatchObject({ message: "No reminder has this id." })
    } finally {
      await runtime.shutdown()
    }
  })
})
