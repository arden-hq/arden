import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { MODEL_PROVIDER_PROTOCOL } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import type { ModelCapabilities, ModelProvider, ModelProviderRequest } from "@arden-hq/loop"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"

const headers = { "content-type": "application/json" }

const host = (outputCap?: number): ModelHost => ({
  models: [
    {
      id: "m",
      name: "m",
      provider: { id: "p", name: "P" },
      reasoningEfforts: [],
      context: {
        hardLimit: 32_768,
        compactionTrigger: 26_214,
        ...(outputCap === undefined ? {} : { outputCap })
      }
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
})

const recording = (outputLimit: ModelCapabilities["outputLimit"] = undefined) => {
  const requests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({
      hostedTools: [],
      structuredOutput: "native",
      ...(outputLimit === undefined ? {} : { outputLimit })
    }),
    stream: (request) => {
      requests.push(request)
      const hasSendMessage = request.tools.some((tool) => tool.name === SEND_MESSAGE_TOOL_NAME)
      return [
        {
          _tag: "Completed",
          message: hasSendMessage
            ? {
                role: ROLE.assistant,
                content: null,
                tool_calls: [
                  {
                    id: `call-send-${requests.length}`,
                    type: "function",
                    function: {
                      name: SEND_MESSAGE_TOOL_NAME,
                      arguments: JSON.stringify({ text: "Done.", end_turn: true })
                    }
                  }
                ],
                reasoning_content: null
              }
            : {
                role: ROLE.assistant,
                content: "Done.",
                tool_calls: null,
                reasoning_content: null
              },
          finish_reason: hasSendMessage ? "tool_calls" : "stop",
          usage: { prompt_tokens: 2, completion_tokens: 1 },
          model: request.model
        }
      ]
    }
  }
  return { requests, provider }
}

const chatTurn = async (provider: ModelProvider, modelHost: ModelHost): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "arden-step-limit-"))
  let server: ServerHandle | undefined
  try {
    server = await startServer({
      port: 0,
      databasePath: join(directory, "arden.db"),
      provider,
      modelHost,
      sharedSkillRoots: [],
      memory: false
    })
    const running = server
    const session = (await (
      await running.fetch("/sessions", { method: "POST", headers, body: JSON.stringify(newChat()) })
    ).json()) as { readonly session_id: string }
    const receipt = chatDecoders.receipt(
      await (
        await running.fetch(chatRoutes.message, {
          method: "POST",
          headers,
          body: chatRequests.message(messageInput(session.session_id, "Hi")).body
        })
      ).json()
    )
    const runId = receiptRunId(receipt)
    await expect
      .poll(
        async () =>
          runDecoders.detail(await (await running.fetch(runRoutes.detail(runId))).json()).status,
        { timeout: 15_000 }
      )
      .toBe("completed")
    return session.session_id
  } finally {
    await server?.stop().catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}

const chatSteps = (requests: ReadonlyArray<ModelProviderRequest>, sessionId: string) =>
  requests
    .filter((request) => request.cacheScope === sessionId)
    .map((request) => request.maxOutputTokens)

describe("a chat step's output limit", () => {
  it(
    "is the room the window leaves above the compaction trigger",
    { timeout: 30_000 },
    async () => {
      const model = recording()
      const sessionId = await chatTurn(model.provider, host())
      expect(chatSteps(model.requests, sessionId)).toEqual([32_768 - 26_214])
    }
  )

  it("is never more than the model's own output cap", { timeout: 30_000 }, async () => {
    const model = recording()
    const sessionId = await chatTurn(model.provider, host(1_024))
    expect(chatSteps(model.requests, sessionId)).toEqual([1_024])
  })

  it("is not set on a route that sends no output limit", { timeout: 30_000 }, async () => {
    const model = recording("omitted")
    const sessionId = await chatTurn(model.provider, host())
    expect(chatSteps(model.requests, sessionId)).toEqual([undefined])
  })
})
