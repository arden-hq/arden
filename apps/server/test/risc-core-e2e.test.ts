import { MODEL_PROVIDER_PROTOCOL } from "@arden-hq/loop"
import type { ChatMessage, ModelProvider, ModelProviderRequest } from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { mcpDecoders, mcpRequests, mcpRoutes } from "@arden-hq/protocol/mcp"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { CODE_MODE_TOOL } from "../src/persistence/tools/tool-roles.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const decodeSession = Schema.decodeUnknownSync(Schema.Struct({ session_id: Schema.String }))
const MCP_FIXTURE = fileURLToPath(new URL("./fixtures/mcp-stdio-server.mjs", import.meta.url))
const RESEARCH_TASK = "Read the shared notes and report what they say."

const modelHost: ModelHost = {
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: [],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: "m",
    reasoningEfforts: {},
    roles: {
      background: { modelId: "m", reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const SDK_SCRIPT = `
  const listed = await tools.list()
  const viaSdk = await arden.time.current_time({})
  const viaTools = await tools.current_time({})
  return {
    namespaces: listed.map((entry) => entry.namespace),
    files: Object.keys(arden.files).sort(),
    shell: Object.keys(arden.shell).sort(),
    mail: Object.keys(arden.mail).sort(),
    fixture: Object.keys(arden.mcp.fixture).sort(),
    echo: (await tools.describe("mcp__fixture__echo")).call,
    skills: [typeof arden.skills.list, typeof arden.skills.search],
    sameTool: viaSdk.content.length > 0 && viaTools.content.length > 0
  }
`

const text = (message: ChatMessage): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")

const call = (id: string, name: string, args: Readonly<Record<string, unknown>>) => ({
  role: ROLE.assistant,
  content: null,
  tool_calls: [
    { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }
  ],
  reasoning_content: null
})

const answered = (request: ModelProviderRequest, id: string): boolean =>
  request.messages.some((message) => message.role === ROLE.tool && message.tool_call_id === id)

const scripted = () => {
  const requests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      requests.push(request)
      const send = request.tools.some((tool) => tool.name === SEND_MESSAGE_TOOL_NAME)
      const finish = send
        ? call(`send-${requests.length}`, SEND_MESSAGE_TOOL_NAME, { text: "Done.", end_turn: true })
        : { role: ROLE.assistant, content: "Done.", tool_calls: null, reasoning_content: null }
      const research = request.messages.some((message) => text(message).includes(RESEARCH_TASK))
      const first = request.messages.find((message) => message.role === ROLE.user)
      const asked = first === undefined ? "" : text(first)
      const message = (() => {
        if (research)
          return answered(request, "research-action")
            ? finish
            : call("research-action", "run_action", { action: "space_archive", mode: "describe" })
        if (asked.startsWith("sdk") && !answered(request, "call-sdk"))
          return call("call-sdk", CODE_MODE_TOOL, { code: SDK_SCRIPT })
        if (asked.startsWith("sdk") && !answered(request, "call-sdk-2"))
          return call("call-sdk-2", CODE_MODE_TOOL, { code: "return 1" })
        if (asked.startsWith("spawn") && !answered(request, "call-spawn"))
          return call("call-spawn", "spawn_agent", {
            mode: "research",
            name: "Read notes",
            task: RESEARCH_TASK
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
  }
  return { requests, provider }
}

describe("the RISC core", () => {
  it(
    "keeps one static core and reaches every other tool through code_mode or run_action",
    { timeout: 120_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-risc-"))
      const model = scripted()
      let server: ServerHandle | undefined
      try {
        server = await startServer({
          port: 0,
          databasePath: join(directory, "arden.db"),
          provider: model.provider,
          modelHost,
          sharedSkillRoots: [],
          memory: false
        })
        const running = server
        const created = await running.fetch(mcpRoutes.collection, {
          method: "POST",
          headers,
          body: mcpRequests.create({
            name: "fixture",
            transport: {
              type: "stdio",
              command: process.execPath,
              args: [MCP_FIXTURE],
              environment: { set: {}, retain: [] },
              cwd: { kind: "home" }
            }
          })
        })
        expect(created.ok).toBe(true)
        await expect
          .poll(
            async () =>
              mcpDecoders
                .list(await (await running.fetch(mcpRoutes.collection)).json())
                .servers.find((each) => each.name === "fixture")?.status,
            { timeout: 30_000 }
          )
          .toBe("connected")
        const turn = async (words: string) => {
          const session = decodeSession(
            await (
              await running.fetch("/sessions", {
                method: "POST",
                headers,
                body: JSON.stringify(newChat())
              })
            ).json()
          )
          const receipt = chatDecoders.receipt(
            await (
              await running.fetch(chatRoutes.message, {
                method: "POST",
                headers,
                body: chatRequests.message(messageInput(session.session_id, words)).body
              })
            ).json()
          )
          const runId = receiptRunId(receipt)
          await expect
            .poll(
              async () =>
                runDecoders.detail(await (await running.fetch(runRoutes.detail(runId))).json())
                  .status,
              { timeout: 60_000 }
            )
            .toBe("completed")
          return session.session_id
        }

        const sdkSession = await turn("sdk tour")
        const steps = model.requests.filter((request) => request.cacheScope === sdkSession)
        expect(steps).toHaveLength(3)
        const declared = steps.map((request) => JSON.stringify(request.tools))
        expect(new Set(declared).size).toBe(1)
        const names = (steps[0]?.tools ?? []).map((tool) => tool.name).sort()
        expect(names).toEqual(RISC_CORE)
        const runtime = (steps[0]?.messages ?? [])
          .filter((message) => message.role === ROLE.developer)
          .map(text)
          .join("\n")
        expect(runtime).toMatch(/## Code Mode SDK[\s\S]*Core functions \(call directly\):/u)
        expect(runtime).toContain("arden.files.read(")
        expect(runtime).toContain("arden.shell.run(")
        expect(runtime).toMatch(/## Code Mode SDK[\s\S]*mail \(\d+\)[\s\S]*mcp\.fixture \(2\)/u)
        const sdkSection = /## Code Mode SDK[\s\S]*?(?=\n## |$)/u.exec(runtime)?.[0] ?? ""
        expect(Buffer.byteLength(sdkSection, "utf8")).toBeLessThan(6_000)
        expect(runtime).not.toContain("tool_search")
        expect(runtime).toMatch(
          /Direct actions \(call with run_action, never from a script\): [^\n]*space_archive[^\n]*vault_pay/u
        )
        const result = (steps[1]?.messages ?? []).find(
          (message) => message.role === ROLE.tool && message.tool_call_id === "call-sdk"
        )
        const content = result === undefined ? "" : text(result)
        const value: unknown = JSON.parse(
          content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)
        )
        expect(value).toMatchObject({
          namespaces: expect.arrayContaining([
            "calendar",
            "drive",
            "files",
            "mail",
            "mcp.fixture",
            "shell",
            "wiki",
            "sessions"
          ]),
          files: ["edit", "find", "list", "read", "search", "write"],
          shell: ["run", "stdin"],
          mail: expect.arrayContaining(["search", "send", "read", "draft"]),
          fixture: ["echo", "status"],
          echo: "arden.mcp.fixture.echo",
          skills: ["function", "function"],
          sameTool: true
        })

        const spawnSession = await turn("spawn a researcher")
        const parent = model.requests.filter((request) => request.cacheScope === spawnSession)
        const child = parent.filter((request) =>
          request.messages.some(
            (message) => message.role === ROLE.interaction && text(message).includes(RESEARCH_TASK)
          )
        )
        expect(child.length).toBeGreaterThan(0)
        const childNames = (child[0]?.tools ?? []).map((tool) => tool.name).sort()
        expect(childNames).toEqual([
          "agent_message",
          "ask_user",
          CODE_MODE_TOOL,
          "report",
          "run_action",
          "skill",
          "spawn_agent"
        ])
        await expect
          .poll(() =>
            model.requests
              .filter((request) => request.cacheScope === spawnSession)
              .flatMap((request) => request.messages)
              .find(
                (message) =>
                  message.role === ROLE.tool && message.tool_call_id === "research-action"
              )
          )
          .toMatchObject({ content: expect.stringContaining("is not an action in this run") })
      } finally {
        await server?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
})

const RISC_CORE = [
  "agent_message",
  "ask_user",
  "code_mode",
  "no_reply",
  "report",
  "run_action",
  "send_message",
  "skill",
  "spawn_agent"
]
