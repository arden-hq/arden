import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence"
import {
  AGENT_EVENT_TAG,
  FinishReason,
  MODEL_STREAM_ITEM_TAG,
  StopReason,
  createTool,
  createToolset,
  type AgentEvent,
  type ChatMessage,
  type ModelProvider,
  type Result as LoopResult,
  type Toolset
} from "@arden-hq/loop"
import {
  OUTPUT_PART,
  STREAM_RECORD,
  TRANSCRIPT_ROLE,
  type HistoryAssistantMessage
} from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { selectRunPurposePriorMessages } from "../src/chat/helper-jobs.js"
import { projectMessage } from "../src/chat/history-rows.js"
import { makeLoopEventMapper, type LoopEventMapper } from "../src/chat/loop-events.js"
import { makeLoopChatRunner } from "../src/chat/loop-runner.js"
import { makeResultHistoryProjector } from "../src/chat/run-driver-support.js"
import type { ChatRunnerInput, ChatRunnerMessage } from "../src/chat/runner-contract.js"
import { projectMessagesToRows } from "../src/chat/transcript-projection.js"
import { answerMessageText, answerMessagesNewestFirst } from "../src/context/answer-blocks.js"
import type { SessionModelProvider } from "../src/models/provider.js"
import type { ToolExecutionResultMetadata } from "../src/persistence/tools/history-queries.js"
import { capturedText } from "../src/persistence/transcript/content.js"
import {
  completedQuestionInTurn,
  completedSilentTurnTool,
  deliveredRunText,
  messagesSinceLastUserMessage,
  QUESTION_ASKED_EXTRA,
  SEND_MESSAGE_TOOL_NAME,
  SILENT_COMPLETION_EXTRA,
  visibleAssistantText
} from "../src/persistence/transcript/delivered-messages.js"
import type {
  StoredMessageEnvelope,
  TranscriptMessageRecord
} from "../src/persistence/transcript/model.js"
import { transcriptSearchText } from "../src/persistence/transcript/search-text.js"
import { makeSessionExportModel, renderSessionExport } from "../src/sessions/export.js"
import { sendMessageTools } from "../src/tools/send-message.js"
import { toolParametersJsonSchema } from "../src/tools/tool-json-schema.js"

const NOW = "2026-12-14T00:00:00.000Z"

interface ScriptedTurn {
  readonly text?: string
  readonly toolCalls?: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly args: Record<string, unknown>
  }>
}

const makeScriptedProvider = (turns: ReadonlyArray<ScriptedTurn>) => {
  let index = 0
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const seenToolNames: Array<ReadonlyArray<string>> = []
  const seenToolChoices: Array<string> = []
  const stream: ModelProvider["stream"] = async function* (request) {
    requests.push(request.messages)
    seenToolNames.push(request.tools.map((tool) => tool.name))
    seenToolChoices.push(request.toolChoice)
    const turn = turns[index]
    index += 1
    if (turn === undefined) throw new Error(`Unexpected provider request #${index}`)
    const toolCalls = (turn.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: "function" as const,
      function: { name: call.name, arguments: JSON.stringify(call.args) }
    }))
    if (turn.text !== undefined && turn.text.length > 0) {
      yield { _tag: MODEL_STREAM_ITEM_TAG.textDelta, content: turn.text }
    }
    yield {
      _tag: MODEL_STREAM_ITEM_TAG.completed,
      model: request.model,
      finish_reason: toolCalls.length > 0 ? FinishReason.TOOL_CALLS : FinishReason.STOP,
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      message: {
        role: ROLE.assistant,
        content: turn.text ?? "",
        reasoning_content: null,
        tool_calls: toolCalls
      }
    }
  }
  return {
    provider: { stream } satisfies SessionModelProvider,
    requests,
    seenToolNames,
    seenToolChoices
  }
}

const unused = async (): Promise<never> => {
  throw new Error("unused")
}

