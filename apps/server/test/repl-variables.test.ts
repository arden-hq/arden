import { PAUSE_REASON, PauseRequested } from "@arden-hq/loop"
import type { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  createCodeModeReplPool,
  type CodeModeReplLease
} from "../src/workflows/runtime/code-mode-repl.js"
import {
  decodeReplVariables,
  encodeReplVariables
} from "../src/workflows/runtime/repl-variables.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"

const pools: Array<ReturnType<typeof createCodeModeReplPool>> = []
const newPool = (options?: Parameters<typeof createCodeModeReplPool>[0]) => {
  const pool = createCodeModeReplPool(options)
  pools.push(pool)
  return pool
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.disposeAll()))
})

const signal = new AbortController().signal
const run = (
  lease: CodeModeReplLease,
  code: string,
  tool: () => Promise<Schema.Json> = async () => null,
  limits: { readonly maxSyncSliceMs?: number } = {}
) =>
  executeScript({
    code,
    args: {},
    parentToolCallId: "call",
    signal,
    executionProfileHash: "test",
    repl: lease,
    agent: async () => null,
    tool,
    ...limits
  })
const valueOf = async (outcome: ReturnType<typeof run>) => {
  const settled = await outcome
  if (settled.status !== SCRIPT_OUTCOME_STATUS.completed) throw new Error(settled.error.message)
  return settled.value
}

const pausedCell = async (pool: ReturnType<typeof newPool>, code: string) => {
  const lease = await pool.acquire({ sessionId: "s", signal })
  await expect(
    run(lease, code, async () => {
      throw new PauseRequested(PAUSE_REASON.approval, {})
    })
  ).rejects.toBeInstanceOf(PauseRequested)
  return encodeReplVariables(lease.variables)
}

const background = async (pool: ReturnType<typeof newPool>, code: string) => {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const lease = await pool.acquire({ sessionId: "s", signal })
  const outcome = run(lease, code, async () => {
    started.resolve()
    await gate.promise
    return null
  })
  await started.promise
  lease.markDetached()
  return {
    finish: () => {
      gate.resolve()
      return valueOf(outcome)
    }
  }
}

const cell = async (pool: ReturnType<typeof newPool>, code: string) =>
  valueOf(run(await pool.acquire({ sessionId: "s", signal }), code))

