import { ROLE } from "@arden-hq/std/message-vocabulary"
import { expect, it } from "vitest"
import {
  PauseRequested,
  createTool,
  createToolset,
  makeAgent,
  type ChatMessage,
  type CompletionResponse,
  type HeldToolCall,
  type StandardSchemaV1,
  type ToolCall,
  type ToolMeta,
  type Toolset,
  MODEL_PROVIDER_PROTOCOL
} from "../src/index.js"
import { deferred } from "./kit.js"

const response = (calls: ReadonlyArray<ToolCall> = [], content = "Done"): CompletionResponse => ({
  model: "test",
  usage: { completion_tokens: 1 },
  _tag: "Completed",
  message: { role: ROLE.assistant, content, tool_calls: calls, reasoning_content: null },
  finish_reason: calls.length > 0 ? "tool_calls" : "stop"
})

const callOf = (id: string, name = id): ToolCall => ({
  id,
  type: "function",
  function: { name, arguments: "{}" }
})

const toolsetOf = (
  metas: ReadonlyArray<Omit<ToolMeta, "name"> & { readonly name: string }>,
  execute: Toolset["execute"]
): Toolset => ({
  entries: () => metas.map((meta) => ({ description: meta.name, parameters: {}, meta })),
  execute
})

const scripted = (calls: ReadonlyArray<ToolCall>, requests: Array<ReadonlyArray<ChatMessage>>) => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL as const,
  stream: (request: { readonly messages: ReadonlyArray<ChatMessage> }) => {
    requests.push(structuredClone([...request.messages]))
    return [requests.length === 1 ? response(calls, "") : response()]
  }
})

const toolMessages = (messages: ReadonlyArray<ChatMessage>) =>
  messages.flatMap((message) =>
    message.role === ROLE.tool
      ? [{ id: message.tool_call_id, content: message.content, launch: message.async_tool_launch }]
      : []
  )

const deliveries = (messages: ReadonlyArray<ChatMessage>) => {
  const launched = new Set<string>()
  return messages.flatMap((message) => {
    if (message.role === ROLE.tool) {
      if (message.async_tool_launch !== undefined) {
        launched.add(message.async_tool_launch.call_id)
        return []
      }
      return launched.has(message.tool_call_id)
        ? [{ id: message.tool_call_id, content: message.content }]
        : []
    }
    return message.role === ROLE.user && Array.isArray(message.content)
      ? message.content.flatMap((block) =>
          block.content_type === "async_tool_result"
            ? [
                {
                  id: (block.metadata as { tool_call_id: string }).tool_call_id,
                  content: block.content
                }
              ]
            : []
        )
      : []
  })
}

const flushTimers = () => new Promise<void>((resolve) => setTimeout(resolve, 5))

it("a call that settles within the budget returns its result inline", async () => {
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const result = await makeAgent(
    { model: "test", foregroundBudgetMs: 60_000 },
    {
      provider: scripted([callOf("lookup")], requests),
      toolset: toolsetOf([{ name: "lookup" }], async () => ({ content: "found", preview: "ok" }))
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  expect(toolMessages(result.messages)).toEqual([
    { id: "lookup", content: "found", launch: undefined }
  ])
  expect(deliveries(result.messages)).toEqual([])
})

it("a call still running at the budget gives the model a receipt and delivers its result once, later", async () => {
  const finish = deferred()
  let executions = 0
  const completed: string[] = []
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const agent = makeAgent(
    { model: "test", foregroundBudgetMs: 0, maxIterations: 8 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(structuredClone([...request.messages]))
          if (requests.length === 1) return [response([callOf("slow")], "")]
          if (requests.length === 2) {
            finish.resolve()
            return [response([], "Independent work")]
          }
          return [response()]
        }
      },
      toolset: toolsetOf([{ name: "slow" }], async () => {
        executions += 1
        await finish.promise
        return { content: "slow result", preview: "ok" }
      })
    }
  )
  for await (const event of agent.stream([{ role: ROLE.user, content: "Go" }]))
    if ("_tag" in event && event._tag === "ToolCompleted") completed.push(event.tool_id)
  expect(toolMessages(requests[1] ?? [])).toEqual([
    {
      id: "slow",
      content: expect.stringContaining("still running in the background"),
      launch: { call_id: "slow" }
    }
  ])
  expect(executions).toBe(1)
  expect(completed).toEqual(["slow"])
  expect(deliveries(requests[2] ?? [])).toEqual([{ id: "slow", content: "slow result" }])
})

