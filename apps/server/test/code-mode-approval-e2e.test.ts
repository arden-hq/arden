import {
  MODEL_PROVIDER_PROTOCOL,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { permissionRoutes } from "@arden-hq/protocol/permissions"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRoutes } from "@arden-hq/protocol/sessions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { startServer } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { CODE_MODE_TOOL } from "../src/persistence/tools/tool-roles.js"
import { decisionBody, messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const MODEL = "approval-test"
const WORDS = "Write the report"

const modelHost: ModelHost = {
  models: [
    {
      id: MODEL,
      name: "Approval test",
      provider: { id: "fake", name: "Fake" },
      reasoningEfforts: [],
      context: { hardLimit: 200_000, compactionTrigger: 160_000 }
    }
  ],
  defaults: {
    chatModelId: MODEL,
    reasoningEfforts: {},
    roles: {
      background: { modelId: MODEL, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const cells = (target: string): ReadonlyArray<readonly [string, string]> => [
  ["load", `const body = ["hello"]; const render = (parts) => parts.join(" "); return body.length`],
  [
    "write",
    `if (await llm("Pick a word").catch(() => null)) return "already answered"; body.push("world"); return await arden.shell.run({ cmd: "echo " + render(body) + " >> ${target}", access: "host" })`
  ],
  ["after", `return "after: " + render(body)`]
]

const choosing = (request: ModelProviderRequest) =>
  request.messages.some(
    (message) => message.role === ROLE.user && message.content === "Pick a word"
  )

const scriptedProvider = (
  target: string,
  requests: Array<ModelProviderRequest>
): ModelProvider => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
  stream: (request) => {
    requests.push(request)
    if (choosing(request) && requests.filter(choosing).length === 1) throw new Error("Unavailable")
    const next = request.messages.some((message) => message.content === WORDS)
      ? cells(target).find(
          ([id]) =>
            !request.messages.some(
              (message) => message.role === ROLE.tool && message.tool_call_id === id
            )
        )
      : undefined
    const message = {
      role: ROLE.assistant,
      reasoning_content: null,
      content: next === undefined ? "Done." : null,
      tool_calls:
        next === undefined
          ? null
          : [
              {
                id: next[0],
                type: "function" as const,
                function: { name: CODE_MODE_TOOL, arguments: JSON.stringify({ code: next[1] }) }
              }
            ]
    }
    return [
      {
        _tag: "Completed",
        message,
        finish_reason: next === undefined ? "stop" : "tool_calls",
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: request.model
      }
    ]
  }
})

it.each([{ restart: false }, { restart: true }])(
  "keeps the original variables and fallback when an approved script resumes (server restarted: $restart)",
  { timeout: 60_000 },
  async ({ restart }) => {
    const folder = await mkdtemp(join(tmpdir(), "arden-approval-"))
    const target = join(folder, "report.txt")
    const requests: Array<ModelProviderRequest> = []
    const open = () =>
      startServer({
        port: 0,
        databasePath: join(folder, "arden.db"),
        provider: scriptedProvider(target, requests),
        modelHost,
        sharedSkillRoots: [],
        memory: false
      })
    let server = await open()
    try {
      const { session_id: sessionId } = sessionDecoders.createResponse(
        await (
          await server.fetch(sessionRoutes.collection, {
            method: "POST",
            headers,
            body: JSON.stringify(newChat())
          })
        ).json()
      )
      await server.fetch(permissionRoutes.session(sessionId), {
        method: "PATCH",
        headers,
        body: JSON.stringify({ approval_mode: "ask" })
      })
      const sent = await server.fetch(chatRoutes.message, {
        method: "POST",
        headers,
        body: chatRequests.message(messageInput(sessionId, WORDS)).body
      })
      const runId = receiptRunId(chatDecoders.receipt(await sent.json()))
      const approvals = async () => {
        const history = await server.fetch(
          chatRoutes.history({ sessionId, limit: 100, window: { kind: "latest" } })
        )
        return chatDecoders.history(await history.json()).runtime.pending_approvals
      }
      await expect.poll(async () => (await approvals()).length, { timeout: 20_000 }).toBe(1)
      if (restart) {
        await server.stop()
        server = await open()
      }
      const [card] = await approvals()
      if (card === undefined) throw new Error("expected an approval card")
      const approved = await server.fetch(chatRoutes.toolResult, {
        method: "POST",
        headers,
        body: chatRequests.toolResult({
          runId,
          toolId: card.tool_id,
          result: "",
          ...decisionBody(true, { askedAt: undefined, commandId: undefined })
        })
      })
      expect(approved.status).toBe(200)
      await expect
        .poll(
          async () =>
            runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status,
          { timeout: 20_000 }
        )
        .toBe("completed")
      expect(await approvals()).toEqual([])
      expect(requests.filter(choosing)).toHaveLength(1)
      expect(await readFile(target, "utf8")).toBe("hello world\n")
      expect(JSON.stringify(requests.at(-1)?.messages)).toContain("after: hello world")
    } finally {
      await server.stop()
      await rm(folder, { recursive: true, force: true })
    }
  }
)
