import { MODEL_PROVIDER_PROTOCOL } from "@arden-hq/loop"
import type { ChatMessage, ModelProvider, ModelProviderRequest } from "@arden-hq/loop"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { CODE_MODE_TOOL } from "../src/persistence/tools/tool-roles.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"
import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"

const headers = { "content-type": "application/json" }
const PINNED = "Quarterly totals: north 12, south 30."
const OPENING = "Opening question about the totals"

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
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const script = `
  const saved = await deliver(${JSON.stringify(PINNED)}, { title: "Totals" })
  const pinned = await ctx.pin(saved.ref, { label: "totals" })
  await ctx.setMode("immediate")
  const opening = (await ctx.list()).find((block) => block.preview.startsWith(${JSON.stringify(OPENING)}))
  const dropped = await ctx.unpin(opening.blockId)
  return { pinId: pinned.pinId, dropped }
`

const contentText = (message: ChatMessage): string =>
  typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")

const scripted = () => {
  const requests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      requests.push(request)
      const ran = request.messages.some(
        (message) => message.role === ROLE.tool && message.tool_call_id === "call-ctx"
      )
      const send = request.tools.some((tool) => tool.name === SEND_MESSAGE_TOOL_NAME)
      const call = (id: string, name: string, args: Readonly<Record<string, unknown>>) => ({
        role: ROLE.assistant,
        content: null,
        tool_calls: [
          { id, type: "function" as const, function: { name, arguments: JSON.stringify(args) } }
        ],
        reasoning_content: null
      })
      const finish = send
        ? call("call-send", SEND_MESSAGE_TOOL_NAME, { text: "Done.", end_turn: true })
        : { role: ROLE.assistant, content: "Done.", tool_calls: null, reasoning_content: null }
      const message = ran ? finish : call("call-ctx", CODE_MODE_TOOL, { code: script })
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

describe("Context VM in a real chat run", () => {
  it(
    "appends the pin at the next step and drops the unpinned block at once in immediate mode",
    { timeout: 60_000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), "arden-context-vm-"))
      const databasePath = join(directory, "arden.db")
      const model = scripted()
      let server: ServerHandle | undefined
      try {
        server = await startServer({
          port: 0,
          databasePath,
          provider: model.provider,
          modelHost,
          sharedSkillRoots: [],
          memory: false,
          idleCompactionAfterMs: 0
        })
        const running = server
        const session = (await (
          await running.fetch("/sessions", {
            method: "POST",
            headers,
            body: JSON.stringify(newChat())
          })
        ).json()) as { readonly session_id: string }
        const receipt = chatDecoders.receipt(
          await (
            await running.fetch(chatRoutes.message, {
              method: "POST",
              headers,
              body: chatRequests.message(messageInput(session.session_id, OPENING)).body
            })
          ).json()
        )
        const runId = receiptRunId(receipt)
        await expect
          .poll(
            async () =>
              runDecoders.detail(await (await running.fetch(runRoutes.detail(runId))).json())
                .status,
            { timeout: 30_000 }
          )
          .toBe("completed")

        const chatSteps = model.requests.filter(
          (request) => request.cacheScope === session.session_id
        )
        const first = chatSteps[0]?.messages ?? []
        const after = chatSteps[1]?.messages ?? []
        expect(first.some((message) => contentText(message).includes(OPENING))).toBe(true)
        expect(after.filter((message) => contentText(message).includes(PINNED))).toMatchObject([
          { role: ROLE.user, arden_context_source: "context_vm_pin" }
        ])
        expect(after.some((message) => contentText(message).includes(OPENING))).toBe(false)
        expect(after.some((message) => message.tool_call_id === "call-ctx")).toBe(true)

        await server.stop()
        server = undefined
        const database = new DatabaseSync(databasePath)
        try {
          const kept = database
            .prepare(
              "SELECT COUNT(*) AS n FROM session_messages WHERE session_id = ? AND role = 'user' AND message_json LIKE ?"
            )
            .get(session.session_id, `%${OPENING}%`)
          expect(kept).toEqual({ n: 1 })
        } finally {
          database.close()
        }
      } finally {
        await server?.stop().catch(() => undefined)
        await rm(directory, { recursive: true, force: true })
      }
    }
  )
})