const makeRunnerInput = (messages: ReadonlyArray<ChatRunnerMessage>): ChatRunnerInput => ({
  sessionId: "sess-1",
  treeRootSessionId: "sess-1",
  runId: "run-1",
  turnId: "turn-1",
  assistantMessageId: "asst-1",
  mintedMessageIds: [],
  model: "test-model",
  reasoningEffort: null,
  approvalMode: "never_ask",
  outputSchema: null,
  automationId: null,
  interactiveChat: true,
  explicitMessaging: true,
  messages,
  executionBudget: async () => ({ remainingTokens: null }),
  admitModelRequest: async () => {},
  recordModelUsage: async () => {},
  waitForPendingMessages: async () => {},
  peekPendingInput: async () => false,
  getPendingMessages: async () => [],
  checkpointMessages: async () => {},
  keepStopped: () => {},
  tools: {
    execute: async (_request, operation) => operation(undefined),
    executeDetached: unused,
    recover: async () => new Map(),
    holdBackground: () => {},
    claimBackground: async () => new Map(),
    spawnAgent: unused,
    cancelAgent: async () => false,
    sendMessage: unused,
    detachedRun: unused,
    emitToolProgress: async () => {},
    emitToolOutput: async () => {},
    declareEffectTarget: async () => {}
  },
  signal: new AbortController().signal
})

let cachedToolset: Promise<Toolset> | undefined
const testToolset = (): Promise<Toolset> => {
  cachedToolset ??= (async () => {
    const [sendTool] = await Effect.runPromise(sendMessageTools)
    if (sendTool === undefined) throw new Error("send_message tool missing")
    const echoTool = createTool({
      name: "echo_work",
      description: "Run a quick work tool.",
      parameters: Schema.toStandardSchemaV1(Schema.Struct({ query: Schema.String })),
      metadata: {},
      execute: async (input) => ({ result: `Result for ${input.query}`, preview: input.query })
    })
    const noReplyTool = createTool({
      name: "no_reply",
      description: "End the turn without a message.",
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({ reaction: Schema.optionalKey(Schema.String) })
      ),
      metadata: { ends_turn: true, ends_turn_text: "none" },
      execute: async (input) => ({
        result: input.reaction ? `Reacted ${input.reaction}.` : "No reply sent.",
        preview: input.reaction ?? "No reply",
        message_extras: { [SILENT_COMPLETION_EXTRA]: "no_reply" }
      })
    })
    const askUserTool = createTool({
      name: "ask_user",
      description: "Ask the user a question.",
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({ prompt: Schema.String, fail: Schema.optionalKey(Schema.Boolean) })
      ),
      metadata: {},
      execute: async (input) => {
        if (input.fail === true) throw new Error("Question refused")
        return {
          result: "Asked.",
          preview: input.prompt,
          message_extras: { [QUESTION_ASKED_EXTRA]: "q-1" }
        }
      }
    })
    const sendLoopTool = createTool({
      name: SEND_MESSAGE_TOOL_NAME,
      description: sendTool.entry(toolParametersJsonSchema).description,
      parameters: sendTool.definition.parameters,
      metadata: {
        ends_turn: sendTool.meta.ends_turn,
        ends_turn_text: sendTool.meta.ends_turn_text,
        batch_ends_turn: sendTool.meta.batch_ends_turn,
        changes_state: sendTool.meta.changes_state
      },
      execute: async (input, ctx) => {
        const emptyRun = {
          sessionId: "sess-1",
          runId: "run-1",
          approvalMode: "never_ask" as const,
          executeTool: async (_r: unknown, op: (ctx: undefined) => unknown) => op(undefined),
          executeDetachedTool: unused,
          spawnAgent: unused,
          cancelAgent: async () => false,
          sendMessage: unused,
          detachedRun: unused,
          emitToolProgress: async () => {},
          emitToolOutput: async () => {},
          declareEffectTarget: async () => {}
        }
        const outcome = await sendTool.definition.execute(input, {
          ...ctx,
          run: emptyRun as Parameters<typeof sendTool.definition.execute>[1]["run"]
        })
        const value = typeof outcome === "string" ? { result: outcome } : outcome
        return {
          result: value.result,
          ...(value.preview === undefined ? {} : { preview: value.preview }),
          ...(value.data === undefined ? {} : { data: value.data }),
          ...(value.message_extras === undefined ? {} : { message_extras: value.message_extras })
        }
      }
    })
    return createToolset([sendLoopTool, echoTool, noReplyTool, askUserTool], {
      toJsonSchema: toolParametersJsonSchema
    })({})
  })()
  return cachedToolset
}

