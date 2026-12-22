import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ScriptDurability } from "../src/persistence/scripts/durable.js"
import type { ScriptContextHost } from "../src/workflows/runtime/contract.js"
import { partialService, scriptRlmHost } from "./kit.js"
import { attempt, createSession, manualClock } from "./fixtures/durable-script.js"
import {
  runTestDatabase,
  withTempDatabase,
  withTempDatabaseFile
} from "./fixtures/temp-database.js"

const pendingCollapses = () => {
  const applied: Array<string> = []
  const host = scriptRlmHost({
    context: partialService<ScriptContextHost>("context", {
      collapse: async ({ blockIds }) => {
        const overlap = blockIds.find((id) => applied.includes(id))
        if (overlap !== undefined)
          throw new Error(`${overlap} is already part of a pending collapse`)
        applied.push(...blockIds)
        return { collapseId: `collapse_${applied.length}`, blockIds: [...blockIds] }
      },
      flush: async () => ({ flushRequested: true })
    })
  })
  return { applied, host }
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
  withTempDatabase(
    Effect.gen(function* () {
      const { sessionId } = yield* (yield* SessionStore).create({})
      return yield* attempt({
        ...input,
        sessionId,
        clock: manualClock(1_000).clock,
        durability: yield* ScriptDurability
      })
    })
  )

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
  const result = await runWithWaits({
    tool: ({ name }) => {
      if (name === "release") gate.resolve(null)
      return gate.promise
    },
    agent: () => gate.promise,
    rlm: scriptRlmHost({
      context: partialService<ScriptContextHost>("context", { list: () => gate.promise }),
      llm: () => gate.promise,
      decide: async () => {
        await gate.promise
        return { answer: true, confidence: null }
      }
    }),
    code: `
      const work = ${pending}
      const refused = await ${transition}.then(() => false, () => true)
      await tools.release({})
      await work
      return refused
    `
  })
  expect(result).toMatchObject({
    kind: "outcome",
    outcome: { status: "completed", value: true }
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
    rlm: scriptRlmHost({ llm }),
    code: `
      const first = llm("A")
      const batch = llmBatch([{prompt: "B"}, {prompt: "C"}], { concurrency: 1 })
      await first
      const refusal = await sleepUntil(2000).then(() => false, () => true)
      return [refusal, (await batch).map(item => item.value)]
    `
  })
  expect(result).toMatchObject({
    kind: "outcome",
    outcome: { status: "completed", value: [true, ["ok", "ok"]] }
  })
})

it.each(["same", "different"])(
  "drops only the original block on replay (%s target)",
  async (target) => {
    const removed: string[] = []
    let current = "b1"
    const rlm = scriptRlmHost({
      context: partialService<ScriptContextHost>("context", {
        list: async () => [{ blockId: current }],
        drop: async (id) => {
          removed.push(id)
          return { tombstoned: [id] }
        }
      })
    })
    const resumed = await withTempDatabase(
      Effect.gen(function* () {
        const { sessionId } = yield* (yield* SessionStore).create({})
        const durability = yield* ScriptDurability
        const time = manualClock(1000)
        const run = (id: string) =>
          attempt({
            code: `const [block] = await ctx.list()
             const result = await ctx.drop(${id})
             await sleepUntil(2000)
             return result`,
            durability,
            sessionId,
            clock: time.clock,
            rlm
          })
        expect((yield* run("block.blockId")).kind).toBe("suspended")
        current = "b2"
        time.set(2500)
        yield* durability.sweep(2500)
        return yield* run(target === "same" ? "block.blockId" : '"b2"')
      })
    )
    expect(removed).toEqual(["b1"])
    expect(resumed).toMatchObject({
      kind: "outcome",
      outcome:
        target === "same"
          ? { status: "completed", value: { tombstoned: ["b1"] } }
          : { status: "failed" }
    })
  }
)
