import { ROLE } from "@arden-hq/std/message-vocabulary"
import { expect, it } from "vitest"
import {
  createTool,
  makeAgent,
  type AgentStreamEvent,
  type ChatMessage,
  type CompletionResponse,
  type ToolCall,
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
const call: ToolCall = {
  id: "lookup-1",
  type: "function",
  function: { name: "lookup", arguments: "{}" }
}
const lateResults = (messages: ReadonlyArray<ChatMessage>): ReadonlyArray<string> => {
  const launched = new Set<string>()
  return messages.flatMap((message) => {
    if (message.role === ROLE.tool) {
      if (message.async_tool_launch !== undefined) {
        launched.add(message.async_tool_launch.call_id)
        return []
      }
      return launched.has(message.tool_call_id) ? [message.tool_call_id] : []
    }
    if (message.role !== ROLE.user || !Array.isArray(message.content)) return []
    return message.content.flatMap((block) =>
      block.content_type === "async_tool_result"
        ? [(block.metadata as { tool_call_id: string }).tool_call_id]
        : []
    )
  })
}
const toolset = (execute: Toolset["execute"]): Toolset => ({
  entries: () => [
    {
      description: "",
      parameters: {},
      meta: { name: "lookup", background: true }
    }
  ],
  loadedNames: () => new Set(),
  load: () => undefined,
  execute
})

it.each(["native", "message"] as const)(
  "continues independent work while a %s tool runs, then delivers exactly once",
  async (mode) => {
    const ready = deferred()
    let executions = 0
    let step = 0
    const checkpoints: Array<ReadonlyArray<ChatMessage>> = []
    const agent = makeAgent(
      { model: "test", maxIterations: 8, backgroundGraceMs: 0 },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: mode }),
          stream: (request) => {
            step += 1
            if (step === 1)
              return [response([{ ...call, ...(mode === "native" ? { async: true } : {}) }], "")]
            if (step === 2) {
              expect(executions).toBe(1)
              expect(JSON.stringify(request.messages)).not.toContain("lookup result")
              ready.resolve()
              return [response([], "Independent work")]
            }
            return [response()]
          }
        },
        toolset: toolset(async () => {
          executions += 1
          expect(checkpoints.length).toBeGreaterThan(0)
          await ready.promise
          return { content: "lookup result", preview: "Found" }
        }),
        hooks: {
          onCheckpoint: (messages) => {
            checkpoints.push(structuredClone([...messages]))
          }
        }
      }
    )
    const result = await agent.run([
      { role: ROLE.user, content: "Look it up and do independent work" }
    ])
    expect(result.text).toBe("Done")
    expect(executions).toBe(1)
    const results = result.messages.filter(
      (message) => message.role === ROLE.tool && message.async_tool_launch === undefined
    )
    expect(results.map((message) => message.content)).toEqual(["lookup result"])
    expect(lateResults(result.messages)).toEqual(["lookup-1"])
  }
)

it("a message queued while the run waits on a background call steers it without cancelling the call", async () => {
  const finish = deferred()
  const queued: ChatMessage[] = []
  let wake: (() => void) | undefined
  let cancelled = false
  let step = 0
  const agent = makeAgent(
    { model: "test", maxIterations: 8, backgroundGraceMs: 0 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: "message" }),
        stream: (request) => {
          step += 1
          if (step === 1) return [response([call], "")]
          if (step === 2) {
            setTimeout(() => {
              queued.push({ role: ROLE.user, message_id: "question", content: "why u stopped?" })
              wake?.()
            }, 0)
            return [response([], "Waiting on the lookup")]
          }
          if (step === 3) {
            expect(JSON.stringify(request.messages)).toContain("why u stopped?")
            expect(JSON.stringify(request.messages)).not.toContain("lookup result")
            finish.resolve()
            return [response([], "Still running; I did not stop it")]
          }
          return [response()]
        }
      },
      toolset: toolset(async (request) => {
        request.signal?.addEventListener("abort", () => {
          cancelled = true
        })
        await finish.promise
        return { content: "lookup result", preview: "Found" }
      }),
      hooks: {
        getPendingMessages: () => queued.splice(0),
        waitForPendingMessages: (signal) =>
          new Promise<void>((resolve) => {
            wake = resolve
            signal.addEventListener("abort", () => {
              wake = undefined
            })
          })
      }
    }
  )
  const result = await agent.run([{ role: ROLE.user, content: "Run the long lookup" }])
  expect(cancelled).toBe(false)
  expect(result.text).toBe("Done")
  expect(lateResults(result.messages)).toEqual(["lookup-1"])
})

