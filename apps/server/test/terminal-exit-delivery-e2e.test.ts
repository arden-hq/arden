import {
  MODEL_PROVIDER_PROTOCOL,
  type ChatMessage,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { CODE_MODE_TOOL } from "../src/persistence/tools/tool-roles.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))

const modelHost: ModelHost = {
  models: [
    {
      id: "terminal-test",
      name: "Terminal test",
      provider: { id: "fake", name: "Fake" },
      reasoningEfforts: [],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: "terminal-test",
    reasoningEfforts: {},
    roles: {
      background: { modelId: "terminal-test", reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const messageText = (message: ChatMessage): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content)

const toolCall = (id: string, name: string, args: unknown) => ({
  role: ROLE.assistant,
  content: null,
  tool_calls: [
    { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }
  ],
  reasoning_content: null
})

const finish = { role: ROLE.assistant, content: "Done.", tool_calls: null, reasoning_content: null }

const execCall = (id: string, input: { readonly cmd: string; readonly yield_time_ms: number }) =>
  toolCall(id, CODE_MODE_TOOL, {
    code: "return await arden.shell.exec_command(args)",
    args: input
  })

const scriptedProvider = (requests: Array<ModelProviderRequest>): ModelProvider => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request) => {
    requests.push(request)
    const result = (id: string) =>
      request.messages.find((message) => message.role === ROLE.tool && message.tool_call_id === id)
    const user = request.messages.find((message) => message.role === ROLE.user)
    const words = user === undefined ? "" : messageText(user)
    const message = (() => {
      if (words.startsWith("Exit wait test ")) {
        const launched = result("exec")
        if (launched === undefined)
          return execCall("exec", {
            cmd: exitOnFile(words.slice("Exit wait test ".length)),
            yield_time_ms: 300
          })
        const terminal = /session_id (\d+)/u.exec(messageText(launched))?.[1]
        if (terminal !== undefined && result("wait") === undefined)
          return toolCall("wait", CODE_MODE_TOOL, {
            code: `return await waitForEvent({ topic: "process.exited", match: { terminal_id: ${terminal} } });`
          })
      }
      if (words === "Restart notice test" && result("exec") === undefined)
        return execCall("exec", { cmd: "sleep 60", yield_time_ms: 300 })
      if (words.startsWith("Exit on file ") && result("exec") === undefined)
        return execCall("exec", {
          cmd: exitOnFile(words.slice("Exit on file ".length)),
          yield_time_ms: 300
        })
      return finish
    })()
    return [
      {
        _tag: "Completed",
        message,
        finish_reason: message.tool_calls === null ? "stop" : "tool_calls",
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: request.model
      }
    ]
  }
})

const exitOnFile = (file: string) =>
  `while [ ! -f "${file}" ]; do sleep 0.05; done; echo exit-marker`

const withRuntime = async (
  use: (input: {
    readonly open: () => Promise<ServerHandle>
    readonly stop: () => Promise<void>
    readonly db: () => DatabaseSync
    readonly directory: string
    readonly requests: ReadonlyArray<ModelProviderRequest>
  }) => Promise<void>
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-terminal-exit-"))
  const databasePath = join(directory, "arden.db")
  const db = () => {
    const sql = new DatabaseSync(databasePath)
    sql.exec("PRAGMA busy_timeout = 2000")
    return sql
  }
  const requests: Array<ModelProviderRequest> = []
  const provider = scriptedProvider(requests)
  let server: ServerHandle | undefined
  const stop = async () => {
    await server?.stop()
    server = undefined
  }
  const open = async () => {
    await stop()
    server = await startServer({
      port: 0,
      databasePath,
      provider,
      modelHost,
      sharedSkillRoots: [],
      memory: false
    })
    return server
  }
  try {
    await use({ open, stop, db, directory, requests })
  } finally {
    await stop()
    await rm(directory, { recursive: true, force: true })
  }
}

const startTurn = async (server: ServerHandle, words: string) => {
  const created = await server.fetch("/sessions", {
    method: "POST",
    headers,
    body: JSON.stringify(newChat())
  })
  expect(created.ok).toBe(true)
  const { session_id: sessionId } = decodeSession(await created.json())
  const response = await server.fetch(chatRoutes.message, {
    method: "POST",
    headers,
    body: chatRequests.message(
      messageInput(sessionId, words, { approvalMode: { kind: "mode", mode: "allow" } })
    ).body
  })
  expect(response.ok).toBe(true)
  return { sessionId, runId: receiptRunId(chatDecoders.receipt(await response.json())) }
}

const runStatus = async (server: ServerHandle, runId: string) =>
  runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status

const noticesSeen = (requests: ReadonlyArray<ModelProviderRequest>, words: string) =>
  requests.flatMap((request) =>
    request.messages.map(messageText).filter((text) => text.includes(words))
  ).length > 0

const count = (sql: DatabaseSync, query: string): unknown => sql.prepare(query).get()?.["n"]

it(
  "pushes a detached command's exit to its chat and wakes a script waiting on process.exited",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, db, directory, requests }) => {
      const server = await open()
      using sql = db()
      const gate = join(directory, "exit")
      const { runId } = await startTurn(server, `Exit wait test ${gate}`)
      await expect.poll(() => runStatus(server, runId), { timeout: 15_000 }).toBe("completed")
      expect(
        sql
          .prepare("SELECT state, outcome FROM terminal_notices WHERE tool_call_id LIKE 'exec%'")
          .all()
      ).toEqual([{ state: "running", outcome: null }])
      const waitState = () =>
        sql
          .prepare(
            "SELECT status, (SELECT COUNT(*) FROM script_waits WHERE script_ref = script.script_ref AND status = 'waiting') AS waits FROM code_mode_scripts AS script WHERE origin_tool_call_id = 'wait'"
          )
          .get()
      expect(waitState()).toEqual({ status: "running", waits: 1 })
      await writeFile(gate, "")
      await expect.poll(waitState, { timeout: 15_000 }).toEqual({ status: "succeeded", waits: 0 })
      const body = String(
        sql
          .prepare(
            "SELECT body FROM automation_deliveries WHERE json_extract(payload, '$.workflowRef') = (SELECT script_ref FROM code_mode_scripts WHERE origin_tool_call_id = 'wait')"
          )
          .get()?.["body"]
      )
      expect(body).toContain('"topic": "process.exited"')
      expect(body).toContain('"outcome": "completed"')
      expect(body).toContain('"exit_code": 0')
      await expect
        .poll(() => noticesSeen(requests, "The command you left running exited with code 0"), {
          timeout: 15_000
        })
        .toBe(true)
      expect(noticesSeen(requests, "exit-marker")).toBe(true)
      await expect
        .poll(() => count(sql, "SELECT COUNT(*) AS n FROM terminal_notices"), { timeout: 10_000 })
        .toBe(0)
      expect(
        count(sql, "SELECT COUNT(*) AS n FROM tool_calls WHERE tool_name = 'write_stdin'")
      ).toBe(0)
      expect(await readdir(directory)).not.toContain("terminals.json")
    })
  }
)

