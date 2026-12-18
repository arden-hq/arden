import { messageInput, receiptRunId } from "./fixtures/chat-requests.js"
import { newChat } from "./fixtures/new-chat.js"
import { sha256Hex } from "@arden-hq/std/hash"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { makeOpenAiResponsesProvider } from "@arden-hq/loop/providers/openai-responses"
import { chatDecoders, chatRequests, chatRoutes } from "@arden-hq/protocol/chat"
import { runDecoders, runEncoders, runRoutes } from "@arden-hq/protocol/runs"
import { sessionDecoders, sessionRoutes } from "@arden-hq/protocol/sessions"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { CODE_MODE_TOOL } from "../src/persistence/tools/tool-roles.js"
import { SEND_MESSAGE_TOOL_NAME } from "../src/persistence/transcript/delivered-messages.js"

const headers = { "content-type": "application/json" }
const MODEL = "fixture/gpt-test"
const encoder = new TextEncoder()

const modelHost: ModelHost = {
  models: [
    {
      id: MODEL,
      name: "GPT test",
      provider: { id: "openai", name: "OpenAI" },
      reasoningEfforts: [],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: MODEL,
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const shellCall = (callId: string, cmd: string) => ({
  type: "function_call",
  id: "fc-1",
  call_id: callId,
  name: CODE_MODE_TOOL,
  arguments: JSON.stringify({
    code: `return await arden.shell.run(${JSON.stringify({ cmd, yield_time_ms: 25_000 })})`
  }),
  status: "completed"
})

const shellMarker = async () => {
  const folder = await mkdtemp(join(tmpdir(), "arden-shell-"))
  cleanups.push(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, "pid")
  return {
    file,
    pid: async (): Promise<number> => {
      await expect
        .poll(() => readFile(file, "utf8").catch(() => ""), { timeout: 20_000 })
        .not.toBe("")
      return Number((await readFile(file, "utf8")).trim())
    }
  }
}

interface Wire {
  readonly send: (event: Readonly<Record<string, unknown>>) => void
  readonly end: () => void
  readonly read: () => Promise<void>
}

interface Exchange {
  readonly body: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal | undefined
}

type Script = (wire: Wire, exchange: Exchange) => void | Response

const sse = (script: Script, exchange: Exchange): Response => {
  let open = true
  let replaced: Response | undefined
  const reads: Array<() => void> = []
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      for (const read of reads.splice(0)) read()
    },
    start(controller) {
      const result = script(
        {
          send: (event) => {
            if (open) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
          },
          end: () => {
            if (!open) return
            open = false
            controller.close()
          },
          read: () =>
            new Promise<void>((resolve) => {
              reads.push(resolve)
            })
        },
        exchange
      )
      if (result instanceof Response) replaced = result
    }
  })
  return (
    replaced ??
    new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
  )
}

const consumed = async (wire: Wire): Promise<void> => {
  await wire.read()
  wire.send({ type: "response.in_progress" })
  await wire.read()
}

const usage = { input_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens: 3 }

const plainAnswer = (wire: Wire, text: string): void => {
  wire.send({ type: "response.output_text.delta", output_index: 0, delta: text })
  wire.send({
    type: "response.completed",
    response: {
      id: `resp-${text.length}`,
      output: [
        {
          id: `msg-${text.length}`,
          type: "message",
          role: ROLE.assistant,
          content: [{ type: "output_text", text }],
          status: "completed"
        }
      ],
      usage
    }
  })
  wire.end()
}

let sendCallSeq = 0