it.each(["native", "message"] as const)(
  "a %s call that settles within the grace window joins the next request; a slower one does not hold it",
  async (mode) => {
    const requests: string[] = []
    const run = (settleMs: number) =>
      makeAgent(
        { model: "test", maxIterations: 8, backgroundGraceMs: 100 },
        {
          provider: {
            protocolVersion: MODEL_PROVIDER_PROTOCOL,
            capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: mode }),
            stream: (request) => {
              requests.push(JSON.stringify(request.messages))
              return requests.length === 1
                ? [response([{ ...call, ...(mode === "native" ? { async: true } : {}) }], "")]
                : [response()]
            }
          },
          toolset: toolset(async () => {
            await new Promise((resolve) => setTimeout(resolve, settleMs))
            return { content: "lookup result", preview: "Found" }
          })
        }
      ).run([{ role: ROLE.user, content: "Look it up" }])

    await run(5)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toContain("lookup result")

    requests.length = 0
    await run(300)
    expect(requests[1]).not.toContain("lookup result")
    expect(requests.at(-1)).toContain("lookup result")
  }
)

it("never runs a detached tool in the background", async () => {
  const parameters = {
    "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) }
  } as const
  expect(() =>
    createTool({
      name: "spawn",
      description: "",
      parameters,
      metadata: { background: true, detached: true },
      execute: async () => "started"
    })
  ).toThrow()

  const requests: string[] = []
  const detached: Toolset = {
    ...toolset(async () => ({ content: "job handle", preview: "Started" })),
    entries: () => [
      {
        description: "",
        parameters: {},
        meta: { name: "lookup", background: true, detached: true }
      }
    ]
  }
  await makeAgent(
    { model: "test", maxIterations: 4, backgroundGraceMs: 0 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: "message" }),
        stream: (request) => {
          requests.push(JSON.stringify(request.messages))
          return requests.length === 1 ? [response([call], "")] : [response()]
        }
      },
      toolset: detached
    }
  ).run([{ role: ROLE.user, content: "Start it" }])
  expect(requests[1]).toContain("job handle")
  expect(requests[1]).not.toContain("async_tool_launch")
  expect(requests.join("")).not.toContain("still running in the background")
})

it("recovers an undelivered durable outcome without repeating execution", async () => {
  let executions = 0
  const history: ChatMessage[] = [
    { role: ROLE.assistant, content: "", tool_calls: [call] },
    {
      role: ROLE.tool,
      tool_call_id: call.id,
      message_id: `async-launch:${call.id}`,
      async_tool_launch: { call_id: call.id },
      content: "running"
    },
    { role: ROLE.assistant, content: "Independent work" }
  ]
  const result = await makeAgent(
    { model: "test" },
    {
      provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response()] },
      toolset: toolset(() => {
        executions += 1
        throw new Error("must recover")
      }),
      hooks: {
        recoverToolCalls: (calls) => {
          expect(calls.map((item) => item.toolCall.id)).toEqual([call.id])
          return new Map([[call.id, { content: "recovered", preview: "Found" }]])
        }
      }
    }
  ).run(history)
  expect(executions).toBe(0)
  expect(lateResults(result.messages)).toEqual(["lookup-1"])
})

it("does not execute a background call if the launch checkpoint fails", async () => {
  let executions = 0
  await expect(
    makeAgent(
      { model: "test" },
      {
        provider: { protocolVersion: MODEL_PROVIDER_PROTOCOL, stream: () => [response([call])] },
        toolset: toolset(() => {
          executions += 1
          return { content: "bad", preview: "bad" }
        }),
        hooks: {
          onCheckpoint: () => {
            throw new Error("disk unavailable")
          }
        }
      }
    ).run([{ role: ROLE.user, content: "Go" }])
  ).rejects.toThrow("disk unavailable")
  expect(executions).toBe(0)
})

