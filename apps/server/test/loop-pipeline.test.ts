import {
  HISTORY_CHANGE_KIND,
  MODEL_PROVIDER_PROTOCOL,
  StopReason,
  ToolChoice,
  type AgentStreamEvent,
  type ChatMessage,
  type HistoryChange,
  type ModelProvider,
  type ModelProviderRequest,
  type Result,
  type Toolset
} from "@arden-hq/loop"
import { SemanticResponseError } from "@arden-hq/loop/provider-kit"
import { makeGoogleInteractionsProvider } from "@arden-hq/loop/providers/google-interactions"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import {
  DEVELOPER_CONTEXT_SOURCE,
  OWNER_INSTRUCTIONS_SOURCE,
  ownerInstructionsDue
} from "../src/chat/local-instruction-runtime.js"
import { makeLoopChatRunner } from "../src/chat/loop-runner.js"
import { LOOP_COMPACTION_RESULT } from "../src/chat/loop-runner-options.js"
import type { ChatRunnerInput, ChatRunnerMessage } from "../src/chat/runner-contract.js"
import type { GlobalInstructionSnapshot } from "../src/context/global-instructions.js"
import type { LocalInstructionManifestEntry } from "../src/context/local-instructions.js"
import { TIME_SINCE_LAST_MESSAGE_CONTEXT } from "../src/context/idle-gap.js"
import { RUNTIME_SECTION, SECTION_LIFETIME } from "../src/context/runtime-update.js"
import { TODO_REMINDER_SOURCE, todoReminderDue } from "../src/context/todo-reminder.js"
import { COMPACTION_KIND } from "../src/persistence/transcript/model.js"

const emptyToolset: Toolset = {
  entries: () => [],
  loadedNames: () => new Set(),
  load: () => undefined,
  execute: () => ({ content: "", preview: "" })
}

const lookupToolset: Toolset = {
  entries: () => [{ description: "lookup", parameters: {}, meta: { name: "lookup" } }],
  loadedNames: () => new Set(),
  load: () => undefined,
  execute: () => ({ content: JSON.stringify({ ok: true }), preview: "ok" })
}

const makeRunnerInput = (options: {
  readonly messages: ReadonlyArray<ChatRunnerMessage>
  readonly getPendingMessages?: () => Promise<ReadonlyArray<ChatRunnerMessage>>
  readonly onCheckpoint: (
    messages: ReadonlyArray<ChatRunnerMessage>,
    change: HistoryChange | undefined
  ) => void
  readonly onAdmit?: (sampleId: string) => void
  readonly onTiming?: ChatRunnerInput["reportModelTiming"]
}): ChatRunnerInput => ({
  ...(options.onTiming === undefined ? {} : { reportModelTiming: options.onTiming }),
  executionBudget: async () => ({ remainingTokens: null }),
  admitModelRequest: async (sampleId) => {
    options.onAdmit?.(sampleId)
  },
  sessionId: "sess-1",
  treeRootSessionId: "sess-1",
  runId: "run-1",
  turnId: "turn-1",
  assistantMessageId: "asst-1",
  mintedMessageIds: [],
  model: "test-model",
  reasoningEffort: null,
  approvalMode: APPROVAL_MODE.allow,
  outputSchema: null,
  automationId: null,
  messages: options.messages,
  getPendingMessages: options.getPendingMessages ?? (async () => []),
  peekPendingInput: async () => false,
  waitForPendingMessages: async () => undefined,
  checkpointMessages: async (messages, _context, _completionMessageId, change) => {
    options.onCheckpoint(messages, change)
  },
  recordModelUsage: async () => undefined,
  tools: {
    execute: async (_request, operation) => operation(),
    executeDetached: async (_request, operation) => operation(),
    holdBackground: () => undefined,
    claimBackground: () => new Map(),
    recover: async () => new Map(),
    spawnAgent: async () => ({ content: "", preview: "" }),
    cancelAgent: async () => undefined,
    sendMessage: async () => {
      throw new Error("unused")
    },
    detachedRun: async () => {
      throw new Error("unused")
    },
    emitToolProgress: async () => undefined,
    emitToolOutput: async () => undefined,
    declareEffectTarget: async () => undefined
  },
  signal: new AbortController().signal
})

