import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { MODEL_PROVIDER_PROTOCOL, ToolChoice } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import type { ModelProvider, ModelProviderRequest, Toolset } from "@arden-hq/loop"
import { SemanticResponseError } from "@arden-hq/loop/provider-kit"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { makeLoopChatRunner, startServer, type ServerHandle } from "../src/index.js"

const headers = { "content-type": "application/json" }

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

const toolset: Toolset = {
  entries: () => [],
  loadedNames: () => new Set(),
  load: () => undefined,
  execute: () => ({ content: "", preview: "" })
}

const startRun = async (server: ServerHandle): Promise<string> => {
  const session = (await (
    await server.fetch("/sessions", {
      method: "POST",
      headers,
      body: JSON.stringify(newChat({ name: "Overflow" }))
    })
  ).json()) as { readonly session_id: string }
  const receipt = chatDecoders.receipt(
    await (
      await server.fetch(chatRoutes.message, {
        method: "POST",
        headers,
        body: chatRequests.message(messageInput(session.session_id, "Go on")).body
      })
    ).json()
  )
  return receiptRunId(receipt)
}

const runStatus = async (server: ServerHandle, runId: string) =>
  runDecoders.detail(await (await server.fetch(runRoutes.detail(runId))).json()).status

const overflowingOnce = () => {
  const requests: Array<ModelProviderRequest> = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    stream: (request) => {
      requests.push(request)
      if (requests.length === 1)
        throw new SemanticResponseError("input exceeds the window", "context_length_exceeded")
      return [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: "Done.",
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 2, completion_tokens: 1 },
          model: request.model
        }
      ]
    }
  }
  return { requests, provider }
}

it(
  "a request refused as too long is compacted with overflow set and sent again",
  { timeout: 20_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-overflow-"))
    const model = overflowingOnce()
    const overflowAsked: Array<boolean> = []
    let server: ServerHandle | undefined
    try {
      server = await startServer({
        port: 0,
        databasePath: join(directory, "arden.db"),
        modelHost,
        runner: makeLoopChatRunner({
          provider: model.provider,
          toolset,
          compact: async (input) => {
            overflowAsked.push(input.overflow)
            return input.overflow
              ? {
                  kind: "replacement",
                  messages: [
                    ...input.messages,
                    ...input.messages.slice(0, 1).map((first) => ({
                      ...first,
                      message_id: "summary-1",
                      content: "compacted history"
                    }))
                  ]
                }
              : { kind: "unchanged" }
          }
        })
      })
      const runId = await startRun(server)
      await expect
        .poll(() => runStatus(present(server), runId), { timeout: 8_000 })
        .toBe("completed")
      expect(overflowAsked).toEqual([false, true])
      expect(model.requests).toHaveLength(2)
      const sent = model.requests.map((request) => JSON.stringify(request.messages))
      expect(sent[0]).not.toContain("compacted history")
      expect(sent[1]).toContain("compacted history")
    } finally {
      await server?.stop().catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
  }
)

it(
  "a request refused as too long fails the run when nothing can be compacted",
  { timeout: 20_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-overflow-"))
    const model = overflowingOnce()
    let server: ServerHandle | undefined
    try {
      server = await startServer({
        port: 0,
        databasePath: join(directory, "arden.db"),
        modelHost,
        runner: makeLoopChatRunner({
          provider: model.provider,
          toolset,
          compact: async () => ({ kind: "unchanged" })
        })
      })
      const runId = await startRun(server)
      await expect.poll(() => runStatus(present(server), runId), { timeout: 8_000 }).toBe("error")
      expect(model.requests).toHaveLength(1)
    } finally {
      await server?.stop().catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
  }
)

it(
  "a transient compaction provider error does not prevent immediate overflow compaction recovery",
  { timeout: 20_000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-overflow-transient-"))
    let compactionAttempts = 0
    let turnTwoAttempts = 0
    let overflowed = false
    let retriedWithHandoff = false
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: (request) => {
        const lastContent = String(request.messages.at(-1)?.content ?? "")
        if (
          request.toolChoice === ToolChoice.NONE &&
          lastContent.includes("Return only the handoff")
        ) {
          compactionAttempts += 1
          if (!overflowed) throw new Error("transient compaction 503")
          return [
            {
              _tag: "Completed",
              message: {
                role: ROLE.assistant,
                content: "Handoff summary.",
                tool_calls: null,
                reasoning_content: null
              },
              finish_reason: "stop",
              usage: { prompt_tokens: 50, completion_tokens: 10 },
              model: request.model
            }
          ]
        }
        const isTurnTwo =
          request.cacheScope !== undefined &&
          request.toolChoice !== ToolChoice.NONE &&
          request.responseFormat?.name === "desktop_reply" &&
          request.messages.some(
            (m) =>
              m.role === ROLE.user &&
              typeof m.content === "string" &&
              m.content.includes("Turn two")
          )
        if (isTurnTwo) {
          turnTwoAttempts += 1
          if (!overflowed) {
            overflowed = true
            throw new SemanticResponseError("input exceeds the window", "context_length_exceeded")
          }
          retriedWithHandoff = JSON.stringify(request.messages).includes("Handoff summary.")
        }
        return [
          {
            _tag: "Completed",
            message: {
              role: ROLE.assistant,
              content: JSON.stringify({ messages: [`Reply: ${"detail ".repeat(120)}`] }),
              tool_calls: null,
              reasoning_content: null
            },
            finish_reason: "stop",
            usage: { prompt_tokens: 110_000, completion_tokens: 50 },
            model: request.model
          }
        ]
      }
    }
    let server: ServerHandle | undefined
    try {
      server = await startServer({
        port: 0,
        databasePath: join(directory, "arden.db"),
        provider,
        sharedSkillRoots: [],
        memory: false,
        idleCompactionAfterMs: 0,
        modelHost: {
          ...modelHost,
          models: [
            {
              ...modelHost.models[0],
              context: { hardLimit: 128_000, compactionTrigger: 100 }
            }
          ]
        }
      })
      const session = (await (
        await server.fetch("/sessions", {
          method: "POST",
          headers,
          body: JSON.stringify(newChat({ name: "Transient compaction" }))
        })
      ).json()) as { readonly session_id: string }
      const sendTurn = async (text: string) => {
        const receipt = chatDecoders.receipt(
          await (
            await present(server).fetch(chatRoutes.message, {
              method: "POST",
              headers,
              body: chatRequests.message(messageInput(session.session_id, text)).body
            })
          ).json()
        )
        const runId = receiptRunId(receipt)
        await expect
          .poll(() => runStatus(present(server), runId), { timeout: 8_000 })
          .toBe("completed")
      }
      await sendTurn(`Turn one ${"alpha ".repeat(120)}`)
      await sendTurn(`Turn two ${"beta ".repeat(120)}`)
      expect(overflowed).toBe(true)
      expect(compactionAttempts).toBeGreaterThanOrEqual(2)
      expect(turnTwoAttempts).toBe(2)
      expect(retriedWithHandoff).toBe(true)
    } finally {
      await server?.stop().catch(() => undefined)
      await rm(directory, { recursive: true, force: true })
    }
  }
)

const present = (server: ServerHandle | undefined): ServerHandle => {
  if (server === undefined) throw new Error("the server is not running")
  return server
}
