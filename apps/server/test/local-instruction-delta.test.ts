import {
  CANONICAL_HISTORY_RESULT,
  ToolChoice,
  type CanonicalHistoryStepResult,
  type ChatMessage
} from "@arden-hq/loop"
import { TOOL_ACTION } from "@arden-hq/protocol/tools"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import {
  DEVELOPER_CONTEXT_SOURCE,
  makeLocalInstructionRuntime
} from "../src/chat/local-instruction-runtime.js"
import type { LocalInstructionSnapshot } from "../src/context/local-instructions.js"

const scopeOf = (file: string): string => file.slice(0, file.lastIndexOf("/"))

const makeWorkspace = () => {
  const bodies = new Map<string, string>([
    ["/ws/AGENTS.md", "Root rule."],
    ["/ws/a/AGENTS.md", "Rule A."],
    ["/ws/b/AGENTS.md", "Rule B."]
  ])
  const load = async ({
    target
  }: {
    readonly target?: string
  }): Promise<LocalInstructionSnapshot> => {
    const directory = target ?? "/ws"
    return {
      root: "/ws",
      instructionRoot: "/ws",
      directory,
      digest: `snapshot:${directory}`,
      sources: [...bodies]
        .filter(([file]) => scopeOf(file) === "/ws" || scopeOf(file) === directory)
        .map(([file, body]) => ({
          path: file,
          scope: scopeOf(file),
          digest: `digest:${body}`,
          status: "loaded" as const,
          content: body
        }))
    }
  }
  return { load, bodies }
}

const entry = (file: string, body: string) => ({
  root: "/ws",
  path: file,
  scope: scopeOf(file),
  status: "loaded",
  digest: `digest:${body}`
})

const localMessage = (
  update: "full" | "delta",
  sources: ReadonlyArray<ReturnType<typeof entry>>,
  directories: ReadonlyArray<string>
) => ({
  role: ROLE.developer,
  message_id: expect.any(String),
  created_at: expect.any(String),
  turn_id: "turn-1",
  arden_context_update: update,
  arden_context_source: DEVELOPER_CONTEXT_SOURCE.localInstructions,
  arden_local_instruction_evidence: { sources, directories },
  content: expect.any(String)
})

const makeRuntime = (
  load: ReturnType<typeof makeWorkspace>["load"],
  messages: ReadonlyArray<ChatMessage> = []
) =>
  makeLocalInstructionRuntime({
    load,
    input: {
      sessionId: "sess-1",
      runId: "run-1",
      turnId: "turn-1",
      signal: new AbortController().signal,
      messages
    }
  })

type Runtime = ReturnType<typeof makeRuntime>

const step = async (
  runtime: Runtime,
  messages: ReadonlyArray<ChatMessage>
): Promise<CanonicalHistoryStepResult> =>
  runtime.canonicalStep({
    step: 0,
    messages,
    model: "test-model",
    toolChoice: ToolChoice.AUTO,
    previousResponse: null
  })

const appended = (result: CanonicalHistoryStepResult): ReadonlyArray<ChatMessage> => {
  if (result.kind !== CANONICAL_HISTORY_RESULT.append) {
    throw new Error(`Expected an appended message, got ${result.kind}`)
  }
  return result.messages
}

const textOf = (messages: ReadonlyArray<ChatMessage>): string =>
  messages.map((message) => (typeof message.content === "string" ? message.content : "")).join("\n")

const countOf = (text: string, needle: string): number => text.split(needle).length - 1

const assistantCall = (id: string, directory: string): ChatMessage => ({
  role: ROLE.assistant,
  content: null,
  tool_calls: [
    {
      id,
      type: "function",
      function: { name: "list_files", arguments: JSON.stringify({ path: directory }) }
    }
  ]
})

const localTarget = { arg: "path", kind: "directory" }

const preflightCall = async (
  runtime: Runtime,
  messages: ReadonlyArray<ChatMessage>,
  id: string,
  directory: string,
  action: (typeof TOOL_ACTION)[keyof typeof TOOL_ACTION]
) =>
  runtime.preflight(
    {
      name: "list_files",
      args: { path: directory },
      toolCallId: id,
      messages: [...messages, assistantCall(id, directory)]
    },
    { action, local_target: localTarget }
  )

const touchDirectories = async (
  runtime: Runtime,
  directories: ReadonlyArray<string>
): Promise<ReadonlyArray<ChatMessage>> => {
  const history: Array<ChatMessage> = [{ role: ROLE.user, message_id: "u-1", content: "Go." }]
  history.push(...appended(await step(runtime, history)))
  for (const [index, directory] of directories.entries()) {
    const id = `call-${index}`
    expect(await preflightCall(runtime, history, id, directory, TOOL_ACTION.read)).toBeUndefined()
    history.push(assistantCall(id, directory), {
      role: ROLE.tool,
      tool_call_id: id,
      content: "ok"
    })
    history.push(...appended(await step(runtime, history)))
  }
  return history
}

const localMessages = (messages: ReadonlyArray<ChatMessage>): ReadonlyArray<ChatMessage> =>
  messages.filter(
    (message) =>
      message.role === ROLE.developer &&
      message.arden_context_source === DEVELOPER_CONTEXT_SOURCE.localInstructions
  )

