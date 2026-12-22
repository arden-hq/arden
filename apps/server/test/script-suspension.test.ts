import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { ScriptDurability } from "../src/persistence/scripts/durable.js"
import type { ScriptRlmHost } from "../src/workflows/runtime/contract.js"
import { attempt, createSession, manualClock } from "./fixtures/durable-script.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"

const pendingCollapses = (): { readonly host: ScriptRlmHost; readonly applied: Array<string> } => {
  const applied: Array<string> = []
  const refuse = () => Promise.reject(new Error("outside this test"))
  return {
    applied,
    host: {
      context: {
        list: refuse,
        pin: refuse,
        unpin: refuse,
        collapse: async ({ blockIds }) => {
          const overlap = blockIds.find((id) => applied.includes(id))
          if (overlap !== undefined)
            throw new Error(`${overlap} is already part of a pending collapse`)
          applied.push(...blockIds)
          return { collapseId: `collapse_${applied.length}`, blockIds: [...blockIds] }
        },
        flush: async () => ({ flushRequested: true }),
        setMode: refuse
      },
      blobMeta: refuse,
      blobCountLines: refuse,
      blobRead: refuse,
      blobLines: refuse,
      blobGrep: refuse,
      deliver: refuse,
      llm: refuse,
      decide: refuse
    }
  }
}

it("replays a ctx.collapse recorded before sleepUntil instead of collapsing again", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const context = pendingCollapses()
    const code = [
      'const collapsed = await ctx.collapse(["b1", "b2"], "Old tool output");',
      "await ctx.flush();",
      "await sleepUntil(2000);",
      "return collapsed;"
    ].join("\n")
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const run = () =>
          attempt({ code, durability, sessionId, clock: time.clock, rlm: context.host })
        const parked = yield* run()
        time.set(2_500)
        yield* durability.sweep(2_500)
        const resumed = yield* run()
        return { parked: parked.kind, resumed }
      })
    )
    expect(result).toEqual({
      parked: "suspended",
      resumed: {
        kind: "outcome",
        outcome: expect.objectContaining({
          status: "completed",
          value: { collapseId: "collapse_2", blockIds: ["b1", "b2"] }
        })
      }
    })
    expect(context.applied).toEqual(["b1", "b2"])
  })
})

it.each([
  { transition: "sleepUntil(2000)", kind: "wait" },
  { transition: 'waitForEvent({ topic: "email.received" })', kind: "wait" },
  { transition: "continueAsNew({ next: true })", kind: "continued" }
])("rejects same-tick mutations after $transition", async ({ transition, kind }) => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const context = pendingCollapses()
    const started: string[] = []
    const code = `
      const pending = ${transition};
      await Promise.allSettled([
        ctx.collapse(["b1"], "Late collapse"),
        tools.write_tool({}),
        agent("Late agent"),
        now()
      ]);
      await pending;
    `
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const sql = yield* SqlClient.SqlClient
        const parked = yield* attempt({
          code,
          durability,
          sessionId,
          clock: time.clock,
          rlm: context.host,
          tool: async () => {
            started.push("tool")
            return null
          },
          agent: async () => {
            started.push("agent")
            return null
          }
        })
        expect(yield* sql`SELECT op FROM script_context_ops`).toEqual([])
        expect(yield* sql`SELECT seq FROM script_clock_reads`).toEqual([])
        return parked
      })
    )
    expect(result).toMatchObject({ kind: "suspended", suspension: { kind } })
    expect(context.applied).toEqual([])
    expect(started).toEqual([])
  })
})

const runWithWaits = (
  input: Pick<Parameters<typeof attempt>[0], "code" | "rlm" | "tool" | "agent">
) =>
  withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    return runTestDatabase(
      filename,
      Effect.gen(function* () {
        return yield* attempt({
          ...input,
          sessionId,
          clock: manualClock(1_000).clock,
          durability: yield* ScriptDurability
        })
      })
    )
  })