const answer = (wire: Wire, text: string, outputIndex = 0): void => {
  sendCallSeq += 1
  const args = JSON.stringify({ text, end_turn: true })
  const item = {
    type: "function_call",
    id: `fc-send-${sendCallSeq}`,
    call_id: `call-send-${sendCallSeq}`,
    name: SEND_MESSAGE_TOOL_NAME,
    arguments: args,
    status: "completed"
  }
  wire.send({
    type: "response.output_item.added",
    output_index: outputIndex,
    item: { ...item, arguments: "", status: "in_progress" }
  })
  wire.send({
    type: "response.function_call_arguments.delta",
    output_index: outputIndex,
    item_id: item.id,
    delta: args
  })
  wire.send({
    type: "response.function_call_arguments.done",
    output_index: outputIndex,
    item_id: item.id,
    arguments: args
  })
  wire.send({ type: "response.output_item.done", output_index: outputIndex, item })
  wire.send({
    type: "response.completed",
    response: {
      id: `resp-send-${sendCallSeq}`,
      output: [item],
      usage
    }
  })
  wire.end()
}

const TURN_MARK = "[turn] "

const isOwnChatTurn = (body: Readonly<Record<string, unknown>>): boolean => {
  const tools = Array.isArray(body["tools"]) ? body["tools"] : []
  return tools.length > 1 && JSON.stringify(body["input"] ?? []).includes(TURN_MARK)
}

const rig = (pick: (exchange: Exchange, index: number) => Script) => {
  const exchanges: Array<Exchange> = []
  const fetchImpl: typeof globalThis.fetch = async (_input, init) => {
    const text = typeof init?.body === "string" ? init.body : "{}"
    const exchange: Exchange = {
      body: JSON.parse(text) as Readonly<Record<string, unknown>>,
      signal: init?.signal ?? undefined
    }
    if (!isOwnChatTurn(exchange.body)) return sse((wire) => plainAnswer(wire, "ok"), exchange)
    exchanges.push(exchange)
    return sse(pick(exchange, exchanges.length - 1), exchange)
  }
  const provider = makeOpenAiResponsesProvider({
    fetch: fetchImpl,
    auth: { headers: async () => ({ authorization: "Bearer test" }) }
  })
  return { provider, exchanges }
}

const inputText = (exchange: Exchange): string => JSON.stringify(exchange.body["input"] ?? [])

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
})

const started = async (
  provider: ReturnType<typeof rig>["provider"],
  reopened?: { readonly folder: string; readonly sessionId: string },
  host: ModelHost = modelHost
) => {
  const folder = reopened?.folder ?? (await mkdtemp(join(tmpdir(), "arden-turn-runtime-")))
  if (reopened === undefined) cleanups.push(() => rm(folder, { recursive: true, force: true }))
  const databasePath = join(folder, "arden.db")
  const server: ServerHandle = await startServer({
    port: 0,
    databasePath,
    sharedSkillRoots: [],
    memory: false,
    provider,
    modelHost: host
  })
  cleanups.push(() => server.stop())
  const json = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await server.fetch(path, init)
    const text = await response.text()
    return text === "" ? undefined : JSON.parse(text)
  }
  const sessionId =
    reopened?.sessionId ??
    sessionDecoders.createResponse(
      await json(sessionRoutes.collection, {
        method: "POST",
        headers,
        body: JSON.stringify(newChat())
      })
    ).session_id
  const send = async (text: string, fields: Parameters<typeof messageInput>[2] = {}) =>
    chatDecoders.receipt(
      await json(chatRoutes.message, {
        method: "POST",
        headers,
        body: chatRequests.message(messageInput(sessionId, `${TURN_MARK}${text}`, fields)).body
      })
    )
  const status = async (runId: string) =>
    runDecoders.detail(await json(runRoutes.detail(runId))).status
  const settled = (runId: string, expected: string) =>
    expect.poll(() => status(runId), { timeout: 20_000, interval: 100 }).toBe(expected)
  const history = async () =>
    chatDecoders.history(
      await json(chatRoutes.history({ sessionId, limit: 100, window: { kind: "latest" } }))
    ).transcript.rows
  const turnWork = async (turnId: string) =>
    (
      await server.fetch(
        chatRoutes.turnWork({
          sessionId,
          turnId,
          limit: 100,
          view: "full",
          window: { kind: "latest" }
        })
      )
    ).text()
  const cancel = async (runId: string) => {
    const response = await server.fetch(chatRoutes.cancel, {
      method: "POST",
      headers,
      body: chatRequests.cancel({ kind: "run", runId })
    })
    return { ok: response.ok, body: await response.json() }
  }
  const stop = () => server.stop({ reason: "quit", budgetMs: 5_500 })
  const answerQuestion = async (questionId: string, text: string) =>
    (
      await server.fetch(runRoutes.answerQuestion(questionId), {
        method: "POST",
        headers,
        body: runEncoders.answerQuestion({ client_id: "test", answer: { kind: "text", text } })
      })
    ).ok
  return {
    send,
    status,
    settled,
    history,
    turnWork,
    cancel,
    stop,
    answerQuestion,
    databasePath,
    folder,
    sessionId
  }
}