describe("REPL variables", () => {
  it("replays an approved script from the values it started with, in this or a new process", async () => {
    const code = `rows.push(rows.length); await tools.call("write", {}); return total(rows)`
    for (const restart of [false, true]) {
      const pool = newPool()
      await cell(
        pool,
        `const rows = [5]; function total(list) { return list.reduce((a, b) => a + b, 0) }`
      )
      const stored = await pausedCell(pool, code)
      const target = restart ? newPool() : pool
      const lease = await target.replay({
        sessionId: "s",
        signal,
        variables: decodeReplVariables(stored)
      })
      expect(await valueOf(run(lease, code))).toBe(6)
      expect(await cell(target, `return [rows, total(rows)]`)).toEqual([[5, 1], 6])
    }
  })

  it("keeps frozen values read-only through shared references after a cold restore", async () => {
    const pool = newPool({ maxLiveRepls: 1 })
    const setup = `
      const meta = Object.freeze({ bytes: 42 })
      const rows = Object.freeze([meta])
      const sealed = Object.seal({ count: 1 })
      const fixed = Object.preventExtensions({ value: 1 })
    `
    await cell(pool, setup)
    await valueOf(run(await pool.acquire({ sessionId: "other", signal }), "return null"))
    const restored = await cell(
      pool,
      `
      return [Reflect.set(meta, "bytes", 0), rows[0].bytes, rows[0] === meta, Object.isFrozen(rows),
        ++sealed.count, Reflect.deleteProperty(sealed, "count"), Reflect.set(fixed, "extra", 1)]
    `
    )
    expect(restored).toEqual([false, 42, true, true, 2, false, false])
  })

  it("keeps individual field restrictions without freezing the rest of a value", async () => {
    const pool = newPool({ maxLiveRepls: 1 })
    await cell(
      pool,
      `
      const row = Object.seal({ id: 42, count: 0 })
      Object.defineProperty(row, "id", { writable: false })
      const rows = [row, , row]
      Object.defineProperty(rows, "0", { configurable: false })
      Object.defineProperty(rows, "length", { writable: false })
    `
    )
    await valueOf(run(await pool.acquire({ sessionId: "other", signal }), "return null"))
    const result = await cell(
      pool,
      `
      return [Reflect.set(row, "id", 0), ++row.count, rows[2].id, 1 in rows,
        Reflect.deleteProperty(rows, "0"), Reflect.set(rows, 3, row)]
    `
    )
    expect(result).toEqual([false, 1, 42, false, false, false])
  })

  it("restores a sparse array with a large gap and named fields", async () => {
    const pool = newPool({ maxLiveRepls: 1, memoryLimitBytes: 16 * 1024 * 1024 })
    await cell(
      pool,
      `
      const rows = new Array(10_000_000)
      rows[2] = 3
      rows[9_999_998] = { id: 7 }
      rows.last = rows[9_999_998]
    `
    )
    await valueOf(run(await pool.acquire({ sessionId: "other", signal }), "return null"))
    expect(
      await cell(
        pool,
        "return [rows.length, 0 in rows, rows[2], rows[9999998] === rows.last, rows.last.id]"
      )
    ).toEqual([10_000_000, false, 3, true, 7])
  })

  it("keeps a background array's indices when the chat adds an inherited index", async () => {
    const pool = newPool()
    const script = await background(pool, 'await tools.call("slow", {}); const items = [, 42]')
    await cell(pool, "Array.prototype[1] = 10")
    await script.finish()
    expect(await cell(pool, "return [items.length, items[1]]")).toEqual([2, 42])
  })

  it("carries every kind of value through a replay and names the ones it cannot", async () => {
    const pool = newPool()
    await cell(
      pool,
      `
      const shared = { n: 1 }
      const values = {
        dates: new Date(5), badDate: new Date(NaN), map: new Map([["k", new Set([1])]]), pattern: /a+/gi,
        big: 12n, odd: [NaN, -0, Infinity, undefined], holes: [1, , 3], bytes: new Uint8Array([1, 2]),
        left: shared, right: shared, text: "\\ud800 é", nothing: null, match: "a1".match(/(?<d>\\d)/)
      }
      values.self = values
      const failure = new TypeError("bad")
      class Base { size() { return 2 } }
      class Box extends Base { size() { return super.size() * 2 } }
      const helpers = { twice: (n) => n * 2 }
      const twice = (n) => n * factor
      const factor = 2
      let fact = function (n) { return n < 2 ? 1 : n * fact(n - 1) }
      const counter = (() => { let n = 0; return () => ++n })()
      const box = new Box()
      class Tally { static count = 1 }
      const getter = { get now() { return 1 } }
    `
    )
    const stored = await pausedCell(pool, `await tools.call("write", {})`)
    const lease = await newPool().replay({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect([...lease.lost].sort()).toEqual(["Tally", "box", "counter", "getter", "helpers"])
    expect(
      await valueOf(
        run(
          lease,
          `
          values.left.n = 9
          return [
            values.dates.getTime(), isNaN(values.badDate), [...values.map.get("k")], values.pattern.flags,
            String(values.big), Object.is(values.odd[1], -0), isNaN(values.odd[0]), 3 in values.odd,
            1 in values.holes, values.holes.length, [...values.bytes], values.right.n, values.self === values,
            values.text === "\\ud800 é", values.match.groups.d, values.match.index,
            failure instanceof TypeError && failure.message, new Box().size(), twice(4), fact(4)
          ]
        `
        )
      )
    ).toEqual([
      5,
      true,
      [1],
      "gi",
      "12",
      true,
      true,
      true,
      false,
      3,
      [1, 2],
      9,
      true,
      true,
      "1",
      1,
      "bad",
      4,
      8,
      24
    ])
  })

  it("shares variables both ways between the chat and a background script", async () => {
    const pool = newPool()
    await cell(
      pool,
      `const rows = [1]; let both = 0; let gone = 1; const next = (() => { let n = 0; return () => ++n })()`
    )
    const script = await background(
      pool,
      `await tools.call("slow", {}); rows.push(2); both = 1; const found = rows.length; delete globalThis.gone; return found`
    )
    expect(await cell(pool, `both = 2; const mine = rows.length; return mine`)).toBe(1)
    expect(await script.finish()).toBe(2)
    const lease = await pool.acquire({ sessionId: "s", signal })
    expect(lease.lost).toEqual(["both"])
    expect(await valueOf(run(lease, `return [rows, both, found, mine, typeof gone]`))).toEqual([
      [1, 2],
      2,
      2,
      1,
      "undefined"
    ])
  })

  it("shares nothing from a failed background script, so its retry can finish the job", async () => {
    const pool = newPool()
    await cell(pool, `const rows = [1]`)
    const code = `rows.push(2); await tools.call("slow", {}); if (rows.length < 3) throw new Error("later")`
    const lease = await pool.acquire({ sessionId: "s", signal })
    const variables = lease.variables
    lease.markDetached()
    expect((await run(lease, code)).status).toBe(SCRIPT_OUTCOME_STATUS.failed)
    expect(await cell(pool, `return rows`)).toEqual([1])
    const retry = await pool.replay({ sessionId: "s", signal, variables })
    retry.markDetached()
    await valueOf(run(retry, `rows.push(2)`))
    const next = await pool.acquire({ sessionId: "s", signal })
    expect(next.lost).toEqual([])
    expect(await valueOf(run(next, `return rows`))).toEqual([1, 2])
  })

  it("merges a background script that ends while a chat cell is running", async () => {
    const pool = newPool()
    await cell(pool, `const seed = 1`)
    const first = await background(
      pool,
      `await tools.call("slow", {}); const found = seed + 1; return found`
    )
    const second = await background(
      pool,
      `await tools.call("slow", {}); const mine = 7; return mine`
    )
    await first.finish()
    await second.finish()
    expect(await cell(pool, `return [seed, found, mine]`)).toEqual([1, 2, 7])
  })

  it("reports unsupported fields without evaluating getters during a snapshot", async () => {
    const pool = newPool({ maxLiveRepls: 1 })
    await cell(
      pool,
      `
      const getter = { get name() { reads++; return "unsafe" } }
      const rows = Object.defineProperty([], 0, { enumerable: true, get() { reads++; return 1 } })
      const hidden = Object.defineProperty({}, "id", { value: 7 })
      const phantom = new Proxy({}, { ownKeys: () => ["missing"] })
      const symbol = {
        rows: Object.defineProperty([], 0, { enumerable: true, get() { reads++; return 1 } }),
        [Symbol()]: 1
      }
      let reads = 0
    `
    )
    expect(await cell(pool, "return reads")).toBe(0)
    await valueOf(run(await pool.acquire({ sessionId: "other", signal }), "return null"))
    const lease = await pool.acquire({ sessionId: "s", signal })
    expect([...lease.lost].sort()).toEqual(["getter", "hidden", "phantom", "rows", "symbol"])
    expect(await valueOf(run(lease, "return reads"))).toBe(0)
  })

  it("keeps a large variable current when only part of it changes", async () => {
    const pool = newPool()
    await cell(
      pool,
      `const rows = Array.from({ length: 20000 }, (_, id) => ({ id, name: "row " + id }))`
    )
    await cell(pool, `return rows.length`)
    await cell(pool, `rows[7].name = "changed"`)
    const stored = await pausedCell(pool, `rows.length = 0; await tools.call("write", {})`)
    const lease = await newPool().replay({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect(await valueOf(run(lease, `return [rows.length, rows[7].name]`))).toEqual([
      20000,
      "changed"
    ])
  })

  it("keeps objects shared between variables shared after a replay", async () => {
    const pool = newPool()
    await cell(
      pool,
      `const row = { n: 1 }; const rows = [row]; const byId = new Map([["a", row]]); const bad = [row, () => 1]; const alone = 1`
    )
    const code = `row.n++; rows[0].n++; await tools.call("write", {}); return [row.n, rows[0].n, byId.get("a").n, alone]`
    const stored = await pausedCell(pool, code)
    const lease = await newPool().acquire({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect(lease.lost).toEqual(["bad"])
    expect(await valueOf(run(lease, code))).toEqual([3, 3, 3, 1])
  })

  it("names functions and classes that would come back different", async () => {
    const pool = newPool()
    await cell(pool, `if (true) { var k = 10 }; const addK = (n) => n + k`)
    await cell(
      pool,
      `
      let runs = 0
      class Block { static { runs++ } }
      class Hidden { static #n = 0; static next() { return ++this.#n } }
      class Patched {}
      Patched.prototype.extra = 1
      const setter = { set x(value) {} }
      class Zed { size() { return 3 } }
      class Able extends Zed { size() { return super.size() + 1 } }
      const kit = { Able, Zed }
      const Unnamed = class { size() { return 5 } }
      const Alias = Zed
      class FromUnnamed extends Unnamed {}
      class FromAlias extends Alias {}
    `
    )
    const stored = await pausedCell(pool, `await tools.call("write", {})`)
    const lease = await newPool().acquire({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect([...lease.lost].sort()).toEqual(["Block", "Hidden", "Patched", "addK", "setter"])
    expect(
      await valueOf(
        run(
          lease,
          `return [runs, new Able().size(), new Able() instanceof Zed, kit.Able === Able, new FromUnnamed().size(), new FromAlias().size()]`
        )
      )
    ).toEqual([1, 4, true, true, 5, 3])
  })

  it("carries megabytes of bytes", async () => {
    const pool = newPool()
    await cell(pool, `const bytes = new Uint8Array(4_000_000).fill(200)`)
    const stored = await pausedCell(pool, `await tools.call("write", {})`)
    const lease = await newPool().acquire({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect(await valueOf(run(lease, `return [bytes.length, bytes[3_999_999]]`))).toEqual([
      4_000_000, 200
    ])
  })

  it("gives an approved script the chat's turn", async () => {
    const pool = newPool()
    await cell(pool, `const rows = [1]`)
    const stored = await pausedCell(pool, `await tools.call("write", {})`)
    const lease = await pool.acquire({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    const next = cell(pool, `return [rows, count()]`)
    await valueOf(
      run(lease, `rows.push(2); const count = (() => { let n = 0; return () => ++n })()`)
    )
    expect(await next).toEqual([[1, 2], 1])
  })

  it("counts background scripts when it makes room for VMs", async () => {
    const pool = newPool({ maxLiveRepls: 2 })
    await valueOf(run(await pool.acquire({ sessionId: "a", signal }), `const kept = 1`))
    const first = await background(pool, `await tools.call("slow", {}); return 1`)
    const second = await background(pool, `await tools.call("slow", {}); return 2`)
    expect(pool.stats()).toEqual({ live: 2, idle: 0, busy: 2 })
    await first.finish()
    await second.finish()
    expect(await valueOf(run(await pool.acquire({ sessionId: "a", signal }), `return kept`))).toBe(
      1
    )
  })

  it("keeps a background script's result for a full idle period", async () => {
    const pool = newPool({ idleTtlMs: 300 })
    const script = await background(pool, `await tools.call("slow", {}); const found = 1`)
    await cell(pool, `const mine = 1`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    await script.finish()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await cell(pool, `return [mine, found]`)).toEqual([1, 1])
  })

  it("keeps a chat's live values when the next script is stopped before it starts", async () => {
    const pool = newPool()
    await cell(pool, `const next = (() => { let n = 0; return () => ++n })()`)
    const stop = new AbortController()
    const starting = pool.acquire({ sessionId: "s", signal: stop.signal })
    stop.abort()
    await expect(starting).rejects.toThrow()
    expect(await cell(pool, `return next()`)).toBe(1)
  })

  it("shares nothing from a background script stopped while it finishes", async () => {
    const pool = newPool()
    await cell(pool, `const rows = [1]`)
    const stop = new AbortController()
    const lease = await pool.acquire({ sessionId: "s", signal: stop.signal })
    lease.markDetached()
    const stoppedWhileSaving: CodeModeReplLease = {
      ...lease,
      finish: async (ending) => {
        const saving = lease.finish(ending)
        stop.abort()
        await saving
      }
    }
    await run(stoppedWhileSaving, `rows.push(2); const late = 1`)
    expect(await cell(pool, `return [rows, typeof late]`)).toEqual([[1], "undefined"])
  })

  it("keeps shared objects whole when the chat changed one of them", async () => {
    const pool = newPool()
    await cell(pool, `const a = { n: 1 }`)
    const script = await background(pool, `const b = a; b.n = 3; await tools.call("slow", {})`)
    await cell(pool, `a.n = 2`)
    await script.finish()
    const lease = await pool.acquire({ sessionId: "s", signal })
    expect([...lease.lost].sort()).toEqual(["a", "b"])
    expect(await valueOf(run(lease, `return [a.n, typeof b]`))).toEqual([2, "undefined"])
  })

  it("reports a value lost at an approval once", async () => {
    const pool = newPool()
    await cell(pool, `const next = (() => { let n = 0; return () => ++n })()`)
    const stored = await pausedCell(pool, `await tools.call("write", {})`)
    const lease = await pool.acquire({
      sessionId: "s",
      signal,
      variables: decodeReplVariables(stored)
    })
    expect(lease.lost).toEqual(["next"])
    await valueOf(run(lease, `const other = 1`))
    expect((await pool.acquire({ sessionId: "s", signal })).lost).toEqual([])
  })

  it("returns to the last good values after a script is cut off", async () => {
    const pool = newPool()
    await cell(pool, `const rows = [1]`)
    const lease = await pool.acquire({ sessionId: "s", signal })
    const stuck = await run(lease, `rows.push(2); while (true) {}`, undefined, {
      maxSyncSliceMs: 40
    })
    expect(stuck.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
    expect(await cell(pool, `return rows`)).toEqual([1])
  })

  it("drops a released chat's variables even when its background script ends later", async () => {
    const pool = newPool()
    await cell(pool, `const rows = [1]`)
    const script = await background(pool, `await tools.call("slow", {}); return 1`)
    await pool.release("s")
    expect(await cell(pool, `return typeof rows`)).toBe("undefined")
    await script.finish()
    expect(await cell(pool, `return typeof rows`)).toBe("undefined")
  })
})
