import { PAUSE_REASON, PauseRequested } from "@arden-hq/loop"
import { describe, expect, it } from "vitest"
import type { Schema } from "effect"

import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"

type Pool = ReturnType<typeof createCodeModeReplPool>

const runCell = async (
  pool: Pool,
  sessionId: string,
  code: string,
  extras: {
    readonly startedAtMs?: number
    readonly timeoutMs?: number
    readonly maxSyncSliceMs?: number
    readonly maxTotalCpuMs?: number
    readonly idleTtlMs?: number
    readonly signal?: AbortSignal
    readonly tool?: (
      name: string,
      args: Readonly<Record<string, Schema.Json>>
    ) => Promise<Schema.Json>
    readonly onLease?: (lease: Awaited<ReturnType<Pool["acquire"]>>) => void
  } = {}
) => {
  const signal = extras.signal ?? new AbortController().signal
  const lease = await pool.acquire({
    sessionId,
    signal,
    ...(extras.idleTtlMs === undefined ? {} : { idleTtlMs: extras.idleTtlMs })
  })
  extras.onLease?.(lease)
  return executeScript({
    code,
    args: {},
    parentToolCallId: `tc-${Math.random().toString(36).slice(2)}`,
    signal,
    executionProfileHash: "repl-test",
    ...(extras.startedAtMs === undefined ? {} : { startedAtMs: extras.startedAtMs }),
    ...(extras.timeoutMs === undefined ? {} : { timeoutMs: extras.timeoutMs }),
    ...(extras.maxSyncSliceMs === undefined ? {} : { maxSyncSliceMs: extras.maxSyncSliceMs }),
    ...(extras.maxTotalCpuMs === undefined ? {} : { maxTotalCpuMs: extras.maxTotalCpuMs }),
    repl: lease,
    agent: async () => {
      throw new Error("no agents")
    },
    tool: async ({ name, args }) =>
      extras.tool !== undefined ? extras.tool(name, args) : { name, args }
  })
}