const runTurn = async (
  prompt: string,
  turns: ReadonlyArray<ScriptedTurn>,
  options?: { readonly maxIterations?: number }
) => {
  const scripted = makeScriptedProvider(turns)
  const runner = makeLoopChatRunner({
    provider: scripted.provider,
    toolset: await testToolset(),
    ...(options?.maxIterations === undefined
      ? {}
      : { config: { maxIterations: options.maxIterations } })
  })
  const events: Array<AgentEvent> = []
  let result: LoopResult | undefined
  for await (const item of runner(
    makeRunnerInput([{ role: ROLE.user, message_id: "u1", content: prompt }])
  )) {
    if ("_tag" in item) events.push(item)
    else result = item
  }
  if (result === undefined) throw new Error("Run ended without terminal result")
  const stored = await Effect.runPromise(
    makeResultHistoryProjector({
      initialMessages: [
        { message_id: "u1", role: ROLE.user, created_at: NOW, content: prompt, turn_id: "turn-1" }
      ],
      assistantMessageId: "asst-1",
      assistantMessagePersisted: false,
      terminalMessageId: "run-1:terminal",
      automationContextMode: null,
      turnId: "turn-1",
      explicitMessaging: true
    }).result(result)
  )
  return { events, result, stored, ...scripted }
}

const sendInput = (
  mapper: LoopEventMapper,
  toolId: string,
  args: Record<string, unknown>,
  ownerId: string
) => {
  mapper.map({
    _tag: AGENT_EVENT_TAG.toolInputStarted,
    depth: 0,
    parent_id: null,
    tool_id: toolId,
    name: SEND_MESSAGE_TOOL_NAME,
    message_id: ownerId,
    host: {}
  })
  const mid = mapper.map({
    _tag: AGENT_EVENT_TAG.toolInputDelta,
    depth: 0,
    parent_id: null,
    tool_id: toolId,
    delta: JSON.stringify(args)
  })
  const ended = mapper
    .map({ _tag: AGENT_EVENT_TAG.toolInputEnded, depth: 0, parent_id: null, tool_id: toolId })
    .flat()
  return { mid, ended }
}

const sendCompleted = (
  mapper: LoopEventMapper,
  toolId: string,
  text: string | null,
  options: { readonly endTurn?: boolean; readonly isError?: boolean } = {}
) => {
  let result = "Delivered to the user."
  if (options.isError) result = "Error"
  else if (options.endTurn) result = "Delivered to the user. Turn ended."
  return mapper
    .map({
      _tag: AGENT_EVENT_TAG.toolCompleted,
      depth: 0,
      parent_id: null,
      tool_id: toolId,
      name: SEND_MESSAGE_TOOL_NAME,
      result,
      preview: text ?? "Error",
      duration_ms: 1,
      is_error: options.isError === true,
      data:
        options.isError || text === null
          ? null
          : { delivered_text: text, end_turn: options.endTurn === true },
      retryable: options.isError ? false : null,
      message_extras: {},
      host: {},
      model_content: [],
      ends_turn: options.endTurn === true
    })
    .flat()
}