it.each(["native", "message"] as const)(
  "settles post-answer background continuations on %s",
  async (mode) => {
    for (const scenario of ["quiet", "useful follow-up"] as const) {
      const ready = deferred<void>()
      let step = 0
      const requests: ReadonlyArray<ChatMessage>[] = []
      const agent = makeAgent(
        {
          model: "test",
          backgroundGraceMs: 0
        },
        {
          provider: {
            protocolVersion: MODEL_PROVIDER_PROTOCOL,
            capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: mode }),
            stream: (request) => {
              requests.push(structuredClone(request.messages))
              step += 1
              if (step === 1)
                return [response([{ ...call, ...(mode === "native" ? { async: true } : {}) }], "")]
              if (step === 2) {
                ready.resolve()
                const answer = response([], "Findings")
                return [
                  {
                    ...answer,
                    message: {
                      ...answer.message,
                      output_parts: [
                        {
                          type: "text",
                          text: "Findings",
                          phase: "final_answer"
                        }
                      ]
                    }
                  }
                ]
              }
              return [response([], scenario === "useful follow-up" ? "Saved artifact link" : "")]
            }
          },
          toolset: toolset(async () => {
            await ready.promise
            return { content: "Saved artifact", preview: "Saved" }
          })
        }
      )
      const result = await agent.run([{ role: ROLE.user, content: "Explain findings" }])
      expect(result.text).toBe(scenario === "useful follow-up" ? "Saved artifact link" : "")
      expect(JSON.stringify(requests[2])).toContain("Saved artifact")
    }
  }
)

it.each(["native", "message"] as const)(
  "queues excess %s calls in order, bounds execution and delivers every result once",
  async (mode) => {
    const calls = Array.from({ length: 9 }, (_, index) => ({
      ...call,
      id: `read-${index}`,
      ...(mode === "native" ? { async: true } : {})
    }))
    const executed: string[] = []
    const events: AgentStreamEvent[] = []
    let active = 0
    let peak = 0
    let step = 0
    const agent = makeAgent(
      { model: "test", maxToolConcurrency: 2, maxIterations: 8 },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          capabilities: () => ({ hostedTools: [], structuredOutput: "none", asyncTools: mode }),
          stream: () => [step++ === 0 ? response(calls, "") : response()]
        },
        toolset: toolset(async ({ toolCallId }) => {
          executed.push(toolCallId)
          peak = Math.max(peak, ++active)
          await new Promise<void>((resolve) => setImmediate(resolve))
          active--
          return { content: toolCallId, preview: "Finished" }
        })
      }
    )
    for await (const event of agent.stream([{ role: ROLE.user, content: "Go" }])) events.push(event)
    const ids = calls.map((c) => c.id)
    expect(peak).toBe(2)
    expect(executed).toEqual(ids)
    const completions = events.flatMap((event) =>
      "_tag" in event && event._tag === "ToolCompleted" && !event.is_error ? [event.tool_id] : []
    )
    expect(completions).toEqual(ids)
    const result = events.at(-1)
    if (result === undefined || "_tag" in result) throw new Error("Expected the final result")
    expect(lateResults(result.messages)).toEqual(ids)
    expect(
      result.messages.flatMap((message) =>
        message.role === ROLE.tool && message.async_tool_launch !== undefined
          ? [message.async_tool_launch.call_id]
          : []
      )
    ).toEqual(ids)
  }
)

it("does not start queued background reads after cancellation", async () => {
  const started = deferred()
  const release = deferred()
  const executed: string[] = []
  const controller = new AbortController()
  const agent = makeAgent(
    { model: "test", maxToolConcurrency: 1 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: () => [response([call, { ...call, id: "queued" }], "")]
      },
      toolset: toolset(async ({ toolCallId }) => {
        executed.push(toolCallId)
        started.resolve()
        await release.promise
        return { content: "done", preview: "Done" }
      })
    }
  )
  const running = agent.run([{ role: ROLE.user, content: "Go" }], { signal: controller.signal })
  await started.promise
  controller.abort()
  try {
    await expect(running).rejects.toMatchObject({ name: "AbortError" })
  } finally {
    release.resolve()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  expect(executed).toEqual([call.id])
})