const ok = async (...args: Parameters<typeof runCell>) => {
  const res = await runCell(...args)
  expect(res.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
  if (res.status !== SCRIPT_OUTCOME_STATUS.completed) throw new Error(res.error.message)
  return res
}

describe("persistent TS/JS Code Mode REPL", () => {
  it("persists TS bindings, functions, classes, closures, and syntax edge cases across cells", async () => {
    const pool = createCodeModeReplPool()
    try {
      const c1 = await ok(
        pool,
        "s1",
        `
        interface Item { id: number }
        const first: number = helper(3)
        const { a, b: renamed = 10, ...rest } = { a: 1, extra: 9 }
        const [head, , third = 30, ...tail] = [5, 6, undefined, 7]
        let count: number = 0
        var kept = 3
        var kept
        function helper(n: number): number { return n * 2 }
        function inc(): number { count += 1; return count }
        function f() { return 1 }
        f = () => 2
        class Box {
          value: number
          constructor(v: number) { this.value = v }
          double(): number { return this.value * 2 }
        }
        const items: Item[] = [{ id: 1 }]
        return { first, a, renamed, rest, head, third, tail, c: inc(), kept, fNow: f() }
      `
      )
      expect(c1.repl_reset).toBeUndefined()
      expect(c1.value).toEqual({
        first: 6,
        a: 1,
        renamed: 10,
        rest: { extra: 9 },
        head: 5,
        third: 30,
        tail: [7],
        c: 1,
        kept: 3,
        fNow: 2
      })

      const c2 = await ok(
        pool,
        "s1",
        `
        log("asi")
        const { n } = { n: 5 }
        count = 10
        const a = 99
        return {
          n,
          next: inc(),
          count,
          boxed: new Box(helper(4)).double(),
          a,
          kept,
          fNext: f(),
          itemsLen: items.length,
          summary: vars()
        }
      `
      )
      expect(c2.value).toEqual({
        n: 5,
        next: 11,
        count: 11,
        boxed: 16,
        a: 99,
        kept: 3,
        fNext: 2,
        itemsLen: 1,
        summary: expect.objectContaining({
          a: "number",
          count: "number",
          helper: "function",
          Box: "function",
          items: "Array(1)",
          rest: "Object(1 keys)"
        })
      })

      await ok(
        pool,
        "s1",
        `
        const { log, rows } = { log: "local", rows: [1, 2] }
        rows = [1, 2, 3]
        const Object = {}
        const __g = 3
        const globalThis = {}
        const safe = 7
        return { local: log, rows, gVal: __g, safe }
      `
      )
      const c4 = await ok(pool, "s1", `return { rows, safe, logType: typeof log }`)
      expect(c4.value).toEqual({ rows: [1, 2, 3], safe: 7, logType: "function" })

      const bare = await ok(pool, "s1", `const extra = 35\nextra + safe`)
      expect(bare.value).toBe(42)
      const assigned = await ok(pool, "s1", `extra = 100`)
      expect(assigned.value).toBeNull()
      expect((await ok(pool, "s1", `extra`)).value).toBe(100)

      for (const badExpr of [`(x) => x`, `Symbol("s")`, `1n`]) {
        const nonJson = await runCell(pool, "s1", badExpr)
        expect(nonJson.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
        expect(nonJson.repl_reset).toBeUndefined()
      }
      const afterBad = await ok(pool, "s1", `extra`)
      expect(afterBad.repl_reset).toBeUndefined()
      expect(afterBad.value).toBe(100)

      await ok(
        pool,
        "s1",
        `
        phase("cell-one")
        const savedTools = tools
        const savedCall = tools.call
        const savedLog = log
        const savedSpent = () => budget.toolCallsSpent()
        return true
      `
      )
      const aliased = await ok(
        pool,
        "s1",
        `
        phase("cell-two")
        savedLog("aliased-log")
        const a = await savedCall("echo", { v: 1 })
        const b = await savedTools.echo({ v: 2 })
        return { a, b, spent: savedSpent() }
      `,
        { tool: async (_name, args) => ({ ok: args["v"] ?? null }) }
      )
      expect(aliased.phases).toEqual(["cell-two"])
      expect(aliased.logs).toEqual(["aliased-log"])
      expect(aliased.tools[0]?.phase).toBe("cell-two")
      expect(aliased.tools[1]?.phase).toBe("cell-two")
      expect(aliased.value).toEqual({ a: { ok: 1 }, b: { ok: 2 }, spent: 2 })

      let approved = false
      await ok(pool, "s1", `const staged = [1]`)
      const writeCell = `const items = typeof staged === "undefined" ? [1] : staged; items.push(2); return await tools.call("file_write", { content: JSON.stringify(items) })`
      await expect(
        runCell(pool, "s1", writeCell, {
          tool: async (_name, args) => {
            if (!approved) throw new PauseRequested(PAUSE_REASON.approval, { toolCallId: "tc-1" })
            return { written: args["content"] ?? null }
          }
        })
      ).rejects.toBeInstanceOf(PauseRequested)
      approved = true
      const resumed = await ok(pool, "s1", writeCell, {
        tool: async (_name, args) => ({ written: args["content"] ?? null })
      })
      expect(resumed.repl_reset).toBe("previous script paused for approval")
      expect(resumed.value).toEqual({ written: "[1,2]" })

      const err = await runCell(
        pool,
        "s1",
        `const multi = (\n  1\n);\nthrow new Error("line-check");`
      )
      expect(err.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      if (err.status === SCRIPT_OUTCOME_STATUS.failed) {
        expect(err.error.message).toContain("script line 4")
      }
    } finally {
      await pool.disposeAll()
    }
  })

  it("isolates sessions, refreshes per-cell RPC and Date, survives JS errors, and resets on hard interrupts", async () => {
    const pool = createCodeModeReplPool()
    const seen: string[] = []
    try {
      await ok(
        pool,
        "alpha",
        `
        const secret = "alpha-only"
        async function fetchTag(tag: string) { return await tools.call("echo", { tag }) }
        return Date.now()
      `,
        { startedAtMs: 1_700_000_000_000 }
      )

      const beta = await ok(pool, "beta", `return typeof secret`)
      expect(beta.value).toBe("undefined")

      const boom = await runCell(pool, "alpha", `throw new Error("transient")`)
      expect(boom.status).toBe(SCRIPT_OUTCOME_STATUS.failed)

      const afterBoom = await ok(
        pool,
        "alpha",
        `
        log("still works")
        return {
          secret,
          out: await fetchTag("second"),
          now: Date.now(),
          rpcType: typeof __rpc
        }
      `,
        {
          startedAtMs: 1_700_000_050_000,
          tool: async (name, args) => {
            seen.push(`${name}:${String(args["tag"])}`)
            return { ok: 2 }
          }
        }
      )
      expect(afterBoom.repl_reset).toBeUndefined()
      expect(afterBoom.logs).toEqual(["still works"])
      expect(afterBoom.value).toEqual({
        secret: "alpha-only",
        out: { ok: 2 },
        now: 1_700_000_050_000,
        rpcType: "undefined"
      })
      expect(seen).toEqual(["echo:second"])

      const hangGate = Promise.withResolvers<void>()
      await ok(pool, "alpha", `const dangling = tools.call("slow", {}); return "left"`, {
        tool: async () => {
          await hangGate.promise
          return { ok: true }
        }
      })
      const abandoned = await ok(
        pool,
        "alpha",
        `try { await dangling; return "hung" } catch { return "rejected" }`,
        { timeoutMs: 2_000 }
      )
      hangGate.resolve()
      expect(abandoned.value).toBe("rejected")

      const aborted = new AbortController()
      aborted.abort(new Error("stop"))
      await expect(
        runCell(pool, "alpha", `secret = "mutated"; return secret`, { signal: aborted.signal })
      ).rejects.toThrow()
      expect((await ok(pool, "alpha", `return secret`)).value).toBe("alpha-only")

      const stuck = await runCell(pool, "alpha", `while (true) {}`, {
        maxSyncSliceMs: 40,
        maxTotalCpuMs: 80,
        timeoutMs: 2_000
      })
      expect(stuck.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      const fresh = await ok(pool, "alpha", `return typeof secret`)
      expect(fresh.value).toBe("undefined")
      expect(fresh.repl_reset).toBeDefined()
    } finally {
      await pool.disposeAll()
    }
  })

  it("evicts idle and LRU REPLs, splits detached background scripts, and cleans up on release", async () => {
    const pool = createCodeModeReplPool({ idleTtlMs: 40, maxLiveRepls: 1 })
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let bgLease: Awaited<ReturnType<Pool["acquire"]>> | undefined
    try {
      await ok(pool, "s1", `const v = 1; return v`, { idleTtlMs: 40 })
      await new Promise((resolve) => setTimeout(resolve, 90))
      const afterIdle = await ok(pool, "s1", `return typeof v`, { idleTtlMs: 60_000 })
      expect(afterIdle.value).toBe("undefined")
      expect(afterIdle.repl_reset).toBeDefined()

      const p1 = ok(pool, "c1", `const v = 1; await tools.call("wait", {}); return v`, {
        idleTtlMs: 60_000,
        tool: async () => {
          started.resolve()
          await gate.promise
          return { ok: true }
        }
      })
      await started.promise
      await ok(pool, "c2", `const v = 2; return v`, { idleTtlMs: 60_000 })
      gate.resolve()
      await p1
      const c2AfterEvict = await ok(pool, "c2", `return typeof v`, { idleTtlMs: 60_000 })
      expect(c2AfterEvict.value).toBe("undefined")
      expect(c2AfterEvict.repl_reset).toBeDefined()

      const bgGate = Promise.withResolvers<void>()
      const bgStarted = Promise.withResolvers<void>()
      const bgRun = ok(pool, "det", `const bg = 1; await tools.call("slow", {}); return bg`, {
        idleTtlMs: 60_000,
        onLease: (lease) => {
          bgLease = lease
        },
        tool: async () => {
          bgStarted.resolve()
          await bgGate.promise
          return { done: true }
        }
      })
      await bgStarted.promise
      bgLease?.markDetached()

      const fg = await ok(pool, "det", `const fg = 2; return [typeof bg, fg]`, {
        idleTtlMs: 60_000
      })
      expect(fg.value).toEqual(["undefined", 2])
      expect(fg.repl_reset).toBeDefined()

      bgGate.resolve()
      expect((await bgRun).value).toBe(1)
      expect((await ok(pool, "det", `return fg`, { idleTtlMs: 60_000 })).value).toBe(2)

      await pool.release("det")
      expect((await ok(pool, "det", `return typeof fg`, { idleTtlMs: 60_000 })).value).toBe(
        "undefined"
      )
    } finally {
      gate.resolve()
      await pool.disposeAll()
    }
  })
})