it("moving a state change to the background lets the next one start; a later write in its group still waits", async () => {
  const finish = deferred()
  const otherRan = deferred()
  const executed: string[] = []
  const running = makeAgent(
    { model: "test", foregroundBudgetMs: 0, maxIterations: 8 },
    {
      provider: scripted(
        [callOf("slow_write"), callOf("other_write"), callOf("same_group_write")],
        []
      ),
      toolset: toolsetOf(
        [
          { name: "slow_write", changes_state: true, concurrency_group: "files" },
          { name: "other_write", changes_state: true },
          { name: "same_group_write", changes_state: true, concurrency_group: "files" }
        ],
        async (request) => {
          executed.push(request.name)
          if (request.name === "slow_write") await finish.promise
          if (request.name === "other_write") otherRan.resolve()
          return { content: `${request.name} done`, preview: "ok" }
        }
      )
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  await otherRan.promise
  await flushTimers()
  const whileSlowRuns = [...executed]
  finish.resolve()
  const result = await running
  expect(whileSlowRuns).toEqual(["slow_write", "other_write"])
  expect(executed).toEqual(["slow_write", "other_write", "same_group_write"])
  expect(deliveries(result.messages)).toEqual([{ id: "slow_write", content: "slow_write done" }])
})

it("a call waiting on its approval gate never moves to the background, and the state change after it waits", async () => {
  const gateEntered = deferred()
  const review = deferred()
  const executed: string[] = []
  const running = makeAgent(
    { model: "test", foregroundBudgetMs: 0 },
    {
      provider: scripted([callOf("send"), callOf("note")], []),
      toolset: toolsetOf(
        [
          { name: "send", changes_state: true },
          { name: "note", changes_state: true }
        ],
        async (request) => {
          executed.push(request.name)
          if (request.name === "note") return { content: "noted", preview: "ok" }
          request.phase?.("waiting")
          gateEntered.resolve()
          await review.promise
          throw new PauseRequested("approval", "Send it?")
        }
      )
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  await gateEntered.promise
  await flushTimers()
  const duringReview = [...executed]
  review.resolve()
  const result = await running
  expect(duringReview).toEqual(["send"])
  expect(executed).toEqual(["send", "note"])
  expect(result.stop_reason).toBe("paused")
  expect(result.paused_tools.map((tool) => tool.name)).toEqual(["send"])
  expect(toolMessages(result.messages).some((message) => message.launch !== undefined)).toBe(false)
})

it("a restart while a backgrounded call runs recovers its outcome like any background call", async () => {
  const stop = new AbortController()
  const checkpoints: Array<ReadonlyArray<ChatMessage>> = []
  await expect(
    makeAgent(
      { model: "test", foregroundBudgetMs: 0 },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: () => {
            if (checkpoints.length === 0) return [response([callOf("write")], "")]
            stop.abort()
            return [response([], "never")]
          }
        },
        toolset: toolsetOf([{ name: "write", changes_state: true }], () => new Promise(() => {})),
        hooks: {
          onStepFinish: (_step, _response, messages) => {
            checkpoints.push(structuredClone([...messages]))
          }
        }
      }
    ).run([{ role: ROLE.user, content: "Go" }], { signal: stop.signal })
  ).rejects.toThrow()
  const saved = checkpoints.at(-1) ?? []
  const result = await makeAgent(
    { model: "test" },
    {
      provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response()] },
      toolset: toolsetOf([{ name: "write", changes_state: true }], () => {
        throw new Error("a recovered call must not run again")
      }),
      hooks: {
        claimBackgroundCalls: () => new Map(),
        recoverToolCalls: (calls) =>
          new Map(calls.map((call) => [call.toolCall.id, { content: "uncertain", preview: "?" }]))
      }
    }
  ).run(saved)
  expect(deliveries(result.messages)).toEqual([{ id: "write", content: "uncertain" }])
  expect(result.stop_reason).toBe("end_turn")
})

const noArgs: StandardSchemaV1<unknown, Readonly<Record<string, never>>> = {
  "~standard": { version: 1, vendor: "test", validate: () => ({ value: {} }) }
}

it("a tool that declares nothing about the background, like an MCP tool, moves there when slow", async () => {
  const finish = deferred()
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const mcp = createTool({
    name: "mcp__runpod__stream_logs",
    description: "Stream pod logs",
    parameters: noArgs,
    metadata: { changes_state: true, concurrency_group: "mcp:runpod" },
    execute: async () => {
      await finish.promise
      return "logs"
    }
  })
  const result = await makeAgent(
    { model: "test", foregroundBudgetMs: 0, maxIterations: 8 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          requests.push(structuredClone([...request.messages]))
          if (requests.length === 1) return [response([callOf("logs", mcp.definition.name)], "")]
          finish.resolve()
          return [response()]
        }
      },
      toolset: createToolset([mcp], { toJsonSchema: () => ({ type: "object" }) })(undefined)
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  expect(toolMessages(requests[1] ?? []).map((message) => message.launch)).toEqual([
    { call_id: "logs" }
  ])
  expect(deliveries(result.messages)).toEqual([{ id: "logs", content: "logs" }])
})

