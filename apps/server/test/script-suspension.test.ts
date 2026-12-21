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

it("refuses to wait while a tool call is still running", async () => {
  await withTempDatabaseFile(async (filename) => {
    const sessionId = await createSession(filename)
    const time = manualClock(1_000)
    let release: () => void = () => undefined
    const running = new Promise<null>((resolve) => {
      release = () => resolve(null)
    })
    const code = [
      "const pending = tools.slow_tool({});",
      "const refused = await sleepUntil(2000).catch((error) => error.message);",
      "await pending;",
      "return refused;"
    ].join("\n")
    const result = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const outcome = attempt({
          code,
          durability,
          sessionId,
          clock: time.clock,
          tool: () => {
            setTimeout(release, 50)
            return running
          }
        })
        return yield* outcome
      })
    )
    expect(result).toEqual({
      kind: "outcome",
      outcome: expect.objectContaining({
        status: "completed",
        value: "Await active tools, agents and ctx calls before waiting"
      })
    })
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