const runToResult = async (events: AsyncIterable<AgentStreamEvent>): Promise<Result> => {
  let result: Result | undefined
  for await (const event of events) {
    if (!("_tag" in event)) result = event
  }
  if (result === undefined) throw new Error("runner finished without a Result")
  return result
}

const completedText = (content: string) => ({
  _tag: "Completed" as const,
  model: "test-model",
  finish_reason: "stop" as const,
  usage: { prompt_tokens: 10, completion_tokens: 2 },
  message: {
    role: ROLE.assistant,
    content,
    tool_calls: null,
    reasoning_content: null
  }
})

const completedToolCall = (id: string, name: string) => ({
  _tag: "Completed" as const,
  model: "test-model",
  finish_reason: "tool_calls" as const,
  usage: { prompt_tokens: 10, completion_tokens: 2 },
  message: {
    role: ROLE.assistant,
    content: "",
    tool_calls: [{ id, type: "function" as const, function: { name, arguments: "{}" } }],
    reasoning_content: null
  }
})

describe("2-phase loop pipeline", () => {
  it("commits Phase 1 canonical steps in exact order with append-only checkpoints and replace only on compaction", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length === 1) return [completedToolCall("call-1", "lookup")]
        if (requests.length === 2) return [completedToolCall("call-2", "lookup")]
        return [completedText("All done.")]
      }
    }
    const checkpoints: Array<{
      readonly kind: HistoryChange["kind"] | undefined
      readonly messages: ReadonlyArray<ChatRunnerMessage>
    }> = []
    const timings: Array<string> = []
    let timeTick = 0
    let compactCalls = 0

    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: "System prompt.",
      config: { maxIterations: 3 },
      compact: async (input) => {
        compactCalls += 1
        if (compactCalls === 3) {
          return {
            kind: LOOP_COMPACTION_RESULT.replacement,
            messages: [
              {
                role: ROLE.handoff,
                message_id: "handoff-2",
                created_at: "2026-11-26T10:00:00.000Z",
                compaction: { kind: COMPACTION_KIND.sessionHandoff },
                content: "Compacted handoff"
              },
              {
                role: ROLE.user,
                message_id: "u-after-compact",
                created_at: "2026-11-26T10:01:00.000Z",
                content: "Continue from handoff"
              }
            ]
          }
        }
        expect(input.overflow).toBe(false)
        return { kind: LOOP_COMPACTION_RESULT.unchanged }
      },
      localInstructions: async () => ({
        root: "/workspace",
        instructionRoot: "/workspace",
        directory: "/workspace",
        digest: "d1",
        sources: [
          {
            path: "/workspace/AGENTS.md",
            scope: "/workspace",
            digest: "d1",
            status: "loaded",
            content: "Follow local rules."
          }
        ]
      }),
      systemContext: async () => ({
        shared: [],
        sections: [
          {
            kind: RUNTIME_SECTION.text,
            key: "env",
            text: "Environment ready.",
            lifetime: SECTION_LIFETIME.state
          }
        ],
        endNote: undefined
      }),
      localTime: () => `2026-11-26T12:0${timeTick++}:00Z`,
      todoReminder: async () => "Open todo item: finish check",
      ownerWords: async ({ messageIds }) => new Set(messageIds)
    })

    const initialHistory: ReadonlyArray<ChatRunnerMessage> = [
      {
        role: ROLE.handoff,
        message_id: "handoff-0",
        created_at: "2026-11-26T09:00:00.000Z",
        compaction: { kind: COMPACTION_KIND.sessionHandoff },
        content: "Earlier summary"
      },
      {
        role: ROLE.user,
        message_id: "u-1",
        created_at: "2026-11-26T09:05:00.000Z",
        content: "Run the checks."
      }
    ]

    const result = await runToResult(
      runner(
        makeRunnerInput({
          messages: initialHistory,
          onCheckpoint: (messages, change) => {
            checkpoints.push({ kind: change?.kind, messages: structuredClone(messages) })
          },
          onTiming: (timing) => {
            timings.push(`${timing.phase}:${timing.outcome}`)
          }
        })
      )
    )

    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(requests).toHaveLength(3)

    const step0Sources = (requests[0]?.messages ?? [])
      .filter((message) => message.role === ROLE.developer)
      .map((message) => message.arden_context_source)
    expect(step0Sources).toEqual([
      DEVELOPER_CONTEXT_SOURCE.localInstructions,
      "runtime",
      DEVELOPER_CONTEXT_SOURCE.localTime,
      TODO_REMINDER_SOURCE,
      OWNER_INSTRUCTIONS_SOURCE
    ])

    const step2Sources = (requests[2]?.messages ?? [])
      .filter((message) => message.role === ROLE.developer)
      .map((message) => message.arden_context_source)
    expect(step2Sources).toEqual([
      DEVELOPER_CONTEXT_SOURCE.localInstructions,
      "runtime",
      DEVELOPER_CONTEXT_SOURCE.stepLimit,
      DEVELOPER_CONTEXT_SOURCE.localTime,
      TODO_REMINDER_SOURCE,
      OWNER_INSTRUCTIONS_SOURCE
    ])
    expect(requests[2]?.toolChoice).toBe(ToolChoice.NONE)
    expect(result.messages[0]).toEqual({ role: ROLE.system, content: "System prompt." })
    expect(requests[2]?.messages).toContainEqual({ role: ROLE.system, content: "System prompt." })

    const changeKinds = checkpoints.flatMap((entry) =>
      entry.kind === undefined ? [] : [entry.kind]
    )
    expect(changeKinds).toEqual([
      HISTORY_CHANGE_KIND.replace,
      HISTORY_CHANGE_KIND.append,
      HISTORY_CHANGE_KIND.append,
      HISTORY_CHANGE_KIND.append,
      HISTORY_CHANGE_KIND.replace
    ])

    expect(timings).toContain("admission:completed")
    expect(timings).toContain("compaction:completed")
    expect(timings).toContain("preparation:completed")
    expect(timings).toContain("provider:completed")
  })

  it("keeps Phase 2 ephemeral projections out of run history and persisted checkpoints", async () => {
    const requests: Array<ModelProviderRequest> = []
    const orphansSeen: Array<string> = []
    const checkpoints: Array<ReadonlyArray<ChatRunnerMessage>> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        return [completedText("Projected safely.")]
      }
    }

    const answerBlockMarkdown =
      'Summary:\n```arden:ui\n{"kind":"card","title":"Quarterly Report"}\n```'
    const initialHistory: ReadonlyArray<ChatRunnerMessage> = [
      {
        role: ROLE.user,
        message_id: "u-old",
        created_at: "2026-11-26T08:00:00.000Z",
        content: [
          {
            type: "context",
            content_type: TIME_SINCE_LAST_MESSAGE_CONTEXT,
            content: "2 hours"
          },
          { type: "text", text: "Earlier question" }
        ]
      },
      {
        role: ROLE.assistant,
        message_id: "a-old",
        content: answerBlockMarkdown,
        tool_calls: [
          {
            id: "json-call-1",
            type: "function",
            function: { name: "lookup", arguments: "{}" }
          }
        ]
      },
      {
        role: ROLE.tool,
        message_id: "t-json",
        tool_call_id: "json-call-1",
        content: JSON.stringify({ status: "ok" })
      },
      {
        role: ROLE.tool,
        message_id: "t-orphan",
        tool_call_id: "missing-call-99",
        content: "stale orphan output"
      },
      {
        role: ROLE.assistant,
        message_id: "a-prev",
        content: "Previous reply."
      },
      {
        role: ROLE.user,
        message_id: "u-latest",
        created_at: "2026-11-26T10:30:00.000Z",
        content: "Latest question"
      }
    ]

    const runner = makeLoopChatRunner({
      provider,
      toolset: emptyToolset,
      onOrphanToolOutputs: ({ orphans }) => {
        orphansSeen.push(...orphans.map((orphan) => orphan.callId))
      }
    })

    const result = await runToResult(
      runner(
        makeRunnerInput({
          messages: initialHistory,
          onCheckpoint: (messages) => {
            checkpoints.push(structuredClone(messages))
          }
        })
      )
    )

    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(orphansSeen).toEqual(["missing-call-99"])

    const sent = requests[0]?.messages ?? []
    const sentOldUser = sent.find((m) => m.message_id === "u-old")
    expect(Array.isArray(sentOldUser?.content)).toBe(true)
    expect(JSON.stringify(sentOldUser?.content)).toContain(TIME_SINCE_LAST_MESSAGE_CONTEXT)

    const sentOldAssistant = sent.find((m) => m.message_id === "a-old")
    expect(sentOldAssistant?.content).toBe(answerBlockMarkdown)

    const sentJsonTool = sent.find((m) => m.message_id === "t-json")
    expect(String(sentJsonTool?.content)).toContain("[call id: json-call-1]")

    const sentOrphan = sent.find((m) => m.message_id === "t-orphan")
    expect(sentOrphan?.role).toBe(ROLE.interaction)

    const verifyCanonical = (messages: ReadonlyArray<ChatMessage>) => {
      const oldUser = messages.find((m) => m.message_id === "u-old")
      expect(JSON.stringify(oldUser?.content)).toContain(TIME_SINCE_LAST_MESSAGE_CONTEXT)

      const oldAssistant = messages.find((m) => m.message_id === "a-old")
      expect(oldAssistant?.content).toBe(answerBlockMarkdown)

      const jsonTool = messages.find((m) => m.message_id === "t-json")
      expect(jsonTool?.content).toBe(JSON.stringify({ status: "ok" }))

      const orphan = messages.find((m) => m.message_id === "t-orphan")
      expect(orphan?.role).toBe(ROLE.tool)
    }

    verifyCanonical(result.messages)
    expect(checkpoints.length).toBeGreaterThan(0)
    for (const snapshot of checkpoints) {
      verifyCanonical(snapshot)
    }
  })

  it("retries after overflow compaction and handles late steering with append-only checkpoints", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length === 1) {
          throw new SemanticResponseError("context limit exceeded", "context_length_exceeded")
        }
        if (requests.length === 2) return [completedText("First answer.")]
        return [completedText("Steered answer.")]
      }
    }

    const changes: Array<HistoryChange["kind"]> = []
    let pendingDelivered = false
    let pendingChecks = 0
    const runner = makeLoopChatRunner({
      provider,
      toolset: emptyToolset,
      compact: async ({ overflow }) =>
        overflow
          ? {
              kind: LOOP_COMPACTION_RESULT.replacement,
              messages: [{ role: ROLE.user, message_id: "summary-1", content: "Shortened chat" }]
            }
          : { kind: LOOP_COMPACTION_RESULT.unchanged }
    })

    const result = await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-long", content: "Too long prompt" }],
          getPendingMessages: async () => {
            pendingChecks += 1
            if (!pendingDelivered && pendingChecks === 2) {
              pendingDelivered = true
              return [{ role: ROLE.user, message_id: "u-steer", content: "Also include details" }]
            }
            return []
          },
          onCheckpoint: (_messages, change) => {
            if (change !== undefined) changes.push(change.kind)
          }
        })
      )
    )

    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(result.text).toBe("Steered answer.")
    expect(requests).toHaveLength(3)
    const contents = (request: ModelProviderRequest | undefined) =>
      request?.messages
        .filter((message) => message.role !== ROLE.system)
        .map(({ content }) => content)
    expect(contents(requests[1])).toEqual(["Shortened chat"])
    expect(contents(requests[2])).toEqual([
      "Shortened chat",
      "First answer.",
      "Also include details"
    ])
    expect(result.messages.map((m) => m.content)).toEqual([
      "Shortened chat",
      "First answer.",
      "Also include details",
      "Steered answer."
    ])
    expect(changes).toEqual([HISTORY_CHANGE_KIND.replace, HISTORY_CHANGE_KIND.append])
  })

  it("updates system and global instructions consistently on assistant rename across turns and compaction", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length === 2) return [completedToolCall("call-rename-1", "lookup")]
        return [completedText(`Reply ${requests.length}.`)]
      }
    }
    let assistantName = "Arden"
    const globalSource = (digest: string): LocalInstructionManifestEntry => ({
      root: "/wiki",
      path: "/wiki/AGENTS.md",
      scope: "/wiki",
      status: "loaded",
      digest
    })
    let compactCalls = 0

    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: () => `Your name is "${assistantName}".`,
      globalInstructions: () => ({
        kind: "loaded",
        content: `## Global instructions\n\nYour configured name is "${assistantName}".\n\nRule 1.`,
        sources: [globalSource("v1")]
      }),
      compact: async () => {
        compactCalls += 1
        if (compactCalls === 3) {
          assistantName = "Nova"
          return {
            kind: LOOP_COMPACTION_RESULT.replacement,
            messages: [
              {
                role: ROLE.handoff,
                message_id: "handoff-rename",
                compaction: { kind: COMPACTION_KIND.sessionHandoff },
                content: "Summary"
              },
              { role: ROLE.user, message_id: "u-post-compact", content: "Continue" }
            ]
          }
        }
        return { kind: LOOP_COMPACTION_RESULT.unchanged }
      }
    })

    const turn1 = await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "First" }],
          onCheckpoint: () => undefined
        })
      )
    )
    expect(turn1.messages[0]).toEqual({
      role: ROLE.system,
      content: 'Your name is "Arden".'
    })
    expect(requests[0]?.messages).toContainEqual({
      role: ROLE.system,
      content: 'Your name is "Arden".'
    })
    const turn1Global = turn1.messages.filter(
      (m) =>
        m.role === ROLE.developer &&
        m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.globalInstructions
    )
    expect(turn1Global).toHaveLength(1)
    expect(String(turn1Global[0]?.content)).toContain('"Arden"')

    assistantName = "Atlas"
    const persistedTurn1 = turn1.messages.filter((m) => m.role !== ROLE.system)
    const turn2 = await runToResult(
      runner(
        makeRunnerInput({
          messages: [...persistedTurn1, { role: ROLE.user, message_id: "u-2", content: "Second" }],
          onCheckpoint: () => undefined
        })
      )
    )
    expect(requests[1]?.messages).toContainEqual({
      role: ROLE.system,
      content: 'Your name is "Arden".'
    })
    expect(requests[1]?.messages).toContainEqual(
      expect.objectContaining({
        role: ROLE.developer,
        arden_context_source: "system_update",
        content: expect.stringContaining('Your name is "Atlas".')
      })
    )
    const step1Global = (requests[1]?.messages ?? []).filter(
      (m) =>
        m.role === ROLE.developer &&
        m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.globalInstructions
    )
    expect(String(step1Global.at(-1)?.content)).toContain('"Atlas"')

    expect(turn2.messages[0]).toEqual({
      role: ROLE.system,
      content: 'Your name is "Nova".'
    })
    expect(requests[2]?.messages).toContainEqual({
      role: ROLE.system,
      content: 'Your name is "Nova".'
    })
    expect(
      requests[2]?.messages.some((message) => message.arden_context_source === "system_update")
    ).toBe(false)
    const postCompactGlobal = turn2.messages.filter(
      (m) =>
        m.role === ROLE.developer &&
        m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.globalInstructions
    )
    expect(postCompactGlobal).toHaveLength(1)
    expect(String(postCompactGlobal[0]?.content)).toContain('"Nova"')
  })

  it("preserves last loaded global instructions on read failure after compaction, clears on empty, logs once, and records evidence on global revision changes", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length <= 4) return [completedToolCall(`call-${requests.length}`, "lookup")]
        return [completedText("Done.")]
      }
    }
    const globalEntry = (
      status: LocalInstructionManifestEntry["status"],
      digest: string | null
    ): LocalInstructionManifestEntry => ({
      root: "/wiki",
      path: "/wiki/AGENTS.md",
      scope: "/wiki",
      status,
      digest
    })
    const snapshots: Array<GlobalInstructionSnapshot> = [
      {
        kind: "loaded",
        content: "## Global instructions\n\nRule v1.",
        sources: [globalEntry("loaded", "v1")]
      },
      { kind: "failed", error: "disk busy", sources: [globalEntry("unreadable", null)] },
      { kind: "failed", error: "still busy", sources: [globalEntry("unreadable", null)] },
      {
        kind: "loaded",
        content: "## Global instructions\n\nRule v2.",
        sources: [globalEntry("loaded", "v2")]
      },
      { kind: "loaded", content: "", sources: [globalEntry("empty", null)] }
    ]
    let snapshotIndex = 0
    const recorded: Array<ReadonlyArray<LocalInstructionManifestEntry>> = []
    const failures: Array<unknown> = []
    let compactCalls = 0

    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: "System prompt.",
      globalInstructions: () =>
        snapshots[snapshotIndex++] ?? {
          kind: "loaded",
          content: "",
          sources: [globalEntry("empty", null)]
        },
      onGlobalInstructionsFailure: ({ error }) => {
        failures.push(error)
      },
      localInstructions: async () => ({
        root: "/workspace",
        instructionRoot: "/workspace",
        directory: "/workspace",
        digest: "local-v1",
        sources: [
          {
            path: "/workspace/AGENTS.md",
            scope: "/workspace",
            digest: "local-v1",
            status: "loaded",
            content: "Local rule."
          }
        ]
      }),
      recordLocalInstructions: ({ sources }) => {
        recorded.push(sources)
      },
      compact: async () => {
        compactCalls += 1
        if (compactCalls === 2) {
          return {
            kind: LOOP_COMPACTION_RESULT.replacement,
            messages: [
              {
                role: ROLE.handoff,
                message_id: "handoff-fail",
                compaction: { kind: COMPACTION_KIND.sessionHandoff },
                content: "Compacted"
              },
              { role: ROLE.user, message_id: "u-after", content: "Continue" }
            ]
          }
        }
        return { kind: LOOP_COMPACTION_RESULT.unchanged }
      }
    })

    const result = await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "Go" }],
          onCheckpoint: () => undefined
        })
      )
    )

    expect(result.stop_reason).toBe(StopReason.END_TURN)
    expect(requests).toHaveLength(5)
    expect(failures).toEqual(["disk busy"])

    const globalAt = (step: number) =>
      (requests[step]?.messages ?? []).filter(
        (m) =>
          m.role === ROLE.developer &&
          m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.globalInstructions
      )

    expect(String(globalAt(1).at(-1)?.content)).toContain("Rule v1.")
    expect(globalAt(2)).toHaveLength(1)
    expect(String(globalAt(3).at(-1)?.content)).toContain("Rule v2.")
    expect(String(globalAt(4).at(-1)?.content)).toContain("(none)")

    expect(
      recorded.map((batch) => batch.map((entry) => `${entry.path}:${entry.status}:${entry.digest}`))
    ).toEqual([
      ["/wiki/AGENTS.md:loaded:v1", "/workspace/AGENTS.md:loaded:local-v1"],
      ["/wiki/AGENTS.md:loaded:v2", "/workspace/AGENTS.md:loaded:local-v1"],
      ["/wiki/AGENTS.md:empty:null", "/workspace/AGENTS.md:loaded:local-v1"]
    ])
  })

  it("passes initial_input_tokens plus completion_tokens to compaction on multi-hop Gemini long decode while preserving billed totals", async () => {
    const sse = (events: ReadonlyArray<unknown>): Response =>
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        status: 200,
        headers: { "content-type": "text/event-stream" }
      })

    let calls = 0
    const provider = makeGoogleInteractionsProvider({
      providerId: "gemini",
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      maxAttempts: 1,
      fetch: async () => {
        calls += 1
        if (calls === 1) {
          return sse([
            {
              event_type: "interaction.created",
              interaction: { object: "interaction", model: "gemini-4-neon" }
            },
            { event_type: "step.start", index: 0, step: { type: "thought" } },
            {
              event_type: "step.delta",
              index: 0,
              delta: { type: "thought_signature", signature: "sig_long_1" }
            },
            { event_type: "step.stop", index: 0 },
            {
              event_type: "step.start",
              index: 1,
              step: { type: "function_call", id: "call_long_1", name: "lookup", arguments: {} }
            },
            { event_type: "step.stop", index: 1 },
            {
              event_type: "interaction.completed",
              interaction: {
                status: "requires_action",
                model: "gemini-4-neon",
                usage: {
                  initial_input_tokens: 12_000,
                  total_input_tokens: 36_000,
                  total_cached_tokens: 24_000,
                  total_output_tokens: 80_000,
                  total_thought_tokens: 5_000
                }
              }
            }
          ])
        }
        return sse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-neon" }
          },
          { event_type: "step.start", index: 0, step: { type: "model_output" } },
          { event_type: "step.delta", index: 0, delta: { type: "text", text: "Done." } },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "completed",
              model: "gemini-4-neon",
              usage: {
                initial_input_tokens: 97_200,
                total_input_tokens: 97_200,
                total_cached_tokens: 90_000,
                total_output_tokens: 50,
                total_thought_tokens: 10
              }
            }
          }
        ])
      }
    })

    const compactInputs: Array<number | null> = []
    const recordedUsage: Array<{
      readonly prompt: number
      readonly completion: number
      readonly cache_read: number
      readonly total: number
    }> = []
    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: "System prompt.",
      compact: async (request) => {
        compactInputs.push(request.inputTokens)
        return { kind: LOOP_COMPACTION_RESULT.unchanged }
      }
    })

    const input: ChatRunnerInput = {
      ...makeRunnerInput({
        messages: [{ role: ROLE.user, message_id: "u-1", content: "Run long task" }],
        onCheckpoint: () => undefined
      }),
      model: "gemini-4-neon",
      recordModelUsage: async (entry) => {
        recordedUsage.push({
          prompt: entry.usage.prompt,
          completion: entry.usage.completion,
          cache_read: entry.usage.cache_read,
          total: entry.usage.total
        })
      }
    }

    const result = await runToResult(runner(input))
    expect(result.text).toBe("Done.")
    expect(compactInputs).toEqual([null, 97_000])
    expect(recordedUsage[0]).toEqual({
      prompt: 12_000,
      completion: 85_000,
      cache_read: 24_000,
      total: 121_000
    })
  })

  it("surfaces shared token budget thresholds and emits local time once per turn without mid-run repeats", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length <= 3) return [completedToolCall(`call-${requests.length}`, "lookup")]
        return [completedText("Done.")]
      }
    }

    const budgets = [
      { remainingTokens: 10_000, tokenLimit: 10_000 },
      { remainingTokens: 6_000, tokenLimit: 10_000 },
      { remainingTokens: 2_000, tokenLimit: 10_000 },
      { remainingTokens: 400, tokenLimit: 10_000 }
    ]
    let budgetCall = 0
    let timeTick = 0
    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: "System prompt.",
      localTime: () => `2026-11-26T12:0${timeTick++}:00Z`
    })

    const result = await runToResult(
      runner({
        ...makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "Do work." }],
          onCheckpoint: () => undefined
        }),
        executionBudget: async () =>
          budgets[Math.min(budgetCall++, budgets.length - 1)] ?? {
            remainingTokens: 400,
            tokenLimit: 10_000
          }
      })
    )

    expect(result.text).toBe("Done.")
    expect(requests).toHaveLength(4)
    const tokenNotices = (req: ModelProviderRequest | undefined) =>
      (req?.messages ?? []).filter(
        (m) =>
          m.role === ROLE.developer &&
          m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.tokenBudget
      )
    const timeNotices = (req: ModelProviderRequest | undefined) =>
      (req?.messages ?? []).filter(
        (m) =>
          m.role === ROLE.developer && m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.localTime
      )
    expect(tokenNotices(requests[0])).toHaveLength(1)
    expect(tokenNotices(requests[1])).toHaveLength(1)
    expect(tokenNotices(requests[2])).toHaveLength(2)
    expect(tokenNotices(requests[3])).toHaveLength(3)
    expect(String(tokenNotices(requests[3]).at(-1)?.content)).toContain("5% or less")
    expect(timeNotices(requests[3])).toHaveLength(1)
    expect(timeTick).toBe(1)
  })

  it("does not re-inject todo or owner reminders mid-run after many turns, only after handoff compaction", () => {
    const twelveTurns: ReadonlyArray<ChatRunnerMessage> = [
      { role: ROLE.user, message_id: "u-1", content: "Do the work." },
      {
        role: ROLE.developer,
        content: "Todo reminder",
        arden_context_source: TODO_REMINDER_SOURCE
      },
      {
        role: ROLE.developer,
        content: "Owner instructions",
        arden_context_source: OWNER_INSTRUCTIONS_SOURCE
      },
      ...Array.from({ length: 12 }, (_, index) => ({
        role: ROLE.assistant,
        content: `Step ${index + 1}`
      }))
    ]
    expect(todoReminderDue(twelveTurns)).toBe(false)
    expect(ownerInstructionsDue(twelveTurns)).toBe(false)

    const afterHandoff: ReadonlyArray<ChatRunnerMessage> = [
      ...twelveTurns,
      {
        role: ROLE.handoff,
        message_id: "handoff-1",
        compaction: { kind: COMPACTION_KIND.sessionHandoff },
        content: "Summary"
      }
    ]
    expect(todoReminderDue(afterHandoff)).toBe(true)
    expect(ownerInstructionsDue(afterHandoff)).toBe(true)
  })
})