it.each([
  ["tools.slow_tool({})", "sleepUntil(2000)"],
  ['agent("Worker")', "sleepUntil(2000)"],
  ["ctx.list()", "sleepUntil(2000)"],
  ['llm("A")', "sleepUntil(2000)"],
  ['Promise.all(Array.from({ length: 20 }, () => llm("A")))', "sleepUntil(2000)"],
  ['decide("B?")', 'waitForEvent({ topic: "email.received" })'],
  ['llmBatch(Array(20).fill({ prompt: "C" }))', "continueAsNew({})"]
])("refuses to suspend with %s pending", async (pending, transition) => {
  const gate = Promise.withResolvers<null>()
  const { host } = pendingCollapses()
  const result = await runWithWaits({
    tool: ({ name }) => {
      if (name === "release") gate.resolve(null)
      return gate.promise
    },
    agent: () => gate.promise,
    rlm: {
      ...host,
      context: { ...host.context, list: () => gate.promise },
      llm: () => gate.promise,
      decide: async () => {
        await gate.promise
        return { answer: true, confidence: null }
      }
    },
    code: `
      const work = ${pending}
      const refused = await ${transition}.catch(error => error.message)
      await tools.release({})
      await work
      return refused
    `
  })
  expect(result).toMatchObject({
    kind: "outcome",
    outcome: { status: "completed", value: expect.stringContaining("Await all pending calls") }
  })
})

it("keeps a serial batch pending between model replies", async () => {
  const together = Promise.withResolvers<string>()
  let calls = 0
  const llm = () => {
    if (++calls === 2) together.resolve("ok")
    return together.promise
  }
  const result = await runWithWaits({
    rlm: { ...pendingCollapses().host, llm },
    code: `
      const first = llm("A")
      const batch = llmBatch([{prompt: "B"}, {prompt: "C"}], { concurrency: 1 })
      await first
      const refusal = await sleepUntil(2000).catch(e => e.message)
      return [refusal, (await batch).map(item => item.value)]
    `
  })
  expect(result).toMatchObject({
    kind: "outcome",
    outcome: { value: [expect.stringContaining("Await all pending calls"), ["ok", "ok"]] }
  })
})

it("journals ctx.list and checks context mutation arguments on replay", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const base = pendingCollapses()
    const unpinned: Array<string> = []
    let liveBlocks = [{ blockId: "b1" }]
    const host = {
      ...base.host,
      context: {
        ...base.host.context,
        list: async () => liveBlocks,
        unpin: async (target: string) => {
          unpinned.push(target)
          return { unpinned: [], tombstoned: [target] }
        }
      }
    }
    const deterministic = [
      "const list = await ctx.list();",
      "const dropped = await ctx.unpin(list[0].blockId);",
      "await sleepUntil(2000);",
      "return dropped;"
    ].join("\n")
    const replayed = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const parked = yield* attempt({
          code: deterministic,
          durability,
          sessionId,
          clock: time.clock,
          rlm: host
        })
        liveBlocks = [{ blockId: "b2" }]
        time.set(2_500)
        yield* durability.sweep(2_500)
        const resumed = yield* attempt({
          code: deterministic,
          durability,
          sessionId,
          clock: time.clock,
          rlm: host
        })
        return { parked: parked.kind, resumed }
      })
    )
    expect(replayed).toEqual({
      parked: "suspended",
      resumed: {
        kind: "outcome",
        outcome: expect.objectContaining({
          status: "completed",
          value: { unpinned: [], tombstoned: ["b1"] }
        })
      }
    })
    expect(unpinned).toEqual(["b1"])
  })

  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    const base = pendingCollapses()
    const host = {
      ...base.host,
      context: {
        ...base.host.context,
        unpin: async (target: string) => ({ unpinned: [], tombstoned: [target] })
      }
    }
    let attemptCount = 0
    const divergent = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const run = (target: string) => {
          attemptCount += 1
          return attempt({
            code: `await ctx.unpin(${JSON.stringify(target)}); await sleepUntil(2000); return "ok";`,
            durability,
            sessionId,
            clock: time.clock,
            rlm: host
          })
        }
        yield* run("b1")
        time.set(2_500)
        yield* durability.sweep(2_500)
        return yield* run("b2")
      })
    )
    expect(attemptCount).toBe(2)
    expect(divergent).toMatchObject({
      kind: "outcome",
      outcome: {
        status: "failed",
        error: { message: expect.stringContaining("cannot resume from its record") }
      }
    })
  })
})
