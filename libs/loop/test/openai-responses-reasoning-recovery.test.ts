import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import type {
  AssistantMessage,
  ChatMessage,
  JsonObject,
  Metadata
} from "../src/contracts/messages.js"
import type { ModelProviderRequest } from "../src/contracts/provider.js"
import { EventQueue } from "../src/internal/stream.js"
import {
  makeOpenAiResponsesProvider,
  type ResponsesWebSocket
} from "../src/providers/openai-responses/provider.js"
import { collect, completionOf, recordOf, recordsOf } from "./kit.js"
import {
  baseRequest,
  makeTransport,
  simpleCompleted,
  sseResponse,
  staticAuth
} from "./openai-responses-kit.js"

const completedWith = (output: ReadonlyArray<Metadata>, model = "gpt-5.4") => ({
  id: "resp-1",
  model,
  output,
  usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5 }
})

const completedSse =
  (response: unknown = simpleCompleted) =>
  () =>
    sseResponse((control) => {
      control.send({ type: "response.completed", response })
      control.end()
    })

const jsonError = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

const reasoningWithMessage = (
  id: string,
  encryptedContent: string | null | undefined,
  text = "Answer."
): ReadonlyArray<JsonObject> => [
  {
    type: "reasoning",
    id,
    summary: [{ type: "summary_text", text: "Step one." }],
    ...(encryptedContent === undefined ? {} : { encrypted_content: encryptedContent }),
    status: "completed"
  },
  {
    type: "message",
    id: `msg-${id}`,
    role: ROLE.assistant,
    content: [{ type: "output_text", text }],
    status: "completed"
  }
]

const assistantFromTurn = (
  items: ReadonlyArray<JsonObject>,
  origin?: AssistantMessage["origin"]
): AssistantMessage => ({
  role: ROLE.assistant,
  content: "Answer.",
  provider_state: { "openai-responses": items },
  ...(origin === undefined ? {} : { origin })
})

const requestWith = (
  messages: ReadonlyArray<ChatMessage>,
  model = "gpt-5.4"
): ModelProviderRequest => ({
  ...baseRequest,
  model,
  messages
})

const inputOf = (body: unknown) => recordsOf(recordOf(body).input)