it("rechecks admission for queued calls after another turn takes new input", async () => {
  const release = deferred()
  const executed: string[] = []
  let step = 0
  let taken = false
  const agent = makeAgent(
    { model: "test", maxToolConcurrency: 1, backgroundGraceMs: 0, maxIterations: 8 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: () => {
          step++
          if (step === 1) return [response([call, { ...call, id: "queued" }], "")]
          if (step === 2) return [response([], "Waiting")]
          release.resolve()
          return [response()]
        }
      },
      toolset: toolset(async ({ toolCallId }) => {
        executed.push(toolCallId)
        await release.promise
        return { content: "done", preview: "Done" }
      }),
      hooks: {
        getPendingMessages: () => {
          if (taken || step < 2) return []
          taken = true
          return [{ role: ROLE.user, content: "Stop looking now" }]
        }
      }
    }
  )
  const result = await agent.run([{ role: ROLE.user, content: "Go" }])
  expect(taken).toBe(true)
  expect(executed).toEqual([call.id])
  expect(lateResults(result.messages)).toEqual([call.id, "queued"])
  expect(JSON.stringify(result.messages)).toContain("new input is waiting")
})

it("waits for a pending result instead of spinning on empty provider continuations", async () => {
  const ready = deferred<void>()
  let steps = 0
  const result = await makeAgent(
    { model: "test", maxIterations: 6, backgroundGraceMs: 0 },
    {
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: (request) => {
          steps += 1
          if (steps === 1) return [response([call], "")]
          if (JSON.stringify(request.messages).includes("lookup result")) return [response()]
          return [{ ...response([], ""), continuation: true }]
        }
      },
      toolset: toolset(async () => {
        await ready.promise
        return { content: "lookup result", preview: "Found" }
      }),
      hooks: {
        waitForPendingMessages: (signal) => {
          ready.resolve()
          return new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true })
          )
        }
      }
    }
  ).run([{ role: ROLE.user, content: "Look it up" }])
  expect({ steps, text: result.text, stop: result.stop_reason }).toEqual({
    steps: 3,
    text: "Done",
    stop: "end_turn"
  })
})

it("keeps the system notice fixed and records background tool changes in history", async () => {
  const requests: Array<ReadonlyArray<ChatMessage>> = []
  const run = async (names: ReadonlyArray<string>, history: ReadonlyArray<ChatMessage>) => {
    const agent = makeAgent(
      { model: "test", maxIterations: 2 },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: (request) => {
            requests.push(request.messages)
            return [response()]
          }
        },
        toolset: {
          entries: () =>
            names.map((name) => ({
              description: "",
              parameters: {},
              meta: { name, background: true }
            })),
          loadedNames: () => new Set(),
          load: () => undefined,
          execute: () => ({ content: "", preview: "" })
        }
      }
    )
    return (await agent.run(history)).messages
  }
  const first = await run(
    ["lookup"],
    [
      { role: ROLE.system, content: "Base." },
      { role: ROLE.user, content: "Hi" }
    ]
  )
  const second = await run(["lookup", "search"], [...first, { role: ROLE.user, content: "Again" }])
  await run([], [...second, { role: ROLE.user, content: "Last" }])
  const [initial, later, removed] = requests
  expect(initial?.filter(({ role }) => role === ROLE.system)).toEqual(
    removed?.filter(({ role }) => role === ROLE.system)
  )
  expect(
    removed?.findLast(
      (message) => message.role === ROLE.developer && message.background_tools !== undefined
    )
  ).toMatchObject({ background_tools: [], content: expect.stringContaining("No tools start") })
  expect(
    (later ?? []).flatMap((message) =>
      message.role === ROLE.developer && message.background_tools !== undefined
        ? [{ tools: message.background_tools, content: message.content }]
        : []
    )
  ).toEqual([
    {
      tools: ["lookup"],
      content: expect.stringContaining("Tools that start in the background immediately: lookup.")
    },
    {
      tools: ["lookup", "search"],
      content: expect.stringContaining(
        "Tools that start in the background immediately: lookup, search."
      )
    }
  ])
})