it("a moved call that later asks for approval pauses the run, and the resumed run runs it from its receipt", async () => {
  const finish = deferred()
  let runs = 0
  const tools = toolsetOf([{ name: "slow", changes_state: true }], async () => {
    runs += 1
    if (runs === 1) {
      await finish.promise
      throw new PauseRequested("approval", "Allow the rest?")
    }
    return { content: "done", preview: "ok" }
  })
  const paused = await makeAgent(
    { model: "test", foregroundBudgetMs: 0, maxIterations: 8 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          if (!request.messages.some((message) => message.role === ROLE.tool))
            return [response([callOf("slow")], "")]
          finish.resolve()
          return [response([], "Waiting on it")]
        }
      },
      toolset: tools
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  const resumed = await makeAgent(
    { model: "test" },
    {
      provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response()] },
      toolset: tools
    }
  ).run(paused.messages)
  expect(paused.stop_reason).toBe("paused")
  expect(paused.paused_tools.map((tool) => tool.name)).toEqual(["slow"])
  expect(toolMessages(paused.messages).map((message) => message.launch)).toEqual([
    { call_id: "slow" }
  ])
  expect(runs).toBe(2)
  expect(deliveries(resumed.messages)).toEqual([{ id: "slow", content: "done" }])
})

it("keeps a finished background result when a foreground call pauses", async () => {
  const ready = deferred()
  const provider = scripted([callOf("read"), callOf("ask")], [])
  let approved = false
  let reads = 0
  const agent = () =>
    makeAgent(
      { model: "test", maxToolConcurrency: 2 },
      {
        provider,
        toolset: toolsetOf(
          [{ name: "read", background: true }, { name: "ask" }],
          async ({ name }) => {
            if (name === "read") {
              reads++
              ready.resolve()
              return { content: "original", preview: "Read" }
            }
            if (!approved) {
              await ready.promise
              await flushTimers()
              throw new PauseRequested("approval")
            }
            return { content: "approved", preview: "Approved" }
          }
        )
      }
    )
  const first = await agent().run([{ role: ROLE.user, content: "Go" }])
  expect(first.stop_reason).toBe("paused")
  approved = true
  const resumed = await agent().run(first.messages)
  expect(reads).toEqual(1)
  expect(deliveries(first.messages)).toEqual([{ id: "read", content: "original" }])
  expect(deliveries(resumed.messages)).toEqual(deliveries(first.messages))
})

const pausedBesideLongCall = async () => {
  const finish = deferred()
  const held = new Map<string, HeldToolCall>()
  let longRuns = 0
  let longSignal: AbortSignal | undefined
  let asked = false
  const tools = toolsetOf(
    [{ name: "long" }, { name: "ask", changes_state: true }],
    async (request) => {
      if (request.name === "ask") {
        if (asked) return { content: "asked", preview: "ok" }
        asked = true
        throw new PauseRequested("approval", "Allow?")
      }
      longRuns += 1
      longSignal = request.signal
      await finish.promise
      return { content: "long result", preview: "ok" }
    }
  )
  const paused = await makeAgent(
    { model: "test", foregroundBudgetMs: 0 },
    {
      provider: scripted([callOf("long"), callOf("ask")], []),
      toolset: tools,
      hooks: {
        holdBackgroundCalls: (calls) => {
          for (const call of calls) held.set(call.toolCallId, call)
        }
      }
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  return {
    paused,
    tools,
    held,
    finish,
    longRuns: () => longRuns,
    longSignal: () => longSignal
  }
}

it("approving while a held background call still runs delivers its result once, never as uncertain", async () => {
  const setup = await pausedBesideLongCall()
  const resumed = makeAgent(
    { model: "test" },
    {
      provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response()] },
      toolset: setup.tools,
      hooks: {
        claimBackgroundCalls: (ids) =>
          new Map(
            ids.flatMap((id) => {
              const call = setup.held.get(id)
              return call === undefined ? [] : [[id, call] as const]
            })
          ),
        recoverToolCalls: (calls) =>
          new Map(calls.map((call) => [call.toolCall.id, { content: "uncertain", preview: "?" }]))
      }
    }
  ).run(setup.paused.messages)
  setup.finish.resolve()
  const result = await resumed
  expect([...setup.held.keys()]).toEqual(["long"])
  expect(setup.longRuns()).toBe(1)
  expect(deliveries(result.messages)).toEqual([{ id: "long", content: "long result" }])
  expect(result.stop_reason).toBe("end_turn")
})