describe("send_message explicit user messaging", () => {
  it("keeps scratchpad private across SSE, search, and captured text while delivering send_message", async () => {
    const { events, result, stored, requests } = await runTurn("2+2?", [
      {
        text: "Private check: 2+2 is 4.",
        toolCalls: [
          { id: "c1", name: SEND_MESSAGE_TOOL_NAME, args: { text: "4.", end_turn: true } }
        ]
      }
    ])
    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(requests).toHaveLength(1)
    expect(deliveredRunText(result.messages)).toBe("4.")

    const assistant = stored.find((m) => m.role === ROLE.assistant)
    if (assistant === undefined) throw new Error("expected assistant message")
    expect(assistant.private_text).toBe(true)
    expect(assistant.content).toBe("Private check: 2+2 is 4.")
    expect(visibleAssistantText(assistant)).toBe("4.")
    expect(transcriptSearchText(assistant)).toBe("4.")
    expect(capturedText(assistant)).toBe("4.")

    const mapper = makeLoopEventMapper("asst-1", "run-1", [], { explicitMessaging: true })
    mapper.noteMessages(stored)
    const deltas = events
      .flatMap((event) => mapper.map(event))
      .flat()
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    expect(deltas).toEqual([{ type: "TEXT_MESSAGE_CONTENT", message_id: "asst-1", delta: "4." }])
  })

  it("streams an interim bubble alongside work tools and then delivers the final reply", async () => {
    const { events, result, stored, requests } = await runTurn("Check status", [
      {
        text: "Internal plan.",
        toolCalls: [
          { id: "c-ack", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Checking now." } },
          { id: "c-work", name: "echo_work", args: { query: "status" } }
        ]
      },
      {
        toolCalls: [
          {
            id: "c-final",
            name: SEND_MESSAGE_TOOL_NAME,
            args: { text: "All clear.\n\nResult for status.", end_turn: true }
          }
        ]
      }
    ])
    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(requests).toHaveLength(2)
    expect(deliveredRunText(result.messages)).toBe(
      "Checking now.\n\nAll clear.\n\nResult for status."
    )

    const mapper = makeLoopEventMapper("asst-1", "run-1", [], { explicitMessaging: true })
    mapper.noteMessages(stored)
    const deltas = events
      .flatMap((event) => mapper.map(event))
      .flat()
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => ({ id: event.message_id, delta: event.delta }))
    expect(deltas).toHaveLength(2)
    expect(deltas[0]).toEqual({ id: "asst-1", delta: "Checking now." })
    expect(deltas[1]?.delta).toBe("All clear.\n\nResult for status.")
    expect(deltas[1]?.id).not.toBe("asst-1")
  })

  it("nudges once when plain text is written without send_message, allows silent wrap-up, and supports no_reply", async () => {
    const forgot = await runTurn("Help", [
      { text: "Oops plain text only." },
      {
        toolCalls: [
          { id: "c-ok", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Answer.", end_turn: true } }
        ]
      }
    ])
    expect(forgot.requests).toHaveLength(2)
    expect(deliveredRunText(forgot.result.messages)).toBe("Answer.")

    const wrapUp = await runTurn("Do it", [
      {
        toolCalls: [
          { id: "c-say", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Done!" } },
          { id: "c-save", name: "echo_work", args: { query: "save-memory" } }
        ]
      },
      { text: "Private wrap-up after saving." }
    ])
    expect(wrapUp.requests).toHaveLength(2)
    expect(deliveredRunText(wrapUp.result.messages)).toBe("Done!")

    const silent = await runTurn("thanks!", [
      {
        text: "Just react.",
        toolCalls: [{ id: "c-nr", name: "no_reply", args: { reaction: "👍" } }]
      }
    ])
    expect(silent.requests).toHaveLength(1)
    expect(deliveredRunText(silent.result.messages)).toBe("")
  })

  it("allows multi-bubble steps when only the last sets end_turn: true, rejects mixing with work, and keeps going if an earlier bubble failed", async () => {
    const multi = await runTurn("Tell me", [
      {
        toolCalls: [
          { id: "c1", name: SEND_MESSAGE_TOOL_NAME, args: { text: "First." } },
          { id: "c2", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Second.", end_turn: true } }
        ]
      }
    ])
    expect(multi.requests).toHaveLength(1)
    expect(deliveredRunText(multi.result.messages)).toBe("First.\n\nSecond.")

    const mixed = await runTurn("Check", [
      {
        toolCalls: [
          { id: "c-bad", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Early", end_turn: true } },
          { id: "c-work", name: "echo_work", args: { query: "parallel" } }
        ]
      },
      {
        toolCalls: [
          {
            id: "c-good",
            name: SEND_MESSAGE_TOOL_NAME,
            args: { text: "Verified.", end_turn: true }
          }
        ]
      }
    ])
    expect(mixed.requests).toHaveLength(2)
    expect(deliveredRunText(mixed.result.messages)).toBe("Verified.")

    const brokenUi = `- Item\n  \`\`\`${ANSWER_UI_FENCE}\n  root = Verdict("Nested")\n  \`\`\``
    const partialFail = await runTurn("Show both", [
      {
        toolCalls: [
          { id: "c-broken", name: SEND_MESSAGE_TOOL_NAME, args: { text: brokenUi } },
          { id: "c-tail", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Note.", end_turn: true } }
        ]
      },
      {
        toolCalls: [
          { id: "c-fixed", name: SEND_MESSAGE_TOOL_NAME, args: { text: "Fixed.", end_turn: true } }
        ]
      }
    ])
    expect(partialFail.requests).toHaveLength(2)
    expect(deliveredRunText(partialFail.result.messages)).toBe("Note.\n\nFixed.")
  })

  it("rejects broken arden-ui blocks before delivery and resolves answer blocks and run-purpose context from delivered text", async () => {
    const broken = `- Item\n  \`\`\`${ANSWER_UI_FENCE}\n  root = Verdict("Nested")\n  \`\`\``
    const valid = `Breakdown:\n\n\`\`\`${ANSWER_UI_FENCE}\nroot = Stack([h])\nh = Header("Summary", "All clear")\n\`\`\``
    const run = await runTurn("Show summary", [
      {
        toolCalls: [
          { id: "c-bad", name: SEND_MESSAGE_TOOL_NAME, args: { text: broken, end_turn: true } }
        ]
      },
      {
        toolCalls: [
          { id: "c-ok", name: SEND_MESSAGE_TOOL_NAME, args: { text: valid, end_turn: true } }
        ]
      }
    ])
    expect(run.requests).toHaveLength(2)
    expect(deliveredRunText(run.result.messages)).toBe(valid)

    const mapper = makeLoopEventMapper("asst-1", "run-1", [], { explicitMessaging: true })
    const deltas = run.events
      .flatMap((event) => mapper.map(event))
      .flat()
      .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => event.delta)
    expect(deltas).toEqual([valid])

    const privateWithBlock: StoredMessageEnvelope = {
      message_id: "asst-ui",
      role: ROLE.assistant,
      created_at: NOW,
      turn_id: "turn-1",
      private_text: true,
      delivered_call_ids: ["c-ui"],
      content: "Private note",
      tool_calls: [
        {
          id: "c-ui",
          type: "function",
          function: { name: SEND_MESSAGE_TOOL_NAME, arguments: JSON.stringify({ text: valid }) }
        }
      ]
    }
    const found = answerMessagesNewestFirst([privateWithBlock])
    const first = found[0]
    if (first === undefined) throw new Error("expected answer block message")
    expect(found).toHaveLength(1)
    expect(answerMessageText(first)).toBe(valid)

    const workOnly: StoredMessageEnvelope = {
      message_id: "asst-quiet",
      role: ROLE.assistant,
      created_at: NOW,
      turn_id: "turn-1",
      private_text: true,
      content: "Private note only"
    }
    expect(
      selectRunPurposePriorMessages([workOnly, privateWithBlock], "turn-2", null).map(
        (m) => m.message_id
      )
    ).toEqual(["asst-ui"])
  })

  it("rejects extra calls on the final step and still delivers the closing message", async () => {
    const limited = await runTurn(
      "Do work",
      [
        { toolCalls: [{ id: "c-w", name: "echo_work", args: { query: "step1" } }] },
        {
          toolCalls: [
            { id: "c-extra", name: "echo_work", args: { query: "too late" } },
            {
              id: "c-end",
              name: SEND_MESSAGE_TOOL_NAME,
              args: { text: "Saved progress.", end_turn: true }
            }
          ]
        }
      ],
      { maxIterations: 2 }
    )
    expect(limited.seenToolNames[0]).toContain("echo_work")
    expect(limited.seenToolNames[1]).toEqual([SEND_MESSAGE_TOOL_NAME])
    expect(limited.seenToolChoices).toEqual(["auto", "required"])
    expect(deliveredRunText(limited.result.messages)).toBe("Saved progress.")
    expect(limited.result.stop_reason).toBe(StopReason.END_TURN)
    expect(limited.result.messages).toContainEqual(
      expect.objectContaining({
        role: ROLE.tool,
        tool_call_id: "c-extra",
        content: expect.stringContaining("not available in this step")
      })
    )
  })

  it("requires succeeded ask_user outcomes to allow a silent wrap-up", async () => {
    const failedAsk = await runTurn("Proceed", [
      { toolCalls: [{ id: "c-fail", name: "ask_user", args: { prompt: "Pick?", fail: true } }] },
      { text: "Private thought after failed ask_user" },
      {
        toolCalls: [
          {
            id: "c-rec",
            name: SEND_MESSAGE_TOOL_NAME,
            args: { text: "Recovered.", end_turn: true }
          }
        ]
      }
    ])
    expect(failedAsk.requests).toHaveLength(3)
    expect(deliveredRunText(failedAsk.result.messages)).toBe("Recovered.")

    const okAsk = await runTurn("Proceed", [
      { toolCalls: [{ id: "c-ok", name: "ask_user", args: { prompt: "Pick one?" } }] },
      { text: "Waiting quietly." }
    ])
    expect(okAsk.requests).toHaveLength(2)
    expect(completedQuestionInTurn(okAsk.result.messages)).toBe(true)
    expect(completedSilentTurnTool(okAsk.result.messages)).toBe(true)
  })

  it("projects delivered text on conversation surface, preserves legacy history, and sanitizes all session exports", () => {
    const record = (
      envelope: StoredMessageEnvelope,
      seq: number
    ): TranscriptMessageRecord & {
      readonly envelope: StoredMessageEnvelope & { readonly turn_id: string }
    } => ({
      sessionId: "sess-1",
      messageId: envelope.message_id,
      sequence: seq,
      role: envelope.role,
      clientId: null,
      createdAt: DateTime.makeUnsafe(NOW),
      envelope: { ...envelope, turn_id: "turn-1" }
    })

    const privateRecord = record(
      {
        message_id: "asst-priv",
        role: ROLE.assistant,
        created_at: NOW,
        private_text: true,
        delivered_call_ids: ["c-ok"],
        content: "SECRET SCRATCHPAD DO NOT SHOW",
        tool_calls: [
          {
            id: "c-fail",
            type: "function",
            function: {
              name: SEND_MESSAGE_TOOL_NAME,
              arguments: JSON.stringify({ text: "Refused" })
            }
          },
          {
            id: "c-ok",
            type: "function",
            function: {
              name: SEND_MESSAGE_TOOL_NAME,
              arguments: JSON.stringify({
                text: "Public reply.\n\nSecond paragraph.",
                end_turn: true
              })
            }
          }
        ],
        output_parts: [
          { type: OUTPUT_PART.text, text: "SECRET SCRATCHPAD DO NOT SHOW" },
          { type: OUTPUT_PART.toolCall, tool_call_id: "c-fail", execution: "runtime" },
          { type: OUTPUT_PART.toolCall, tool_call_id: "c-ok", execution: "runtime" }
        ]
      },
      1
    )
    const legacyRecord = record(
      { message_id: "asst-legacy", role: ROLE.assistant, created_at: NOW, content: "Legacy reply" },
      2
    )
    const resultMeta = new Map<string, ToolExecutionResultMetadata>()
    const projectedPrivate = projectMessage(
      privateRecord,
      resultMeta,
      "conversation",
      new Map(),
      undefined,
      undefined
    )
    const projectedLegacy = projectMessage(
      legacyRecord,
      resultMeta,
      "conversation",
      new Map(),
      undefined,
      undefined
    )
    const msg = projectedPrivate?.message as HistoryAssistantMessage
    expect(msg.content).toBe("Public reply.\n\nSecond paragraph.")
    expect(msg.single_bubble).toBe(true)
    expect(msg.tool_calls).toEqual([])
    expect(transcriptSearchText(privateRecord.envelope)).toBe("Public reply.\n\nSecond paragraph.")

    if (projectedLegacy === null) throw new Error("expected legacy message")
    const rows = projectMessagesToRows([msg, projectedLegacy.message])
    expect(
      rows.map((row) => ({
        id: row.id,
        role: row.role,
        content: row.content,
        singleBubble: row.role === TRANSCRIPT_ROLE.assistant ? row.singleBubble : undefined
      }))
    ).toEqual([
      {
        id: "asst-priv",
        role: TRANSCRIPT_ROLE.assistant,
        content: "Public reply.\n\nSecond paragraph.",
        singleBubble: true
      },
      {
        id: "asst-legacy",
        role: TRANSCRIPT_ROLE.assistant,
        content: "Legacy reply",
        singleBubble: false
      }
    ])

    const exportModel = makeSessionExportModel(
      {
        header: {
          sessionId: "sess-1",
          publicRef: "s1",
          startedAt: DateTime.makeUnsafe(NOW),
          lastActivity: DateTime.makeUnsafe(NOW),
          name: "Test",
          sessionType: "chat",
          originAutomationId: null,
          parentSessionId: null,
          parentRunId: null,
          parentToolCallId: null,
          parentMessageId: null,
          spaceId: null,
          chatModel: null,
          activeMessageCount: 1,
          lastInputTokens: null,
          contextGeneration: 0
        },
        metadata: {},
        messages: [privateRecord.envelope]
      },
      [privateRecord],
      NOW
    )
    for (const format of ["markdown", "json", "jsonl", "archive"] as const) {
      const rendered = renderSessionExport(exportModel, format).content
      expect(rendered).toContain("Public reply.")
      expect(rendered).not.toContain("SECRET SCRATCHPAD DO NOT SHOW")
    }
  })

  it("emits sequential bubbles, holds plain text behind arden-ui, resets on error/cancel, and reconciles crash recovery", () => {
    const seq = makeLoopEventMapper("asst-1", "run-seq", [], { explicitMessaging: true })
    const b1 = sendInput(seq, "c1", { text: "First." }, "asst-1")
    expect(b1.mid).toEqual([])
    expect(b1.ended).toEqual([
      {
        type: "TEXT_MESSAGE_START",
        message_id: "asst-1",
        record: { kind: STREAM_RECORD.bubble, record_id: "asst-1" },
        role: ROLE.assistant
      },
      { type: "TEXT_MESSAGE_CONTENT", message_id: "asst-1", delta: "First." }
    ])
    const b2 = sendInput(seq, "c2", { text: "Second.", end_turn: true }, "asst-1")
    expect(
      b2.ended.map((e) => (e.type === "TEXT_MESSAGE_CONTENT" ? [e.message_id, e.delta] : e.type))
    ).toEqual(["TEXT_MESSAGE_START", ["asst-1-text-2", "Second."]])
    expect(
      sendCompleted(seq, "c1", "First.").filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
    ).toEqual([])
    expect(sendCompleted(seq, "c2", null, { isError: true })).toContainEqual({
      type: "model_response_reset",
      message_ids: ["asst-1-text-2"],
      tool_call_ids: ["c2"]
    })

    const uiMapper = makeLoopEventMapper("asst-ui", "run-ui", [], { explicitMessaging: true })
    const uiText = `\`\`\`${ANSWER_UI_FENCE}\nroot = Header("Hi")\n\`\`\``
    expect(sendInput(uiMapper, "c-ui", { text: uiText }, "asst-ui").ended).toEqual([])
    expect(
      sendInput(uiMapper, "c-plain", { text: "Follow-up", end_turn: true }, "asst-ui").ended
    ).toEqual([])
    const flushed = sendCompleted(uiMapper, "c-ui", uiText)
      .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
      .map((e) => [e.message_id, e.delta])
    expect(flushed).toEqual([
      ["asst-ui", uiText],
      ["asst-ui-text-2", "Follow-up"]
    ])

    const cancelMapper = makeLoopEventMapper("asst-c", "run-c", [], { explicitMessaging: true })
    sendInput(cancelMapper, "c-cancel", { text: "Unconfirmed." }, "asst-c")
    expect(cancelMapper.flushPending().flat()).toEqual([
      { type: "model_response_reset", message_ids: ["asst-c"], tool_call_ids: ["c-cancel"] }
    ])

    const recoveredMapper = makeLoopEventMapper("asst-rec", "run-rec", [], {
      explicitMessaging: true
    })
    const recoveredMessages = [
      {
        message_id: "asst-rec",
        turn_id: "turn-1",
        role: ROLE.assistant,
        private_text: true,
        tool_calls: [
          {
            id: "c-rec",
            type: "function",
            function: {
              name: SEND_MESSAGE_TOOL_NAME,
              arguments: JSON.stringify({ text: "Recovered.", end_turn: true })
            }
          }
        ]
      },
      {
        message_id: "t-rec",
        role: ROLE.tool,
        tool_call_id: "c-rec",
        content: "Delivered to the user. Turn ended.",
        delivered_message: { text: "Recovered.", end_turn: true }
      }
    ]
    expect(
      recoveredMapper
        .reconcileDelivered(recoveredMessages)
        .flat()
        .filter((e) => e.type === "TEXT_MESSAGE_CONTENT")
    ).toEqual([{ type: "TEXT_MESSAGE_CONTENT", message_id: "asst-rec", delta: "Recovered." }])
    expect(recoveredMapper.reconcileDelivered(recoveredMessages)).toEqual([])
    expect(recoveredMapper.finalText("asst-rec", "Fallback")).toEqual([])
  })

  it("scopes delivered call ids per assistant message and ignores stale completion before steered user input", () => {
    const messages = [
      {
        message_id: "a1",
        role: ROLE.assistant,
        private_text: true,
        tool_calls: [
          {
            id: "repeat",
            type: "function",
            function: { name: SEND_MESSAGE_TOOL_NAME, arguments: JSON.stringify({ text: "Old" }) }
          }
        ]
      },
      {
        message_id: "t1",
        role: ROLE.tool,
        tool_call_id: "repeat",
        content: "Delivered to the user.",
        delivered_message: { text: "Old", end_turn: false }
      },
      {
        message_id: "t-ask",
        role: ROLE.tool,
        tool_call_id: "ask-1",
        content: "Asked",
        [QUESTION_ASKED_EXTRA]: "ask_user"
      },
      { message_id: "u2", role: ROLE.user, content: "Actually do X" },
      {
        message_id: "a2",
        role: ROLE.assistant,
        private_text: true,
        tool_calls: [
          {
            id: "repeat",
            type: "function",
            function: {
              name: SEND_MESSAGE_TOOL_NAME,
              arguments: JSON.stringify({ text: "Rejected" })
            }
          }
        ]
      },
      { message_id: "t2", role: ROLE.tool, tool_call_id: "repeat", content: "Broken block" }
    ]
    expect(deliveredRunText(messages, { skipMessageIds: new Set(["a1"]) })).toBe("")
    const afterUser = messagesSinceLastUserMessage(messages)
    expect(completedQuestionInTurn(afterUser)).toBe(false)
    expect(deliveredRunText(afterUser)).toBe("")
  })
})
