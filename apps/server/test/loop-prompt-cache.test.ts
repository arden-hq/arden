import {
  MODEL_PROVIDER_PROTOCOL,
  type AgentStreamEvent,
  type ModelProvider,
  type ModelProviderRequest,
  type Result,
  type Toolset
} from "@arden-hq/loop"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import { DEVELOPER_CONTEXT_SOURCE } from "../src/chat/local-instruction-runtime.js"
import { makeLoopChatRunner } from "../src/chat/loop-runner.js"
import type { ChatRunnerInput, ChatRunnerMessage } from "../src/chat/runner-contract.js"
import { RUNTIME_SECTION, SECTION_LIFETIME } from "../src/context/runtime-update.js"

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
  readonly onCheckpoint?: (messages: ReadonlyArray<ChatRunnerMessage>) => void
}): ChatRunnerInput => ({
  executionBudget: async () => ({ remainingTokens: null }),
  admitModelRequest: async () => undefined,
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
  getPendingMessages: async () => [],
  peekPendingInput: async () => false,
  waitForPendingMessages: async () => undefined,
  checkpointMessages: async (messages) => {
    options.onCheckpoint?.(messages)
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

describe("loop prompt-cache stability", () => {
  it("deduplicates overlapping local instruction sources and aligns evidence digests with rendered content", async () => {
    const requests: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        return [completedText("Done.")]
      }
    }
    const runner = makeLoopChatRunner({
      provider,
      toolset: emptyToolset,
      systemPrompt: "System prompt.",
      localInstructionDirectories: ["/workspace", "/workspace/sub"],
      localInstructions: async ({ target }) => ({
        root: "/workspace",
        instructionRoot: "/workspace",
        directory: target ?? "/workspace",
        digest: target === "/workspace/sub" ? "d2" : "d1",
        sources:
          target === "/workspace/sub"
            ? [
                {
                  path: "/workspace/AGENTS.md",
                  scope: "/workspace",
                  digest: "d1-newer-unrendered",
                  status: "loaded" as const,
                  content: "Workspace rule v2 (must not be recorded without rendering)."
                },
                {
                  path: "/workspace/sub/AGENTS.md",
                  scope: "/workspace/sub",
                  digest: "d2",
                  status: "loaded" as const,
                  content: "Subdir rule."
                }
              ]
            : [
                {
                  path: "/workspace/AGENTS.md",
                  scope: "/workspace",
                  digest: "d1",
                  status: "loaded" as const,
                  content: "Workspace rule v1."
                }
              ]
      })
    })

    await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "Hello" }]
        })
      )
    )

    const localMsg = (requests[0]?.messages ?? []).find(
      (m) =>
        m.role === ROLE.developer &&
        m.arden_context_source === DEVELOPER_CONTEXT_SOURCE.localInstructions
    )
    const content = String(localMsg?.content ?? "")
    expect(content.match(/Workspace rule v1\./g)).toHaveLength(1)
    expect(content).not.toContain("Workspace rule v2")
    expect(content.match(/Subdir rule\./g)).toHaveLength(1)
    const evidence = localMsg?.arden_local_instruction_evidence as
      | {
          readonly sources: ReadonlyArray<{ readonly path: string; readonly digest: string | null }>
        }
      | undefined
    expect(evidence?.sources).toEqual([
      expect.objectContaining({ path: "/workspace/AGENTS.md", digest: "d1" }),
      expect.objectContaining({ path: "/workspace/sub/AGENTS.md", digest: "d2" })
    ])
  })

  it("hoists initial static developer context before the first user message while keeping localTime, deltas, and canonical history intact", async () => {
    const requests: Array<ModelProviderRequest> = []
    const checkpoints: Array<ReadonlyArray<ChatRunnerMessage>> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request) => {
        requests.push(request)
        if (requests.length === 1) return [completedToolCall("call-1", "lookup")]
        return [completedText("All done.")]
      }
    }

    const runner = makeLoopChatRunner({
      provider,
      toolset: lookupToolset,
      systemPrompt: "System prompt.",
      globalInstructions: () => ({
        kind: "loaded",
        content: "## Global instructions\n\nGlobal rule.",
        sources: []
      }),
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
            content: "Local rule."
          }
        ]
      }),
      systemContext: async () => ({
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
      localTime: () => "Friday, December 11, 2026 at 1:38 PM (UTC)"
    })

    const result = await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "Run lookup." }],
          onCheckpoint: (messages) => {
            checkpoints.push(structuredClone(messages))
          }
        })
      )
    )

    expect(requests).toHaveLength(2)
    const step0 = requests[0]?.messages ?? []
    const step1 = requests[1]?.messages ?? []
    expect(
      step0
        .filter((m) => m.role !== ROLE.system)
        .map((m) => (m.role === ROLE.developer ? `dev:${m.arden_context_source}` : m.role))
    ).toEqual([
      `dev:${DEVELOPER_CONTEXT_SOURCE.globalInstructions}`,
      `dev:${DEVELOPER_CONTEXT_SOURCE.localInstructions}`,
      "dev:runtime",
      ROLE.user,
      `dev:${DEVELOPER_CONTEXT_SOURCE.localTime}`
    ])
    expect(step1.slice(0, step0.length)).toEqual(step0)
    expect(result.messages[0]?.role).toBe(ROLE.system)
    expect(result.messages[1]?.role).toBe(ROLE.user)
    expect(checkpoints[0]?.[1]?.role).toBe(ROLE.user)
  })
})