it(
  "persists a natural exit during shutdown and retries delivery without duplicating the chat message",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, stop, db, directory, requests }) => {
      const server = await open()
      using sql = db()
      const gate = join(directory, "exit")
      const { runId } = await startTurn(server, `Exit on file ${gate}`)
      await expect.poll(() => runStatus(server, runId), { timeout: 15_000 }).toBe("completed")
      await server.drain()
      await writeFile(gate, "")
      await expect
        .poll(() => sql.prepare("SELECT state, outcome FROM terminal_notices").all())
        .toEqual([{ state: "pending", outcome: "completed" }])
      await stop()
      expect(noticesSeen(requests, "The command you left running exited")).toBe(false)

      sql.prepare("UPDATE terminal_notices SET due_at_ms = ?").run(Date.now() + 2_500)
      await open()
      sql.exec(`CREATE TRIGGER reject_exit_notice BEFORE INSERT ON session_messages
        WHEN new.role = 'interaction'
          AND instr(new.message_json, 'The command you left running exited') > 0 BEGIN
          SELECT RAISE(ABORT, 'Temporary write failure');
        END`)
      await expect
        .poll(() => sql.prepare("SELECT MAX(attempt) AS attempt FROM terminal_notices").get(), {
          timeout: 10_000
        })
        .toEqual({ attempt: 1 })
      sql.exec("DROP TRIGGER reject_exit_notice")
      sql.exec(`CREATE TRIGGER reject_notice_ack BEFORE DELETE ON terminal_notices BEGIN
        SELECT RAISE(ABORT, 'Temporary acknowledgement failure');
      END`)
      const delivered = () =>
        count(
          sql,
          "SELECT COUNT(*) AS n FROM session_messages WHERE role = 'interaction' AND instr(message_json, 'The command you left running exited') > 0"
        )
      await expect.poll(delivered, { timeout: 15_000 }).toBe(1)
      expect(sql.prepare("SELECT state FROM terminal_notices").all()).toEqual([
        { state: "pending" }
      ])
      await stop()
      sql.exec("DROP TRIGGER reject_notice_ack")
      await open()
      await expect.poll(() => count(sql, "SELECT COUNT(*) AS n FROM terminal_notices")).toBe(0)
      expect(delivered()).toBe(1)
      expect(noticesSeen(requests, "Last output:\nexit-marker")).toBe(true)
    })
  }
)