it.each(["permit", "group", "steering", "steered retry", "second pause"])(
  "handles %s when background work resumes",
  async (scenario) => {
    const held = new Map<string, HeldToolCall>()
    const started: string[] = []
    const release = deferred()
    const claimed = deferred()
    const taken = deferred()
    const pending: ChatMessage[] = []
    const grouped = scenario === "group"
    const repeated = scenario === "second pause"
    const retry = scenario === "steered retry"
    const steering = scenario === "steering" || retry
    const names = grouped || repeated ? ["ask", "long"] : ["ask", "long", "queued"]
    const provider = scripted(
      names.map((name) => callOf(name)),
      []
    )
    const agent = (phase: "initial" | "again" | "resume") =>
      makeAgent(
        {
          model: "test",
          maxToolConcurrency: grouped || repeated ? 2 : 1,
          backgroundGraceMs: 0,
          maxIterations: 8
        },
        {
          provider,
          toolset: toolsetOf(
            names
              .filter((name) => !grouped || phase === "initial" || name !== "long")
              .map((name) => ({
                name,
                background: true,
                ...(grouped ? { concurrency_group: "files", changes_state: name === "long" } : {})
              })),
            async ({ name }) => {
              started.push(`${phase} ${name}`)
              if (name === "ask" && phase !== "resume") throw new PauseRequested("approval")
              if (name === "long") {
                await release.promise
                if (retry && phase === "initial") throw new PauseRequested("approval")
              }
              return { content: name, preview: name }
            }
          ),
          hooks: {
            holdBackgroundCalls: (calls) => {
              for (const call of calls) held.set(call.toolCallId, call)
            },
            claimBackgroundCalls: () => {
              if (phase === "resume") claimed.resolve()
              return held
            },
            getPendingMessages: () => {
              if (pending.length > 0) taken.resolve()
              return pending.splice(0)
            },
            hasPendingInput: () => pending.length > 0
          }
        }
      )
    const first = await agent("initial").run([{ role: ROLE.user, content: "Go" }])
    const paused = repeated ? await agent("again").run(first.messages) : first
    expect(paused.stop_reason).toBe("paused")
    if (steering) pending.push({ role: ROLE.user, content: "Stop looking" })
    const resumed = agent("resume").run(paused.messages)
    await claimed.promise
    if (steering) await taken.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    const beforeRelease = [...started]
    release.resolve()
    const result = await resumed
    expect(result.stop_reason).toBe("end_turn")
    const completed = deliveries(result.messages).sort((a, b) => a.id.localeCompare(b.id))
    expect(completed).toEqual(
      names.map((id) => ({
        id,
        content: steering && (id !== "long" || retry) ? expect.stringContaining("new input") : id
      }))
    )
    const initial = ["initial ask", "initial long"]
    if (repeated) initial.push("again ask", "resume ask")
    expect(beforeRelease).toEqual(initial)
    const after = started.slice(beforeRelease.length).sort()
    if (scenario === "permit") expect(after).toEqual(["resume ask", "resume queued"])
    else if (grouped) expect(after).toEqual(["resume ask"])
    else expect(after).toEqual([])
  }
)

it("stopping a paused run aborts the background calls its pause left running", async () => {
  const setup = await pausedBesideLongCall()
  const runningAtPause = setup.longSignal()?.aborted
  for (const call of setup.held.values()) call.stop()
  expect(setup.paused.stop_reason).toBe("paused")
  expect(runningAtPause).toBe(false)
  expect(setup.longSignal()?.aborted).toBe(true)
})