describe("local instruction deltas", () => {
  it("sends each newly activated directory once, as a delta after the first full message", async () => {
    const workspace = makeWorkspace()
    const runtime = makeRuntime(workspace.load)
    const history = await touchDirectories(runtime, ["/ws/a", "/ws/b"])
    const local = localMessages(history)

    expect(local).toEqual([
      localMessage("full", [entry("/ws/AGENTS.md", "Root rule.")], []),
      localMessage("delta", [entry("/ws/a/AGENTS.md", "Rule A.")], ["/ws/a"]),
      localMessage("delta", [entry("/ws/b/AGENTS.md", "Rule B.")], ["/ws/a", "/ws/b"])
    ])
    const text = textOf(local)
    expect([
      countOf(text, "Root rule."),
      countOf(text, "Rule A."),
      countOf(text, "Rule B."),
      countOf(text, "Current Arden local instructions;"),
      countOf(text, "More Arden local instructions;")
    ]).toEqual([1, 1, 1, 1, 2])
  })

  it("leaves history unchanged when no directory or file changed, reading a stored message without an update kind as full", async () => {
    const workspace = makeWorkspace()
    const runtime = makeRuntime(workspace.load)
    const history = await touchDirectories(runtime, ["/ws/a"])

    expect(await step(runtime, history)).toEqual({ kind: CANONICAL_HISTORY_RESULT.unchanged })

    const legacy = history.map((message): ChatMessage => {
      if (message.role !== ROLE.developer || message.arden_context_update !== "full") return message
      const { arden_context_update: _update, ...stored } = message
      return stored
    })
    expect(legacy.filter((message) => message.arden_context_update === "full")).toEqual([])
    expect(await step(makeRuntime(workspace.load, legacy), legacy)).toEqual({
      kind: CANONICAL_HISTORY_RESULT.unchanged
    })
  })

  it("sends every active source once in a full message after a handoff", async () => {
    const workspace = makeWorkspace()
    const history = await touchDirectories(makeRuntime(workspace.load), ["/ws/a", "/ws/b"])
    const tail = localMessages(history).at(-1)
    if (tail === undefined) throw new Error("Expected a local instructions message")
    const compacted: Array<ChatMessage> = [
      { role: ROLE.handoff, message_id: "handoff-1", content: "Summary of earlier work." },
      tail
    ]
    const runtime = makeRuntime(workspace.load, compacted)

    const full = appended(await step(runtime, compacted))
    expect(full).toEqual([
      localMessage(
        "full",
        [
          entry("/ws/AGENTS.md", "Root rule."),
          entry("/ws/a/AGENTS.md", "Rule A."),
          entry("/ws/b/AGENTS.md", "Rule B.")
        ],
        ["/ws/a", "/ws/b"]
      )
    ])
    const text = textOf(full)
    expect([
      countOf(text, "Root rule."),
      countOf(text, "Rule A."),
      countOf(text, "Rule B.")
    ]).toEqual([1, 1, 1])
    expect(await step(runtime, [...compacted, ...full])).toEqual({
      kind: CANONICAL_HISTORY_RESULT.unchanged
    })
  })

  it("sends only the changed file when its digest changes", async () => {
    const workspace = makeWorkspace()
    const runtime = makeRuntime(workspace.load)
    const history = await touchDirectories(runtime, ["/ws/a", "/ws/b"])
    workspace.bodies.set("/ws/a/AGENTS.md", "Rule A, revised.")

    const delta = appended(await step(runtime, history))
    expect(delta).toEqual([
      localMessage("delta", [entry("/ws/a/AGENTS.md", "Rule A, revised.")], ["/ws/a", "/ws/b"])
    ])
    const text = textOf(delta)
    expect([
      countOf(text, "Rule A, revised."),
      countOf(text, "Root rule."),
      countOf(text, "Rule B.")
    ]).toEqual([1, 0, 0])
  })

  it("replaces earlier local instructions when a source disappears", async () => {
    const workspace = makeWorkspace()
    const runtime = makeRuntime(workspace.load)
    const history = await touchDirectories(runtime, ["/ws/a", "/ws/b"])
    workspace.bodies.delete("/ws/a/AGENTS.md")

    const replacement = appended(await step(runtime, history))
    expect(replacement).toEqual([
      localMessage(
        "full",
        [entry("/ws/AGENTS.md", "Root rule."), entry("/ws/b/AGENTS.md", "Rule B.")],
        ["/ws/a", "/ws/b"]
      )
    ])
    expect(textOf(replacement)).not.toContain("Rule A.")
    expect(
      await preflightCall(
        runtime,
        [...history, ...replacement],
        "write",
        "/ws/a",
        TOOL_ACTION.write
      )
    ).toBeUndefined()
  })

  it("lets a write call run in a directory whose instructions arrived through a delta", async () => {
    const workspace = makeWorkspace()
    const runtime = makeRuntime(workspace.load)
    const history = await touchDirectories(runtime, ["/ws/a", "/ws/b"])

    expect(
      await preflightCall(runtime, history, "call-write", "/ws/a", TOOL_ACTION.write)
    ).toBeUndefined()
    expect(
      await preflightCall(
        makeRuntime(workspace.load),
        history.slice(0, 1),
        "call-cold",
        "/ws/a",
        TOOL_ACTION.write
      )
    ).toEqual({
      content:
        "Local folder instructions for /ws/a changed or were not yet shown. No operation ran. Review the new instructions and retry this call.",
      preview: "Read Local folder instructions before retrying",
      is_error: true,
      retryable: true
    })
  })
})
