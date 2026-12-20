import { describe, expect, it } from "vitest"
import type { Schema } from "effect"

import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"

const runCell = async (
  pool: ReturnType<typeof createCodeModeReplPool>,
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
    readonly onLease?: (lease: Awaited<ReturnType<typeof pool.acquire>>) => void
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
    executionProfileHash: "repl-test-profile",
    ...(extras.startedAtMs === undefined ? {} : { startedAtMs: extras.startedAtMs }),
    ...(extras.timeoutMs === undefined ? {} : { timeoutMs: extras.timeoutMs }),
    ...(extras.maxSyncSliceMs === undefined ? {} : { maxSyncSliceMs: extras.maxSyncSliceMs }),
    ...(extras.maxTotalCpuMs === undefined ? {} : { maxTotalCpuMs: extras.maxTotalCpuMs }),
    repl: lease,
    agent: async () => {
      throw new Error("no agents")
    },
    tool: async ({ name, args }) => {
      if (extras.tool !== undefined) return extras.tool(name, args)
      return { content: `${name}:${JSON.stringify(args)}`, preview: name, data: { name, args } }
    }
  })
}

describe("persistent TS/JS Code Mode REPL", () => {
  it("persists TS variables, destructuring, hoisted functions, classes, and shared closures across cells", async () => {
    const pool = createCodeModeReplPool()
    try {
      const c1 = await runCell(
        pool,
        "sess-1",
        `
        interface Item { id: number; name: string }
        const firstCheck: number = helper(3);
        const { a, b: renamed = 10, ...rest } = { a: 1, extra: 9 };
        const [head, , third = 30, ...tail] = [5, 6, undefined, 7, 8];
        let count: number = 0;
        function helper(n: number): number { return n * 2; }
        function inc(): number { count += 1; return count; }
        class Box {
          value: number;
          constructor(v: number) { this.value = v; }
          double(): number { return this.value * 2; }
        }
        const items: Item[] = [{ id: 1, name: "alpha" }];
        return { firstCheck, a, renamed, rest, head, third, tail, c: inc() };
        `
      )
      expect(c1.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c1.status !== SCRIPT_OUTCOME_STATUS.completed) return
      expect(c1.repl_reset).toBeUndefined()
      expect(c1.value).toEqual({
        firstCheck: 6,
        a: 1,
        renamed: 10,
        rest: { extra: 9 },
        head: 5,
        third: 30,
        tail: [7, 8],
        c: 1
      })

      const c2 = await runCell(
        pool,
        "sess-1",
        `
        count = 10;
        const nextCount = inc();
        const boxed = new Box(helper(4)).double();
        const a = 99;
        const summary = vars();
        return { nextCount, count, boxed, a, itemsLen: items.length, summary };
        `
      )
      expect(c2.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c2.status !== SCRIPT_OUTCOME_STATUS.completed) return
      expect(c2.value).toEqual({
        nextCount: 11,
        count: 11,
        boxed: 16,
        a: 99,
        itemsLen: 1,
        summary: expect.objectContaining({
          a: "number",
          count: "number",
          helper: "function",
          inc: "function",
          Box: "function",
          items: "Array(1)",
          rest: "Object(1 keys)"
        })
      })
    } finally {
      await pool.disposeAll()
    }
  })

  it("refreshes cell tool RPC, Date, and keeps reserved host names intact across cells", async () => {
    const pool = createCodeModeReplPool()
    const seen: string[] = []
    try {
      const c1 = await runCell(
        pool,
        "sess-rpc",
        `
        const log = "local-shadow";
        async function fetchTag(tag: string) {
          return await tools.call("echo", { tag });
        }
        return { shadow: log, t1: Date.now() };
        `,
        {
          startedAtMs: 1_700_000_000_000,
          tool: async (name, args) => {
            seen.push(`c1:${name}:${String(args["tag"])}`)
            return { ok: 1 }
          }
        }
      )
      expect(c1.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c1.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(c1.value).toEqual({ shadow: "local-shadow", t1: 1_700_000_000_000 })
      }

      const c2 = await runCell(
        pool,
        "sess-rpc",
        `
        log("still works");
        const out = await fetchTag("second");
        return { out, t2: Date.now(), rpcType: typeof __rpc };
        `,
        {
          startedAtMs: 1_700_000_050_000,
          tool: async (name, args) => {
            seen.push(`c2:${name}:${String(args["tag"])}`)
            return { ok: 2 }
          }
        }
      )
      expect(c2.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c2.status !== SCRIPT_OUTCOME_STATUS.completed) return
      expect(c2.value).toEqual({
        out: { ok: 2 },
        t2: 1_700_000_050_000,
        rpcType: "undefined"
      })
      expect(c2.logs).toEqual(["still works"])
      expect(seen).toEqual(["c2:echo:second"])
    } finally {
      await pool.disposeAll()
    }
  })

  it("isolates sessions and preserves variables after normal JS errors", async () => {
    const pool = createCodeModeReplPool()
    try {
      await runCell(pool, "alpha", `const secret = "alpha-only"; return true;`)
      const beta = await runCell(pool, "beta", `return typeof secret;`)
      expect(beta.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (beta.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(beta.value).toBe("undefined")
      }

      const boom = await runCell(pool, "alpha", `throw new Error("transient failure");`)
      expect(boom.status).toBe(SCRIPT_OUTCOME_STATUS.failed)

      const afterBoom = await runCell(pool, "alpha", `return secret;`)
      expect(afterBoom.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (afterBoom.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(afterBoom.repl_reset).toBeUndefined()
        expect(afterBoom.value).toBe("alpha-only")
      }
    } finally {
      await pool.disposeAll()
    }
  })

  it("resets unhealthy REPLs after CPU limit and reports the reset reason on next cell", async () => {
    const pool = createCodeModeReplPool()
    try {
      await runCell(pool, "sess-cpu", `const alive = 42; return alive;`)
      const stuck = await runCell(pool, "sess-cpu", `while (true) {}`, {
        maxSyncSliceMs: 40,
        maxTotalCpuMs: 80,
        timeoutMs: 2_000
      })
      expect(stuck.status).toBe(SCRIPT_OUTCOME_STATUS.failed)

      const fresh = await runCell(pool, "sess-cpu", `return typeof alive;`)
      expect(fresh.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (fresh.status !== SCRIPT_OUTCOME_STATUS.completed) return
      expect(fresh.value).toBe("undefined")
      expect(fresh.repl_reset).toBe("previous script hit the CPU limit")
    } finally {
      await pool.disposeAll()
    }
  })

  it("evicts idle REPLs on TTL, enforces LRU maxLiveRepls, and cleans up on release", async () => {
    const pool = createCodeModeReplPool({ idleTtlMs: 40, maxLiveRepls: 2 })
    try {
      await runCell(pool, "s1", `const v = 1; return v;`, { idleTtlMs: 40 })
      expect(pool.stats().idle).toBe(1)
      await new Promise((resolve) => setTimeout(resolve, 90))
      expect(pool.stats().live).toBe(0)

      const afterIdle = await runCell(pool, "s1", `return typeof v;`, { idleTtlMs: 60_000 })
      expect(afterIdle.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (afterIdle.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(afterIdle.value).toBe("undefined")
        expect(afterIdle.repl_reset).toBe("idle timeout")
      }

      await runCell(pool, "s2", `const v = 2; return v;`, { idleTtlMs: 60_000 })
      await runCell(pool, "s3", `const v = 3; return v;`, { idleTtlMs: 60_000 })
      expect(pool.stats().live).toBe(2)

      const evictedS1 = await runCell(pool, "s1", `return typeof v;`, { idleTtlMs: 60_000 })
      expect(evictedS1.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (evictedS1.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(evictedS1.repl_reset).toBe("memory cap")
      }

      await pool.release("s1")
      await pool.release("s3")
      expect(pool.stats().live).toBe(0)
    } finally {
      await pool.disposeAll()
    }
  })

  it("splits cleanly when a detached background script holds the session REPL", async () => {
    const pool = createCodeModeReplPool()
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let firstLease: Awaited<ReturnType<typeof pool.acquire>> | undefined
    try {
      const bgPromise = runCell(
        pool,
        "sess-detach",
        `const fromBg = 1; await tools.call("slow", {}); return fromBg;`,
        {
          onLease: (lease) => {
            firstLease = lease
          },
          tool: async () => {
            started.resolve()
            await gate.promise
            return { done: true }
          }
        }
      )
      await started.promise
      firstLease?.markDetached()

      const fg = await runCell(
        pool,
        "sess-detach",
        `const fromFg = 2; return [typeof fromBg, fromFg];`
      )
      expect(fg.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (fg.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(fg.value).toEqual(["undefined", 2])
        expect(fg.repl_reset).toBe("a background script is still running")
      }

      gate.resolve()
      const bg = await bgPromise
      expect(bg.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (bg.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(bg.value).toBe(1)
      }

      const afterBoth = await runCell(pool, "sess-detach", `return fromFg;`)
      expect(afterBoth.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (afterBoth.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(afterBoth.value).toBe(2)
      }
      expect(pool.stats().live).toBe(1)
    } finally {
      gate.resolve()
      await pool.disposeAll()
    }
  })

  it("handles ASI, var redeclaration, function reassignment, mixed destructuring, globalThis shadowing, and exact line numbers", async () => {
    const pool = createCodeModeReplPool()
    try {
      const c0 = await runCell(pool, "sess-edge", `log("x")\nconst { n } = { n: 5 }\nreturn n;`)
      expect(c0.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c0.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(c0.value).toBe(5)
      }

      const c1 = await runCell(
        pool,
        "sess-edge",
        [
          `var kept = 3;`,
          `var kept;`,
          `function f() { return 1; }`,
          `const firstF = f();`,
          `f = () => 2;`,
          `const { log, rows } = { log: "mine", rows: [1, 2] };`,
          `rows = [1, 2, 3];`,
          `const Object = {};`,
          `const __g = 3;`,
          `const globalThis = {};`,
          `const safe = 7;`,
          `return { n, kept, firstF, fNow: f(), localLog: log, rows, gVal: __g, safe };`
        ].join("\n")
      )
      expect(c1.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c1.status !== SCRIPT_OUTCOME_STATUS.completed) return
      expect(c1.value).toEqual({
        n: 5,
        kept: 3,
        firstF: 1,
        fNow: 2,
        localLog: "mine",
        rows: [1, 2, 3],
        gVal: 3,
        safe: 7
      })

      const c2 = await runCell(
        pool,
        "sess-edge",
        `return { n, kept, fNext: f(), rows, safe, logType: typeof log };`
      )
      expect(c2.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (c2.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(c2.value).toEqual({
          n: 5,
          kept: 3,
          fNext: 2,
          rows: [1, 2, 3],
          safe: 7,
          logType: "function"
        })
      }

      const lineErr = await runCell(
        pool,
        "sess-edge",
        `const a = (\n  1\n);\nthrow new Error("line-check");`
      )
      expect(lineErr.status).toBe(SCRIPT_OUTCOME_STATUS.failed)
      if (lineErr.status === SCRIPT_OUTCOME_STATUS.failed) {
        expect(lineErr.error.message).toContain("script line 4")
      }
    } finally {
      await pool.disposeAll()
    }
  })

  it("enforces LRU cap after concurrent acquisitions settle, rejects abandoned tool promises, and honors pre-aborted signals", async () => {
    const pool = createCodeModeReplPool({ maxLiveRepls: 1 })
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    try {
      const p1 = runCell(pool, "c-1", `const v = 1; await tools.call("wait", {}); return v;`, {
        tool: async () => {
          started.resolve()
          await gate.promise
          return { ok: true }
        }
      })
      await started.promise
      const p2 = runCell(pool, "c-2", `const v = 2; return v;`)
      await p2
      gate.resolve()
      await p1
      expect(pool.stats().live).toBe(1)

      const abortedController = new AbortController()
      abortedController.abort(new Error("stop"))
      const before = await runCell(pool, "c-abort", `const untouched = 1; return untouched;`)
      expect(before.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      await expect(
        runCell(pool, "c-abort", `untouched = 99; return untouched;`, {
          signal: abortedController.signal
        })
      ).rejects.toThrow()
      const afterAbort = await runCell(pool, "c-abort", `return untouched;`)
      expect(afterAbort.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (afterAbort.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(afterAbort.value).toBe(1)
      }

      const hangGate = Promise.withResolvers<void>()
      const cell1 = await runCell(
        pool,
        "c-unawaited",
        `const dangling = tools.call("slow", {}); return "left";`,
        {
          tool: async () => {
            await hangGate.promise
            return { ok: true }
          }
        }
      )
      expect(cell1.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      const cell2 = await runCell(
        pool,
        "c-unawaited",
        `try { await dangling; return "unexpected"; } catch (e) { return String(e.message); }`,
        { timeoutMs: 2_000 }
      )
      hangGate.resolve()
      expect(cell2.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
      if (cell2.status === SCRIPT_OUTCOME_STATUS.completed) {
        expect(cell2.value).toContain("abandoned")
      }
    } finally {
      gate.resolve()
      await pool.disposeAll()
    }
  })

  it("runs 40 sequential cells and releases every VM cleanly on disposeAll", async () => {
    const pool = createCodeModeReplPool()
    try {
      await runCell(pool, "sess-loop", `let total = 0; return total;`)
      for (let i = 1; i <= 40; i += 1) {
        const res = await runCell(pool, "sess-loop", `total += ${i}; return total;`)
        expect(res.status).toBe(SCRIPT_OUTCOME_STATUS.completed)
        if (res.status === SCRIPT_OUTCOME_STATUS.completed) {
          expect(res.value).toBe((i * (i + 1)) / 2)
        }
      }
      expect(pool.stats()).toEqual({ live: 1, idle: 1, busy: 0 })
    } finally {
      await pool.disposeAll()
      expect(pool.stats()).toEqual({ live: 0, idle: 0, busy: 0 })
    }
  })
})
