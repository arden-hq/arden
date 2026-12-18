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
import { baseSystemPrompt } from "../src/models/instructions.js"
import { RUNTIME_SECTION, SECTION_LIFETIME, textSection } from "../src/context/runtime-update.js"
import { wikiReadMeta } from "../src/tools/wiki-access.js"

const emptyToolset: Toolset = {
  entries: () => [],
  execute: () => ({ content: "", preview: "" })
}

const lookupToolset: Toolset = {
  entries: () => [{ description: "lookup", parameters: {}, meta: { name: "lookup" } }],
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
  it("retries one empty reply with an unstructured output resolver and leaves a silent wake alone", async () => {
    const user: ChatRunnerMessage = {
      role: ROLE.user,
      message_id: "u-1",
      content: "Check the docket."
    }
    const run = async (messages: ReadonlyArray<ChatRunnerMessage>) => {
      const requests: Array<ModelProviderRequest> = []
      const runner = makeLoopChatRunner({
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: (request) => {
            requests.push(request)
            return [completedText(requests.length === 1 ? "" : "Recovered.")]
          }
        },
        toolset: emptyToolset,
        systemPrompt: "Answer briefly.",
        output: async () => undefined
      })
      const result = await runToResult(runner(makeRunnerInput({ messages })))
      return { count: requests.length, text: result.text }
    }
    expect(await run([user])).toEqual({ count: 2, text: "Recovered." })
    expect(
      await run([
        user,
        { role: ROLE.assistant, message_id: "answered", content: "Done." },
        {
          role: ROLE.interaction,
          kind: "completion",
          from: { source: "tool", id: "job-1", name: "exec_command" },
          outcome: "completed",
          content: "The command exited."
        }
      ])
    ).toEqual({ count: 1, text: "" })
  })

  it("delivers a fast Memory read to the very next request", async () => {
    const requests: Array<ModelProviderRequest> = []
    const name = "wiki_read_page"
    const read = wikiReadMeta("Read page", "Read one page.")
    const meta = {
      name,
      changes_state: read.changes_state,
      ...(read.background === true ? { background: true } : {})
    }
    const content = "The workshop closes at 4 PM on Thursdays."
    const runner = makeLoopChatRunner({
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(request)
          return requests.length === 1
            ? [completedToolCall("read-1", name)]
            : [completedText("4 PM")]
        }
      },
      toolset: {
        ...emptyToolset,
        entries: () => [{ description: "Read page", parameters: {}, meta }],
        metadata: () => meta,
        execute: () => ({ content, preview: "Workshop hours" })
      },
      systemPrompt: "Use Memory."
    })
    await runToResult(
      runner(
        makeRunnerInput({
          messages: [{ role: ROLE.user, message_id: "u-1", content: "Thursday hours?" }]
        })
      )
    )
    expect(requests).toHaveLength(2)
    const replies = requests[1]?.messages.filter((message) => message.role === ROLE.tool)
    expect(replies?.map((message) => message.content)).toEqual([content])
  })

  it("projects the same callable and discoverable tools into the system and turn prompts", async () => {
    const requests: Array<ModelProviderRequest> = []
    const snapshots: Array<ReadonlySet<string>> = []
    const runner = makeLoopChatRunner({
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(request)
          return [completedText("Done.")]
        }
      },
      toolset: {
        ...emptyToolset,
        entries: () => [
          {
            description: "Read page",
            parameters: {},
            meta: { name: "wiki_read_page", deferred: true, group: "knowledge" }
          },
          {
            description: "Unsupported hosted",
            parameters: {},
            meta: { name: "skill", hosted: true }
          }
        ]
      },
      systemPrompt: (tools) =>
        baseSystemPrompt({
          assistantName: "Arden",
          tools,
          interactive: false,
          userFacing: false,
          memoryEnabled: true
        }),
      systemContext: async ({ availableTools }) => {
        snapshots.push(new Set(availableTools.map((tool) => tool.name)))
        return { shared: [], sections: [], endNote: undefined }
      }
    })
    await runToResult(
      runner(makeRunnerInput({ messages: [{ role: ROLE.user, message_id: "u-1", content: "Hi" }] }))
    )
    expect(snapshots).toEqual([new Set(["wiki_read_page"])])
    const tools = requests[0]?.tools ?? []
    expect(tools.map((tool) => tool.name)).toEqual(["wiki_read_page"])
    const prompt = requests[0]?.messages.find((message) => message.role === ROLE.system)?.content
    expect(prompt).toContain("wiki_read_page")
    expect(prompt).toContain("Trust boundary")
    expect(prompt).not.toContain("no_reply")
    expect(prompt).not.toMatch(
      /## Skills|wiki_search|app_open|Plain assistant text is private|vault_list|session_read/u
    )
  })

  it("keeps desktop and deferred guidance when available and respects the Memory switch", () => {
    const tools = new Set([
      "app_open",
      "send_message",
      "no_reply",
      "wiki_read_page",
      "skill",
      "script_save",
      "permission_offer"
    ])
    const prompt = baseSystemPrompt({
      assistantName: "Arden",
      interactive: true,
      tools,
      userFacing: true,
      memoryEnabled: false
    })
    for (const item of [
      "app_open",
      "Plain assistant text is private",
      "## Skills",
      "script_save",
      "permission_offer"
    ])
      expect(prompt).toContain(item)
    expect(prompt).toContain("no_reply")
    expect(prompt).not.toContain("wiki_read_page")
  })

  it("keeps message formatting and chat artifacts scoped to the available tools and surface", () => {
    const input = {
      assistantName: "Arden",
      userFacing: true,
      memoryEnabled: false,
      tools: new Set(["artifact_save", "no_reply", "send_message"])
    }
    const chat = baseSystemPrompt({ ...input, interactive: true })
    expect(
      baseSystemPrompt({
        ...input,
        interactive: true,
        tools: new Set([...input.tools, "email_compose"])
      })
    ).toBe(chat)
    expect(chat).toContain("artifact_save")
    expect(chat).toContain("no_reply")
    expect(chat).toContain("Plain assistant text is private")
    expect(chat).not.toContain("<bubble")
    const bare = baseSystemPrompt({ ...input, interactive: true, tools: new Set() })
    expect(bare).not.toContain("artifact_save")
    expect(bare).not.toContain("Plain assistant text is private")
    expect(baseSystemPrompt({ ...input, interactive: false })).not.toContain("artifact_save")
    expect(baseSystemPrompt({ ...input, interactive: false })).toContain(
      "Plain assistant text is private"
    )
  })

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
        .filter(
          (m) =>
            m.role !== ROLE.system &&
            !(m.role === ROLE.developer && m.background_tools !== undefined)
        )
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

  it("splits the full runtime context into a cached shared part and a session part before the first user message", async () => {
    const requests: Array<ModelProviderRequest> = []
    const runner = makeLoopChatRunner({
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(request)
          return [completedText("Done.")]
        }
      },
      toolset: emptyToolset,
      systemPrompt: "System prompt.",
      systemContext: async () => ({
        shared: textSection("Skills", "## Skills\n\nOne skill."),
        sections: textSection("Run authority", "## Run authority\n\nOwner chat."),
        endNote: undefined
      })
    })
    await runToResult(
      runner(makeRunnerInput({ messages: [{ role: ROLE.user, message_id: "u-1", content: "Hi" }] }))
    )
    expect(
      (requests[0]?.messages ?? []).map((message) =>
        message.role === ROLE.developer
          ? {
              tier: message.arden_context_tier,
              breakpoint: message.cache_breakpoint,
              tracksSessionState: message.arden_context_state !== undefined,
              content: message.content
            }
          : message.role
      )
    ).toEqual([
      ROLE.system,
      ROLE.system,
      {
        tier: "shared",
        breakpoint: true,
        tracksSessionState: false,
        content:
          "Current Arden runtime context. It replaces any earlier Arden runtime context; later updates name only what changed.\n\n## Skills\n\nOne skill."
      },
      {
        tier: "session",
        breakpoint: false,
        tracksSessionState: true,
        content: "## Run authority\n\nOwner chat."
      },
      ROLE.user
    ])
  })

  it("pins the system prompt for the session and appends a developer update when tools change", async () => {
    const requests: Array<ModelProviderRequest> = []
    let base = "Base rules."
    const run = async (
      tools: ReadonlyArray<string>,
      messages: ReadonlyArray<ChatRunnerMessage>
    ): Promise<ReadonlyArray<ChatRunnerMessage>> => {
      let saved: ReadonlyArray<ChatRunnerMessage> = []
      const runner = makeLoopChatRunner({
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: (request) => {
            requests.push(request)
            return [completedText("Done.")]
          }
        },
        toolset: {
          ...emptyToolset,
          entries: () =>
            tools.map((name) => ({ description: name, parameters: {}, meta: { name } }))
        },
        systemPrompt: (names) =>
          `${base}\n\n## Tools\n\n${[...names].sort().join(", ")}\n\n## Style\n\nBe brief.`
      })
      await runToResult(
        runner(
          makeRunnerInput({
            messages,
            onCheckpoint: (checkpoint) => {
              saved = checkpoint
            }
          })
        )
      )
      return saved.filter((message) => message.role !== ROLE.system)
    }
    const first = await run(["lookup"], [{ role: ROLE.user, message_id: "u-1", content: "Hi" }])
    base = "Revised rules."
    const second = await run(
      ["lookup", "search"],
      [...first, { role: ROLE.user, message_id: "u-2", content: "Again" }]
    )
    await run(
      ["lookup", "search"],
      [...second, { role: ROLE.user, message_id: "u-3", content: "Again" }]
    )
    const [initial, later, third] = requests
    expect(later?.messages[0]).toEqual(initial?.messages[0])
    expect(third?.messages[0]).toEqual(initial?.messages[0])
    expect(
      third?.messages.filter((message) => message.arden_context_source === "system_update")
    ).toHaveLength(1)
    expect(
      (later?.messages ?? []).flatMap((message) =>
        message.role === ROLE.developer && message.arden_context_source === "system_update"
          ? [[message.arden_context_source, message.content]]
          : []
      )
    ).toEqual([
      [
        "system_update",
        "Arden's system instructions changed since this conversation started. A section here replaces the system section of the same name; everything else still applies.\n\nRevised rules.\n\n## Tools\n\nlookup, search"
      ]
    ])
    expect(
      first.filter(
        (message) =>
          message.role === ROLE.developer && message.arden_context_source === "system_epoch"
      )
    ).toHaveLength(1)
  })
  it("keeps a mid-run instruction update when compaction replaces the context", async () => {
    const requests: Array<ModelProviderRequest> = []
    const compactions: Array<number> = []
    let base = "Base rules."
    const runner = makeLoopChatRunner({
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(request)
          return [
            requests.length === 1 ? completedToolCall("call-1", "lookup") : completedText("Done.")
          ]
        }
      },
      toolset: {
        ...lookupToolset,
        execute: () => {
          base = "Revised rules."
          return { content: JSON.stringify({ ok: true }), preview: "ok" }
        }
      },
      systemPrompt: () => `${base}\n\n## Style\n\nBe brief.`,
      compact: async (input) => {
        compactions.push(input.messages.length)
        return compactions.length === 1
          ? { kind: "unchanged" }
          : { kind: "replacement", messages: input.messages }
      }
    })
    await runToResult(
      runner(makeRunnerInput({ messages: [{ role: ROLE.user, message_id: "u-1", content: "Hi" }] }))
    )
    expect(
      requests.map((request) => ({
        system: request.messages[0]?.content,
        updates: request.messages.filter(
          (message) => message.arden_context_source === "system_update"
        ).length
      }))
    ).toEqual([
      { system: "Base rules.\n\n## Style\n\nBe brief.", updates: 0 },
      { system: "Revised rules.\n\n## Style\n\nBe brief.", updates: 0 }
    ])
    expect(compactions).toHaveLength(2)
  })
})