it("a pause whose host fails to hold its running background calls fails the run and leaves none running", async () => {
  const finish = deferred()
  let longSignal: AbortSignal | undefined
  const tools = toolsetOf(
    [{ name: "long" }, { name: "ask", changes_state: true }],
    async (request) => {
      if (request.name === "ask") throw new PauseRequested("approval", "Allow?")
      longSignal = request.signal
      await finish.promise
      return { content: "long result", preview: "ok" }
    }
  )
  const run = makeAgent(
    { model: "test", foregroundBudgetMs: 0 },
    {
      provider: scripted([callOf("long"), callOf("ask")], []),
      toolset: tools,
      hooks: {
        holdBackgroundCalls: () => {
          throw new Error("registry unavailable")
        }
      }
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  await expect(run).rejects.toThrow("holdBackgroundCalls failed: registry unavailable")
  finish.resolve()
  expect(longSignal?.aborted).toBe(true)
})

it("a tool with foreground_budget_ms stays in the foreground past the agent default budget", async () => {
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const result = await makeAgent(
    { model: "test", foregroundBudgetMs: 1, maxIterations: 4 },
    {
      provider: scripted([callOf("patient")], requests),
      toolset: toolsetOf([{ name: "patient", foreground_budget_ms: 5_000 }], async () => {
        await new Promise((resolve) => setTimeout(resolve, 25))
        return { content: "done inline", preview: "ok" }
      })
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  expect(toolMessages(result.messages)).toEqual([
    { id: "patient", content: "done inline", launch: undefined }
  ])
  expect(deliveries(result.messages)).toEqual([])
})

it("omits the background-tool system notice and runs background tools inline when foregroundBudgetMs is Infinity", async () => {
  const infiniteRequests: Array<ReadonlyArray<ChatMessage>> = []
  const result = await makeAgent(
    { model: "test", foregroundBudgetMs: Infinity, backgroundGraceMs: 0 },
    {
      provider: scripted([callOf("lookup")], infiniteRequests),
      toolset: toolsetOf([{ name: "lookup", background: true }], async () => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        return { content: "inline result", preview: "ok" }
      })
    }
  ).run([
    { role: ROLE.system, content: "Base instructions." },
    { role: ROLE.user, content: "Go" }
  ])
  expect(infiniteRequests[0]?.filter((m) => m.role === ROLE.system)).toEqual([
    { role: ROLE.system, content: "Base instructions." }
  ])
  expect(toolMessages(result.messages)).toEqual([
    { id: "lookup", content: "inline result", launch: undefined }
  ])
  expect(deliveries(result.messages)).toEqual([])

  const finiteRequests: Array<ReadonlyArray<ChatMessage>> = []
  await makeAgent(
    { model: "test", foregroundBudgetMs: 10_000 },
    {
      provider: scripted([], finiteRequests),
      toolset: toolsetOf([{ name: "lookup" }], async () => ({ content: "ok", preview: "ok" }))
    }
  ).run([
    { role: ROLE.system, content: "Base instructions." },
    { role: ROLE.user, content: "Go" }
  ])
  expect(finiteRequests[0]?.filter((m) => m.role === ROLE.system)).toHaveLength(2)
})

it("moves running and queued siblings to the background when another call pauses for approval under Infinity budget", async () => {
  const finish = deferred()
  const slowStarted = deferred()
  const queuedFinish = deferred()
  const held = new Map<string, HeldToolCall>()
  let slowRuns = 0
  let queuedRuns = 0
  let asked = false
  const tools = toolsetOf(
    [
      { name: "slow", background: true },
      { name: "ask", changes_state: true },
      { name: "queued", changes_state: true }
    ],
    async (request) => {
      if (request.name === "ask") {
        if (asked) return { content: "asked", preview: "ok" }
        asked = true
        await slowStarted.promise
        throw new PauseRequested("approval", "Allow?")
      }
      if (request.name === "queued") {
        queuedRuns += 1
        await queuedFinish.promise
        return { content: "queued result", preview: "ok" }
      }
      slowRuns += 1
      slowStarted.resolve()
      await finish.promise
      return { content: "slow result", preview: "ok" }
    }
  )
  const paused = await makeAgent(
    { model: "test", foregroundBudgetMs: Infinity, maxToolConcurrency: 2 },
    {
      provider: scripted([callOf("slow"), callOf("ask"), callOf("queued")], []),
      toolset: tools,
      hooks: {
        holdBackgroundCalls: (calls) => {
          for (const call of calls) held.set(call.toolCallId, call)
        }
      }
    }
  ).run([{ role: ROLE.user, content: "Go" }])
  expect(paused.stop_reason).toBe("paused")
  expect([...held.keys()].sort()).toEqual(["queued", "slow"])
  const resumed = makeAgent(
    { model: "test", foregroundBudgetMs: Infinity },
    {
      provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response()] },
      toolset: tools,
      hooks: {
        claimBackgroundCalls: (ids) =>
          new Map(
            ids.flatMap((id) => {
              const call = held.get(id)
              return call === undefined ? [] : [[id, call] as const]
            })
          )
      }
    }
  ).run(paused.messages)
  finish.resolve()
  queuedFinish.resolve()
  const result = await resumed
  expect({ slowRuns, queuedRuns }).toEqual({ slowRuns: 1, queuedRuns: 1 })
  expect(deliveries(result.messages).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
    { id: "queued", content: "queued result" },
    { id: "slow", content: "slow result" }
  ])
  expect(result.stop_reason).toBe("end_turn")
})