const assistantTexts = (messages: ReadonlyArray<{ readonly role: string }>): Array<string> =>
  messages.flatMap((message) =>
    message.role === ROLE.assistant && "content" in message && typeof message.content === "string"
      ? [message.content]
      : []
  )

describe("a chat turn over the OpenAI SDK transport", () => {
  it(
    "streams reasoning, runs a tool call, and answers in the next step",
    { timeout: 60_000 },
    async () => {
      const model = rig((exchange) =>
        inputText(exchange).includes("function_call_output")
          ? (wire) => answer(wire, "It is noon.")
          : (wire) => {
              wire.send({
                type: "response.reasoning_summary_text.delta",
                output_index: 0,
                delta: "Checking the clock."
              })
              wire.send({
                type: "response.output_item.added",
                output_index: 1,
                item: {
                  type: "function_call",
                  id: "fc-1",
                  call_id: "call-time",
                  name: "current_time",
                  arguments: "",
                  status: "in_progress"
                }
              })
              wire.send({
                type: "response.function_call_arguments.delta",
                output_index: 1,
                delta: "{}"
              })
              wire.send({
                type: "response.function_call_arguments.done",
                output_index: 1,
                name: "current_time"
              })
              wire.send({
                type: "response.completed",
                response: {
                  id: "resp-tool",
                  output: [
                    {
                      type: "reasoning",
                      id: "rs-1",
                      summary: [{ type: "summary_text", text: "Checking the clock." }],
                      status: "completed"
                    },
                    {
                      type: "function_call",
                      id: "fc-1",
                      call_id: "call-time",
                      name: "current_time",
                      arguments: "{}",
                      status: "completed"
                    }
                  ],
                  usage
                }
              })
              wire.end()
            }
      )
      const chat = await started(model.provider)
      const runId = receiptRunId(await chat.send("What time is it?"))
      await chat.settled(runId, "completed")

      expect(model.exchanges.length).toBeGreaterThanOrEqual(2)
      const followUp = model.exchanges.at(-1)
      expect(followUp === undefined ? "" : inputText(followUp)).toContain("call-time")
      const messages = await chat.history()
      expect(assistantTexts(messages)).toContain("It is noon.")
      const user = messages.find((message) => message.role === ROLE.user)
      const work = await chat.turnWork(user?.turnId ?? "")
      expect(work).toContain("call-time")
      expect(work).toContain("current_time")
    }
  )

  it(
    "replays the previous turn's encrypted reasoning on the next turn",
    { timeout: 60_000 },
    async () => {
      const model = rig((exchange) =>
        inputText(exchange).includes("Next")
          ? (wire) => answer(wire, "Second answer.")
          : (wire) => {
              wire.send({ type: "response.output_text.delta", output_index: 1, delta: "First." })
              wire.send({
                type: "response.completed",
                response: {
                  id: "resp-reasoned",
                  output: [
                    {
                      type: "reasoning",
                      id: "rs-kept",
                      encrypted_content: "sealed-thought",
                      summary: [],
                      status: "completed"
                    },
                    {
                      id: "msg-first",
                      type: "message",
                      role: ROLE.assistant,
                      content: [{ type: "output_text", text: "First." }],
                      status: "completed"
                    }
                  ],
                  usage
                }
              })
              wire.end()
            }
      )
      const chat = await started(model.provider)
      await chat.settled(receiptRunId(await chat.send("Think first")), "completed")
      await chat.settled(receiptRunId(await chat.send("Next")), "completed")
      const next = model.exchanges.at(-1)
      expect(next === undefined ? "" : inputText(next)).toContain("sealed-thought")
    }
  )

  it(
    "stops a streaming turn on cancel and answers the next message",
    { timeout: 60_000 },
    async () => {
      let streaming: () => void = () => {}
      const begun = new Promise<void>((resolve) => {
        streaming = resolve
      })
      let closed = false
      const model = rig((exchange) =>
        inputText(exchange).includes("Again")
          ? (wire) => answer(wire, "Back again.")
          : (wire, current) => {
              wire.send({ type: "response.output_text.delta", output_index: 0, delta: "Long" })
              current.signal?.addEventListener("abort", () => {
                closed = true
              })
              void consumed(wire).then(streaming)
            }
      )
      const chat = await started(model.provider)
      const runId = receiptRunId(await chat.send("Write a long story"))
      await begun
      const stopped = await chat.cancel(runId)
      expect(stopped.ok).toBe(true)
      expect(() => chatDecoders.cancel(stopped.body)).not.toThrow()
      await chat.settled(runId, "cancelled")
      await expect.poll(() => closed, { timeout: 5_000 }).toBe(true)

      expect(assistantTexts(await chat.history())).toEqual([])

      const next = receiptRunId(await chat.send("Again"))
      await chat.settled(next, "completed")
      expect(assistantTexts(await chat.history())).toContain("Back again.")
      const again = model.exchanges.at(-1)
      expect(again === undefined ? "" : inputText(again)).toContain("Long")
    }
  )

  it("keeps nothing when a turn is stopped before any output", { timeout: 60_000 }, async () => {
    let streaming: () => void = () => {}
    const begun = new Promise<void>((resolve) => {
      streaming = resolve
    })
    const model = rig(() => () => streaming())
    const chat = await started(model.provider)
    const runId = receiptRunId(await chat.send("Say nothing"))
    await begun
    expect((await chat.cancel(runId)).ok).toBe(true)
    await chat.settled(runId, "cancelled")
    expect(assistantTexts(await chat.history())).toEqual([])
  })

  it(
    "keeps the text but not a tool call still being written when stopped",
    { timeout: 60_000 },
    async () => {
      let streaming: () => void = () => {}
      const begun = new Promise<void>((resolve) => {
        streaming = resolve
      })
      const model = rig((exchange) =>
        inputText(exchange).includes("Again")
          ? (wire) => answer(wire, "Back again.")
          : (wire) => {
              wire.send({
                type: "response.output_text.delta",
                output_index: 0,
                delta: "Let me look"
              })
              wire.send({
                type: "response.output_item.added",
                output_index: 1,
                item: {
                  type: "function_call",
                  id: "fc-1",
                  call_id: "call-half",
                  name: CODE_MODE_TOOL,
                  arguments: '{"code":'
                }
              })
              void consumed(wire).then(streaming)
            }
      )
      const chat = await started(model.provider)
      const runId = receiptRunId(await chat.send("Look it up"))
      await begun
      expect((await chat.cancel(runId)).ok).toBe(true)
      await chat.settled(runId, "cancelled")
      expect(assistantTexts(await chat.history())).toEqual([])

      await chat.settled(receiptRunId(await chat.send("Again")), "completed")
      const again = model.exchanges.at(-1)
      const input = again === undefined ? "" : inputText(again)
      expect(input).toContain("Let me look")
      expect(input).not.toContain("call-half")
    }
  )

  it(
    "shows the model no UUID and no long hex id in a plain turn",
    { timeout: 60_000 },
    async () => {
      const model = rig(() => (wire) => answer(wire, "Hi."))
      const chat = await started(model.provider)
      await chat.settled(receiptRunId(await chat.send("Hello")), "completed")
      await chat.settled(receiptRunId(await chat.send("Again")), "completed")
      const raw = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{24,}\b/
      expect(model.exchanges.map(inputText).flatMap((text) => text.match(raw) ?? [])).toEqual([])
    }
  )

  it("never shows the model a question's id", { timeout: 60_000 }, async () => {
    const askUser: Script = (wire) => {
      const item = {
        type: "function_call",
        id: "fc-ask",
        call_id: "call-ask",
        name: "ask_user",
        arguments: JSON.stringify({ prompt: "Which colour?", detail: null }),
        status: "completed"
      }
      wire.send({ type: "response.output_item.added", output_index: 0, item })
      wire.send({ type: "response.output_item.done", output_index: 0, item })
      wire.send({ type: "response.completed", response: { id: "resp-ask", output: [item], usage } })
      wire.end()
    }
    const model = rig((exchange) => {
      const text = inputText(exchange)
      if (text.includes("Blue")) return (wire) => answer(wire, "Blue it is.")
      if (text.includes("function_call_output")) return (wire) => answer(wire, "Asked.")
      return askUser
    })
    const chat = await started(model.provider)
    const runId = receiptRunId(await chat.send("Pick a colour"))
    await chat.settled(runId, "completed")
    const questionId = `question:${sha256Hex(JSON.stringify([runId, "call-ask"]))}`
    expect(await chat.answerQuestion(questionId, "Blue")).toBe(true)
    await expect
      .poll(() => model.exchanges.some((exchange) => inputText(exchange).includes("Blue")), {
        timeout: 20_000
      })
      .toBe(true)
    const seen = model.exchanges.map(inputText)
    expect(seen.some((text) => text.includes("function_call_output"))).toBe(true)
    expect(seen.filter((text) => text.includes(questionId))).toEqual([])
  })

  it(
    "never shows the model a child agent's run id or session id",
    { timeout: 60_000 },
    async () => {
      const spawn: Script = (wire) => {
        const item = {
          type: "function_call",
          id: "fc-spawn",
          call_id: "call-spawn",
          name: "spawn_agent",
          arguments: JSON.stringify({
            mode: "research",
            name: "Child lookup",
            task: `${TURN_MARK}child-brief`
          }),
          status: "completed"
        }
        wire.send({ type: "response.output_item.added", output_index: 0, item })
        wire.send({ type: "response.output_item.done", output_index: 0, item })
        wire.send({
          type: "response.completed",
          response: { id: "resp-spawn", output: [item], usage }
        })
        wire.end()
      }
      const inspect =
        (childRef: string): Script =>
        (wire) => {
          const item = {
            type: "function_call",
            id: "fc-inspect",
            call_id: "call-inspect",
            name: "code_mode",
            arguments: JSON.stringify({
              code: `return await arden.automations.run_inspect({ session_ref: ${JSON.stringify(childRef)} })`
            }),
            status: "completed"
          }
          wire.send({ type: "response.output_item.added", output_index: 0, item })
          wire.send({ type: "response.output_item.done", output_index: 0, item })
          wire.send({
            type: "response.completed",
            response: { id: "resp-inspect", output: [item], usage }
          })
          wire.end()
        }
      const model = rig((exchange) => {
        const text = inputText(exchange)
        if (text.includes("child-brief") && !text.includes("function_call"))
          return (wire) => plainAnswer(wire, "Child finished.")
        const childRef = /Started independent research agent \[([^\]]+)\]/.exec(text)?.[1]
        if (childRef !== undefined && !text.includes("call-inspect")) return inspect(childRef)
        if (text.includes("function_call_output")) return (wire) => answer(wire, "Parent noted.")
        return spawn
      })
      const chat = await started(model.provider)
      const runId = receiptRunId(await chat.send("Delegate a lookup"))
      await chat.settled(runId, "completed")
      await expect
        .poll(
          () =>
            model.exchanges.some(
              (exchange) =>
                inputText(exchange).includes("Child finished.") &&
                inputText(exchange).includes("function_call_output")
            ),
          { timeout: 20_000 }
        )
        .toBe(true)
      const database = new DatabaseSync(chat.databasePath, { readOnly: true })
      const childRuns = database
        .prepare("SELECT run_id, session_id FROM chat_runs WHERE session_id <> ?")
        .all(chat.sessionId) as Array<{ run_id: string; session_id: string }>
      database.close()
      expect(childRuns.length).toBeGreaterThan(0)
      const seen = model.exchanges.map(inputText)
      for (const child of childRuns)
        for (const id of [child.run_id, child.session_id])
          expect(
            seen
              .filter((text) => text.includes(id))
              .map((text) => text.slice(text.indexOf(id) - 300, text.indexOf(id) + 100))
          ).toEqual([])
      expect(seen.some((text) => text.includes("Your recent direct child agents"))).toBe(true)
      expect(
        seen.some((text) => text.includes("call-inspect") && text.includes("observed_at"))
      ).toBe(true)
    }
  )

  it(
    "runs fresh research children on the parent model at high effort instead of the background role",
    { timeout: 60_000 },
    async () => {
      const staleBackground = "fixture/stale-background"
      const hostWithRoles: ModelHost = {
        models: [
          {
            id: MODEL,
            name: "GPT test",
            provider: { id: "openai", name: "OpenAI" },
            reasoningEfforts: ["low", "medium", "high"],
            serviceTiers: ["standard", "fast"],
            context: { hardLimit: 128_000, compactionTrigger: 100_000 }
          },
          {
            id: staleBackground,
            name: "Stale BG",
            provider: { id: "openai", name: "OpenAI" },
            reasoningEfforts: ["low", "medium"],
            context: { hardLimit: 128_000, compactionTrigger: 100_000 }
          }
        ],
        defaults: {
          chatModelId: MODEL,
          reasoningEfforts: { [MODEL]: "low" },
          serviceTiers: { [MODEL]: "fast" },
          roles: {
            background: { modelId: staleBackground, reasoningEffort: "medium" },
            helper: { modelId: null, reasoningEffort: null }
          }
        }
      }
      const spawn: Script = (wire) => {
        const item = {
          type: "function_call",
          id: "fc-spawn-research",
          call_id: "call-spawn-research",
          name: "spawn_agent",
          arguments: JSON.stringify({
            mode: "research",
            task: `${TURN_MARK}research-effort-check`
          }),
          status: "completed"
        }
        wire.send({ type: "response.output_item.added", output_index: 0, item })
        wire.send({ type: "response.output_item.done", output_index: 0, item })
        wire.send({
          type: "response.completed",
          response: { id: "resp-spawn-research", output: [item], usage }
        })
        wire.end()
      }
      let childRequest: Record<string, unknown> | undefined
      const model = rig((exchange) => {
        const text = inputText(exchange)
        if (text.includes("research-effort-check") && !text.includes("function_call")) {
          childRequest = exchange.body
          return (wire) => plainAnswer(wire, "Research complete.")
        }
        if (text.includes("function_call_output")) return (wire) => answer(wire, "Noted.")
        return spawn
      })
      const chat = await started(model.provider, undefined, hostWithRoles)
      const runId = receiptRunId(await chat.send("Research something deep"))
      await chat.settled(runId, "completed")
      await expect
        .poll(
          () => {
            const db = new DatabaseSync(chat.databasePath, { readOnly: true })
            const rows = db
              .prepare(
                "SELECT model_id, reasoning_effort, service_tier, status FROM chat_runs WHERE session_id <> ?"
              )
              .all(chat.sessionId) as Array<{
              model_id: string | null
              reasoning_effort: string | null
              service_tier: string | null
              status: string
            }>
            db.close()
            return rows.find((row) => row.status === "completed")
          },
          { timeout: 20_000 }
        )
        .toEqual({
          model_id: MODEL,
          reasoning_effort: "high",
          service_tier: null,
          status: "completed"
        })
      expect(childRequest).toMatchObject({
        model: MODEL,
        reasoning: { effort: "high" }
      })
      expect(childRequest?.["service_tier"]).toBeUndefined()
    }
  )

  it("stops a turn while its shell command runs", { timeout: 60_000 }, async () => {
    const marker = await shellMarker()
    const model = rig((exchange) =>
      inputText(exchange).includes("function_call_output")
        ? (wire) => answer(wire, "Done.")
        : (wire) => {
            const item = shellCall("call-sleep", `echo $$ > ${marker.file}; sleep 30`)
            const said = {
              type: "function_call",
              id: "fc-say-sleep",
              call_id: "call-say-sleep",
              name: SEND_MESSAGE_TOOL_NAME,
              arguments: JSON.stringify({ text: "Running it." }),
              status: "completed"
            }
            wire.send({ type: "response.output_item.added", output_index: 0, item: said })
            wire.send({ type: "response.output_item.done", output_index: 0, item: said })
            wire.send({ type: "response.output_item.added", output_index: 1, item })
            wire.send({ type: "response.output_item.done", output_index: 1, item })
            wire.send({
              type: "response.completed",
              response: { id: "resp-sleep", output: [said, item], usage }
            })
            wire.end()
          }
    )
    const chat = await started(model.provider)
    const runId = receiptRunId(
      await chat.send("Wait a while", { approvalMode: { kind: "mode", mode: "allow" } })
    )
    await marker.pid()
    const startedAt = Date.now()
    const stopped = await chat.cancel(runId)
    expect(stopped).toMatchObject({ ok: true })
    await chat.settled(runId, "cancelled")
    expect(Date.now() - startedAt).toBeLessThan(10_000)
    const user = (await chat.history()).find((message) => message.role === ROLE.user)
    const work = await chat.turnWork(user?.turnId ?? "")
    expect(work.split('"call-sleep"').length - 1).toBeGreaterThan(0)
    expect(assistantTexts(await chat.history())).toContain("Running it.")
    await chat.settled(receiptRunId(await chat.send("Again")), "completed")
  })

  it(
    "keeps a stopped command's unknown outcome when the command ends later",
    { timeout: 60_000 },
    async () => {
      const marker = await shellMarker()
      const model = rig((exchange) =>
        inputText(exchange).includes("function_call_output")
          ? (wire) => answer(wire, "Done.")
          : (wire) => {
              const item = shellCall(
                "call-stubborn",
                `trap '' TERM; echo $$ > ${marker.file}; sleep 4`
              )
              wire.send({ type: "response.output_item.added", output_index: 0, item })
              wire.send({ type: "response.output_item.done", output_index: 0, item })
              wire.send({
                type: "response.completed",
                response: { id: "resp-stubborn", output: [item], usage }
              })
              wire.end()
            }
      )
      const chat = await started(model.provider)
      const runId = receiptRunId(
        await chat.send("Wait a while", { approvalMode: { kind: "mode", mode: "allow" } })
      )
      await marker.pid()
      expect(await chat.cancel(runId)).toMatchObject({ ok: true })
      await chat.settled(runId, "cancelled")
      const user = (await chat.history()).find((message) => message.role === ROLE.user)
      const work = await chat.turnWork(user?.turnId ?? "")
      await new Promise((resolve) => setTimeout(resolve, 6_000))
      const database = new DatabaseSync(chat.databasePath, { readOnly: true })
      const row = database
        .prepare("SELECT status FROM tool_calls WHERE tool_call_id = ?")
        .get("call-stubborn")
      database.close()
      const stored = row === undefined ? "" : JSON.stringify(row)
      expect(work).toContain('"outcome":"uncertain"')
      expect(stored).toContain('"status":"uncertain"')
    }
  )

  it("quits within its budget while a shell command runs", { timeout: 60_000 }, async () => {
    const marker = await shellMarker()
    const model = rig((exchange) =>
      inputText(exchange).includes("function_call_output")
        ? (wire) => answer(wire, "Done.")
        : (wire) => {
            const item = shellCall("call-sleep", `echo $$ > ${marker.file}; sleep 30`)
            wire.send({ type: "response.output_item.added", output_index: 0, item })
            wire.send({ type: "response.output_item.done", output_index: 0, item })
            wire.send({
              type: "response.completed",
              response: { id: "resp-sleep", output: [item], usage }
            })
            wire.end()
          }
    )
    const chat = await started(model.provider)
    receiptRunId(await chat.send("Wait a while", { approvalMode: { kind: "mode", mode: "allow" } }))
    await marker.pid()
    const startedAt = Date.now()
    await chat.stop()
    expect(Date.now() - startedAt).toBeLessThan(7_000)
  })

  it("ends a command that ignores SIGTERM before quitting", { timeout: 60_000 }, async () => {
    const marker = await shellMarker()
    const model = rig((exchange) =>
      inputText(exchange).includes("function_call_output")
        ? (wire) => answer(wire, "Done.")
        : (wire) => {
            const item = shellCall(
              "call-stubborn",
              `trap '' TERM; echo $$ > ${marker.file}; sleep 30`
            )
            wire.send({ type: "response.output_item.added", output_index: 0, item })
            wire.send({ type: "response.output_item.done", output_index: 0, item })
            wire.send({
              type: "response.completed",
              response: { id: "resp-stubborn", output: [item], usage }
            })
            wire.end()
          }
    )
    const chat = await started(model.provider)
    receiptRunId(await chat.send("Wait a while", { approvalMode: { kind: "mode", mode: "allow" } }))
    const pid = await marker.pid()
    await chat.stop()
    const alive = (() => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })()
    expect(alive).toBe(false)
  })

  it(
    "answers a message sent while the previous turn is still streaming",
    { timeout: 60_000 },
    async () => {
      let release: () => void = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let streaming: () => void = () => {}
      const begun = new Promise<void>((resolve) => {
        streaming = resolve
      })
      const model = rig((exchange) =>
        inputText(exchange).includes("Second")
          ? (wire) => answer(wire, "Both seen.")
          : (wire) => {
              wire.send({ type: "response.output_text.delta", output_index: 0, delta: "Fir" })
              streaming()
              void held.then(() => answer(wire, "First.", 1))
            }
      )
      const chat = await started(model.provider)
      const first = receiptRunId(await chat.send("First"))
      await begun
      const second = await chat.send("Second")
      release()
      await chat.settled(first, "completed")
      if (second.run.kind === "run" && second.run.run_id !== first)
        await chat.settled(second.run.run_id, "completed")
      await expect
        .poll(async () => assistantTexts(await chat.history()), { timeout: 20_000 })
        .toContain("Both seen.")
    }
  )

  it("retries a provider 500 and completes the turn", { timeout: 60_000 }, async () => {
    const model = rig((_exchange, index) =>
      index === 0
        ? () =>
            new Response(JSON.stringify({ error: { message: "upstream hiccup" } }), {
              status: 500,
              headers
            })
        : (wire) => answer(wire, "Recovered.")
    )
    const chat = await started(model.provider)
    const runId = receiptRunId(await chat.send("Hello"))
    await chat.settled(runId, "completed")
    expect(model.exchanges.length).toBeGreaterThanOrEqual(2)
    expect(assistantTexts(await chat.history())).toContain("Recovered.")
  })

  it(
    "ends a turn the provider refuses with an error and answers the next message",
    { timeout: 60_000 },
    async () => {
      const model = rig((exchange) =>
        inputText(exchange).includes("Again")
          ? (wire) => answer(wire, "Fine now.")
          : () =>
              new Response(
                JSON.stringify({
                  error: {
                    message: "Unsupported parameter",
                    type: "invalid_request_error",
                    code: "unsupported_parameter"
                  }
                }),
                { status: 400, headers }
              )
      )
      const chat = await started(model.provider)
      await chat.settled(receiptRunId(await chat.send("Hello")), "error")
      await chat.settled(receiptRunId(await chat.send("Again")), "completed")
      expect(assistantTexts(await chat.history())).toContain("Fine now.")
    }
  )
})
