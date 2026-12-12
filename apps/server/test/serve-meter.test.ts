import {
  MODEL_PROVIDER_PROTOCOL,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { meteredProvider, REQUEST_LIMIT_REACHED } from "../src/serve/serve.js"

const usageItem = {
  _tag: "Completed",
  message: { role: ROLE.assistant, content: "done", tool_calls: null, reasoning_content: null },
  model: "m",
  finish_reason: "stop",
  usage: { prompt_tokens: 7, completion_tokens: 2, cache_read_tokens: 3 }
} satisfies CompletionResponse

const route = (): ModelProvider => ({
  protocolVersion: MODEL_PROVIDER_PROTOCOL,
  capabilities: () => ({
    hostedTools: [],
    structuredOutput: "native",
    toolSearch: "client"
  }),
  stream: () => [usageItem]
})

const request: ModelProviderRequest = {
  messages: [{ role: ROLE.system, content: "" }],
  renderInteraction: () => "",
  model: "m",
  tools: [],
  deferredTools: [],
  toolChoice: "auto",
  signal: new AbortController().signal
}

const drain = async (provider: Pick<ModelProvider, "stream">): Promise<void> => {
  for await (const _ of await provider.stream(request)) void _
}

const limited = async (maxModelRequests: number, transport = route()) => {
  const root = await mkdtemp(join(tmpdir(), "arden-agent-budget-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const file = join(root, "usage.json")
  const read = async (): Promise<unknown> => JSON.parse(await readFile(file, "utf8"))
  const start = () => {
    const provider = meteredProvider(transport, { file, maxModelRequests, toolSearch: false })
    const budget = provider.requestBudget
    if (!budget) throw new Error("Missing request budget")
    return { provider, budget, parent: budget.forRun({ kind: "root" }) }
  }
  return { ...start(), restart: start, read }
}

it("holds a queued agent's answer across parent progress before the transport opens", async () => {
  const calls: string[] = []
  const { parent, budget, read } = await limited(5, {
    ...route(),
    openSession: () => ({
      stream: (input) => {
        calls.push(input.toolChoice)
        return [usageItem]
      },
      close: () => {
        calls.push("closed")
      }
    })
  })
  const { signal } = new AbortController()
  await drain(parent)
  expect(budget.reserveAgent(signal)).toBe(true)
  await drain(parent)
  const child = await budget.forRun({ kind: "agent", signal }).openSession?.()
  if (!child) throw new Error("Missing agent session")
  await drain(child)
  await child.close()
  await drain(parent)
  expect(calls).toEqual(["none", "closed"])
  expect(await read()).toMatchObject({ modelRequests: 4, agentWrapUps: 1, budgetExhausted: false })
})

it("counts one slot per queued agent and releases it on cancellation", async () => {
  const { budget, read, restart } = await limited(4)
  const queued = new AbortController()
  const replacement = new AbortController()
  expect(budget.reserveAgent(queued.signal)).toBe(true)
  expect(budget.reserveAgent(queued.signal)).toBe(true)
  expect(budget.reserveAgent(replacement.signal)).toBe(false)
  queued.abort()
  expect(budget.reserveAgent(queued.signal)).toBe(false)
  expect(budget.reserveAgent(replacement.signal)).toBe(true)
  expect(await read()).toMatchObject({ modelRequests: 0, agentLaunchesRefused: 2 })
  const child = restart().budget.forRun({ kind: "agent", signal: new AbortController().signal })
  expect(child.openSession).toBeUndefined()
  await drain(child)
  expect(await read()).toMatchObject({ modelRequests: 1, agentLaunchesRefused: 2, agentWrapUps: 1 })
})

it.each(["parent", "helper"])(
  "protects worker and delivery slots from another %s request",
  async (source) => {
    const { provider, budget, parent, read } = await limited(4)
    const child = budget.forRun({ kind: "agent", signal: new AbortController().signal })
    await drain(parent)
    await drain(parent)
    await expect(drain(source === "parent" ? parent : provider)).rejects.toThrow(/reserved/)
    await drain(child)
    await drain(parent)
    expect(await read()).toMatchObject({
      modelRequests: 4,
      agentWrapUps: 1,
      budgetExhausted: false
    })
  }
)

it("gives active agents a last answer and preserves the main session's remaining requests", async () => {
  const seen: ModelProviderRequest[] = []
  const { budget, parent, read, restart } = await limited(9, {
    ...route(),
    stream: (input) => {
      seen.push(input)
      return [usageItem]
    }
  })
  const a = budget.forRun({ kind: "agent", signal: new AbortController().signal })
  const b = budget.forRun({ kind: "agent", signal: new AbortController().signal })
  await drain(parent)
  await Promise.all([drain(a), drain(b)])
  const extra = new AbortController()
  expect(budget.reserveAgent(extra.signal)).toBe(true)
  extra.abort()
  await drain(parent)
  expect(budget.reserveAgent(new AbortController().signal)).toBe(false)
  await Promise.all([drain(a), drain(b)])
  expect(seen.slice(0, 4).every((q) => q.toolChoice === "auto")).toBe(true)
  expect(seen.slice(-2).every((q) => q.toolChoice === "none")).toBe(true)
  expect(seen.slice(-2).map((q) => q.messages.at(-1)?.content)).toEqual([
    expect.stringContaining("last request"),
    expect.stringContaining("last request")
  ])
  await expect(drain(a)).rejects.toThrow(/reserved/)
  expect(seen).toHaveLength(6)
  await drain(parent)
  const resumed = restart()
  expect(resumed.budget.reserveAgent(new AbortController().signal)).toBe(false)
  await drain(resumed.parent)
  await drain(resumed.parent)
  expect(seen).toHaveLength(9)
  expect(await read()).toMatchObject({
    modelRequests: 9,
    budgetExhausted: false,
    agentWrapUps: 2,
    agentLaunchesRefused: 2,
    agentRequestsRefused: 1
  })
  await expect(drain(resumed.parent)).rejects.toThrow(REQUEST_LIMIT_REACHED)
})

it("keeps a worker's final answer slot when a parent progress update arrives first", async () => {
  const { parent, budget, read } = await limited(8)
  const child = budget.forRun({ kind: "agent", signal: new AbortController().signal })
  for (const actor of [parent, child, parent, child, parent]) await drain(actor)
  expect(budget.reserveAgent(new AbortController().signal)).toBe(false)
  await drain(child)
  await drain(parent)
  expect(await read()).toMatchObject({ modelRequests: 7, agentWrapUps: 1, budgetExhausted: false })
})

it("counts every model request into the usage file and refuses past the limit, across restarts", async () => {
  const root = await mkdtemp(join(tmpdir(), "arden-meter-"))
  const file = join(root, "usage.json")
  const read = async (): Promise<unknown> => JSON.parse(await readFile(file, "utf8"))
  try {
    const first = meteredProvider(route(), { file, maxModelRequests: 2, toolSearch: false })
    expect(await read()).toMatchObject({ modelRequests: 0, budgetExhausted: false })
    await drain(first)
    expect(await read()).toEqual({
      modelRequests: 1,
      promptTokens: 7,
      completionTokens: 2,
      cacheReadTokens: 3,
      cacheWriteTokens: 0,
      costUsd: null,
      budgetExhausted: false
    })
    const second = meteredProvider(route(), { file, maxModelRequests: 2, toolSearch: undefined })
    await drain(second)
    await expect(drain(second)).rejects.toThrow(REQUEST_LIMIT_REACHED)
    expect(await read()).toMatchObject({
      modelRequests: 2,
      promptTokens: 14,
      budgetExhausted: true
    })
    expect((await first.capabilities?.("m"))?.toolSearch).toBe("none")
    expect((await second.capabilities?.("m"))?.toolSearch).toBe("client")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it("sums the cost providers report into the usage file, and says null once a request reported none", async () => {
  const root = await mkdtemp(join(tmpdir(), "arden-meter-"))
  const file = join(root, "usage.json")
  const read = async (): Promise<unknown> => JSON.parse(await readFile(file, "utf8"))
  const costing = (costs: ReadonlyArray<number | undefined>): ModelProvider => {
    let next = 0
    return {
      ...route(),
      stream: async function* () {
        const cost = costs[next]
        next += 1
        yield {
          ...usageItem,
          usage: { ...usageItem.usage, ...(cost === undefined ? {} : { cost }) }
        }
      }
    }
  }
  try {
    const priced = meteredProvider(costing([0.0004, 0.0001]), {
      file,
      maxModelRequests: undefined,
      toolSearch: undefined
    })
    expect(await read()).toMatchObject({ costUsd: 0 })
    await drain(priced)
    await drain(priced)
    expect(await read()).toMatchObject({ modelRequests: 2, costUsd: 0.0004 + 0.0001 })
    const mixed = meteredProvider(costing([0.0002, undefined, 0.0003]), {
      file,
      maxModelRequests: undefined,
      toolSearch: undefined
    })
    await drain(mixed)
    expect(await read()).toMatchObject({ modelRequests: 3, costUsd: 0.0004 + 0.0001 + 0.0002 })
    await drain(mixed)
    await drain(mixed)
    expect(await read()).toMatchObject({ modelRequests: 5, costUsd: null })
    const restarted = meteredProvider(costing([0.0001]), {
      file,
      maxModelRequests: undefined,
      toolSearch: undefined
    })
    await drain(restarted)
    expect(await read()).toMatchObject({ modelRequests: 6, costUsd: null })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