it(
  "tells the chat about a detached command that a restart stopped",
  { timeout: 45_000 },
  async () => {
    await withRuntime(async ({ open, stop, db, directory, requests }) => {
      const server = await open()
      using sql = db()
      const { runId } = await startTurn(server, "Restart notice test")
      await expect.poll(() => runStatus(server, runId), { timeout: 15_000 }).toBe("completed")
      expect(
        sql
          .prepare("SELECT state, command FROM terminal_notices WHERE tool_call_id LIKE 'exec%'")
          .all()
      ).toEqual([{ state: "running", command: "sleep 60" }])
      await stop()
      expect(noticesSeen(requests, "Arden restarted while the command was detached")).toBe(false)
      await open()
      await expect
        .poll(() => noticesSeen(requests, "Arden restarted while the command was detached"), {
          timeout: 15_000
        })
        .toBe(true)
      await expect
        .poll(() => count(sql, "SELECT COUNT(*) AS n FROM terminal_notices"), { timeout: 10_000 })
        .toBe(0)
      expect(
        sql
          .prepare("SELECT json_extract(payload_json, '$.outcome') AS outcome FROM script_events")
          .all()
      ).toEqual([{ outcome: "cancelled" }])
      expect(await readdir(directory)).not.toContain("terminals.json")
    })
  }
)

it(
  "imports outstanding notices from the old terminal manifest once",
  { timeout: 30_000 },
  async () => {
    await withRuntime(async ({ open, stop, db, directory }) => {
      const first = await open()
      const { sessionId, runId } = await startTurn(first, "Legacy fixture")
      await expect.poll(() => runStatus(first, runId)).toBe("completed")
      await stop()

      const command = { sessionId, id: 1, command: "true", approvalMode: "allow" }
      await writeFile(
        join(directory, "terminals.json"),
        JSON.stringify({
          running: [{ ...command, id: 2, toolCallId: "legacy-running", startedAt: Date.now() }],
          pending: [
            {
              ...command,
              toolCallId: "legacy-completed",
              clientId: "terminal-exit:legacy-completed",
              content: "Legacy terminal finished.",
              outcome: "completed"
            }
          ]
        })
      )
      using sql = db()
      const expected = [
        { client_id: "terminal-exit:legacy-completed" },
        { client_id: "terminal-restart:legacy-running" }
      ]
      const delivered = () =>
        sql
          .prepare(
            "SELECT client_id FROM session_messages WHERE session_id = ? AND client_id IN (?, ?) ORDER BY client_id"
          )
          .all(sessionId, ...expected.map((row) => row.client_id))
      await open()
      await expect.poll(delivered, { timeout: 10_000 }).toEqual(expected)
      expect(await readdir(directory)).not.toContain("terminals.json")
      await open()
      await expect.poll(() => count(sql, "SELECT COUNT(*) AS n FROM terminal_notices")).toBe(0)
      expect(delivered()).toEqual(expected)
    })
  }
)