describe("OpenAI Responses encrypted reasoning provenance and recovery", () => {
  it("preserves encrypted reasoning when replaying on the matching provider, wire, and model", async () => {
    const transport = makeTransport([
      completedSse(completedWith(reasoningWithMessage("rs_match", "enc-valid"))),
      completedSse()
    ])
    const provider = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: transport.fetchImpl
    })

    const first = completionOf(
      await collect(provider.stream(requestWith([{ role: ROLE.user, content: "Hi" }])))
    )
    expect(first.message.origin).toEqual({
      provider: "openai",
      api: "openai-responses",
      model: "gpt-5.4",
      requested_model: "gpt-5.4"
    })

    await collect(
      provider.stream(
        requestWith([
          { role: ROLE.user, content: "Hi" },
          {
            role: ROLE.assistant,
            content: first.message.content,
            provider_state: first.message.provider_state,
            origin: first.message.origin
          },
          { role: ROLE.user, content: "Follow up" }
        ])
      )
    )

    const input = inputOf(transport.requests[1]?.body)
    expect(input.filter((item) => item.type === "reasoning")).toEqual([
      {
        type: "reasoning",
        id: "rs_match",
        encrypted_content: "enc-valid",
        summary: [{ type: "summary_text", text: "Step one." }]
      }
    ])
    expect(input.filter((item) => item.type === "message")).toHaveLength(1)
  })

  it("strips encrypted reasoning across OpenAI API and Codex switches, model switches, and missing origins", async () => {
    const codexTransport = makeTransport([
      completedSse(
        completedWith([
          ...reasoningWithMessage("rs_codex", "enc-codex", "Checking weather."),
          {
            type: "function_call",
            id: "fc_1",
            call_id: "call_1",
            name: "weather",
            arguments: "{}",
            status: "completed"
          }
        ])
      ),
      completedSse()
    ])
    const openAiTransport = makeTransport([completedSse(), completedSse(), completedSse()])

    const codex = makeOpenAiResponsesProvider({
      providerId: "openai-codex",
      modelPrefix: "openai-codex/",
      auth: staticAuth,
      fetch: codexTransport.fetchImpl
    })
    const openAi = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: openAiTransport.fetchImpl
    })

    const codexTurn = completionOf(
      await collect(
        codex.stream(
          requestWith([{ role: ROLE.user, content: "Weather?" }], "openai-codex/gpt-5.4")
        )
      )
    )
    expect(codexTurn.message.origin).toEqual({
      provider: "openai-codex",
      api: "openai-responses",
      model: "gpt-5.4",
      requested_model: "openai-codex/gpt-5.4"
    })

    await collect(
      openAi.stream(
        requestWith([
          { role: ROLE.user, content: "Weather?" },
          {
            role: ROLE.assistant,
            content: codexTurn.message.content,
            tool_calls: codexTurn.message.tool_calls ?? undefined,
            provider_state: codexTurn.message.provider_state,
            origin: codexTurn.message.origin
          },
          { role: ROLE.tool, tool_call_id: "call_1", content: "Sunny" }
        ])
      )
    )
    const openAiInput = inputOf(openAiTransport.requests[0]?.body)
    expect(openAiInput.filter((item) => item.type === "reasoning")).toEqual([])
    expect(openAiInput.filter((item) => item.type === "message")).toHaveLength(1)
    expect(openAiInput.filter((item) => item.type === "function_call")).toHaveLength(1)

    const sameModelOpenAiTurn = assistantFromTurn(reasoningWithMessage("rs_api", "enc-api"), {
      provider: "openai",
      api: "openai-responses",
      model: "gpt-5.4",
      requested_model: "gpt-5.4"
    })
    await collect(
      codex.stream(
        requestWith([
          { role: ROLE.user, content: "Hi" },
          sameModelOpenAiTurn,
          { role: ROLE.user, content: "Switch back" }
        ])
      )
    )
    const codexSwitchInput = inputOf(codexTransport.requests[1]?.body)
    expect(codexSwitchInput.filter((item) => item.type === "reasoning")).toEqual([])
    expect(codexSwitchInput.filter((item) => item.type === "message")).toHaveLength(1)

    await collect(
      openAi.stream(
        requestWith(
          [
            { role: ROLE.user, content: "Hi" },
            sameModelOpenAiTurn,
            { role: ROLE.user, content: "Different model" }
          ],
          "gpt-5.4-mini"
        )
      )
    )
    expect(
      inputOf(openAiTransport.requests[1]?.body).filter((item) => item.type === "reasoning")
    ).toEqual([])

    const legacyWithoutOrigin = assistantFromTurn(reasoningWithMessage("rs_legacy", "enc-legacy"))
    await collect(
      openAi.stream(
        requestWith([
          { role: ROLE.user, content: "Hi" },
          legacyWithoutOrigin,
          { role: ROLE.user, content: "Legacy" }
        ])
      )
    )
    const legacyInput = inputOf(openAiTransport.requests[2]?.body)
    expect(legacyInput.filter((item) => item.type === "reasoning")).toEqual([])
    expect(legacyInput.filter((item) => item.type === "message")).toHaveLength(1)
  })

  it("drops null and missing encrypted_content from persisted and replayed reasoning items", async () => {
    const transport = makeTransport([
      completedSse(completedWith(reasoningWithMessage("rs_null", null))),
      completedSse()
    ])
    const provider = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: transport.fetchImpl
    })

    const first = completionOf(
      await collect(provider.stream(requestWith([{ role: ROLE.user, content: "Hi" }])))
    )
    const storedReasoning = recordsOf(
      recordOf(first.message.provider_state)["openai-responses"]
    ).find((item) => item.type === "reasoning")
    expect(storedReasoning).toBeDefined()
    expect(storedReasoning?.encrypted_content).toBeUndefined()

    const legacyNullTurn = assistantFromTurn(
      [
        ...reasoningWithMessage("rs_legacy_null", null, "First."),
        {
          type: "reasoning",
          id: "rs_legacy_absent",
          summary: [{ type: "summary_text", text: "Absent." }],
          status: "completed"
        }
      ],
      {
        provider: "openai",
        api: "openai-responses",
        model: "gpt-5.4",
        requested_model: "gpt-5.4"
      }
    )

    await collect(
      provider.stream(
        requestWith([
          { role: ROLE.user, content: "Hi" },
          legacyNullTurn,
          { role: ROLE.user, content: "Continue" }
        ])
      )
    )
    const input = inputOf(transport.requests[1]?.body)
    expect(input.filter((item) => item.type === "reasoning")).toEqual([])
    expect(input.filter((item) => item.type === "message")).toHaveLength(1)
  })

  it("recovers once on HTTP 400 unverifiable encrypted reasoning by stripping reasoning items", async () => {
    const transport = makeTransport([
      jsonError(400, {
        error: {
          message:
            "The encrypted content for item rs_stale could not be verified. Reason: Encrypted content could not be decrypted.",
          type: "invalid_request_error",
          param: "input",
          code: "invalid_encrypted_content"
        }
      }),
      completedSse()
    ])
    const provider = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const staleHistory: ReadonlyArray<ChatMessage> = [
      { role: ROLE.user, content: "Hi" },
      assistantFromTurn(reasoningWithMessage("rs_stale", "enc-from-rotated-key"), {
        provider: "openai",
        api: "openai-responses",
        model: "gpt-5.4",
        requested_model: "gpt-5.4"
      }),
      { role: ROLE.user, content: "Next" }
    ]

    const items = await collect(provider.stream(requestWith(staleHistory)))
    expect(transport.requests).toHaveLength(2)
    expect(
      inputOf(transport.requests[0]?.body).filter((item) => item.type === "reasoning")
    ).toHaveLength(1)
    expect(
      inputOf(transport.requests[1]?.body).filter((item) => item.type === "reasoning")
    ).toEqual([])
    expect(
      inputOf(transport.requests[1]?.body).filter((item) => item.type === "message")
    ).toHaveLength(1)
    expect(items.some((item) => item._tag === "ProviderStreamRetry")).toBe(true)
    expect(completionOf(items).message.content).toBe("Recovered.")
  })

  it("caps HTTP 400 encrypted-reasoning recovery at one retry and does not retry unrelated 400s", async () => {
    const encrypted400 = jsonError(400, {
      error: {
        message: "The encrypted content for item rs_stale could not be verified.",
        type: "invalid_request_error",
        code: "invalid_request_error"
      }
    })
    const staleHistory: ReadonlyArray<ChatMessage> = [
      { role: ROLE.user, content: "Hi" },
      assistantFromTurn(reasoningWithMessage("rs_stale", "enc-stale"), {
        provider: "openai",
        api: "openai-responses",
        model: "gpt-5.4",
        requested_model: "gpt-5.4"
      }),
      { role: ROLE.user, content: "Next" }
    ]

    const persistentFailure = makeTransport([encrypted400, encrypted400])
    const provider = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: persistentFailure.fetchImpl
    })
    await expect(collect(provider.stream(requestWith(staleHistory)))).rejects.toMatchObject({
      code: "request_invalid"
    })
    expect(persistentFailure.requests).toHaveLength(2)

    const unrelated400 = makeTransport([
      jsonError(400, {
        error: {
          message: "Invalid schema for function 'weather'.",
          type: "invalid_request_error",
          code: "invalid_function_parameters"
        }
      })
    ])
    const unrelatedProvider = makeOpenAiResponsesProvider({
      providerId: "openai",
      auth: staticAuth,
      fetch: unrelated400.fetchImpl
    })
    await expect(
      collect(unrelatedProvider.stream(requestWith(staleHistory)))
    ).rejects.toMatchObject({
      code: "request_invalid"
    })
    expect(unrelated400.requests).toHaveLength(1)
  })

  it.each(["error", "response.failed"] as const)(
    "recovers once over WebSocket on %s for unverifiable encrypted reasoning, then fails closed if retry fails",
    async (failureEventType) => {
      const makeSocket = (alwaysFail: boolean) => {
        const queue = new EventQueue<unknown>()
        const sent: Array<Metadata> = []
        const rejection =
          failureEventType === "error"
            ? {
                type: "error",
                status: 400,
                error: {
                  type: "invalid_request_error",
                  code: "invalid_encrypted_content",
                  message: "The encrypted content for item rs_ws could not be verified."
                }
              }
            : {
                type: "response.failed",
                response: {
                  id: "resp-fail",
                  error: {
                    code: "invalid_request_error",
                    message: "The encrypted content for item rs_ws could not be verified."
                  }
                }
              }
        const socket: ResponsesWebSocket = {
          isClosed: () => false,
          events: { [Symbol.asyncIterator]: () => queue },
          close: () => queue.end(),
          send: (event) => {
            sent.push(event)
            if (sent.length === 1 || alwaysFail) {
              if (failureEventType === "response.failed") {
                void queue.push({
                  type: "response.created",
                  response: { id: `resp-${sent.length}` }
                })
              }
              void queue.push(rejection)
              return
            }
            void queue.push({ type: "response.created", response: { id: "resp-ok" } })
            void queue.push({ type: "response.completed", response: simpleCompleted })
          }
        }
        return { socket, sent }
      }

      const staleHistory: ReadonlyArray<ChatMessage> = [
        { role: ROLE.user, content: "Hi" },
        assistantFromTurn(reasoningWithMessage("rs_ws", "enc-ws-stale"), {
          provider: "openai-codex",
          api: "openai-responses",
          model: "gpt-5.4",
          requested_model: "openai-codex/gpt-5.4"
        }),
        { role: ROLE.user, content: "Next" }
      ]

      const recovering = makeSocket(false)
      const provider = makeOpenAiResponsesProvider({
        providerId: "openai-codex",
        modelPrefix: "openai-codex/",
        auth: staticAuth,
        transport: () => "websocket",
        connectWebSocket: async () => recovering.socket
      })
      const session = await provider.openSession?.()
      if (session === undefined) throw new Error("expected WebSocket session")
      const items = await collect(session.stream(requestWith(staleHistory, "openai-codex/gpt-5.4")))
      await session.close()

      expect(recovering.sent).toHaveLength(2)
      expect(
        recordsOf(recovering.sent[0]?.input).filter((item) => item.type === "reasoning")
      ).toHaveLength(1)
      expect(
        recordsOf(recovering.sent[1]?.input).filter((item) => item.type === "reasoning")
      ).toEqual([])
      expect(
        recordsOf(recovering.sent[1]?.input).filter((item) => item.type === "message")
      ).toHaveLength(1)
      expect(items.some((item) => item._tag === "ProviderStreamRetry")).toBe(true)
      expect(completionOf(items).message.content).toBe("Recovered.")

      const failing = makeSocket(true)
      let httpCalls = 0
      const failingProvider = makeOpenAiResponsesProvider({
        providerId: "openai-codex",
        modelPrefix: "openai-codex/",
        auth: staticAuth,
        transport: () => "websocket",
        connectWebSocket: async () => failing.socket,
        fetch: async () => {
          httpCalls += 1
          throw new Error("should not fall back to HTTP on request_invalid")
        }
      })
      const failingSession = await failingProvider.openSession?.()
      if (failingSession === undefined) throw new Error("expected WebSocket session")
      await expect(
        collect(failingSession.stream(requestWith(staleHistory, "openai-codex/gpt-5.4")))
      ).rejects.toMatchObject({ code: "request_invalid" })
      await failingSession.close()
      expect(failing.sent).toHaveLength(2)
      expect(httpCalls).toBe(0)
    }
  )
})
